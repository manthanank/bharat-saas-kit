# @bharat-saas-kit/upi

NPCI exact-amount UPI intent URI builder (`mode=02`), Razorpay QR / Cashfree order request specs, and fail-closed raw-body HMAC-SHA256 webhook verification.

## Install

```bash
npm install @bharat-saas-kit/upi
```

## Usage

```ts
import {
  buildExactUpiIntentUri,
  buildRazorpayQrRequest,
  buildCashfreeOrderRequest,
  verifyUpiWebhook,
} from "@bharat-saas-kit/upi";

const uri = buildExactUpiIntentUri({
  vpa: "merchant@okaxis",
  payeeName: "Demo Chai Stall",
  amountPaise: 12600,
  transactionRef: "ORD_001",
  note: "Table T04",
});
// upi://pay?pa=merchant%40okaxis&...&am=126.00&cu=INR&mode=02

// Always pass the exact RAW request body string before JSON parsing
const result = verifyUpiWebhook(
  rawBody,
  req.headers,
  {
    razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET,
    cashfreeWebhookSecret: process.env.CASHFREE_WEBHOOK_SECRET,
  },
  // allowDemo defaults to false (fail-closed)
);
```

- **Razorpay:** lowercase/hex `HMAC-SHA256(rawBody, secret)` via `x-razorpay-signature`
- **Cashfree:** **case-sensitive** Base64 `HMAC-SHA256(timestamp + rawBody, secret)` via `x-webhook-signature` + `x-webhook-timestamp`, parsed strictly via `rupeesInputToPaise`
- **Demo:** `x-bsk-signature` + `x-bsk-timestamp` rejected (`403`) unless `allowDemo: true`

## License

MIT
