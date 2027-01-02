# Changelog

All notable changes to `bharat-saas-kit` are documented in this file.

## [Unreleased]

### Added
- `@bharat-saas-kit/sync`: zero-dependency, browser- and Node-safe offline mutation outbox (`createSyncQueue`), structural `IndexedDB` and deep-cloning memory storage adapters, strict `tenantId` isolation, stale `in_flight` lock recovery, IST timestamping, exponential backoff with optional jitter & `Retry-After` cap, conflict resolution strategies (`manual`, `server-wins`, `client-wins`, `last-write-wins`), and server-side idempotency replay ledger (`createIdempotencyLedger` + `checkOptimisticVersion`).

## [0.1.0] - 2026-12-30

### Added
- Initial monorepo release with 7 zero-runtime-dependency workspace packages:
  - `@bharat-saas-kit/money`: integer-paise INR formatting, strict decimal-string rupee parsing, GST (CGST/SGST) math, CSV injection escaping.
  - `@bharat-saas-kit/ist`: pure epoch `Asia/Kolkata` helpers, quiet hours, operating hours, T-3d/T-1d reminders, live countdowns.
  - `@bharat-saas-kit/crypto`: constant-time Base64/hex comparisons, `scrypt` password/PIN hashing, rotating HMAC QR nonces, scoped tokens, AES-256-GCM keyring PII encryption, E.164 blind index, rate limiter factory, Haversine geofencing.
  - `@bharat-saas-kit/upi`: NPCI dynamic UPI URI (`mode=02`), Razorpay/Cashfree request specs, fail-closed raw-body webhook verifier.
  - `@bharat-saas-kit/whatsapp`: Meta Cloud API HMAC-SHA256 verification, two-way command parser, opt-in-guarded `wa.me` links, quiet-hours-aware durable outbox + DLQ dispatcher.
  - `@bharat-saas-kit/state`: role-gated state machine engine, KDS order & approval workflow presets, atomic in-memory IST daily token queue simulator.
  - `@bharat-saas-kit/pg-rls`: PostgreSQL/Supabase RLS SQL migrations (`0001_helpers.sql`, `0002_tenancy_queue.sql`, `0003_atomic_rpcs.sql`), `withRlsContext()`, and `verify_rls.sql` integration suite.
- End-to-end demo (`examples/full-flow-demo/demo.ts`), per-package READMEs, Docker Compose Postgres setup, and GitHub Actions CI.
