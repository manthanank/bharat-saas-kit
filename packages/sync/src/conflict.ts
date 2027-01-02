import type { ConflictContext, ConflictResolution, ConflictResolver, ConflictStrategy } from "./types.js";

/**
 * Default client PWA retry backoff schedule: 2s -> 10s -> 30s -> 2m -> 10m.
 * Starts shorter than server-side webhook outboxes so brief 4G/elevator drops recover fast.
 */
export const DEFAULT_SYNC_BACKOFF_MS: readonly number[] = [
  2_000,
  10_000,
  30_000,
  120_000,
  600_000,
];

export const DEFAULT_MAX_RETRY_DELAY_MS = 60 * 60 * 1000; // 1 hour

export interface RetryDelayOptions {
  backoffScheduleMs?: readonly number[];
  maxDelayMs?: number;
  retryAfterMs?: number;
  /** Optional symmetric jitter ratio in `[0, 0.5]`. Default `0` for deterministic behavior. */
  jitterRatio?: number;
  /** Optional RNG returning `[0, 1)`. Defaults to `Math.random`. */
  random?: () => number;
}

export function computeRetryDelayMs(
  attemptCount: number,
  options?: RetryDelayOptions,
): number {
  const maxDelay = Math.max(0, options?.maxDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS);
  if (typeof options?.retryAfterMs === "number" && Number.isFinite(options.retryAfterMs) && options.retryAfterMs >= 0) {
    return Math.min(Math.floor(options.retryAfterMs), maxDelay);
  }

  const schedule =
    options?.backoffScheduleMs && options.backoffScheduleMs.length > 0
      ? options.backoffScheduleMs
      : DEFAULT_SYNC_BACKOFF_MS;
  const idx = Math.min(Math.max(0, attemptCount - 1), schedule.length - 1);
  const base = Math.max(0, schedule[idx] ?? 600_000);

  const jitterRatio = Math.min(0.5, Math.max(0, options?.jitterRatio ?? 0));
  if (jitterRatio === 0) {
    return Math.min(base, maxDelay);
  }

  const rng = options?.random ?? Math.random;
  const factor = 1 + (rng() * 2 - 1) * jitterRatio;
  return Math.min(Math.max(0, Math.round(base * factor)), maxDelay);
}

export function computeBackoffNextRetryMs(
  attemptCount: number,
  nowMs: number,
  options?: RetryDelayOptions,
): number {
  return nowMs + computeRetryDelayMs(attemptCount, options);
}

/**
 * Pure conflict resolution helper supporting four standard strategies.
 * - `manual`: hold the mutation in `"conflict"` for explicit user/admin choice.
 * - `server-wins`: discard local mutation and accept server state.
 * - `client-wins`: rebase `baseVersion` to `serverVersion` (when supplied) and retry.
 * - `last-write-wins`: compare client `queuedAtMs` vs `serverUpdatedAtMs` (falls back to `manual` if server timestamp is unavailable).
 */
export function resolveConflict<TPayload>(
  ctx: ConflictContext<TPayload>,
  strategy: ConflictStrategy | ConflictResolver<TPayload>,
): ConflictResolution<TPayload> {
  if (typeof strategy === "function") {
    return strategy(ctx);
  }

  switch (strategy) {
    case "server-wins":
      return { action: "keep_server", reason: "Resolved by server-wins policy." };
    case "client-wins":
      return {
        action: "retry_client",
        reason: "Resolved by client-wins policy.",
        nextBaseVersion: ctx.serverVersion,
      };
    case "last-write-wins": {
      if (typeof ctx.serverUpdatedAtMs !== "number" || !Number.isFinite(ctx.serverUpdatedAtMs)) {
        return {
          action: "needs_manual",
          reason: "Server timestamp unavailable for last-write-wins comparison.",
        };
      }
      if (ctx.mutation.queuedAtMs > ctx.serverUpdatedAtMs) {
        return {
          action: "retry_client",
          reason: "Client mutation is newer than server state.",
          nextBaseVersion: ctx.serverVersion,
        };
      }
      return {
        action: "keep_server",
        reason: "Server state is newer than or equal to client mutation.",
      };
    }
    case "manual":
      return { action: "needs_manual", reason: ctx.error || "Version conflict requires review." };
  }
}
