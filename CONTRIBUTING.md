# Contributing to bharat-saas-kit

Thanks for helping improve `bharat-saas-kit`!

## Local Development

Requires **Node.js 22+** (for `--experimental-strip-types` test/demo execution).

```bash
npm install
npm run typecheck
npm test
npm run demo
npm run pack:check
```

### Running PostgreSQL RLS Integration Tests

With Docker running:

```bash
docker compose up -d db
npm run test:pg
docker compose down -v
```

## Design Rules

- **Zero external runtime dependencies** across all packages (Node built-ins and workspace packages only).
- **Erasable TypeScript syntax only** (`"erasableSyntaxOnly": true` — no enums or parameter properties).
- **No floating-point money** — all INR calculations use safe integer paise.
- **Fail-closed security** — webhook verifiers reject missing secrets, malformed headers, case-altered Base64 signatures, and unauthenticated demo headers by default.
- **No real secrets, real phone numbers, or tenant data** in tests, SQL seeds, or examples.

## Release Checklist (Maintainers)

Before running `npm publish --workspaces`:

1. Decide the final npm scope (default `@bharat-saas-kit/*`, or re-scope to an existing org such as `@manthanankolekar/*` across `packages/*/package.json`, `packages/*/src`, `packages/*/test`, `examples/`, and `README.md`).
2. Add `repository`, `homepage`, and `bugs` URLs to each `packages/*/package.json` pointing to the live GitHub repository.
3. Bump versions and update `CHANGELOG.md`.
4. Confirm CI is green — including both `verify` and `pg-rls-integration` jobs.
5. Inspect tarballs via `npm run pack:check` (verify only `dist/`, `README.md`, and `packages/pg-rls/sql/` are included).
6. Publish with `npm publish --workspaces --access public` (prefer npm provenance via GitHub Actions OIDC).
