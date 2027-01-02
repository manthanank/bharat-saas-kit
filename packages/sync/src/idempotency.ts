const SAFE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_./-]{3,127}$/;

let fallbackSeq = 0;

/**
 * Generates a collision-resistant, URL- and Zod-safe client idempotency key.
 * Works identically in browsers, Service Workers, and Node.js 20+.
 */
export function makeIdempotencyKey(
  prefix: string,
  options?: { nowMs?: number; randomUuid?: () => string },
): string {
  const cleanPrefix = prefix
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);

  if (cleanPrefix.length === 0) {
    throw new Error("Idempotency key prefix must contain at least one alphanumeric character.");
  }

  const cryptoObj = globalThis.crypto;
  let suffix: string;
  if (options?.randomUuid) {
    suffix = options.randomUuid();
  } else if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    suffix = cryptoObj.randomUUID();
  } else if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const bytes = new Uint8Array(12);
    cryptoObj.getRandomValues(bytes);
    suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  } else {
    fallbackSeq = (fallbackSeq + 1) % 1_000_000;
    const now = options?.nowMs ?? Date.now();
    suffix = `${now.toString(36)}-${fallbackSeq.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  const candidate = `${cleanPrefix}:${suffix}`.slice(0, 128);
  if (!isValidIdempotencyKey(candidate)) {
    throw new Error(`Generated invalid idempotency key: '${candidate}'`);
  }
  return candidate;
}

/** Validates that a client-provided idempotency key is safe and bounded (4..128 chars). */
export function isValidIdempotencyKey(key: string): boolean {
  return SAFE_KEY_PATTERN.test(key);
}

/** Deterministic coalescing key scoped strictly by tenant, entity, and operation. */
export function makeCoalesceKey(parts: {
  tenantId: string;
  entityType: string;
  entityId: string;
  op: string;
}): string {
  return JSON.stringify([parts.tenantId, parts.entityType, parts.entityId, parts.op]);
}
