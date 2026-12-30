import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  listSqlMigrations,
  loadSqlMigration,
  validateRlsContext,
  withRlsContext,
} from "@bharat-saas-kit/pg-rls";

describe("@bharat-saas-kit/pg-rls", () => {
  it("bundles hardened SQL migrations with FORCE RLS, search_path, and SKIP LOCKED", () => {
    const files = listSqlMigrations();
    assert.deepEqual(files, [
      "0001_helpers.sql",
      "0002_tenancy_queue.sql",
      "0003_atomic_rpcs.sql",
    ]);

    const helpers = loadSqlMigration("0001_helpers.sql");
    assert.match(helpers, /Asia\/Kolkata/);
    assert.match(helpers, /set search_path = ''/);

    const tenancy = loadSqlMigration("0002_tenancy_queue.sql");
    assert.match(tenancy, /force row level security/);
    assert.match(tenancy, /security_invoker = true/);

    const rpcs = loadSqlMigration("0003_atomic_rpcs.sql");
    assert.match(rpcs, /for update skip locked/);
    assert.match(rpcs, /coalesce\(p_limit, 20\)/);
    assert.match(rpcs, /AMOUNT_MISMATCH/);

    assert.throws(() => loadSqlMigration("../package.json"));
  });

  it("wraps callbacks in BEGIN / set_config / COMMIT and rolls back on error", async () => {
    const calls: Array<{ text: string; values?: unknown[] }> = [];
    const client = {
      async query(text: string, values?: unknown[]) {
        calls.push({ text, values });
        return { rows: [] };
      },
    };

    const userId = "11111111-1111-4111-8111-111111111111";
    const tenantId = "22222222-2222-4222-8222-222222222222";

    const val = await withRlsContext(client, { userId, tenantId, role: "owner" }, async (tx) => {
      await tx.query("SELECT 1");
      return 42;
    });
    assert.equal(val, 42);
    assert.equal(calls[0]?.text, "BEGIN");
    assert.equal(calls[1]?.values?.[0], userId);
    assert.equal(calls[2]?.values?.[0], "OWNER");
    assert.equal(calls[3]?.values?.[0], tenantId);
    assert.equal(calls.at(-1)?.text, "COMMIT");

    calls.length = 0;
    await assert.rejects(
      () =>
        withRlsContext(client, { userId, role: "STAFF" }, async () => {
          throw new Error("boom");
        }),
      /boom/,
    );
    assert.equal(calls.at(-1)?.text, "ROLLBACK");
  });

  it("validates UUIDs and role codes strictly", () => {
    assert.throws(() => validateRlsContext({ userId: "not-a-uuid", role: "OWNER" }));
    assert.throws(() =>
      validateRlsContext({
        userId: "11111111-1111-4111-8111-111111111111",
        role: "OWNER'; DROP TABLE--",
      }),
    );
  });
});
