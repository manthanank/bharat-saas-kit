import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

export interface SqlQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface RlsContext {
  userId: string;
  tenantId?: string;
  role: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_REGEX = /^[A-Z][A-Z0-9_]{1,31}$/;

/**
 * Validates RLS transaction claims before passing them to `set_config(..., true)`.
 */
export function validateRlsContext(ctx: RlsContext): RlsContext {
  if (!UUID_REGEX.test(ctx.userId)) {
    throw new Error(`Invalid RLS userId UUID: '${ctx.userId}'`);
  }
  if (ctx.tenantId != null && !UUID_REGEX.test(ctx.tenantId)) {
    throw new Error(`Invalid RLS tenantId UUID: '${ctx.tenantId}'`);
  }
  const normalizedRole = ctx.role.trim().toUpperCase();
  if (!ROLE_REGEX.test(normalizedRole)) {
    throw new Error(`Invalid RLS role code: '${ctx.role}'`);
  }
  return { userId: ctx.userId, tenantId: ctx.tenantId, role: normalizedRole };
}

/**
 * Executes `fn` inside a PostgreSQL transaction scoped with transaction-local
 * `set_config('app.*', ..., true)` settings so RLS policies apply safely even
 * over pooled connections (PgBouncer / Supavisor transaction mode).
 */
export async function withRlsContext<T>(
  client: SqlQueryable,
  context: RlsContext,
  fn: (tx: SqlQueryable) => Promise<T>,
): Promise<T> {
  const ctx = validateRlsContext(context);
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [ctx.userId]);
    await client.query("SELECT set_config('app.current_user_role', $1, true)", [ctx.role]);
    if (ctx.tenantId) {
      await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [ctx.tenantId]);
    }
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

const SQL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "sql");

/** Lists bundled migration SQL filenames in deterministic execution order. */
export function listSqlMigrations(): string[] {
  return readdirSync(SQL_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

/** Reads a bundled SQL migration file by name. */
export function loadSqlMigration(filename: string): string {
  const available = listSqlMigrations();
  if (!available.includes(filename)) {
    throw new Error(`Unknown SQL migration '${filename}'. Available: ${available.join(", ")}`);
  }
  return readFileSync(path.join(SQL_DIR, filename), "utf8");
}
