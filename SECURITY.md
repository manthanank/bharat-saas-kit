# Security Policy

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities involving HMAC verification, cryptography, RLS policies, SQL injection, or payment integrity.

Instead, report privately to the maintainer (e.g., via GitHub Private Vulnerability Reporting once published, or email `manthan.ank46@gmail.com`) with:

- Affected package and version
- Minimal reproduction steps or payload
- Impact assessment

## Security Expectations

- All webhook verification functions (`verifyUpiWebhook`, `verifyMetaWebhookSignature`) expect the exact **raw request body** prior to JSON parsing or re-serialization.
- Cashfree webhook signatures are Base64 and **case-sensitive** — never normalize them to lowercase.
- Demo webhook verification (`x-bsk-signature`) is **disabled by default** (`allowDemo: false`) and must never be enabled in production.
- `@bharat-saas-kit/pg-rls` SQL migrations intentionally default to deny-all anonymous access; add narrowly scoped storefront policies only for intentionally public non-PII fields.
