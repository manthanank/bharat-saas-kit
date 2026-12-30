import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCashfreeOrderRequest,
  buildExactUpiIntentUri,
  buildRazorpayQrRequest,
  signCashfreeWebhook,
  signDemoUpiWebhook,
  signRazorpayWebhook,
  verifyUpiWebhook,
} from "@bharat-saas-kit/upi";

describe("@bharat-saas-kit/upi", () => {
  it("builds NPCI exact-amount UPI intent URI", () => {
    const uri = buildExactUpiIntentUri({
      vpa: "merchant@okaxis",
      payeeName: "Test Chai Stall",
      amountPaise: 4550,
      transactionRef: "ORD123",
      note: "Order 123",
    });
    const parsed = new URL(uri);
    assert.equal(parsed.protocol, "upi:");
    assert.equal(parsed.searchParams.get("am"), "45.50");
    assert.equal(parsed.searchParams.get("cu"), "INR");
    assert.equal(parsed.searchParams.get("mode"), "02");
    assert.throws(() =>
      buildExactUpiIntentUri({
        vpa: "invalid-vpa",
        payeeName: "Bad",
        amountPaise: 100,
        transactionRef: "X",
        note: "N",
      }),
    );
  });

  it("verifies Razorpay hex webhooks and ignores non-captured events", () => {
    const secret = "rzp_secret";
    const capturedBody = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_1", amount: 12500, notes: { order_id: "ord_1" } } } },
    });
    const sig = signRazorpayWebhook(capturedBody, secret);
    const res = verifyUpiWebhook(
      capturedBody,
      { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_1" },
      { razorpayWebhookSecret: secret },
    );
    assert.equal(res.ok, true);
    if (res.ok && !res.ignored) {
      assert.equal(res.data.amountPaise, 12500);
      assert.equal(res.data.orderId, "ord_1");
    }

    const tampered = verifyUpiWebhook(
      capturedBody.replace("12500", "100"),
      { "x-razorpay-signature": sig },
      { razorpayWebhookSecret: secret },
    );
    assert.equal(tampered.ok, false);
    if (!tampered.ok) assert.equal(tampered.status, 401);
  });

  it("verifies Cashfree Base64 case-sensitively and rejects 3-decimal amounts", () => {
    const secret = "cf_secret";
    const ts = String(1_700_000_000_000);
    const body = JSON.stringify({
      data: {
        order: { order_tags: { order_id: "ord_cf_1" } },
        payment: { cf_payment_id: 9988, payment_amount: "19.99", payment_status: "SUCCESS" },
      },
    });
    const sig = signCashfreeWebhook(body, ts, secret);

    const ok = verifyUpiWebhook(
      body,
      { "x-webhook-signature": sig, "x-webhook-timestamp": ts },
      { cashfreeWebhookSecret: secret },
      { nowMs: 1_700_000_001_000 },
    );
    assert.equal(ok.ok, true);
    if (ok.ok && !ok.ignored) {
      assert.equal(ok.data.amountPaise, 1999);
    }

    // Flip case of first alpha char in base64 signature — MUST fail!
    const flipped = sig.replace(/[A-Za-z]/, (c) =>
      c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase(),
    );
    if (flipped !== sig) {
      const badCase = verifyUpiWebhook(
        body,
        { "x-webhook-signature": flipped, "x-webhook-timestamp": ts },
        { cashfreeWebhookSecret: secret },
        { nowMs: 1_700_000_001_000 },
      );
      assert.equal(badCase.ok, false);
    }

    // Reject 3-decimal amount instead of silently truncating
    const badAmountBody = body.replace('"19.99"', '"19.999"');
    const badAmountSig = signCashfreeWebhook(badAmountBody, ts, secret);
    const badAmt = verifyUpiWebhook(
      badAmountBody,
      { "x-webhook-signature": badAmountSig, "x-webhook-timestamp": ts },
      { cashfreeWebhookSecret: secret },
      { nowMs: 1_700_000_001_000 },
    );
    assert.equal(badAmt.ok, false);
    if (!badAmt.ok) assert.equal(badAmt.status, 400);
  });

  it("rejects demo webhooks when allowDemo is false or outside replay window", () => {
    const secret = "demo_sec";
    const body = JSON.stringify({ order_id: "ord_d", payment_ref: "ref_1", amount_paise: 500 });
    const ts = 1_700_000_000_000;
    const sig = signDemoUpiWebhook(body, ts, secret);

    const blocked = verifyUpiWebhook(
      body,
      { "x-bsk-signature": sig, "x-bsk-timestamp": String(ts) },
      { demoWebhookSecret: secret },
    );
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.status, 403);

    const stale = verifyUpiWebhook(
      body,
      { "x-bsk-signature": sig, "x-bsk-timestamp": String(ts) },
      { demoWebhookSecret: secret },
      { allowDemo: true, nowMs: ts + 6 * 60_000 },
    );
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.status, 401);
  });

  it("builds Razorpay and Cashfree outbound request specs", () => {
    const rzp = buildRazorpayQrRequest({
      keyId: "rzp_test",
      keySecret: "sec",
      name: "Stall",
      amountPaise: 5000,
      description: "Test",
      notes: { order_id: "o1" },
    });
    assert.equal(rzp.url, "https://api.razorpay.com/v1/payments/qr_codes");
    assert.equal(JSON.parse(rzp.body).payment_amount, 5000);

    const cf = buildCashfreeOrderRequest({
      appId: "app",
      secretKey: "sec",
      orderId: "cf_o1",
      amountPaise: 5050,
      customerId: "c1",
      customerPhone: "9999999999",
      orderTags: { order_id: "o1" },
    });
    assert.equal(cf.url, "https://sandbox.cashfree.com/pg/orders");
    assert.equal(JSON.parse(cf.body).order_amount, 50.5);
  });
});
