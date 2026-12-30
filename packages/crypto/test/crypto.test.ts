import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computePhoneBlindIndex,
  createRateLimiter,
  decryptPii,
  encryptPii,
  generateRotatingNonce,
  generateVerificationCode,
  haversineDistanceMeters,
  hashPassword,
  hashPin,
  normalizePhoneE164Digits,
  parseKeyHex,
  sanitizeLabel,
  signScopedToken,
  timingSafeEqualHex,
  timingSafeEqualStr,
  verifyGeofence,
  verifyPassword,
  verifyPin,
  verifyRotatingNonce,
  verifyScopedToken,
} from "@bharat-saas-kit/crypto";

describe("@bharat-saas-kit/crypto", () => {
  it("compares base64 case-sensitively and hex case-insensitively", () => {
    assert.equal(timingSafeEqualStr("AbC=", "AbC="), true);
    assert.equal(timingSafeEqualStr("AbC=", "abc="), false);
    assert.equal(timingSafeEqualHex("deadBEEF", "DEADBEEF"), true);
    assert.equal(timingSafeEqualHex("zzzz", "zzzz"), false);
  });

  it("hashes and verifies passwords and numeric PINs", () => {
    const pw = hashPassword("correct-horse-battery");
    assert.equal(verifyPassword("correct-horse-battery", pw), true);
    assert.equal(verifyPassword("wrong", pw), false);

    const pin = hashPin("4829", "staff");
    assert.equal(verifyPin("4829", pin, "staff"), true);
    assert.equal(verifyPin("4829", pin, "other"), false);
    assert.throws(() => hashPin("12a4"));
  });

  it("accepts current + previous rotating nonce bucket and flags expired vs forged", () => {
    const base = {
      tenantId: "t_1",
      scopeCode: "tbl-7",
      tenantSecret: "tenant-sec",
      masterSecret: "master-sec",
      bucketSeconds: 300,
    };
    const t0 = 1_700_000_000_000;
    const nonce = generateRotatingNonce({ ...base, nowMs: t0 });

    assert.deepEqual(verifyRotatingNonce({ ...base, nonce, nowMs: t0 }), { valid: true, expired: false });
    assert.deepEqual(verifyRotatingNonce({ ...base, nonce, nowMs: t0 + 300_000 }), { valid: true, expired: false });
    assert.deepEqual(verifyRotatingNonce({ ...base, nonce, nowMs: t0 + 600_000 }), { valid: false, expired: true });
    assert.deepEqual(verifyRotatingNonce({ ...base, nonce: "abc.forgedsig", nowMs: t0 }), {
      valid: false,
      expired: false,
    });
  });

  it("signs and expires scoped tokens", () => {
    const tok = signScopedToken({ orderId: "ord_1", tenantId: "t_1" }, "sec", 60, 1000);
    assert.deepEqual(verifyScopedToken(tok, "sec", 1030), { orderId: "ord_1", tenantId: "t_1" });
    assert.equal(verifyScopedToken(tok, "sec", 1061), null);
    assert.equal(verifyScopedToken(tok, "wrong", 1030), null);
  });

  it("encrypts PII with AES-256-GCM keyring rotation and blind-indexes phone numbers", () => {
    const k1 = parseKeyHex("a".repeat(64));
    const k2 = parseKeyHex("b".repeat(64));
    const enc = encryptPii("9876543210", { activeVersion: "v1", keys: { v1: k1 } });
    assert.ok(enc.startsWith("v1:"));
    assert.equal(decryptPii(enc, { activeVersion: "v2", keys: { v1: k1, v2: k2 } }), "9876543210");
    assert.throws(() => decryptPii(enc, { activeVersion: "v2", keys: { v2: k2 } }));

    assert.equal(normalizePhoneE164Digits("09876543210"), "919876543210");
    assert.equal(
      computePhoneBlindIndex("+91 98765-43210", k1),
      computePhoneBlindIndex("9876543210", k1),
    );
  });

  it("generates clean codes, sanitizes labels, rate-limits, and checks geofence", () => {
    assert.match(generateVerificationCode(6), /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    assert.equal(sanitizeLabel("7", { numericPrefix: "Table " }), "Table 7");
    assert.equal(sanitizeLabel("\x00\x07"), "Counter");

    const limiter = createRateLimiter();
    assert.equal(limiter.check("ip:1", 2, 1000, 100).allowed, true);
    assert.equal(limiter.check("ip:1", 2, 1000, 200).allowed, true);
    assert.equal(limiter.check("ip:1", 2, 1000, 300).allowed, false);
    assert.equal(limiter.check("ip:1", 2, 1000, 1200).allowed, true);

    const d = haversineDistanceMeters(12.9716, 77.5946, 12.972, 77.595);
    assert.ok(d > 50 && d < 70);
    assert.equal(
      verifyGeofence({
        customerLat: 12.9716,
        customerLng: 77.5946,
        accuracyMeters: 25,
        venueLat: 12.9716,
        venueLng: 77.5946,
        radiusMeters: 150,
      }).reason,
      "ok",
    );
    assert.equal(
      verifyGeofence({
        customerLat: 12.9716,
        customerLng: 77.5946,
        accuracyMeters: 250,
        venueLat: 12.9716,
        venueLng: 77.5946,
        radiusMeters: 150,
      }).reason,
      "poor_accuracy",
    );
  });
});
