# @bharat-saas-kit/sync

Zero-dependency, browser- and Node-safe offline mutation outbox, IndexedDB/memory storage adapters, tenant-scoped idempotent sync queue, exponential backoff, conflict resolution, and server replay ledger.

Extracted from offline-first Indian field PWAs (e.g., morning dairy routes, workshop basements, highway restaurants) where 4G drops mid-shift and duplicate mutations must never double-bill.

## Install

```bash
npm install @bharat-saas-kit/sync
```

## Highlights

- **Zero `node:*` imports** — runs identically in browsers, Service Workers, Next.js client components, and Node.js 20+.
- **Strict multi-tenant isolation** — every mutation requires `tenantId`; cross-tenant `idempotencyKey` reuse throws on client and returns `KEY_TENANT_MISMATCH` on the server ledger; `flush`, `clear`, `list`, and `subscribe` are scoped strictly by `tenantId`.
- **Serialized FIFO flush + stale-lock recovery** — concurrent `flush()` calls queue behind a mutex promise so rapid reconnect events never double-send, and crashed `in_flight` locks are reclaimed automatically after `staleInFlightMs`.
- **IST-aware timestamps** — stamps `queuedAtIst` (`+05:30`) and `businessDateIst` (`YYYY-MM-DD`) via `@bharat-saas-kit/ist`.
- **Pluggable storage** — ships `createMemorySyncStorage()` (deep-cloning) and `createIndexedDbSyncStorage()` (typed structurally without requiring the global `DOM` lib).
- **Conflict resolution + server replay guard** — supports `manual`, `server-wins`, `client-wins`, `last-write-wins`, and custom resolvers, paired with `createIdempotencyLedger()` and `checkOptimisticVersion()`.

## Usage

```ts
import {
  createIdempotencyLedger,
  createIndexedDbSyncStorage,
  createSyncQueue,
  isIndexedDbAvailable,
  checkOptimisticVersion,
} from "@bharat-saas-kit/sync";

const queue = createSyncQueue<{ customerId: string; status: "DELIVERED" | "DOOR_LOCKED" }>({
  storage: isIndexedDbAvailable()
    ? createIndexedDbSyncStorage({ dbName: "dairygrid-offline-db" })
    : undefined, // falls back to in-memory storage in SSR/tests
  conflictStrategy: "manual",
  removeOnSynced: false,
});

// Enqueue offline (coalesce repeated taps on the same customer/op while pending)
await queue.enqueue({
  tenantId: "tenant_dairy_01",
  entityType: "delivery",
  entityId: "cust_42",
  op: "DELIVERED",
  payload: { customerId: "cust_42", status: "DELIVERED" },
  baseVersion: 1,
  coalesce: "replace-pending",
});

// Flush on reconnect
const summary = await queue.flush("tenant_dairy_01", async (mutation) => {
  const res = await fetch("/api/rider/deliveries", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": mutation.idempotencyKey,
    },
    body: JSON.stringify(mutation.payload),
  });
  if (res.ok) return { kind: "synced", httpStatus: res.status };
  if (res.status === 409) {
    const body = await res.json();
    return { kind: "conflict", httpStatus: 409, error: body.error, serverVersion: body.version, serverData: body.data };
  }
  if (res.status >= 500 || res.status === 429) {
    return { kind: "retry", httpStatus: res.status, error: `HTTP ${res.status}` };
  }
  return { kind: "fatal", httpStatus: res.status, error: `HTTP ${res.status}` };
});

// Server/demo-mode idempotency guard
const ledger = createIdempotencyLedger({ ttlMs: 24 * 60 * 60 * 1000 });
const v = checkOptimisticVersion(1, 1);
if (v.ok) {
  await ledger.execute({
    tenantId: "tenant_dairy_01",
    idempotencyKey: "delivery-DELIVERED:example-key",
    payload: { customerId: "cust_42", status: "DELIVERED" },
    run: async () => ({ saved: true }),
  });
}
```

## Security & Privacy Guidance

- Avoid placing raw phone numbers, KYC documents, auth tokens, or payment secrets inside `payload` or `meta` when persisting to browser IndexedDB on shared field devices.
- Call `queue.clear(tenantId)` on logout so another operator using the same device cannot inspect or flush prior records.

## License

MIT
