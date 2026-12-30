# @bharat-saas-kit/whatsapp

Meta WhatsApp Cloud API HMAC-SHA256 verification, extensible two-way command parsing, opt-in-guarded `wa.me` fallback links, and quiet-hours-aware durable webhook outbox dispatcher.

## Install

```bash
npm install @bharat-saas-kit/whatsapp
```

## Usage

```ts
import {
  verifyMetaWebhookSignature,
  verifyMetaChallengeToken,
  parseWhatsAppCommand,
  buildWaMeLink,
  buildOptInPromoWaMeLink,
  createOutboxEntry,
  dispatchOutboxEntry,
} from "@bharat-saas-kit/whatsapp";

verifyMetaWebhookSignature(rawBody, req.headers["x-hub-signature-256"], process.env.META_APP_SECRET);
verifyMetaChallengeToken(query["hub.verify_token"], process.env.META_VERIFY_TOKEN);

parseWhatsAppCommand("YES A1B2C3"); // { action: "YES", shortId: "A1B2C3" }
parseWhatsAppCommand("DELAY T101", ["ACCEPT", "DELAY"] as const);

// Returns null unless optIn === true
buildOptInPromoWaMeLink({ phone: "9876543210", optIn: false, message: "20% OFF" }); // null
buildWaMeLink("9876543210", "Order #4 ready!");

const entry = createOutboxEntry({
  tenantId: "t_1",
  aggregateId: "ord_1",
  eventType: "order.ready",
  targetUrl: "https://hooks.example.com/whatsapp",
  payload: { token: 4 },
  webhookSecret: process.env.OUTBOX_SECRET!,
  quietHoursIst: { start: "21:00", end: "08:00" },
});

const updated = await dispatchOutboxEntry(entry, async (e) => {
  const res = await fetch(e.targetUrl!, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Webhook-Signature": e.signatureHmac },
    body: e.rawBody,
  });
  return { ok: res.ok, httpStatus: res.status };
});
```

## License

MIT
