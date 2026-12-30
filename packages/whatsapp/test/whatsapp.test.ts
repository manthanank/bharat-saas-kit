import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeHmacHex } from "@bharat-saas-kit/crypto";
import { formatTimestampIST, fromIstParts } from "@bharat-saas-kit/ist";
import {
  buildOptInPromoWaMeLink,
  buildWaMeLink,
  createOutboxEntry,
  dispatchOutboxEntry,
  parseWhatsAppCommand,
  verifyMetaChallengeToken,
  verifyMetaWebhookSignature,
} from "@bharat-saas-kit/whatsapp";

describe("@bharat-saas-kit/whatsapp", () => {
  it("verifies Meta X-Hub-Signature-256 and GET challenge token", () => {
    const body = '{"entry":[]}';
    const secret = "meta_app_secret";
    const sig = `sha256=${computeHmacHex(secret, body)}`;

    assert.equal(verifyMetaWebhookSignature(body, sig, secret), true);
    assert.equal(verifyMetaWebhookSignature(body, sig, "wrong"), false);
    assert.equal(verifyMetaWebhookSignature(body, "invalid", secret), false);
    assert.equal(verifyMetaChallengeToken("tok123", "tok123"), true);
    assert.equal(verifyMetaChallengeToken("tok123", "tok124"), false);
  });

  it("parses default and custom two-way WhatsApp commands", () => {
    assert.deepEqual(parseWhatsAppCommand("  yes ab12cd "), { action: "YES", shortId: "AB12CD" });
    assert.deepEqual(parseWhatsAppCommand("SKIP 9f2a"), { action: "SKIP", shortId: "9F2A" });
    assert.equal(parseWhatsAppCommand("hello there").action, "UNKNOWN");
    assert.deepEqual(parseWhatsAppCommand("delay T101", ["ACCEPT", "DELAY"] as const), {
      action: "DELAY",
      shortId: "T101",
    });
  });

  it("builds wa.me links and enforces promotional opt-in guard", () => {
    assert.equal(
      buildWaMeLink("9876543210", "Order #1 ready"),
      "https://wa.me/919876543210?text=Order%20%231%20ready",
    );
    assert.equal(
      buildOptInPromoWaMeLink({ phone: "9876543210", optIn: false, message: "20% OFF" }),
      null,
    );
    assert.ok(
      buildOptInPromoWaMeLink({ phone: "9876543210", optIn: true, message: "20% OFF" })?.includes(
        "wa.me/919876543210",
      ),
    );
  });

  it("defers outbox send times across IST quiet hours and transitions through retry -> DLQ", async () => {
    const lateNight = fromIstParts(2026, 12, 28, 22, 15);
    let entry = createOutboxEntry({
      tenantId: "t_1",
      aggregateId: "ord_1",
      eventType: "order.ready",
      targetUrl: "https://hooks.example.test/n8n",
      payload: { token: 4 },
      webhookSecret: "wh_sec",
      maxAttempts: 2,
      quietHoursIst: { start: "21:00", end: "08:00" },
      now: lateNight,
    });

    assert.ok(entry.signatureHmac.startsWith("sha256="));
    assert.equal(formatTimestampIST(entry.nextRetryAt), "2026-12-29T08:00:00+05:30");

    entry = await dispatchOutboxEntry(
      entry,
      async () => ({ ok: false, httpStatus: 503, error: "upstream down" }),
      { nowMs: 1_000_000 },
    );
    assert.equal(entry.status, "retrying");
    assert.equal(entry.attemptCount, 1);

    entry = await dispatchOutboxEntry(
      entry,
      async () => ({ ok: false, httpStatus: 500, error: "still down" }),
      { nowMs: 1_030_000 },
    );
    assert.equal(entry.status, "dead_letter");
    assert.equal(entry.attemptCount, 2);

    const okEntry = await dispatchOutboxEntry(
      createOutboxEntry({
        tenantId: "t_1",
        aggregateId: "ord_2",
        eventType: "order.paid",
        targetUrl: null,
        payload: { token: 5 },
        webhookSecret: "wh_sec",
      }),
      async () => ({ ok: true, httpStatus: 202 }),
      { nowMs: 2_000_000 },
    );
    assert.equal(okEntry.status, "delivered");
    assert.equal(okEntry.lastHttpStatus, 202);
  });
});
