# bharat-saas-kit

**Docs & Overview:** https://bharat-saas-kit.vercel.app · **Case Study:** https://manthanank.dev/projects/bharat-saas-kit

Zero-runtime-dependency TypeScript monorepo extracting battle-tested patterns for **India-first multi-tenant SaaS** — integer-paise INR/GST math, deterministic IST scheduling, crypto/nonces/geofencing, exact-amount UPI webhooks, WhatsApp outbox/fallbacks, role-gated state machines, offline-first sync queues, and PostgreSQL/Supabase RLS blueprints.

## Packages

| Package | Purpose | Runtime Deps |
| --- | --- | --- |
| [`@bharat-saas-kit/money`](./packages/money) | Integer-paise INR formatting (`en-IN` lakh/crore), strict decimal-string rupee parsing (no float drift), exclusive/inclusive GST with exact CGST + SGST split, CSV formula-injection escaping | None |
| [`@bharat-saas-kit/ist`](./packages/ist) | Pure epoch `Asia/Kolkata` (UTC+05:30) math — zero host-TZ quirks, business date `YYYY-MM-DD`, quiet hours (overnight + same-day), store operating hours, T-3d/T-1d reminders, live countdowns | None |
| [`@bharat-saas-kit/crypto`](./packages/crypto) | Case-sensitive constant-time Base64 & hex checks, `scrypt` password/PIN hashing, rotating HMAC QR/table nonces (expired vs forged), signed scoped tokens, AES-256-GCM PII encryption with key rotation, blind indexing, sliding-window rate limiter, Haversine geofencing | None (`node:crypto`) |
| [`@bharat-saas-kit/upi`](./packages/upi) | NPCI exact-amount UPI intent URI (`mode=02`), Razorpay QR / Cashfree order request builders, fail-closed raw-body HMAC-SHA256 webhook verification (Razorpay hex, Cashfree case-sensitive Base64, replay-protected demo mode) | Workspace only |
| [`@bharat-saas-kit/whatsapp`](./packages/whatsapp) | Meta Cloud API `X-Hub-Signature-256` raw-body verification, challenge token check, extensible two-way command parser (`YES`/`SKIP`), opt-in-guarded `wa.me` fallbacks, quiet-hours-aware HMAC-signed durable outbox with exponential backoff & DLQ | Workspace only |
| [`@bharat-saas-kit/state`](./packages/state) | Generic declarative role-gated state-machine engine, presets for KDS order lifecycle and human-in-the-loop approval workflows, plus an atomic in-memory IST daily token queue mirroring the SQL RPC | Workspace only |
| [`@bharat-saas-kit/sync`](./packages/sync) | Browser- and Node-safe offline mutation outbox (`IndexedDB` + memory adapters), tenant-scoped FIFO flush with stale-lock recovery, exponential backoff, conflict resolution (`manual`/`server-wins`/`client-wins`/`last-write-wins`), and server idempotency replay ledger | Workspace only |
| [`@bharat-saas-kit/pg-rls`](./packages/pg-rls) | Hardened SQL templates (`0001_helpers.sql`, `0002_tenancy_queue.sql`, `0003_atomic_rpcs.sql`) supporting both **Supabase JWT** and **vanilla Postgres `SET LOCAL` GUCs**, `FORCE ROW LEVEL SECURITY`, non-recursive role checks, `FOR UPDATE SKIP LOCKED` outbox claiming, and `withRlsContext()` | None |

## Quick Start

Requires **Node.js 22+** to run TypeScript test/demo scripts directly via `--experimental-strip-types` (built `dist/` artifacts target Node 20+).

```bash
npm install
npm run build
npm test
npm run demo
npm run pack:check
```

To verify PostgreSQL RLS policies and atomic RPCs against an ephemeral `postgres:16-alpine` container:

```bash
docker compose up -d db
npm run test:pg
docker compose down -v
```

See [CONTRIBUTING.md](./CONTRIBUTING.md), [SECURITY.md](./SECURITY.md), and [CHANGELOG.md](./CHANGELOG.md) for development rules, release checklist, and vulnerability reporting.

## Security Guarantees

- **Zero floating-point currency:** Every bill, GST split, and webhook comparison uses safe integer paise. Strict decimal parsing rejects negative amounts, `NaN`, scientific notation, and 3+ decimal places instead of silently truncating.
- **Exact raw-body HMAC verification:** Cashfree signatures compare Base64 case-sensitively; Razorpay and Meta Cloud API verify decoded hex digests in constant time; demo webhook headers fail closed (`403`) unless explicitly opted in.
- **Tenant isolation by default:** `FORCE ROW LEVEL SECURITY`, `set search_path = ''` on every helper/RPC, `security_invoker = true` public views hiding `upi_vpa`, append-only audit logs, and zero client access to webhook event logs.
- **Opt-in messaging guard:** Promotional `wa.me` links return `null` unless `optIn === true`, and outbound webhooks automatically defer past IST quiet hours.

## Example Output

Run `npm run demo` to execute [`examples/full-flow-demo/demo.ts`](./examples/full-flow-demo/demo.ts) end-to-end across all 8 packages using synthetic data:
1. Rotating table QR nonce + Haversine geofence check
2. Integer-paise GST calculation + exact CGST/SGST split
3. NPCI dynamic UPI intent URI (`am=126.00`, `mode=02`)
4. Case-sensitive Cashfree webhook signing, verification & atomic IST token assignment
5. Role-gated order transition checks
6. AES-256-GCM PII encryption + normalized phone blind index
7. Quiet-hours-aware outbox dispatch, command parsing & opt-in promo guard
8. Offline mutation enqueue, reconnect flush & tenant-scoped idempotent replay ledger

## License

MIT — © 2026 Manthan Ankolekar
