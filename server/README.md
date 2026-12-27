# Glorisk API

TypeScript modular monolith (Hono) implementing the backend modules
in [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md): Identity & Orgs,
Glo Risk, Profit AI, Commerce AI, AI Orchestration, Reports and
Approvals. Business logic lives in `src/modules/*/service.ts`;
HTTP handlers, validation and authz live in `routes.ts` +
`src/auth/*`. Deterministic engines (`riskModel`, `profitModel`,
`marketAnalysis`, `excelReport`) are imported unchanged from the
root `src/lib` — one source of truth for explorer and API.

## Run

```bash
npm install        # in server/
npm run dev        # tsx watch, port 8787 (PORT env overrides)
npm test           # vitest (in-process Hono client, no port needed)
npm run typecheck
```

Local dev auth: set `ALLOW_DEV_AUTH=1` (ignored in production) and
send `x-dev-user-id`, plus `x-dev-org-id` / `x-dev-role` headers.
Production auth expects a Supabase Bearer JWT (JWKS preferred,
`SUPABASE_JWT_SECRET` HS256 fallback) — see `src/auth/supabaseJwt.ts`.

## Environment

| Variable | Purpose |
|---|---|
| `PORT` | Listen port (default 8787) |
| `NODE_ENV` | `development` \| `test` \| `production` |
| `SUPABASE_URL` | Supabase project URL (JWT issuer/JWKS) |
| `SUPABASE_JWT_SECRET` | Legacy HS256 verification fallback |
| `ALLOW_DEV_AUTH=1` | Enable dev header auth (never in production) |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | AI provider (defaults to the deterministic fake when unset) |
| `AI_PROVIDER` | `auto` \| `openai` \| `fake` |
| `ENCRYPTION_KEY` | Base64 32-byte AES-GCM key for marketplace credentials |
| `CORS_ORIGINS` | Comma-separated browser origins allowed to call the API (e.g. the Vite dev URL or the Pages site) |

## CSV ingestion (Profit AI foundation)

Org-scoped, analyst-only workflow — nothing is written until the
confirm step, and invalid rows are always reported, never dropped:

- `GET /v1/orgs/:orgId/imports/datasets` — dataset definitions
  (products, variants, costs, inventory, sales) with canonical fields.
- `POST /v1/orgs/:orgId/imports/preview` `{dataset, csvText, mapping?}`
  — parses the CSV, auto-suggests column mapping from header aliases
  (overridable per request), validates every row, resolves
  product/variant references, and detects duplicates (in-file and
  against the database). Returns counts, per-row errors with line
  numbers, duplicates, and a `previewId` hash.
- `POST /v1/orgs/:orgId/imports/confirm`
  `{dataset, csvText, mapping?, previewId, mode}` — recomputes the
  preview server-side and requires the previewId to match.
  `mode=strict` (default) writes nothing while any row is invalid;
  `mode=partial` imports valid rows and returns every error and
  duplicate in the response. Sales rows group into orders with
  commission/shipping/refund financial lines.

Limits: 2 MB / 5,000 rows per file. See
`src/modules/ingestion/datasets.ts` for canonical columns and aliases.

## Status

Repositories sit behind the interfaces in `src/db/types.ts` with two
adapters: in-memory (tests + local dev, always available) and
Postgres (`src/db/pg.ts`, enabled when `DATABASE_URL` is set).
Postgres tenant operations run in transactions that set the JWT
claims and `SET LOCAL ROLE authenticated`, so RLS — not just
application filters — enforces org isolation. Organization creation
and invitation acceptance use the trusted connection path to write
the first owner/membership atomically; membership role changes are
also guarded by a database trigger (admins cannot grant or alter
owner, and the last owner is preserved). Confirmed imports run
in one transaction that claims the import-history row, writes all
rows, and records every invalid/duplicate row. Analyses, reports,
actions and storage still fall back to memory in the Postgres
wiring until their adapters land. Global datasets read from
Postgres tables when bound to a user, else from `public/data`.

Run the Postgres integration suite (embedded real PostgreSQL
binary over TCP, includes a full engine restart on the same
dataDir):

```bash
npm run test:integration
```

Shopify OAuth and PDF rendering return structured 501s until their
Phase 3/2 pieces land — no fake success states.
