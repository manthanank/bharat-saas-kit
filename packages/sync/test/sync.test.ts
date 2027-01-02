import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canonicalizeJson,
  checkOptimisticVersion,
  computeRetryDelayMs,
  createIdempotencyLedger,
  createIndexedDbSyncStorage,
  createMemorySyncStorage,
  createSyncQueue,
  isIndexedDbAvailable,
  isValidIdempotencyKey,
  makeIdempotencyKey,
  resolveConflict,
  type MinimalIdbDatabase,
  type MinimalIdbFactory,
  type MinimalIdbObjectStore,
  type MinimalIdbOpenRequest,
  type MinimalIdbRequest,
  type MinimalIdbTransaction,
  type QueuedMutation,
  type SyncStatusSnapshot,
} from "@bharat-saas-kit/sync";

function createFakeIndexedDb(): { factory: MinimalIdbFactory; createdIndexes: string[] } {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();
  const createdIndexes: string[] = [];

  function makeReq<T>(executor: () => T): { req: MinimalIdbRequest<T>; done: Promise<void> } {
    const req: MinimalIdbRequest<T> = {
      result: undefined as T,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    const done = new Promise<void>((resolve, reject) => {
      queueMicrotask(() => {
        try {
          req.result = executor();
          req.onsuccess?.({});
          resolve();
        } catch (err) {
          req.error = err instanceof Error ? err : new Error(String(err));
          req.onerror?.({});
          reject(req.error);
        }
      });
    });
    return { req, done };
  }

  const factory: MinimalIdbFactory = {
    open(name: string): MinimalIdbOpenRequest {
      let tables = databases.get(name);
      const needsUpgrade = !tables;
      if (!tables) {
        tables = new Map();
        databases.set(name, tables);
      }

      const db: MinimalIdbDatabase = {
        objectStoreNames: {
          contains: (storeName) => tables.has(storeName),
        },
        createObjectStore(storeName) {
          const map = new Map<string, unknown>();
          tables.set(storeName, map);
          return makeStore(map);
        },
        transaction(storeName) {
          const map = tables.get(storeName);
          if (!map) {
            throw new Error(`Missing object store: ${storeName}`);
          }
          const pendingOps: Promise<void>[] = [];
          const tx: MinimalIdbTransaction = {
            error: null,
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore() {
              return makeStore(map, pendingOps);
            },
          };
          queueMicrotask(async () => {
            try {
              await Promise.all(pendingOps);
              tx.oncomplete?.({});
            } catch (err) {
              tx.error = err instanceof Error ? err : new Error(String(err));
              tx.onerror?.({});
            }
          });
          return tx;
        },
        close() {
          // no-op for fake DB
        },
      };

      function makeStore(map: Map<string, unknown>, pendingOps?: Promise<void>[]): MinimalIdbObjectStore {
        const track = <T>(exec: () => T): MinimalIdbRequest<T> => {
          const { req, done } = makeReq(exec);
          if (pendingOps) {
            pendingOps.push(done);
          }
          return req;
        };

        return {
          get: (key) => track(() => map.get(key)),
          getAll: () => track(() => Array.from(map.values())),
          put: (value) =>
            track(() => {
              const key = (value as { idempotencyKey: string }).idempotencyKey;
              map.set(key, structuredClone(value));
              return key;
            }),
          delete: (key) =>
            track(() => {
              map.delete(key);
              return undefined;
            }),
          clear: () =>
            track(() => {
              map.clear();
              return undefined;
            }),
          createIndex: (idxName) => {
            createdIndexes.push(idxName);
          },
        };
      }

      const openReq: MinimalIdbOpenRequest = {
        result: db,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
      };
      queueMicrotask(() => {
        if (needsUpgrade) {
          openReq.onupgradeneeded?.({});
        }
        openReq.onsuccess?.({});
      });
      return openReq;
    },
  };

  return { factory, createdIndexes };
}

describe("@bharat-saas-kit/sync", () => {
  it("generates and validates safe idempotency keys", () => {
    const key = makeIdempotencyKey("delivery / extra!");
    assert.ok(isValidIdempotencyKey(key));
    assert.match(key, /^delivery-extra:/);
    assert.equal(isValidIdempotencyKey("bad key!"), false);
    assert.equal(isValidIdempotencyKey("ab"), false);
    assert.throws(() => makeIdempotencyKey("!!!"));
  });

  it("enqueues with IST metadata, isolates tenants, and rejects cross-tenant key reuse", async () => {
    let clock = Date.parse("2026-12-30T18:45:00Z"); // 2026-12-31 00:15:00 IST
    const queue = createSyncQueue<{ qty: number }>({
      now: () => clock,
    });

    const m1 = await queue.enqueue({
      tenantId: "t_alpha",
      entityType: "delivery",
      entityId: "c1",
      op: "EXTRA",
      idempotencyKey: "delivery:shared-key-001",
      payload: { qty: 2 },
    });
    assert.equal(m1.businessDateIst, "2026-12-31");
    assert.equal(m1.queuedAtIst, "2026-12-31T00:15:00+05:30");

    // Same tenant + same key returns existing record idempotently.
    const dup = await queue.enqueue({
      tenantId: "t_alpha",
      entityType: "delivery",
      entityId: "c1",
      op: "EXTRA",
      idempotencyKey: "delivery:shared-key-001",
      payload: { qty: 99 },
    });
    assert.equal(dup.payload.qty, 2);

    // Different tenant cannot hijack an existing key.
    await assert.rejects(
      () =>
        queue.enqueue({
          tenantId: "t_beta",
          entityType: "delivery",
          entityId: "c1",
          op: "EXTRA",
          idempotencyKey: "delivery:shared-key-001",
          payload: { qty: 1 },
        }),
      /another tenant/,
    );

    clock += 1_000;
    await queue.enqueue({
      tenantId: "t_beta",
      entityType: "delivery",
      entityId: "c2",
      op: "DELIVERED",
      payload: { qty: 1 },
    });

    assert.equal((await queue.list("t_alpha")).length, 1);
    assert.equal((await queue.list("t_beta")).length, 1);
    assert.equal(await queue.clear("t_alpha"), 1);
    assert.equal((await queue.list("t_alpha")).length, 0);
    assert.equal((await queue.list("t_beta")).length, 1);
  });

  it("coalesces repeated pending mutations without touching in_flight entries", async () => {
    let clock = Date.parse("2026-12-31T01:00:00Z");
    const queue = createSyncQueue<{ qty: number }>({ now: () => clock });

    const first = await queue.enqueue({
      tenantId: "t1",
      entityType: "delivery",
      entityId: "flat_101",
      op: "EXTRA",
      payload: { qty: 1 },
      coalesce: "replace-pending",
    });

    clock += 5_000;
    const second = await queue.enqueue({
      tenantId: "t1",
      entityType: "delivery",
      entityId: "flat_101",
      op: "EXTRA",
      payload: { qty: 3 },
      coalesce: "replace-pending",
    });

    assert.equal(second.idempotencyKey, first.idempotencyKey);
    assert.equal(second.payload.qty, 3);
    assert.equal((await queue.list("t1")).length, 1);
  });

  it("flushes FIFO, respects offline abort, backoff, dead-letter, and retryDeadLetter", async () => {
    let clock = Date.parse("2026-12-31T02:00:00Z");
    let online = false;
    const snapshots: SyncStatusSnapshot[] = [];
    const pushed: string[] = [];

    const queue = createSyncQueue<{ label: string }>({
      now: () => clock,
      isOnline: () => online,
      defaultMaxAttempts: 2,
      retry: { backoffScheduleMs: [5_000, 15_000] },
    });

    const unsub = queue.subscribe("t1", (s) => snapshots.push(s));

    const a = await queue.enqueue({ tenantId: "t1", entityType: "drop", entityId: "1", op: "OK", payload: { label: "A" } });
    clock += 100;
    const b = await queue.enqueue({ tenantId: "t1", entityType: "drop", entityId: "2", op: "FLAKY", payload: { label: "B" } });
    clock += 100;
    const c = await queue.enqueue({ tenantId: "t1", entityType: "drop", entityId: "3", op: "BAD", payload: { label: "C" } });

    // Offline flush aborts cleanly with zero attempts.
    const offlineSummary = await queue.flush("t1", async () => ({ kind: "synced" }));
    assert.equal(offlineSummary.abortedOffline, true);
    assert.equal(offlineSummary.attempted, 0);

    online = true;
    const firstPass = await queue.flush("t1", async (m) => {
      pushed.push(m.payload.label);
      if (m.idempotencyKey === a.idempotencyKey) return { kind: "synced", duplicate: true, httpStatus: 200 };
      if (m.idempotencyKey === b.idempotencyKey) return { kind: "retry", error: "503 gateway", httpStatus: 503 };
      return { kind: "fatal", error: "422 invalid flat", httpStatus: 422 };
    });

    assert.deepEqual(pushed, ["A", "B", "C"]);
    assert.equal(firstPass.synced, 1);
    assert.equal(firstPass.duplicates, 1);
    assert.equal(firstPass.retried, 1);
    assert.equal(firstPass.deadLettered, 1);

    // Immediate retry skips B because backoff has not elapsed.
    const skipped = await queue.flush("t1", async () => ({ kind: "synced" }));
    assert.equal(skipped.attempted, 0);
    assert.equal(skipped.skippedNotDue, 1);

    // Advance clock past 5s backoff -> B fails attempt 2 and dead-letters.
    clock += 5_001;
    const secondPass = await queue.flush("t1", async () => ({ kind: "retry", error: "timeout" }));
    assert.equal(secondPass.deadLettered, 1);

    // Retry only C -> succeeds.
    assert.equal(await queue.retryDeadLetter("t1", c.idempotencyKey), 1);
    const thirdPass = await queue.flush("t1", async (m) => {
      assert.equal(m.idempotencyKey, c.idempotencyKey);
      return { kind: "synced" };
    });
    assert.equal(thirdPass.synced, 1);

    const finalSnap = await queue.snapshot("t1");
    assert.equal(finalSnap.synced, 2);
    assert.equal(finalSnap.deadLetter, 1);
    assert.equal(finalSnap.totalActive, 1);
    assert.ok(snapshots.length >= 5);
    assert.equal(await queue.purgeSynced("t1"), 2);
    assert.equal((await queue.list("t1")).map((r) => r.idempotencyKey).join(","), b.idempotencyKey);
    unsub();
  });

  it("serializes concurrent flush calls and recovers stale in_flight locks", async () => {
    let clock = Date.parse("2026-12-31T03:00:00Z");
    const storage = createMemorySyncStorage<{ n: number }>();
    const queue = createSyncQueue<{ n: number }>({
      storage,
      now: () => clock,
      staleInFlightMs: 30_000,
      removeOnSynced: true,
    });

    const stale: QueuedMutation<{ n: number }> = {
      idempotencyKey: "drop:stale-entry-001",
      tenantId: "t1",
      entityType: "drop",
      entityId: "s1",
      op: "DONE",
      payload: { n: 1 },
      status: "in_flight",
      attemptCount: 0,
      maxAttempts: 3,
      queuedAtMs: clock - 40_000,
      queuedAt: new Date(clock - 40_000).toISOString(),
      queuedAtIst: "2026-12-31T08:29:20+05:30",
      businessDateIst: "2026-12-31",
      nextRetryAtMs: clock - 40_000,
      inFlightSinceMs: clock - 35_000,
      lastError: null,
      lastHttpStatus: null,
      syncedAt: null,
    };
    await storage.put(stale);

    let callCount = 0;
    const [r1, r2] = await Promise.all([
      queue.flush("t1", async () => {
        callCount += 1;
        await new Promise((res) => setTimeout(res, 15));
        return { kind: "synced" };
      }),
      queue.flush("t1", async () => {
        callCount += 1;
        return { kind: "synced" };
      }),
    ]);

    assert.equal(callCount, 1);
    assert.equal(r1.recoveredStale + r2.recoveredStale, 1);
    assert.equal(r1.synced + r2.synced, 1);
    assert.equal((await queue.list("t1")).length, 0); // removeOnSynced
  });

  it("handles manual, server-wins, client-wins, and last-write-wins conflicts", async () => {
    let clock = Date.parse("2026-12-31T04:00:00Z");

    // Manual conflict flow
    const manualQueue = createSyncQueue<{ qty: number }>({
      now: () => clock,
      conflictStrategy: "manual",
    });
    const m = await manualQueue.enqueue({
      tenantId: "t1",
      entityType: "job",
      entityId: "j1",
      op: "UPDATE",
      baseVersion: 1,
      payload: { qty: 2 },
    });
    const cSum = await manualQueue.flush("t1", async () => ({
      kind: "conflict",
      error: "version mismatch",
      serverVersion: 3,
      serverData: { qty: 4 },
    }));
    assert.equal(cSum.conflicts, 1);
    const resolved = await manualQueue.resolveManualConflict("t1", m.idempotencyKey, {
      action: "retry_client",
      mergedPayload: { qty: 5 },
    });
    assert.equal(resolved?.status, "pending");
    assert.equal(resolved?.baseVersion, 3);
    assert.equal(resolved?.payload.qty, 5);
    assert.equal(Object.hasOwn(resolved ?? {}, "conflictServerData"), false);

    // Pure conflict strategy checks
    const clientWins = resolveConflict(
      { mutation: m, error: "409", serverVersion: 7 },
      "client-wins",
    );
    assert.equal(clientWins.action, "retry_client");
    if (clientWins.action === "retry_client") assert.equal(clientWins.nextBaseVersion, 7);

    const serverWins = resolveConflict(
      { mutation: m, error: "409", serverVersion: 7 },
      "server-wins",
    );
    assert.equal(serverWins.action, "keep_server");

    const lwwNewerClient = resolveConflict(
      { mutation: m, error: "409", serverVersion: 7, serverUpdatedAtMs: clock - 1_000 },
      "last-write-wins",
    );
    assert.equal(lwwNewerClient.action, "retry_client");

    const lwwNewerServer = resolveConflict(
      { mutation: m, error: "409", serverVersion: 7, serverUpdatedAtMs: clock + 1_000 },
      "last-write-wins",
    );
    assert.equal(lwwNewerServer.action, "keep_server");

    const lwwMissingTs = resolveConflict(
      { mutation: m, error: "409", serverVersion: 7 },
      "last-write-wins",
    );
    assert.equal(lwwMissingTs.action, "needs_manual");
  });

  it("computes retry delays with Retry-After cap and deterministic jitter", () => {
    assert.equal(computeRetryDelayMs(1, { backoffScheduleMs: [2_000, 8_000] }), 2_000);
    assert.equal(computeRetryDelayMs(5, { backoffScheduleMs: [2_000, 8_000] }), 8_000);
    assert.equal(computeRetryDelayMs(1, { retryAfterMs: 999_999_999, maxDelayMs: 60_000 }), 60_000);
    assert.equal(
      computeRetryDelayMs(1, {
        backoffScheduleMs: [10_000],
        jitterRatio: 0.2,
        random: () => 1,
      }),
      12_000,
    );
  });

  it("persists through IndexedDB adapter using structural minimal interface", async () => {
    assert.equal(isIndexedDbAvailable(), false);
    const { factory, createdIndexes } = createFakeIndexedDb();
    assert.equal(isIndexedDbAvailable(factory), true);

    const storage = createIndexedDbSyncStorage<{ note: string }>({
      dbName: "dairygrid-test",
      indexedDB: factory,
    });
    const queue = createSyncQueue<{ note: string }>({
      storage,
      now: () => Date.parse("2026-12-31T05:00:00Z"),
    });

    const item = await queue.enqueue({
      tenantId: "t_idb",
      entityType: "delivery",
      entityId: "flat_202",
      op: "DOOR_LOCKED",
      payload: { note: "Gate closed" },
    });

    assert.deepEqual(createdIndexes.sort(), ["by_queued_at", "by_status", "by_tenant_id"]);
    const loaded = await storage.get(item.idempotencyKey);
    assert.equal(loaded?.payload.note, "Gate closed");

    const sum = await queue.flush("t_idb", async () => ({ kind: "synced" }));
    assert.equal(sum.synced, 1);
    assert.equal((await queue.snapshot("t_idb")).synced, 1);
  });

  it("guards server replay with tenant isolation, canonical payloads, concurrency, and optimistic versioning", async () => {
    assert.equal(canonicalizeJson({ b: 2, a: { d: 4, c: 3 } }), canonicalizeJson({ a: { c: 3, d: 4 }, b: 2 }));
    assert.equal(checkOptimisticVersion(undefined, 9).ok, true);
    assert.equal(checkOptimisticVersion(3, 3).ok, true);
    const conflict = checkOptimisticVersion(2, 5);
    assert.equal(conflict.ok, false);
    if (!conflict.ok) {
      assert.equal(conflict.code, "VERSION_CONFLICT");
      assert.equal(conflict.actual, 5);
    }

    const ledger = createIdempotencyLedger({ ttlMs: 10_000 });
    let runs = 0;
    const baseMs = 1_000_000;

    // Concurrent calls share one execution
    const [r1, r2] = await Promise.all([
      ledger.execute({
        tenantId: "t1",
        idempotencyKey: "req:order-001",
        payload: { b: 2, a: 1 },
        nowMs: baseMs,
        run: async () => {
          runs += 1;
          await new Promise((res) => setTimeout(res, 10));
          return { invoiceId: "INV-1" };
        },
      }),
      ledger.execute({
        tenantId: "t1",
        idempotencyKey: "req:order-001",
        payload: { a: 1, b: 2 },
        nowMs: baseMs,
        run: async () => {
          runs += 1;
          return { invoiceId: "INV-2" };
        },
      }),
    ]);

    assert.equal(runs, 1);
    assert.equal(r1.ok && r2.ok, true);
    if (r1.ok && r2.ok) {
      assert.equal(r1.value.invoiceId, "INV-1");
      assert.equal(r2.value.invoiceId, "INV-1");
      assert.equal(Number(r1.duplicate) + Number(r2.duplicate), 1);
    }

    const tenantMismatch = await ledger.execute({
      tenantId: "t2",
      idempotencyKey: "req:order-001",
      payload: { a: 1, b: 2 },
      nowMs: baseMs,
      run: () => ({ invoiceId: "INV-X" }),
    });
    assert.equal(tenantMismatch.ok, false);
    if (!tenantMismatch.ok) assert.equal(tenantMismatch.code, "KEY_TENANT_MISMATCH");

    const payloadMismatch = await ledger.execute({
      tenantId: "t1",
      idempotencyKey: "req:order-001",
      payload: { a: 1, b: 999 },
      nowMs: baseMs,
      run: () => ({ invoiceId: "INV-Y" }),
    });
    assert.equal(payloadMismatch.ok, false);
    if (!payloadMismatch.ok) assert.equal(payloadMismatch.code, "PAYLOAD_MISMATCH");

    assert.equal(ledger.pruneExpired(baseMs + 20_000), 1);
    assert.equal(ledger.size(), 0);
  });
});
