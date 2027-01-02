import { isValidIdempotencyKey } from "./idempotency.js";

/**
 * Deterministic key-sorted JSON serialization for comparing replayed request payloads.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalizeJson(item))).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`).join(",")}}`;
}

export type VersionCheckResult =
  | { ok: true }
  | { ok: false; code: "VERSION_CONFLICT"; expected: number; actual: number };

/** Optimistic concurrency guard comparing client `baseVersion` against server row `version`. */
export function checkOptimisticVersion(
  expectedBaseVersion: number | undefined,
  currentServerVersion: number,
): VersionCheckResult {
  if (expectedBaseVersion === undefined) return { ok: true };
  if (expectedBaseVersion === currentServerVersion) return { ok: true };
  return {
    ok: false,
    code: "VERSION_CONFLICT",
    expected: expectedBaseVersion,
    actual: currentServerVersion,
  };
}

export type IdempotencyLedgerOutcome<TResult> =
  | { ok: true; duplicate: boolean; value: TResult }
  | {
      ok: false;
      code: "INVALID_KEY" | "KEY_TENANT_MISMATCH" | "PAYLOAD_MISMATCH";
      error: string;
    };

interface LedgerRecord {
  tenantId: string;
  fingerprint: string | null;
  value: unknown;
  expiresAtMs: number;
}

export interface IdempotencyLedgerOptions {
  /** Default record TTL in ms (default: 24 hours). */
  ttlMs?: number;
  maxEntries?: number;
}

export interface IdempotencyLedger {
  execute<TResult>(params: {
    tenantId: string;
    idempotencyKey: string;
    /** Optional canonical payload object/string to catch key reuse with altered data. */
    payload?: unknown;
    nowMs?: number;
    ttlMs?: number;
    run: () => Promise<TResult> | TResult;
  }): Promise<IdempotencyLedgerOutcome<TResult>>;
  pruneExpired(nowMs?: number): number;
  size(): number;
}

/**
 * Tenant-scoped in-memory idempotency ledger mirroring a PostgreSQL
 * `UNIQUE (tenant_id, idempotency_key)` + payload-fingerprint replay guard.
 * Serializes concurrent executions sharing the same key so `run()` executes at most once.
 */
export function createIdempotencyLedger(options?: IdempotencyLedgerOptions): IdempotencyLedger {
  const defaultTtlMs = Math.max(1_000, options?.ttlMs ?? 24 * 60 * 60 * 1000);
  const maxEntries = Math.max(1, options?.maxEntries ?? 10_000);
  const records = new Map<string, LedgerRecord>();
  const inflight = new Map<string, Promise<unknown>>();

  function pruneExpired(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [key, rec] of records.entries()) {
      if (rec.expiresAtMs <= nowMs) {
        records.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  return {
    async execute<TResult>(params: {
      tenantId: string;
      idempotencyKey: string;
      payload?: unknown;
      nowMs?: number;
      ttlMs?: number;
      run: () => Promise<TResult> | TResult;
    }): Promise<IdempotencyLedgerOutcome<TResult>> {
      const nowMs = params.nowMs ?? Date.now();
      const key = params.idempotencyKey.trim();
      const tenantId = params.tenantId.trim();

      if (!tenantId || !isValidIdempotencyKey(key)) {
        return {
          ok: false,
          code: "INVALID_KEY",
          error: `Invalid tenantId or idempotencyKey: '${key}'`,
        };
      }

      const fingerprint =
        params.payload === undefined
          ? null
          : typeof params.payload === "string"
            ? params.payload
            : canonicalizeJson(params.payload);

      const existing = records.get(key);
      if (existing && existing.expiresAtMs > nowMs) {
        if (existing.tenantId !== tenantId) {
          return {
            ok: false,
            code: "KEY_TENANT_MISMATCH",
            error: `Idempotency key '${key}' belongs to a different tenant.`,
          };
        }
        if (fingerprint !== null && existing.fingerprint !== null && existing.fingerprint !== fingerprint) {
          return {
            ok: false,
            code: "PAYLOAD_MISMATCH",
            error: `Idempotency key '${key}' was already used with a different payload.`,
          };
        }
        return {
          ok: true,
          duplicate: true,
          value: structuredClone(existing.value) as TResult,
        };
      }

      if (existing && existing.expiresAtMs <= nowMs) {
        records.delete(key);
      }

      const pending = inflight.get(key);
      if (pending) {
        await pending.catch(() => undefined);
        return this.execute(params);
      }

      const runPromise = Promise.resolve().then(() => params.run());
      inflight.set(key, runPromise);

      try {
        const value = await runPromise;
        if (records.size >= maxEntries) {
          pruneExpired(nowMs);
          if (records.size >= maxEntries) {
            const oldestKey = records.keys().next().value;
            if (oldestKey !== undefined) records.delete(oldestKey);
          }
        }
        records.set(key, {
          tenantId,
          fingerprint,
          value: structuredClone(value),
          expiresAtMs: nowMs + Math.max(1_000, params.ttlMs ?? defaultTtlMs),
        });
        return { ok: true, duplicate: false, value: structuredClone(value) };
      } finally {
        inflight.delete(key);
      }
    },
    pruneExpired,
    size() {
      return records.size;
    },
  };
}
