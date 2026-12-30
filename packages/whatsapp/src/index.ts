import { randomUUID } from "node:crypto";
import {
  computeHmacHex,
  normalizePhoneE164Digits,
  timingSafeEqualHex,
  timingSafeEqualStr,
} from "@bharat-saas-kit/crypto";
import { formatTimestampIST, nextAllowedSendTimeIst } from "@bharat-saas-kit/ist";

// -----------------------------------------------------------------------------
// Meta WhatsApp Cloud API Webhook Verification
// -----------------------------------------------------------------------------

/**
 * Verifies Meta `X-Hub-Signature-256` against the exact RAW request body.
 * Fail-closed: rejects missing secrets, missing `sha256=` prefix, or invalid hex.
 */
export function verifyMetaWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  appSecret: string | undefined,
): boolean {
  if (!signatureHeader || !appSecret) return false;
  if (!signatureHeader.startsWith("sha256=")) return false;

  const providedHex = signatureHeader.slice("sha256=".length).trim();
  if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) return false;

  const bodyBuf = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
  const expectedHex = computeHmacHex(appSecret, bodyBuf);
  return timingSafeEqualHex(providedHex, expectedHex);
}

/** Timing-safe verification for Meta GET webhook `hub.verify_token`. */
export function verifyMetaChallengeToken(
  provided: string | undefined,
  expected: string | undefined,
): boolean {
  if (!provided || !expected) return false;
  return timingSafeEqualStr(provided, expected);
}

// -----------------------------------------------------------------------------
// Two-Way Reply Command Parser
// -----------------------------------------------------------------------------

export type ParsedWhatsAppCommand<V extends string = string> =
  | { action: V; shortId: string }
  | { action: "UNKNOWN"; raw: string };

/**
 * Parses two-way WhatsApp quick-reply or free-text commands like `"YES A1B2C3"` or `"SKIP A1B2C3"`.
 */
export function parseWhatsAppCommand<const V extends readonly string[]>(
  rawText: string,
  allowedVerbs?: V,
): ParsedWhatsAppCommand<V extends readonly (infer U)[] ? U : "YES" | "SKIP"> {
  const verbs = (allowedVerbs ?? ["YES", "SKIP"]).map((v) => v.toUpperCase());
  const escaped = verbs.map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const regex = new RegExp(`^\\s*(${escaped})\\s+([A-Za-z0-9]{4,8})\\s*$`, "i");
  const match = regex.exec(rawText);
  if (!match) {
    return { action: "UNKNOWN", raw: rawText.trim().slice(0, 100) };
  }
  return {
    action: match[1]!.toUpperCase() as V extends readonly (infer U)[] ? U : "YES" | "SKIP",
    shortId: match[2]!.toUpperCase(),
  };
}

// -----------------------------------------------------------------------------
// Zero-API `wa.me` Fallback Link Builders (with Opt-In Guard)
// -----------------------------------------------------------------------------

export function buildWaMeLink(
  phone: string,
  message: string,
  defaultCountryCode = "91",
): string {
  const digits = normalizePhoneE164Digits(phone, defaultCountryCode);
  if (digits.length < 10) {
    throw new Error(`Invalid phone number for wa.me link: '${phone}'`);
  }
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

/**
 * Builds a promotional `wa.me` link ONLY when `optIn === true` (returns `null` otherwise).
 */
export function buildOptInPromoWaMeLink(params: {
  phone: string;
  optIn: boolean;
  message: string;
  defaultCountryCode?: string;
}): string | null {
  if (!params.optIn) return null;
  return buildWaMeLink(params.phone, params.message, params.defaultCountryCode);
}

// -----------------------------------------------------------------------------
// Durable HMAC-Signed Outbox & Exponential Backoff Dispatcher
// -----------------------------------------------------------------------------

export const DEFAULT_RETRY_BACKOFF_MS: readonly number[] = [
  30_000, // 30s
  120_000, // 2m
  600_000, // 10m
  1_800_000, // 30m
  7_200_000, // 2h
];

export type OutboxStatus = "pending" | "retrying" | "delivered" | "dead_letter";

export interface OutboxEntry<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  tenantId: string;
  aggregateId: string;
  eventType: string;
  targetUrl: string | null;
  payload: TPayload;
  rawBody: string;
  signatureHmac: string;
  status: OutboxStatus;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string;
  lastHttpStatus: number | null;
  lastError: string | null;
  deliveredAt: string | null;
  createdAt: string;
  createdAtIST: string;
}

export interface CreateOutboxEntryParams<TPayload extends Record<string, unknown>> {
  tenantId: string;
  aggregateId: string;
  eventType: string;
  targetUrl: string | null;
  payload: TPayload;
  webhookSecret: string;
  maxAttempts?: number;
  /** Optional IST quiet-hours window (e.g. `{ start: "21:00", end: "08:00" }`). */
  quietHoursIst?: { start: string; end: string };
  now?: Date;
}

export function createOutboxEntry<TPayload extends Record<string, unknown>>(
  params: CreateOutboxEntryParams<TPayload>,
): OutboxEntry<TPayload> {
  const now = params.now ?? new Date();
  const rawBody = JSON.stringify(params.payload);
  const signatureHmac = `sha256=${computeHmacHex(params.webhookSecret, rawBody)}`;
  const scheduledAt = params.quietHoursIst
    ? nextAllowedSendTimeIst(now, params.quietHoursIst.start, params.quietHoursIst.end)
    : now;

  return {
    id: randomUUID(),
    tenantId: params.tenantId,
    aggregateId: params.aggregateId,
    eventType: params.eventType,
    targetUrl: params.targetUrl,
    payload: params.payload,
    rawBody,
    signatureHmac,
    status: "pending",
    attemptCount: 0,
    maxAttempts: Math.max(1, params.maxAttempts ?? 5),
    nextRetryAt: scheduledAt.toISOString(),
    lastHttpStatus: null,
    lastError: null,
    deliveredAt: null,
    createdAt: now.toISOString(),
    createdAtIST: formatTimestampIST(now),
  };
}

export function computeNextRetryIso(
  attemptCount: number,
  nowMs: number = Date.now(),
  backoffScheduleMs: readonly number[] = DEFAULT_RETRY_BACKOFF_MS,
): string {
  const idx = Math.min(Math.max(0, attemptCount - 1), backoffScheduleMs.length - 1);
  const delay = backoffScheduleMs[idx] ?? 7_200_000;
  return new Date(nowMs + delay).toISOString();
}

export interface OutboxDispatchResponse {
  ok: boolean;
  httpStatus?: number | null;
  error?: string | null;
}

export type OutboxTransport<TPayload extends Record<string, unknown>> = (
  entry: OutboxEntry<TPayload>,
) => Promise<OutboxDispatchResponse>;

/**
 * Pure dispatcher step: executes `transport(entry)` and returns an updated `OutboxEntry`
 * transitioning cleanly through `delivered`, `retrying` (backoff), or `dead_letter`.
 */
export async function dispatchOutboxEntry<TPayload extends Record<string, unknown>>(
  entry: OutboxEntry<TPayload>,
  transport: OutboxTransport<TPayload>,
  options?: { nowMs?: number; backoffScheduleMs?: readonly number[] },
): Promise<OutboxEntry<TPayload>> {
  const nowMs = options?.nowMs ?? Date.now();
  const attemptCount = entry.attemptCount + 1;

  let response: OutboxDispatchResponse;
  try {
    response = await transport(entry);
  } catch (err) {
    response = {
      ok: false,
      httpStatus: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (response.ok) {
    return {
      ...entry,
      status: "delivered",
      attemptCount,
      lastHttpStatus: response.httpStatus ?? 200,
      lastError: null,
      deliveredAt: new Date(nowMs).toISOString(),
    };
  }

  const exhausted = attemptCount >= entry.maxAttempts;
  return {
    ...entry,
    status: exhausted ? "dead_letter" : "retrying",
    attemptCount,
    nextRetryAt: exhausted
      ? entry.nextRetryAt
      : computeNextRetryIso(attemptCount, nowMs, options?.backoffScheduleMs),
    lastHttpStatus: response.httpStatus ?? null,
    lastError: response.error ?? "Delivery failed",
  };
}
