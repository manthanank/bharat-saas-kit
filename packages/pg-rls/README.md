# @bharat-saas-kit/pg-rls

Hardened PostgreSQL / Supabase multi-tenant Row-Level Security (RLS) SQL blueprints and typed `withRlsContext()` transaction helper (zero runtime dependency on `pg`).

## Install

```bash
npm install @bharat-saas-kit/pg-rls
```

## Bundled SQL Migrations

Apply in order via `psql`, Supabase migrations, or `loadSqlMigration()`:

1. `sql/0001_helpers.sql` — `app` & `private` schemas, dual JWT + transaction-local GUC helpers (`current_user_id()`, `current_tenant_id()`, `current_role_code()`), `app.ist_business_date()`, `private.touch_updated_at()`.
2. `sql/0002_tenancy_queue.sql` — `bsk_tenants`, `bsk_tenant_members`, `bsk_daily_counters`, `bsk_orders`, `bsk_webhook_events`, `bsk_outbox_entries`, `bsk_audit_logs`, `FORCE ROW LEVEL SECURITY`, non-recursive `private.has_tenant_role()`, `security_invoker = true` public view hiding `upi_vpa`, and append-only audit policies.
3. `sql/0003_atomic_rpcs.sql` — `bsk_confirm_upi_payment` (idempotent `event_id`, `FOR UPDATE`, exact integer paise, atomic IST token counter), `bsk_expire_stale_orders`, and `bsk_claim_outbox_batch` (`FOR UPDATE SKIP LOCKED`).

## Usage

```ts
import { Pool } from "pg";
import { withRlsContext, listSqlMigrations, loadSqlMigration } from "@bharat-saas-kit/pg-rls";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();
try {
  const orders = await withRlsContext(
    client,
    { userId: session.userId, tenantId: session.tenantId, role: session.role },
    async (tx) => (await tx.query("SELECT id, token_number, status FROM public.bsk_orders")).rows,
  );
} finally {
  client.release();
}

// Programmatically load SQL templates
for (const file of listSqlMigrations()) {
  const sql = loadSqlMigration(file);
  // run against your migration runner
}
```

## Integration Verification

Run the bundled Postgres verification script against an ephemeral `postgres:16-alpine` container:

```bash
docker compose up -d db
npm run test:pg
docker compose down -v
```

> **Note:** On multi-tenant storefronts that need anonymous branding reads without auth, add a narrowly scoped `SELECT` policy on `bsk_tenants` (or read via a server endpoint projecting `bsk_tenants_public`) — by default every table denies anonymous reads.

## License

MIT
