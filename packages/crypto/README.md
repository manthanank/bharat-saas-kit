# @bharat-saas-kit/crypto

Zero-dependency security primitives built on `node:crypto`: case-sensitive constant-time Base64/hex comparisons, `scrypt` password/PIN hashing, rotating HMAC QR nonces, scoped tokens, AES-256-GCM PII encryption with keyring rotation, E.164 blind indexing, sliding-window rate limiting, and Haversine geofencing.

## Install

```bash
npm install @bharat-saas-kit/crypto
```

## Usage

```ts
import {
  timingSafeEqualStr,
  timingSafeEqualHex,
  hashPassword,
  verifyPassword,
  hashPin,
  verifyPin,
  generateRotatingNonce,
  verifyRotatingNonce,
  signScopedToken,
  verifyScopedToken,
  parseKeyHex,
  encryptPii,
  decryptPii,
  computePhoneBlindIndex,
  createRateLimiter,
  verifyGeofence,
} from "@bharat-saas-kit/crypto";

// Base64 signatures MUST compare case-sensitively
timingSafeEqualStr("AbC=", "abc="); // false
timingSafeEqualHex("deadBEEF", "DEADBEEF"); // true

// Rotating table/QR nonce (accepts current + previous bucket by default)
const nonce = generateRotatingNonce({
  tenantId: "t_1",
  scopeCode: "T04",
  tenantSecret: "tenant-sec",
  masterSecret: "master-sec",
});
verifyRotatingNonce({ nonce, tenantId: "t_1", scopeCode: "T04", tenantSecret: "tenant-sec", masterSecret: "master-sec" });

// AES-256-GCM PII envelope with versioned keyring rotation
const key = parseKeyHex(process.env.PII_KEY_V1_HEX!);
const enc = encryptPii("9876543210", { activeVersion: "v1", keys: { v1: key } });
decryptPii(enc, { activeVersion: "v1", keys: { v1: key } });
computePhoneBlindIndex("+91 98765-43210", key);

// Haversine geofence check
verifyGeofence({
  customerLat: 12.9716,
  customerLng: 77.5946,
  accuracyMeters: 25,
  venueLat: 12.9716,
  venueLng: 77.5946,
  radiusMeters: 150,
});
```

## License

MIT
