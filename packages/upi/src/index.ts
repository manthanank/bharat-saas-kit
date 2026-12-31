import { computeHmacBase64, computeHmacHex, timingSafeEqualHex, timingSafeEqualStr } from "@bharat-saas-kit/crypto";
import { paiseToUpiAmount, rupeesInputToPaise } from "@bharat-saas-kit/money";

export type UpiProvider = "razorpay" | "cashfree" | "demo";

export type HeaderBag = Headers | Record<string, string | string[] | undefined>;

function getHeader(headers: HeaderBag, name: string): string | undefined {
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  const target = name.toLowerCase();
  const key = Object.keys(headers).find((k) => k.toLowerCase() === target);
  if (!key) return undefined;
  const val = headers[key];
  return Array.isArray(val) ? val[0] : val;
}

// -----------------------------------------------------------------------------
// NPCI Dynamic Exact-Amount UPI Intent URI
// -----------------------------------------------------------------------------

export interface UpiIntentParams {
  vpa: string;
  payeeName: string;
  amountPaise: number;
  transactionRef: string;
  note: string;
  /** NPCI mode code (default "02" for dynamic exact-amount QR). */
  mode?: string;
}

/**
 * Builds an NPCI-compliant exact-amount UPI intent URI locked to positive integer `amountPaise`.
 */
export function buildExactUpiIntentUri(params: UpiIntentParams): string {
  const vpa = params.vpa.trim();
  if (!vpa || !vpa.includes("@")) {
    throw new Error(`Invalid UPI VPA: '${params.vpa}'`);
  }
  const query = new URLSearchParams({
    pa: vpa,
    pn: params.payeeName.trim(),
    am: paiseToUpiAmount(params.amountPaise),
    cu: "INR",
    tr: params.transactionRef.trim(),
    tn: params.note.trim(),
    mode: params.mode ?? "02",
  });
  return `upi://pay?${query.toString()}`;
}

// -----------------------------------------------------------------------------
// Gateway Request Builders (pluggable fetch)
// -----------------------------------------------------------------------------

export interface HttpRequestSpec {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

export function buildRazorpayQrRequest(params: {
  keyId: string;
  keySecret: string;
  name: string;
  amountPaise: number;
  description: string;
  closeByUnix?: number;
  notes: Record<string, string>;
}): HttpRequestSpec {
  if (!Number.isSafeInteger(params.amountPaise) || params.amountPaise <= 0) {
    throw new RangeError("Razorpay amountPaise must be a positive safe integer");
  }
  const auth = Buffer.from(`${params.keyId}:${params.keySecret}`, "utf8").toString("base64");
  return {
    url: "https://api.razorpay.com/v1/payments/qr_codes",
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      type: "upi_qr",
      name: params.name,
      usage: "single_use",
      fixed_amount: true,
      payment_amount: params.amountPaise,
      description: params.description,
      close_by: params.closeByUnix ?? Math.floor(Date.now() / 1000) + 300,
      notes: params.notes,
    }),
  };
}

export function buildCashfreeOrderRequest(params: {
  appId: string;
  secretKey: string;
  environment?: "sandbox" | "production";
  orderId: string;
  amountPaise: number;
  customerId: string;
  customerPhone: string;
  orderTags: Record<string, string>;
  apiVersion?: string;
}): HttpRequestSpec {
  const baseUrl =
    params.environment === "production"
      ? "https://api.cashfree.com/pg"
      : "https://sandbox.cashfree.com/pg";
  return {
    url: `${baseUrl}/orders`,
    method: "POST",
    headers: {
      "x-client-id": params.appId,
      "x-client-secret": params.secretKey,
      "x-api-version": params.apiVersion ?? "2023-08-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      order_id: params.orderId,
      order_amount: Number(paiseToUpiAmount(params.amountPaise)),
      order_currency: "INR",
      order_tags: params.orderTags,
      customer_details: {
        customer_id: params.customerId,
        customer_phone: params.customerPhone,
      },
    }),
  };
}

// -----------------------------------------------------------------------------
// Webhook Signing Helpers (for local sandbox / unit tests)
// -----------------------------------------------------------------------------

export function signRazorpayWebhook(rawBody: string, secret: string): string {
  return computeHmacHex(secret, rawBody);
}

/**
 * Signs a Cashfree PG webhook using case-sensitive Base64(HMAC-SHA256(timestamp + rawBody)).
 */
export function signCashfreeWebhook(
  rawBody: string,
  timestamp: string,
  secret: string,
): string {
  return computeHmacBase64(secret, `${timestamp}${rawBody}`);
}

export function signDemoUpiWebhook(
  rawBody: string,
  timestampMs: string | number,
  secret: string,
): string {
  return computeHmacHex(secret, `${timestampMs}.${rawBody}`);
}

// -----------------------------------------------------------------------------
// Raw-Body Webhook Verification (fail-closed)
// -----------------------------------------------------------------------------

export interface UpiWebhookSecrets {
  razorpayWebhookSecret?: string;
  cashfreeWebhookSecret?: string;
  demoWebhookSecret?: string;
}

export interface VerifyUpiWebhookOptions {
  /** Explicitly allow demo HMAC webhook headers (default: false — fail closed). */
  allowDemo?: boolean;
  /** Custom header prefix for demo webhooks (default: "x-bsk"). */
  demoHeaderPrefix?: string;
  /** Maximum clock skew / replay window in milliseconds (default: 5 minutes). */
  maxReplayAgeMs?: number;
  /** Override current timestamp (ms) for deterministic testing. */
  nowMs?: number;
  /** Razorpay events considered payable (default: payment.captured, qr_code.credited). */
  razorpayEvents?: readonly string[];
}

export interface VerifiedUpiWebhookPayload {
  provider: UpiProvider;
  eventId: string;
  orderId: string;
  paymentRef: string;
  amountPaise: number;
  rawJson: Record<string, unknown>;
}

export type VerifyUpiWebhookResult =
  | { ok: true; ignored?: false; data: VerifiedUpiWebhookPayload }
  | { ok: true; ignored: true; reason: string }
  | { ok: false; status: number; error: string };

/**
 * Verifies exact RAW request body HMAC-SHA256 signatures for Razorpay (hex),
 * Cashfree (case-sensitive Base64 over `timestamp + rawBody`), or Demo replay-protected webhooks.
 */
export function verifyUpiWebhook(
  rawBody: string,
  headers: HeaderBag,
  secrets: UpiWebhookSecrets,
  options?: VerifyUpiWebhookOptions,
): VerifyUpiWebhookResult {
  const prefix = (options?.demoHeaderPrefix ?? "x-bsk").toLowerCase();
  const maxReplayAgeMs = options?.maxReplayAgeMs ?? 5 * 60 * 1000;
  const nowMs = options?.nowMs ?? Date.now();

  const rzpSig = getHeader(headers, "x-razorpay-signature");
  const cfSig = getHeader(headers, "x-webhook-signature");
  const cfTimestamp = getHeader(headers, "x-webhook-timestamp");
  const demoSig = getHeader(headers, `${prefix}-signature`);
  const demoTimestamp = getHeader(headers, `${prefix}-timestamp`);

  let parsed: Record<string, unknown>;
  try {
    const candidate: unknown = JSON.parse(rawBody);
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      return { ok: false, status: 400, error: "Webhook payload must be a JSON object" };
    }
    parsed = candidate as Record<string, unknown>;
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON webhook payload" };
  }

  // 1. Razorpay: hex(HMAC-SHA256(rawBody, secret))
  if (rzpSig) {
    if (!secrets.razorpayWebhookSecret) {
      return { ok: false, status: 500, error: "Razorpay webhook secret is not configured" };
    }
    const expected = computeHmacHex(secrets.razorpayWebhookSecret, rawBody);
    if (!timingSafeEqualHex(rzpSig, expected)) {
      return { ok: false, status: 401, error: "Invalid Razorpay webhook signature" };
    }
    const allowedEvents = options?.razorpayEvents ?? ["payment.captured", "qr_code.credited"];
    const event = typeof parsed.event === "string" ? parsed.event.trim() : "";
    if (!event || !allowedEvents.includes(event)) {
      return { ok: true, ignored: true, reason: `Ignored Razorpay event: ${event || "(missing)"}` };
    }
    const payloadObj = parsed.payload as
      | { payment?: { entity?: Record<string, unknown> } }
      | undefined;
    const entity = payloadObj?.payment?.entity;
    const notes = (entity?.notes ?? {}) as Record<string, unknown>;
    const orderId = typeof notes.order_id === "string" ? notes.order_id.trim() : "";
    const paymentRef = typeof entity?.id === "string" ? entity.id.trim() : "";
    const amountPaise = Number(entity?.amount ?? 0);
    const eventId = getHeader(headers, "x-razorpay-event-id") || `rzp:${paymentRef}`;

    if (!orderId || !paymentRef || !Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      return {
        ok: false,
        status: 400,
        error: "Razorpay webhook missing order_id, payment id, or positive integer amount",
      };
    }
    return {
      ok: true,
      data: { provider: "razorpay", eventId, orderId, paymentRef, amountPaise, rawJson: parsed },
    };
  }

  // 2. Cashfree: base64(HMAC-SHA256(timestamp + rawBody, secret)) — CASE-SENSITIVE!
  if (cfSig && cfTimestamp) {
    if (!secrets.cashfreeWebhookSecret) {
      return { ok: false, status: 500, error: "Cashfree webhook secret is not configured" };
    }
    const expected = computeHmacBase64(secrets.cashfreeWebhookSecret, `${cfTimestamp}${rawBody}`);
    if (!timingSafeEqualStr(cfSig, expected)) {
      return { ok: false, status: 401, error: "Invalid Cashfree webhook signature" };
    }
    const tsNum = Number(cfTimestamp);
    if (!Number.isFinite(tsNum) || Math.abs(nowMs - tsNum) > maxReplayAgeMs) {
      return { ok: false, status: 401, error: "Cashfree webhook timestamp outside replay window" };
    }
    const dataObj = (parsed.data ?? {}) as {
      order?: { order_id?: string; order_tags?: Record<string, string> };
      payment?: {
        cf_payment_id?: string | number;
        payment_amount?: number | string;
        payment_status?: string;
      };
    };
    if (dataObj.payment?.payment_status !== "SUCCESS") {
      return { ok: true, ignored: true, reason: "Non-success Cashfree payment event" };
    }
    const orderId = (dataObj.order?.order_tags?.order_id ?? "").trim();
    const paymentRef =
      dataObj.payment?.cf_payment_id != null ? String(dataObj.payment.cf_payment_id).trim() : "";
    const rawAmount = dataObj.payment?.payment_amount;
    const amountPaise =
      typeof rawAmount === "string" || typeof rawAmount === "number"
        ? rupeesInputToPaise(rawAmount)
        : null;

    if (!orderId || !paymentRef || amountPaise == null || amountPaise <= 0) {
      return {
        ok: false,
        status: 400,
        error: "Cashfree webhook missing valid order_id, payment ref, or exact INR amount",
      };
    }
    return {
      ok: true,
      data: {
        provider: "cashfree",
        eventId: `cf:${paymentRef}`,
        orderId,
        paymentRef,
        amountPaise,
        rawJson: parsed,
      },
    };
  }

  // 3. Demo HMAC Gateway (disabled unless allowDemo: true)
  if (demoSig && demoTimestamp) {
    if (!options?.allowDemo) {
      return { ok: false, status: 403, error: "Demo webhook signature rejected in live mode" };
    }
    if (!secrets.demoWebhookSecret) {
      return { ok: false, status: 500, error: "Demo webhook secret is not configured" };
    }
    const tsMs = Number(demoTimestamp);
    if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > maxReplayAgeMs) {
      return { ok: false, status: 401, error: "Webhook timestamp outside replay window" };
    }
    const expected = computeHmacHex(secrets.demoWebhookSecret, `${demoTimestamp}.${rawBody}`);
    if (!timingSafeEqualHex(demoSig, expected)) {
      return { ok: false, status: 401, error: "Invalid demo HMAC-SHA256 webhook signature" };
    }
    const orderId = typeof parsed.order_id === "string" ? parsed.order_id.trim() : "";
    const paymentRef = typeof parsed.payment_ref === "string" ? parsed.payment_ref.trim() : "";
    const eventId =
      typeof parsed.event_id === "string" && parsed.event_id.trim()
        ? parsed.event_id.trim()
        : `demo:${paymentRef}`;
    const amountPaise = Number(parsed.amount_paise ?? 0);

    if (!orderId || !paymentRef || !Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      return {
        ok: false,
        status: 400,
        error: "Missing order_id, payment_ref, or positive integer amount_paise",
      };
    }
    return {
      ok: true,
      data: { provider: "demo", eventId, orderId, paymentRef, amountPaise, rawJson: parsed },
    };
  }

  return { ok: false, status: 401, error: "Missing webhook HMAC signature header" };
}
