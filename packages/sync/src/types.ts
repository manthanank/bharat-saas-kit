export type SyncActionStatus =
  | "pending"
  | "in_flight"
  | "synced"
  | "conflict"
  | "dead_letter";

export interface QueuedMutation<TPayload = unknown> {
  idempotencyKey: string;
  tenantId: string;
  entityType: string;
  entityId: string;
  op: string;
  payload: TPayload;
  baseVersion?: number;
  status: SyncActionStatus;
  attemptCount: number;
  maxAttempts: number;
  queuedAtMs: number;
  queuedAt: string;
  queuedAtIst: string;
  businessDateIst: string;
  nextRetryAtMs: number;
  inFlightSinceMs: number | null;
  lastError: string | null;
  lastHttpStatus: number | null;
  syncedAt: string | null;
  serverVersion?: number;
  conflictServerData?: unknown;
  /** Optional non-PII UI metadata (e.g. routeId, display badge). */
  meta?: Record<string, unknown>;
}

export interface EnqueueMutationInput<TPayload = unknown> {
  tenantId: string;
  entityType: string;
  entityId: string;
  op: string;
  payload: TPayload;
  /** Optional caller-supplied key; auto-generated via `makeIdempotencyKey` if omitted. */
  idempotencyKey?: string;
  /** Optional optimistic concurrency base version expected on the server. */
  baseVersion?: number;
  maxAttempts?: number;
  /** Optional non-PII UI metadata (avoid storing phone numbers, KYC, or raw secrets). */
  meta?: Record<string, unknown>;
  /**
   * When `"replace-pending"`, updates an existing pending (not in-flight) mutation
   * with the same `(tenantId, entityType, entityId, op)` instead of appending a second entry.
   */
  coalesce?: "none" | "replace-pending";
}

export type SyncPushOutcome =
  | {
      kind: "synced";
      duplicate?: boolean;
      serverVersion?: number;
      serverData?: unknown;
      httpStatus?: number;
    }
  | {
      kind: "retry";
      error: string;
      httpStatus?: number;
      retryAfterMs?: number;
    }
  | {
      kind: "conflict";
      error: string;
      serverVersion?: number;
      serverData?: unknown;
      httpStatus?: number;
    }
  | {
      kind: "fatal";
      error: string;
      httpStatus?: number;
    };

export type SyncPushTransport<TPayload = unknown> = (
  mutation: QueuedMutation<TPayload>,
) => Promise<SyncPushOutcome>;

export type ConflictStrategy = "manual" | "server-wins" | "client-wins" | "last-write-wins";

export interface ConflictContext<TPayload = unknown> {
  mutation: QueuedMutation<TPayload>;
  error: string;
  serverVersion?: number;
  serverData?: unknown;
  serverUpdatedAtMs?: number;
}

export type ConflictResolution<TPayload = unknown> =
  | { action: "keep_server"; reason: string }
  | {
      action: "retry_client";
      reason: string;
      nextBaseVersion?: number;
      mergedPayload?: TPayload;
    }
  | { action: "needs_manual"; reason: string };

export type ConflictResolver<TPayload = unknown> = (
  ctx: ConflictContext<TPayload>,
) => ConflictResolution<TPayload>;

export interface SyncStorageAdapter<TPayload = unknown> {
  get(idempotencyKey: string): Promise<QueuedMutation<TPayload> | undefined> | QueuedMutation<TPayload> | undefined;
  put(mutation: QueuedMutation<TPayload>): Promise<void> | void;
  delete(idempotencyKey: string): Promise<void> | void;
  list(): Promise<QueuedMutation<TPayload>[]> | QueuedMutation<TPayload>[];
  clear(): Promise<void> | void;
}

export interface SyncStatusSnapshot {
  pending: number;
  inFlight: number;
  synced: number;
  conflict: number;
  deadLetter: number;
  totalActive: number;
  oldestQueuedAt: string | null;
  nextRetryAtMs: number | null;
}

export interface FlushSummary {
  attempted: number;
  synced: number;
  duplicates: number;
  retried: number;
  conflicts: number;
  deadLettered: number;
  skippedNotDue: number;
  recoveredStale: number;
  abortedOffline: boolean;
  durationMs: number;
}

export interface FlushOptions {
  batchSize?: number;
  /** When true, ignores `nextRetryAtMs` backoff delays for pending entries. */
  ignoreBackoff?: boolean;
  /** When true, ignores `isOnline()` check (useful for manual "Force Sync Now"). */
  force?: boolean;
}
