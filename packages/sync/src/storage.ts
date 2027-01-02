import type { QueuedMutation, SyncStorageAdapter } from "./types.js";

function cloneMutation<TPayload>(mutation: QueuedMutation<TPayload>): QueuedMutation<TPayload> {
  return structuredClone(mutation);
}

/**
 * Deep-cloning in-memory storage adapter for Node tests, SSR fallbacks, and local demos.
 */
export function createMemorySyncStorage<TPayload = unknown>(): SyncStorageAdapter<TPayload> {
  const store = new Map<string, QueuedMutation<TPayload>>();

  return {
    get(idempotencyKey) {
      const existing = store.get(idempotencyKey);
      return existing ? cloneMutation(existing) : undefined;
    },
    put(mutation) {
      store.set(mutation.idempotencyKey, cloneMutation(mutation));
    },
    delete(idempotencyKey) {
      store.delete(idempotencyKey);
    },
    list() {
      return Array.from(store.values(), (m) => cloneMutation(m)).sort((a, b) =>
        a.queuedAtMs === b.queuedAtMs
          ? a.idempotencyKey.localeCompare(b.idempotencyKey)
          : a.queuedAtMs - b.queuedAtMs,
      );
    },
    clear() {
      store.clear();
    },
  };
}

// -----------------------------------------------------------------------------
// Minimal structural IndexedDB interfaces so compilation works without `DOM` lib
// -----------------------------------------------------------------------------

export interface MinimalIdbRequest<T = unknown> {
  result: T;
  error: Error | null;
  onsuccess: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface MinimalIdbOpenRequest extends MinimalIdbRequest<MinimalIdbDatabase> {
  onupgradeneeded: ((ev: unknown) => void) | null;
}

export interface MinimalIdbObjectStore {
  get(key: string): MinimalIdbRequest<unknown>;
  getAll(): MinimalIdbRequest<unknown[]>;
  put(value: unknown): MinimalIdbRequest<unknown>;
  delete(key: string): MinimalIdbRequest<unknown>;
  clear(): MinimalIdbRequest<unknown>;
  createIndex(name: string, keyPath: string, options?: { unique?: boolean }): unknown;
}

export interface MinimalIdbTransaction {
  objectStore(name: string): MinimalIdbObjectStore;
  error: Error | null;
  oncomplete: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onabort: ((ev: unknown) => void) | null;
}

export interface MinimalIdbDatabase {
  objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string, options?: { keyPath?: string }): MinimalIdbObjectStore;
  transaction(storeName: string, mode: "readonly" | "readwrite"): MinimalIdbTransaction;
  close(): void;
}

export interface MinimalIdbFactory {
  open(name: string, version?: number): MinimalIdbOpenRequest;
}

function resolveGlobalIndexedDb(): MinimalIdbFactory | undefined {
  const candidate = (globalThis as { indexedDB?: unknown }).indexedDB;
  if (candidate && typeof candidate === "object" && typeof (candidate as MinimalIdbFactory).open === "function") {
    return candidate as MinimalIdbFactory;
  }
  return undefined;
}

/** Returns true when IndexedDB is present in the current runtime (or supplied factory). */
export function isIndexedDbAvailable(factory?: MinimalIdbFactory): boolean {
  return Boolean(factory ?? resolveGlobalIndexedDb());
}

export interface IndexedDbSyncStorageOptions {
  dbName: string;
  storeName?: string;
  version?: number;
  /** Optional injected IndexedDB factory (useful for Node unit tests or custom wrappers). */
  indexedDB?: MinimalIdbFactory;
}

/**
 * Browser & Service Worker IndexedDB storage adapter keyed by `idempotencyKey`.
 * Creates secondary indexes for `tenantId`, `queuedAtMs`, and `status`.
 */
export function createIndexedDbSyncStorage<TPayload = unknown>(
  options: IndexedDbSyncStorageOptions,
): SyncStorageAdapter<TPayload> {
  const storeName = options.storeName ?? "bsk_sync_queue";
  const version = options.version ?? 1;

  function getFactory(): MinimalIdbFactory {
    const factory = options.indexedDB ?? resolveGlobalIndexedDb();
    if (!factory) {
      throw new Error("IndexedDB is not available in this runtime environment.");
    }
    return factory;
  }

  function openDb(): Promise<MinimalIdbDatabase> {
    const factory = getFactory();
    return new Promise((resolve, reject) => {
      const req = factory.open(options.dbName, version);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(storeName)) {
          const store = db.createObjectStore(storeName, { keyPath: "idempotencyKey" });
          store.createIndex("by_tenant_id", "tenantId", { unique: false });
          store.createIndex("by_queued_at", "queuedAtMs", { unique: false });
          store.createIndex("by_status", "status", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error(`Failed to open IndexedDB '${options.dbName}'`));
    });
  }

  async function withRead<T>(fn: (store: MinimalIdbObjectStore) => MinimalIdbRequest<T>): Promise<T> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      let settled = false;
      let result!: T;
      let hasResult = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        db.close();
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      const req = fn(tx.objectStore(storeName));
      req.onsuccess = () => {
        result = req.result;
        hasResult = true;
      };
      req.onerror = () => fail(req.error ?? new Error("IndexedDB read failed"));
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        db.close();
        if (hasResult) {
          resolve(result);
        } else {
          reject(new Error("IndexedDB read transaction completed without a result."));
        }
      };
      tx.onerror = () => fail(tx.error ?? new Error("IndexedDB transaction failed"));
      tx.onabort = () => fail(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
  }

  async function withWrite(fn: (store: MinimalIdbObjectStore) => void): Promise<void> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        db.close();
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      fn(tx.objectStore(storeName));
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        db.close();
        resolve();
      };
      tx.onerror = () => fail(tx.error ?? new Error("IndexedDB write failed"));
      tx.onabort = () => fail(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
  }

  return {
    async get(idempotencyKey) {
      const row = await withRead((store) => store.get(idempotencyKey));
      return row ? cloneMutation(row as QueuedMutation<TPayload>) : undefined;
    },
    put(mutation) {
      return withWrite((store) => {
        store.put(cloneMutation(mutation));
      });
    },
    delete(idempotencyKey) {
      return withWrite((store) => {
        store.delete(idempotencyKey);
      });
    },
    async list() {
      const rows = (await withRead((store) => store.getAll())) as QueuedMutation<TPayload>[];
      return rows
        .map((r) => cloneMutation(r))
        .sort((a, b) =>
          a.queuedAtMs === b.queuedAtMs
            ? a.idempotencyKey.localeCompare(b.idempotencyKey)
            : a.queuedAtMs - b.queuedAtMs,
        );
    },
    clear() {
      return withWrite((store) => {
        store.clear();
      });
    },
  };
}
