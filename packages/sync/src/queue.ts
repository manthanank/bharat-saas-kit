import { formatTimestampIST, getIstDateString } from "@bharat-saas-kit/ist";
import { computeBackoffNextRetryMs, resolveConflict, type RetryDelayOptions } from "./conflict.js";
import { isValidIdempotencyKey, makeCoalesceKey, makeIdempotencyKey } from "./idempotency.js";
import { createMemorySyncStorage } from "./storage.js";
import type {
  ConflictResolver,
  ConflictStrategy,
  EnqueueMutationInput,
  FlushOptions,
  FlushSummary,
  QueuedMutation,
  SyncPushTransport,
  SyncStatusSnapshot,
  SyncStorageAdapter,
} from "./types.js";

export interface SyncQueueOptions<TPayload = unknown> {
  storage?: SyncStorageAdapter<TPayload>;
  defaultMaxAttempts?: number;
  maxQueueSize?: number;
  /** Reclaims `in_flight` mutations whose lock is older than this window (default 60s). */
  staleInFlightMs?: number;
  /** Delete synced entries immediately instead of keeping audit history (default `false`). */
  removeOnSynced?: boolean;
  /** Default conflict resolution policy when transport returns `{ kind: "conflict" }`. */
  conflictStrategy?: ConflictStrategy | ConflictResolver<TPayload>;
  /** Retry backoff tuning (schedule, max delay, optional jitter). */
  retry?: RetryDelayOptions;
  /** Connectivity probe evaluated before each push. Defaults to `navigator.onLine !== false`. */
  isOnline?: () => boolean;
  /** Deterministic clock override for tests. */
  now?: () => number;
  /** Optional hook to extract server timestamp from conflict payload for `last-write-wins`. */
  getServerUpdatedAtMs?: (serverData: unknown) => number | undefined;
}

export interface ManualConflictChoice<TPayload = unknown> {
  action: "keep_server" | "retry_client";
  nextBaseVersion?: number;
  mergedPayload?: TPayload;
}

export interface SyncQueue<TPayload = unknown> {
  enqueue(input: EnqueueMutationInput<TPayload>): Promise<QueuedMutation<TPayload>>;
  list(tenantId: string): Promise<QueuedMutation<TPayload>[]>;
  snapshot(tenantId: string): Promise<SyncStatusSnapshot>;
  flush(
    tenantId: string,
    transport: SyncPushTransport<TPayload>,
    options?: FlushOptions,
  ): Promise<FlushSummary>;
  retryDeadLetter(tenantId: string, idempotencyKey?: string): Promise<number>;
  resolveManualConflict(
    tenantId: string,
    idempotencyKey: string,
    choice: ManualConflictChoice<TPayload>,
  ): Promise<QueuedMutation<TPayload> | undefined>;
  remove(tenantId: string, idempotencyKey: string): Promise<boolean>;
  purgeSynced(tenantId: string, olderThanMs?: number): Promise<number>;
  clear(tenantId: string): Promise<number>;
  subscribe(tenantId: string, listener: (snapshot: SyncStatusSnapshot) => void): () => void;
}

function defaultIsOnline(): boolean {
  const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
  if (nav && typeof nav.onLine === "boolean") {
    return nav.onLine;
  }
  return true;
}

function assertNonEmpty(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`Sync mutation '${field}' must be a non-empty string.`);
  }
  return trimmed;
}

function computeSnapshot<TPayload>(rows: readonly QueuedMutation<TPayload>[]): SyncStatusSnapshot {
  let pending = 0;
  let inFlight = 0;
  let synced = 0;
  let conflict = 0;
  let deadLetter = 0;
  let oldestQueuedMs = Number.POSITIVE_INFINITY;
  let oldestQueuedAt: string | null = null;
  let nextRetryAtMs: number | null = null;

  for (const row of rows) {
    switch (row.status) {
      case "pending":
        pending += 1;
        if (nextRetryAtMs === null || row.nextRetryAtMs < nextRetryAtMs) {
          nextRetryAtMs = row.nextRetryAtMs;
        }
        break;
      case "in_flight":
        inFlight += 1;
        break;
      case "synced":
        synced += 1;
        break;
      case "conflict":
        conflict += 1;
        break;
      case "dead_letter":
        deadLetter += 1;
        break;
    }

    if (row.status !== "synced" && row.queuedAtMs < oldestQueuedMs) {
      oldestQueuedMs = row.queuedAtMs;
      oldestQueuedAt = row.queuedAt;
    }
  }

  return {
    pending,
    inFlight,
    synced,
    conflict,
    deadLetter,
    totalActive: pending + inFlight + conflict + deadLetter,
    oldestQueuedAt,
    nextRetryAtMs,
  };
}

/**
 * Multi-tenant, FIFO, idempotent offline mutation queue.
 * - Strictly isolates operations by `tenantId` (including cross-tenant key collision rejection).
 * - Serializes concurrent `flush()` calls per queue instance to prevent double-sends.
 * - Stamps IST wall-clock metadata (`queuedAtIst`, `businessDateIst`) on every entry.
 * - Reclaims stale `in_flight` locks left behind by closed tabs or killed PWAs.
 */
export function createSyncQueue<TPayload = unknown>(
  options?: SyncQueueOptions<TPayload>,
): SyncQueue<TPayload> {
  const storage = options?.storage ?? createMemorySyncStorage<TPayload>();
  const defaultMaxAttempts = Math.max(1, options?.defaultMaxAttempts ?? 5);
  const maxQueueSize = Math.max(1, options?.maxQueueSize ?? 1_000);
  const staleInFlightMs = Math.max(1_000, options?.staleInFlightMs ?? 60_000);
  const removeOnSynced = options?.removeOnSynced ?? false;
  const conflictStrategy = options?.conflictStrategy ?? "manual";
  const isOnline = options?.isOnline ?? defaultIsOnline;
  const now = options?.now ?? (() => Date.now());

  const listenersByTenant = new Map<string, Set<(snap: SyncStatusSnapshot) => void>>();
  let flushChain: Promise<unknown> = Promise.resolve();

  async function listForTenant(tenantId: string): Promise<QueuedMutation<TPayload>[]> {
    const cleanTenant = assertNonEmpty(tenantId, "tenantId");
    const all = await storage.list();
    return all
      .filter((m) => m.tenantId === cleanTenant)
      .sort((a, b) =>
        a.queuedAtMs === b.queuedAtMs
          ? a.idempotencyKey.localeCompare(b.idempotencyKey)
          : a.queuedAtMs - b.queuedAtMs,
      );
  }

  async function emit(tenantId: string): Promise<void> {
    const subs = listenersByTenant.get(tenantId);
    if (!subs || subs.size === 0) return;
    const snap = computeSnapshot(await listForTenant(tenantId));
    for (const listener of subs) {
      listener(snap);
    }
  }

  async function enqueue(input: EnqueueMutationInput<TPayload>): Promise<QueuedMutation<TPayload>> {
    const tenantId = assertNonEmpty(input.tenantId, "tenantId");
    const entityType = assertNonEmpty(input.entityType, "entityType");
    const entityId = assertNonEmpty(input.entityId, "entityId");
    const op = assertNonEmpty(input.op, "op");
    const nowMs = now();
    const nowDate = new Date(nowMs);

    const key =
      input.idempotencyKey !== undefined
        ? input.idempotencyKey.trim()
        : makeIdempotencyKey(`${entityType}-${op}`, { nowMs });

    if (!isValidIdempotencyKey(key)) {
      throw new Error(`Invalid idempotencyKey: '${key}'`);
    }

    const existingByKey = await storage.get(key);
    if (existingByKey) {
      if (existingByKey.tenantId !== tenantId) {
        throw new Error(
          `Idempotency key '${key}' is already owned by another tenant.`,
        );
      }
      return existingByKey;
    }

    const all = await storage.list();

    if (input.coalesce === "replace-pending") {
      const targetCoalesce = makeCoalesceKey({ tenantId, entityType, entityId, op });
      const pendingMatch = all.find(
        (m) =>
          m.status === "pending" &&
          makeCoalesceKey({
            tenantId: m.tenantId,
            entityType: m.entityType,
            entityId: m.entityId,
            op: m.op,
          }) === targetCoalesce,
      );
      if (pendingMatch) {
        const updated: QueuedMutation<TPayload> = {
          ...pendingMatch,
          payload: input.payload,
          baseVersion: input.baseVersion ?? pendingMatch.baseVersion,
          meta: input.meta ?? pendingMatch.meta,
          queuedAtMs: nowMs,
          queuedAt: nowDate.toISOString(),
          queuedAtIst: formatTimestampIST(nowDate),
          businessDateIst: getIstDateString(nowDate),
          nextRetryAtMs: nowMs,
        };
        await storage.put(updated);
        await emit(tenantId);
        return updated;
      }
    }

    const activeCount = all.filter((m) => m.status !== "synced").length;
    if (activeCount >= maxQueueSize) {
      throw new Error(`Offline sync queue is full (maxQueueSize=${maxQueueSize}).`);
    }

    const mutation: QueuedMutation<TPayload> = {
      idempotencyKey: key,
      tenantId,
      entityType,
      entityId,
      op,
      payload: input.payload,
      ...(input.baseVersion !== undefined ? { baseVersion: input.baseVersion } : {}),
      status: "pending",
      attemptCount: 0,
      maxAttempts: Math.max(1, input.maxAttempts ?? defaultMaxAttempts),
      queuedAtMs: nowMs,
      queuedAt: nowDate.toISOString(),
      queuedAtIst: formatTimestampIST(nowDate),
      businessDateIst: getIstDateString(nowDate),
      nextRetryAtMs: nowMs,
      inFlightSinceMs: null,
      lastError: null,
      lastHttpStatus: null,
      syncedAt: null,
      ...(input.meta !== undefined ? { meta: input.meta } : {}),
    };

    await storage.put(mutation);
    await emit(tenantId);
    return mutation;
  }

  async function runFlush(
    tenantId: string,
    transport: SyncPushTransport<TPayload>,
    flushOpts?: FlushOptions,
  ): Promise<FlushSummary> {
    const cleanTenant = assertNonEmpty(tenantId, "tenantId");
    const startedMs = now();
    const batchSize = Math.max(1, flushOpts?.batchSize ?? 25);
    const ignoreBackoff = flushOpts?.ignoreBackoff ?? false;
    const force = flushOpts?.force ?? false;

    const summary: FlushSummary = {
      attempted: 0,
      synced: 0,
      duplicates: 0,
      retried: 0,
      conflicts: 0,
      deadLettered: 0,
      skippedNotDue: 0,
      recoveredStale: 0,
      abortedOffline: false,
      durationMs: 0,
    };

    const rows = await listForTenant(cleanTenant);

    // Recover stale in_flight locks caused by killed tabs / crashed workers.
    for (const row of rows) {
      if (
        row.status === "in_flight" &&
        row.inFlightSinceMs !== null &&
        startedMs - row.inFlightSinceMs >= staleInFlightMs
      ) {
        const recovered: QueuedMutation<TPayload> = {
          ...row,
          status: "pending",
          inFlightSinceMs: null,
          nextRetryAtMs: startedMs,
        };
        await storage.put(recovered);
        row.status = recovered.status;
        row.inFlightSinceMs = null;
        row.nextRetryAtMs = startedMs;
        summary.recoveredStale += 1;
      }
    }

    if (!force && !isOnline()) {
      summary.abortedOffline = true;
      summary.durationMs = Math.max(0, now() - startedMs);
      if (summary.recoveredStale > 0) await emit(cleanTenant);
      return summary;
    }

    const candidates = rows.filter((r) => r.status === "pending");
    let processed = 0;

    for (const row of candidates) {
      if (processed >= batchSize) break;
      if (!force && !isOnline()) {
        summary.abortedOffline = true;
        break;
      }
      if (!ignoreBackoff && row.nextRetryAtMs > now()) {
        summary.skippedNotDue += 1;
        continue;
      }

      processed += 1;
      summary.attempted += 1;

      const attemptStartMs = now();
      const inFlight: QueuedMutation<TPayload> = {
        ...row,
        status: "in_flight",
        inFlightSinceMs: attemptStartMs,
      };
      await storage.put(inFlight);

      let outcome;
      try {
        outcome = await transport(inFlight);
      } catch (err) {
        outcome = {
          kind: "retry" as const,
          error: err instanceof Error ? err.message : String(err),
        };
      }

      const doneMs = now();

      if (outcome.kind === "synced") {
        if (outcome.duplicate) summary.duplicates += 1;
        summary.synced += 1;

        if (removeOnSynced) {
          await storage.delete(row.idempotencyKey);
        } else {
          await storage.put({
            ...inFlight,
            status: "synced",
            attemptCount: inFlight.attemptCount + 1,
            inFlightSinceMs: null,
            lastError: null,
            lastHttpStatus: outcome.httpStatus ?? 200,
            syncedAt: new Date(doneMs).toISOString(),
            ...(outcome.serverVersion !== undefined ? { serverVersion: outcome.serverVersion } : {}),
          });
        }
        continue;
      }

      if (outcome.kind === "fatal") {
        summary.deadLettered += 1;
        await storage.put({
          ...inFlight,
          status: "dead_letter",
          attemptCount: inFlight.attemptCount + 1,
          inFlightSinceMs: null,
          lastError: outcome.error,
          lastHttpStatus: outcome.httpStatus ?? null,
        });
        continue;
      }

      if (outcome.kind === "conflict") {
        const resolution = resolveConflict(
          {
            mutation: inFlight,
            error: outcome.error,
            serverVersion: outcome.serverVersion,
            serverData: outcome.serverData,
            serverUpdatedAtMs: options?.getServerUpdatedAtMs?.(outcome.serverData),
          },
          conflictStrategy,
        );

        if (resolution.action === "keep_server") {
          summary.synced += 1;
          if (removeOnSynced) {
            await storage.delete(row.idempotencyKey);
          } else {
            await storage.put({
              ...inFlight,
              status: "synced",
              attemptCount: inFlight.attemptCount + 1,
              inFlightSinceMs: null,
              lastError: resolution.reason,
              lastHttpStatus: outcome.httpStatus ?? 409,
              syncedAt: new Date(doneMs).toISOString(),
              ...(outcome.serverVersion !== undefined ? { serverVersion: outcome.serverVersion } : {}),
            });
          }
          continue;
        }

        if (resolution.action === "retry_client") {
          const nextAttempt = inFlight.attemptCount + 1;
          if (nextAttempt >= inFlight.maxAttempts) {
            summary.conflicts += 1;
            await storage.put({
              ...inFlight,
              status: "conflict",
              attemptCount: nextAttempt,
              inFlightSinceMs: null,
              lastError: `${outcome.error} (max conflict retries reached)`,
              lastHttpStatus: outcome.httpStatus ?? 409,
              ...(outcome.serverVersion !== undefined ? { serverVersion: outcome.serverVersion } : {}),
              ...(outcome.serverData !== undefined ? { conflictServerData: outcome.serverData } : {}),
            });
          } else {
            summary.retried += 1;
            await storage.put({
              ...inFlight,
              status: "pending",
              attemptCount: nextAttempt,
              inFlightSinceMs: null,
              baseVersion: resolution.nextBaseVersion ?? inFlight.baseVersion,
              payload: resolution.mergedPayload ?? inFlight.payload,
              nextRetryAtMs: computeBackoffNextRetryMs(nextAttempt, doneMs, options?.retry),
              lastError: resolution.reason,
              lastHttpStatus: outcome.httpStatus ?? 409,
              ...(outcome.serverVersion !== undefined ? { serverVersion: outcome.serverVersion } : {}),
            });
          }
          continue;
        }

        summary.conflicts += 1;
        await storage.put({
          ...inFlight,
          status: "conflict",
          attemptCount: inFlight.attemptCount + 1,
          inFlightSinceMs: null,
          lastError: outcome.error,
          lastHttpStatus: outcome.httpStatus ?? 409,
          ...(outcome.serverVersion !== undefined ? { serverVersion: outcome.serverVersion } : {}),
          ...(outcome.serverData !== undefined ? { conflictServerData: outcome.serverData } : {}),
        });
        continue;
      }

      // Transient retry path
      const attemptCount = inFlight.attemptCount + 1;
      const exhausted = attemptCount >= inFlight.maxAttempts;
      if (exhausted) {
        summary.deadLettered += 1;
      } else {
        summary.retried += 1;
      }

      await storage.put({
        ...inFlight,
        status: exhausted ? "dead_letter" : "pending",
        attemptCount,
        inFlightSinceMs: null,
        nextRetryAtMs: exhausted
          ? inFlight.nextRetryAtMs
          : computeBackoffNextRetryMs(attemptCount, doneMs, {
              ...options?.retry,
              retryAfterMs: outcome.retryAfterMs,
            }),
        lastError: outcome.error,
        lastHttpStatus: outcome.httpStatus ?? null,
      });
    }

    summary.durationMs = Math.max(0, now() - startedMs);
    await emit(cleanTenant);
    return summary;
  }

  function flush(
    tenantId: string,
    transport: SyncPushTransport<TPayload>,
    flushOpts?: FlushOptions,
  ): Promise<FlushSummary> {
    const next = flushChain.then(
      () => runFlush(tenantId, transport, flushOpts),
      () => runFlush(tenantId, transport, flushOpts),
    );
    flushChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  return {
    enqueue,
    list: listForTenant,
    async snapshot(tenantId) {
      return computeSnapshot(await listForTenant(tenantId));
    },
    flush,
    async retryDeadLetter(tenantId, idempotencyKey) {
      const cleanTenant = assertNonEmpty(tenantId, "tenantId");
      const nowMs = now();
      const rows = await listForTenant(cleanTenant);
      let count = 0;
      for (const row of rows) {
        if (row.status !== "dead_letter") continue;
        if (idempotencyKey && row.idempotencyKey !== idempotencyKey) continue;
        await storage.put({
          ...row,
          status: "pending",
          attemptCount: 0,
          inFlightSinceMs: null,
          nextRetryAtMs: nowMs,
          lastError: null,
        });
        count += 1;
      }
      if (count > 0) await emit(cleanTenant);
      return count;
    },
    async resolveManualConflict(tenantId, idempotencyKey, choice) {
      const cleanTenant = assertNonEmpty(tenantId, "tenantId");
      const existing = await storage.get(idempotencyKey);
      if (!existing || existing.tenantId !== cleanTenant || existing.status !== "conflict") {
        return undefined;
      }
      const nowMs = now();
      if (choice.action === "keep_server") {
        if (removeOnSynced) {
          await storage.delete(idempotencyKey);
          await emit(cleanTenant);
          return undefined;
        }
        const resolved: QueuedMutation<TPayload> = {
          ...existing,
          status: "synced",
          inFlightSinceMs: null,
          lastError: "Accepted server state.",
          syncedAt: new Date(nowMs).toISOString(),
        };
        await storage.put(resolved);
        await emit(cleanTenant);
        return resolved;
      }

      const { conflictServerData: _dropped, ...base } = existing;
      const retried: QueuedMutation<TPayload> = {
        ...base,
        status: "pending",
        attemptCount: 0,
        inFlightSinceMs: null,
        nextRetryAtMs: nowMs,
        lastError: null,
        ...(choice.nextBaseVersion !== undefined || existing.serverVersion !== undefined || existing.baseVersion !== undefined
          ? { baseVersion: choice.nextBaseVersion ?? existing.serverVersion ?? existing.baseVersion }
          : {}),
        payload: choice.mergedPayload ?? existing.payload,
      };
      await storage.put(retried);
      await emit(cleanTenant);
      return retried;
    },
    async remove(tenantId, idempotencyKey) {
      const cleanTenant = assertNonEmpty(tenantId, "tenantId");
      const existing = await storage.get(idempotencyKey);
      if (!existing || existing.tenantId !== cleanTenant) return false;
      await storage.delete(idempotencyKey);
      await emit(cleanTenant);
      return true;
    },
    async purgeSynced(tenantId, olderThanMs) {
      const cleanTenant = assertNonEmpty(tenantId, "tenantId");
      const rows = await listForTenant(cleanTenant);
      let count = 0;
      for (const row of rows) {
        if (row.status !== "synced") continue;
        if (olderThanMs !== undefined) {
          const syncedMs = row.syncedAt ? Date.parse(row.syncedAt) : row.queuedAtMs;
          if (syncedMs > olderThanMs) continue;
        }
        await storage.delete(row.idempotencyKey);
        count += 1;
      }
      if (count > 0) await emit(cleanTenant);
      return count;
    },
    async clear(tenantId) {
      const cleanTenant = assertNonEmpty(tenantId, "tenantId");
      const rows = await listForTenant(cleanTenant);
      for (const row of rows) {
        await storage.delete(row.idempotencyKey);
      }
      if (rows.length > 0) await emit(cleanTenant);
      return rows.length;
    },
    subscribe(tenantId, listener) {
      const cleanTenant = assertNonEmpty(tenantId, "tenantId");
      let subs = listenersByTenant.get(cleanTenant);
      if (!subs) {
        subs = new Set();
        listenersByTenant.set(cleanTenant, subs);
      }
      subs.add(listener);
      return () => {
        subs.delete(listener);
        if (subs.size === 0) {
          listenersByTenant.delete(cleanTenant);
        }
      };
    },
  };
}
