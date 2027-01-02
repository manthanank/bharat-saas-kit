import {
  encryptPii,
  generateRotatingNonce,
  parseKeyHex,
  verifyGeofence,
  verifyRotatingNonce,
  computePhoneBlindIndex,
} from "@bharat-saas-kit/crypto";
import { calculateGstTotals, formatINR } from "@bharat-saas-kit/money";
import { formatTimestampIST, fromIstParts } from "@bharat-saas-kit/ist";
import {
  buildExactUpiIntentUri,
  signCashfreeWebhook,
  verifyUpiWebhook,
} from "@bharat-saas-kit/upi";
import {
  buildOptInPromoWaMeLink,
  createOutboxEntry,
  dispatchOutboxEntry,
  parseWhatsAppCommand,
} from "@bharat-saas-kit/whatsapp";
import { createIstTokenQueue, createOrderStateMachine } from "@bharat-saas-kit/state";
import { createIdempotencyLedger, createSyncQueue } from "@bharat-saas-kit/sync";
import { listSqlMigrations } from "@bharat-saas-kit/pg-rls";

// Full end-to-end India-first SaaS flow using synthetic demo data (zero secrets/PII).
const tenant = {
  id: "tenant_demo_01",
  name: "Demo Chai & Snacks",
  vpa: "demochai@okaxis",
  lat: 12.9716,
  lng: 77.5946,
  radiusMeters: 150,
  tenantSecret: "demo-tenant-nonce-secret",
};

const masterSecret = "demo-master-secret";
const cfWebhookSecret = "demo-cashfree-webhook-secret";
const piiKey = parseKeyHex("1".repeat(64));

console.log("=== bharat-saas-kit End-to-End Demo ===");

// 1. Rotating Table QR Nonce + Geofence Verification
const nowMs = Date.now();
const nonce = generateRotatingNonce({
  tenantId: tenant.id,
  scopeCode: "T04",
  tenantSecret: tenant.tenantSecret,
  masterSecret,
  nowMs,
});
console.log("1. Rotating QR nonce valid:", verifyRotatingNonce({
  nonce,
  tenantId: tenant.id,
  scopeCode: "T04",
  tenantSecret: tenant.tenantSecret,
  masterSecret,
  nowMs,
}).valid);
console.log("2. Geofence check:", verifyGeofence({
  customerLat: 12.9717,
  customerLng: 77.5945,
  accuracyMeters: 22,
  venueLat: tenant.lat,
  venueLng: tenant.lng,
  radiusMeters: tenant.radiusMeters,
}).message);

// 2. Integer-Paise GST Calculation & NPCI Exact-Amount UPI URI
const totals = calculateGstTotals({
  subtotalPaise: 12000, // ₹120.00
  gstEnabled: true,
  gstRatePct: 5,
  gstInclusive: false,
});
console.log(`3. Bill: ${formatINR(totals.totalPaise)} (CGST ${formatINR(totals.cgstPaise, { alwaysDecimals: true })} + SGST ${formatINR(totals.sgstPaise, { alwaysDecimals: true })})`);

const upiUri = buildExactUpiIntentUri({
  vpa: tenant.vpa,
  payeeName: tenant.name,
  amountPaise: totals.totalPaise,
  transactionRef: "ORD_DEMO_001",
  note: "Table T04 Order",
});
console.log("4. UPI intent URI:", upiUri);

// 3. Signed Cashfree Webhook Verification + Atomic IST Token Assignment
const queue = createIstTokenQueue();
queue.registerOrder({ id: "ORD_DEMO_001", tenantId: tenant.id, expectedAmountPaise: totals.totalPaise });

const rawWebhook = JSON.stringify({
  data: {
    order: { order_tags: { order_id: "ORD_DEMO_001" } },
    payment: { cf_payment_id: 778899, payment_amount: "126.00", payment_status: "SUCCESS" },
  },
});
const ts = String(nowMs);
const cfSig = signCashfreeWebhook(rawWebhook, ts, cfWebhookSecret);
const verified = verifyUpiWebhook(
  rawWebhook,
  { "x-webhook-signature": cfSig, "x-webhook-timestamp": ts },
  { cashfreeWebhookSecret: cfWebhookSecret },
  { nowMs },
);
if (!verified.ok || verified.ignored) throw new Error("Webhook verification failed unexpectedly");

const confirm = queue.confirmPayment({
  orderId: verified.data.orderId,
  eventId: verified.data.eventId,
  paymentRef: verified.data.paymentRef,
  amountPaise: verified.data.amountPaise,
});
if (!confirm.ok) throw new Error(confirm.error);
console.log(`5. Payment verified -> Token #${confirm.order.tokenNumber} (${confirm.order.businessDate})`);

// 4. Role-Gated State Machine Check
const sm = createOrderStateMachine();
console.log("6. Kitchen cannot cancel:", !sm.canTransition("PREPARING", "CANCELLED", "kitchen").allowed);
console.log("7. Owner can cancel:", sm.canTransition("PREPARING", "CANCELLED", "owner").allowed);

// 5. PII Encryption & Blind Index
const encPhone = encryptPii("9876543210", { activeVersion: "v1", keys: { v1: piiKey } });
const blindIdx = computePhoneBlindIndex("+91 98765-43210", piiKey);
console.log("8. Encrypted PII prefix:", encPhone.slice(0, 14) + "...", "BlindIdx:", blindIdx.slice(0, 12) + "...");

// 6. Quiet-Hours-Aware WhatsApp Outbox + Command Parser + Opt-in Guard
const lateNight = fromIstParts(2026, 12, 30, 22, 30);
const outbox = await dispatchOutboxEntry(
  createOutboxEntry({
    tenantId: tenant.id,
    aggregateId: confirm.order.id,
    eventType: "order.ready",
    targetUrl: null,
    payload: { tokenNumber: confirm.order.tokenNumber, totalINR: formatINR(totals.totalPaise) },
    webhookSecret: "outbox-hmac-secret",
    quietHoursIst: { start: "21:00", end: "08:00" },
    now: lateNight,
  }),
  async () => ({ ok: true, httpStatus: 200 }),
);
console.log("9. Outbox delivered:", outbox.status, "IST created:", formatTimestampIST(lateNight));
console.log("10. Command parsed:", parseWhatsAppCommand("YES A1B2C3"));
console.log("11. Opt-out promo blocked:", buildOptInPromoWaMeLink({ phone: "9876543210", optIn: false, message: "Offer" }) === null);
console.log("12. Bundled SQL migrations:", listSqlMigrations().join(", "));

// 7. Offline Mutation Queue + Reconnect Flush + Server Idempotency Ledger
const syncQueue = createSyncQueue<{ orderId: string; status: string }>({
  removeOnSynced: true,
});
const ledger = createIdempotencyLedger();
const offlineOp = await syncQueue.enqueue({
  tenantId: tenant.id,
  entityType: "delivery",
  entityId: confirm.order.id,
  op: "MARK_HANDED_OVER",
  payload: { orderId: confirm.order.id, status: "COMPLETED" },
  coalesce: "replace-pending",
});
const flushSummary = await syncQueue.flush(tenant.id, async (mutation) => {
  const saved = await ledger.execute({
    tenantId: mutation.tenantId,
    idempotencyKey: mutation.idempotencyKey,
    payload: mutation.payload,
    run: () => ({ status: mutation.payload.status }),
  });
  if (!saved.ok) return { kind: "fatal", error: saved.error };
  return { kind: "synced", duplicate: saved.duplicate };
});
const replayCheck = await ledger.execute({
  tenantId: tenant.id,
  idempotencyKey: offlineOp.idempotencyKey,
  payload: offlineOp.payload,
  run: () => ({ status: "SHOULD_NOT_RUN" }),
});
console.log(
  "13. Offline sync flushed:",
  flushSummary.synced,
  "Replay duplicate:",
  replayCheck.ok && replayCheck.duplicate,
);
