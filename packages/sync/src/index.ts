export type {
  ConflictContext,
  ConflictResolution,
  ConflictResolver,
  ConflictStrategy,
  EnqueueMutationInput,
  FlushOptions,
  FlushSummary,
  QueuedMutation,
  SyncActionStatus,
  SyncPushOutcome,
  SyncPushTransport,
  SyncStatusSnapshot,
  SyncStorageAdapter,
} from "./types.js";

export {
  isValidIdempotencyKey,
  makeCoalesceKey,
  makeIdempotencyKey,
} from "./idempotency.js";

export {
  DEFAULT_MAX_RETRY_DELAY_MS,
  DEFAULT_SYNC_BACKOFF_MS,
  computeBackoffNextRetryMs,
  computeRetryDelayMs,
  resolveConflict,
  type RetryDelayOptions,
} from "./conflict.js";

export {
  createIndexedDbSyncStorage,
  createMemorySyncStorage,
  isIndexedDbAvailable,
  type IndexedDbSyncStorageOptions,
  type MinimalIdbDatabase,
  type MinimalIdbFactory,
  type MinimalIdbObjectStore,
  type MinimalIdbOpenRequest,
  type MinimalIdbRequest,
  type MinimalIdbTransaction,
} from "./storage.js";

export {
  createSyncQueue,
  type ManualConflictChoice,
  type SyncQueue,
  type SyncQueueOptions,
} from "./queue.js";

export {
  canonicalizeJson,
  checkOptimisticVersion,
  createIdempotencyLedger,
  type IdempotencyLedger,
  type IdempotencyLedgerOptions,
  type IdempotencyLedgerOutcome,
  type VersionCheckResult,
} from "./server.js";
