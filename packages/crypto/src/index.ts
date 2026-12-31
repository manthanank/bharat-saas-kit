import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

// -----------------------------------------------------------------------------
// Constant-time comparisons & digests
// -----------------------------------------------------------------------------

/**
 * Case-sensitive constant-time UTF-8 string comparison.
 * Preserves case so Base64 HMAC signatures (e.g. Cashfree) are never lowercased.
 */
export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a.trim(), "utf8");
  const bufB = Buffer.from(b.trim(), "utf8");
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Constant-time comparison of hexadecimal digests (case-insensitive hex, rejects non-hex).
 */
export function timingSafeEqualHex(a: string, b: string): boolean {
  const cleanA = a.trim();
  const cleanB = b.trim();
  if (cleanA.length === 0 || cleanA.length % 2 !== 0 || cleanB.length % 2 !== 0) {
    return false;
  }
  if (!/^[0-9a-fA-F]+$/.test(cleanA) || !/^[0-9a-fA-F]+$/.test(cleanB)) {
    return false;
  }
  const bufA = Buffer.from(cleanA, "hex");
  const bufB = Buffer.from(cleanB, "hex");
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function computeHmacHex(secret: string, payload: string | Buffer): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function computeHmacBase64(secret: string, payload: string | Buffer): string {
  return createHmac("sha256", secret).update(payload).digest("base64");
}

export function computeHmacBase64Url(secret: string, payload: string | Buffer): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

// -----------------------------------------------------------------------------
// Password & Staff PIN hashing (scrypt)
// -----------------------------------------------------------------------------

export function hashPassword(plain: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(plain, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(plain: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hash] = parts;
  if (!salt || !hash) return false;
  const derived = scryptSync(plain, salt, 64).toString("hex");
  return timingSafeEqualHex(derived, hash);
}

export function hashPin(pin: string, namespace = "pin"): string {
  const trimmed = pin.trim();
  if (!/^\d{4,6}$/.test(trimmed)) {
    throw new Error("PIN must be 4 to 6 numeric digits");
  }
  return hashPassword(`${namespace}:${trimmed}`);
}

export function verifyPin(pin: string, storedHash: string, namespace = "pin"): boolean {
  const trimmed = pin.trim();
  if (!/^\d{4,6}$/.test(trimmed)) return false;
  return verifyPassword(`${namespace}:${trimmed}`, storedHash);
}

// -----------------------------------------------------------------------------
// Rotating QR / Table Nonces (stops bookmarked static QR spam)
// -----------------------------------------------------------------------------

export const DEFAULT_NONCE_BUCKET_SECONDS = 5 * 60;

export function getNonceBucket(
  nowMs: number = Date.now(),
  bucketSeconds: number = DEFAULT_NONCE_BUCKET_SECONDS,
): number {
  return Math.floor(nowMs / 1000 / bucketSeconds);
}

export function getNonceSecondsRemaining(
  nowMs: number = Date.now(),
  bucketSeconds: number = DEFAULT_NONCE_BUCKET_SECONDS,
): number {
  const elapsed = Math.floor(nowMs / 1000) % bucketSeconds;
  return bucketSeconds - elapsed;
}

export interface GenerateNonceParams {
  tenantId: string;
  scopeCode: string;
  tenantSecret: string;
  masterSecret: string;
  bucketSeconds?: number;
  bucket?: number;
  nowMs?: number;
}

/**
 * Generates a short-lived rotating HMAC-SHA256 nonce bound to `(tenantId, scopeCode, timeBucket)`.
 */
export function generateRotatingNonce(params: GenerateNonceParams): string {
  const bucketSeconds = params.bucketSeconds ?? DEFAULT_NONCE_BUCKET_SECONDS;
  const bucket = params.bucket ?? getNonceBucket(params.nowMs, bucketSeconds);
  const payload = `${params.tenantId}:${params.scopeCode.trim().toUpperCase()}:${bucket}`;
  const mac = computeHmacBase64Url(`${params.masterSecret}:${params.tenantSecret}`, payload).slice(
    0,
    16,
  );
  return `${bucket.toString(36)}.${mac}`;
}

export interface VerifyNonceParams {
  nonce: string | null | undefined;
  tenantId: string;
  scopeCode: string;
  tenantSecret: string;
  masterSecret: string;
  bucketSeconds?: number;
  /** Number of previous buckets still accepted as grace window (default: 1). */
  graceBuckets?: number;
  nowMs?: number;
}

export interface VerifyNonceResult {
  valid: boolean;
  /** True only when the nonce was authentically signed but is older than the grace window. */
  expired: boolean;
}

export function verifyRotatingNonce(params: VerifyNonceParams): VerifyNonceResult {
  if (!params.nonce || !params.nonce.includes(".")) {
    return { valid: false, expired: false };
  }
  const [bucketStr] = params.nonce.split(".");
  const suppliedBucket = Number.parseInt(bucketStr ?? "", 36);
  if (!Number.isSafeInteger(suppliedBucket) || suppliedBucket < 0) {
    return { valid: false, expired: false };
  }

  const bucketSeconds = params.bucketSeconds ?? DEFAULT_NONCE_BUCKET_SECONDS;
  const graceBuckets = Math.max(0, params.graceBuckets ?? 1);
  const currentBucket = getNonceBucket(params.nowMs, bucketSeconds);

  for (let offset = 0; offset <= graceBuckets; offset++) {
    const candidate = generateRotatingNonce({
      tenantId: params.tenantId,
      scopeCode: params.scopeCode,
      tenantSecret: params.tenantSecret,
      masterSecret: params.masterSecret,
      bucketSeconds,
      bucket: currentBucket - offset,
    });
    if (timingSafeEqualStr(params.nonce, candidate)) {
      return { valid: true, expired: false };
    }
  }

  const expectedSupplied = generateRotatingNonce({
    tenantId: params.tenantId,
    scopeCode: params.scopeCode,
    tenantSecret: params.tenantSecret,
    masterSecret: params.masterSecret,
    bucketSeconds,
    bucket: suppliedBucket,
  });

  if (timingSafeEqualStr(params.nonce, expectedSupplied) && suppliedBucket < currentBucket - graceBuckets) {
    return { valid: false, expired: true };
  }

  return { valid: false, expired: false };
}

// -----------------------------------------------------------------------------
// Signed Scoped Tokens (order trackers, short-lived download links, sessions)
// -----------------------------------------------------------------------------

interface TokenEnvelope<T> {
  data: T;
  exp: number;
}

export function signScopedToken<T extends object>(
  data: T,
  secret: string,
  ttlSeconds: number,
  nowUnix: number = Math.floor(Date.now() / 1000),
): string {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new RangeError("ttlSeconds must be a positive finite number");
  }
  const envelope: TokenEnvelope<T> = { data, exp: nowUnix + ttlSeconds };
  const payload = Buffer.from(JSON.stringify(envelope), "utf8").toString("base64url");
  const sig = computeHmacBase64Url(secret, payload);
  return `${payload}.${sig}`;
}

export function verifyScopedToken<T extends object>(
  token: string | null | undefined,
  secret: string,
  nowUnix: number = Math.floor(Date.now() / 1000),
): T | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expected = computeHmacBase64Url(secret, payload);
  if (!timingSafeEqualStr(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as TokenEnvelope<T>;
    if (!parsed || typeof parsed.exp !== "number" || !Number.isFinite(parsed.exp) || nowUnix > parsed.exp) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

// -----------------------------------------------------------------------------
// AES-256-GCM Envelope PII Encryption & Key Rotation
// -----------------------------------------------------------------------------

const AES_ALGO = "aes-256-gcm";
const IV_BYTES = 12;

export interface Keyring {
  activeVersion: string;
  keys: Record<string, Buffer>;
}

export function parseKeyHex(hex: string, label = "Key"): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(`${label} must be exactly 64 hex characters (32 bytes)`);
  }
  return Buffer.from(hex, "hex");
}

/**
 * Encrypts sensitive PII (phone, GSTIN, Udyam, ID docs) with AES-256-GCM.
 * Output format: `<keyVersion>:<ivHex>:<authTagHex>:<ciphertextHex>`
 */
export function encryptPii(plaintext: string, keyring: Keyring, aad?: string | Buffer): string {
  const key = Object.hasOwn(keyring.keys, keyring.activeVersion) ? keyring.keys[keyring.activeVersion] : undefined;
  if (!key || key.length !== 32) {
    throw new Error(`Missing 32-byte key for active version '${keyring.activeVersion}'`);
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(AES_ALGO, key, iv, { authTagLength: 16 });
  const versionAad = Buffer.from(keyring.activeVersion, "utf8");
  cipher.setAAD(aad ? Buffer.concat([versionAad, Buffer.from("\0"), Buffer.from(aad)]) : versionAad);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${keyring.activeVersion}:${iv.toString("hex")}:${authTag.toString("hex")}:${ciphertext.toString("hex")}`;
}

export function decryptPii(encoded: string, keyring: Keyring, aad?: string | Buffer): string {
  const parts = encoded.split(":");
  if (parts.length !== 4) {
    throw new Error("Invalid encrypted PII format");
  }
  const [version, ivHex, tagHex, ctHex] = parts;
  if (!version || !ivHex || !tagHex || ctHex === undefined) {
    throw new Error("Malformed encrypted PII payload");
  }
  if (!/^[0-9a-fA-F]{24}$/.test(ivHex)) {
    throw new Error("Invalid GCM IV length");
  }
  if (!/^[0-9a-fA-F]{32}$/.test(tagHex)) {
    throw new Error("Invalid GCM auth tag length");
  }
  if (ctHex.length % 2 !== 0 || (ctHex.length > 0 && !/^[0-9a-fA-F]+$/.test(ctHex))) {
    throw new Error("Invalid ciphertext hex");
  }
  const key = Object.hasOwn(keyring.keys, version) ? keyring.keys[version] : undefined;
  if (!key || key.length !== 32) {
    throw new Error(`Unknown encryption key version '${version}'`);
  }
  const decipher = createDecipheriv(AES_ALGO, key, Buffer.from(ivHex, "hex"), { authTagLength: 16 });
  const versionAad = Buffer.from(version, "utf8");
  decipher.setAAD(aad ? Buffer.concat([versionAad, Buffer.from("\0"), Buffer.from(aad)]) : versionAad);
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(ctHex, "hex")), decipher.final()]);
  return plaintext.toString("utf8");
}

/**
 * Normalizes Indian / E.164 phone numbers to digits only (prefixes `91` for 10-digit numbers).
 */
export function normalizePhoneE164Digits(raw: string, defaultCountryCode = "91"): string {
  const digits = raw.replace(/\D+/g, "");
  if (digits.length === 10) return `${defaultCountryCode}${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `${defaultCountryCode}${digits.slice(1)}`;
  return digits;
}

/**
 * Computes a deterministic HMAC-SHA256 blind index for O(1) exact-match lookups
 * on encrypted columns without decrypting rows.
 */
export function computeBlindIndex(normalizedValue: string, blindIndexKey: Buffer): string {
  return createHmac("sha256", blindIndexKey).update(normalizedValue, "utf8").digest("hex");
}

/** Convenience wrapper: normalizes Indian/E.164 phone number then computes blind index. */
export function computePhoneBlindIndex(rawPhone: string, blindIndexKey: Buffer): string {
  return computeBlindIndex(normalizePhoneE164Digits(rawPhone), blindIndexKey);
}

// -----------------------------------------------------------------------------
// Misc Safety Helpers (Codes, Labels, Sliding-Window Rate Limiter, Geofence)
// -----------------------------------------------------------------------------

const UNAMBIGUOUS_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Generates a human-readable verification code (omits 0/O/1/I). */
export function generateVerificationCode(length = 4): string {
  if (length < 1 || length > 32) throw new RangeError("Code length must be between 1 and 32");
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += UNAMBIGUOUS_CODE_ALPHABET[bytes[i]! % UNAMBIGUOUS_CODE_ALPHABET.length];
  }
  return out;
}

/** Strips ASCII control characters and clamps display labels. */
export function sanitizeLabel(
  input: string | null | undefined,
  options?: { fallback?: string; maxLength?: number; numericPrefix?: string },
): string {
  const fallback = options?.fallback ?? "Counter";
  const maxLength = options?.maxLength ?? 32;
  const trimmed = (input ?? "").trim().replace(/[\x00-\x1F\x7F]/g, "");
  if (!trimmed) return fallback;
  if (options?.numericPrefix && /^\d{1,3}$/.test(trimmed)) {
    return `${options.numericPrefix}${trimmed}`;
  }
  return trimmed.slice(0, maxLength);
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export interface RateLimiter {
  check(key: string, limit?: number, windowMs?: number, nowMs?: number): RateLimitResult;
  reset(key?: string): void;
}

/**
 * In-memory sliding-window rate limiter factory (for single-node servers, demos, or unit tests).
 * Use Redis / Upstash / Postgres RPC for multi-instance serverless production.
 */
export function createRateLimiter(options?: { maxEntries?: number }): RateLimiter {
  const maxEntries = options?.maxEntries ?? 5_000;
  const store = new Map<string, number[]>();

  return {
    check(key: string, limit = 15, windowMs = 60_000, nowMs: number = Date.now()): RateLimitResult {
      const cutoff = nowMs - windowMs;
      const existing = (store.get(key) ?? []).filter((t) => t > cutoff);

      if (existing.length >= limit) {
        const oldest = existing[0] ?? nowMs;
        store.set(key, existing);
        return {
          allowed: false,
          remaining: 0,
          retryAfterSec: Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000)),
        };
      }

      existing.push(nowMs);
      store.set(key, existing);

      if (store.size > maxEntries) {
        for (const [k, ts] of store.entries()) {
          const active = ts.filter((t) => t > cutoff);
          if (active.length === 0) store.delete(k);
          else store.set(k, active);
        }
        // Evict oldest keys if active entries still exceed maxEntries
        while (store.size > maxEntries) {
          const oldestKey = store.keys().next().value;
          if (oldestKey === undefined) break;
          store.delete(oldestKey);
        }
      }

      return {
        allowed: true,
        remaining: Math.max(0, limit - existing.length),
        retryAfterSec: 0,
      };
    },
    reset(key?: string): void {
      if (key == null) store.clear();
      else store.delete(key);
    },
  };
}

/** Extracts client IP from standard `x-forwarded-for` / `x-real-ip` headers. */
export function extractClientIp(
  headers: Headers | Record<string, string | string[] | undefined>,
): string {
  const get = (name: string): string | undefined => {
    if (headers instanceof Headers) {
      return headers.get(name) ?? undefined;
    }
    const foundKey = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
    const v = foundKey ? headers[foundKey] : undefined;
    return Array.isArray(v) ? v[0] : v;
  };
  const forwarded = get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = get("x-real-ip")?.trim();
  return realIp || "127.0.0.1";
}

// -----------------------------------------------------------------------------
// Haversine Geofence Verification
// -----------------------------------------------------------------------------

const EARTH_RADIUS_METERS = 6_371_000;
export const DEFAULT_MAX_GPS_ACCURACY_METERS = 150;

/** Computes great-circle distance in meters between two WGS-84 coordinates. */
export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const rLat1 = toRad(lat1);
  const rLat2 = toRad(lat2);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_METERS * c * 10) / 10;
}

export interface GeofenceCheckResult {
  allowed: boolean;
  reason: "ok" | "poor_accuracy" | "outside_geofence" | "invalid_coords";
  distanceMeters: number | null;
  accuracyMeters: number | null;
  radiusMeters: number;
  message: string;
}

export function verifyGeofence(params: {
  customerLat: number;
  customerLng: number;
  accuracyMeters: number;
  venueLat: number;
  venueLng: number;
  radiusMeters: number;
  maxAccuracyMeters?: number;
}): GeofenceCheckResult {
  const maxAccuracy = params.maxAccuracyMeters ?? DEFAULT_MAX_GPS_ACCURACY_METERS;
  if (
    !Number.isFinite(params.customerLat) ||
    !Number.isFinite(params.customerLng) ||
    !Number.isFinite(params.accuracyMeters) ||
    !Number.isFinite(params.venueLat) ||
    !Number.isFinite(params.venueLng) ||
    Math.abs(params.customerLat) > 90 ||
    Math.abs(params.customerLng) > 180 ||
    Math.abs(params.venueLat) > 90 ||
    Math.abs(params.venueLng) > 180 ||
    params.accuracyMeters < 0
  ) {
    return {
      allowed: false,
      reason: "invalid_coords",
      distanceMeters: null,
      accuracyMeters: null,
      radiusMeters: params.radiusMeters,
      message: "Invalid GPS coordinates received.",
    };
  }

  const distanceMeters = haversineDistanceMeters(
    params.customerLat,
    params.customerLng,
    params.venueLat,
    params.venueLng,
  );

  if (params.accuracyMeters > maxAccuracy) {
    return {
      allowed: false,
      reason: "poor_accuracy",
      distanceMeters,
      accuracyMeters: Math.round(params.accuracyMeters),
      radiusMeters: params.radiusMeters,
      message: `Weak GPS signal (±${Math.round(params.accuracyMeters)}m accuracy, max ±${maxAccuracy}m).`,
    };
  }

  if (distanceMeters > params.radiusMeters) {
    return {
      allowed: false,
      reason: "outside_geofence",
      distanceMeters,
      accuracyMeters: Math.round(params.accuracyMeters),
      radiusMeters: params.radiusMeters,
      message: `Outside geofence (${Math.round(distanceMeters)}m away, limit ${params.radiusMeters}m).`,
    };
  }

  return {
    allowed: true,
    reason: "ok",
    distanceMeters,
    accuracyMeters: Math.round(params.accuracyMeters),
    radiusMeters: params.radiusMeters,
    message: `Verified on-premise (${Math.round(distanceMeters)}m away, ±${Math.round(params.accuracyMeters)}m).`,
  };
}
