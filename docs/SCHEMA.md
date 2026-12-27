# Unified PostgreSQL schema (Supabase)

Status: **implemented as migrations, not yet applied to a hosted
project** (Phase 1, 2026-12-26). Decisions and rationale:
[ARCHITECTURE.md](ARCHITECTURE.md). Sequencing:
[PRODUCT_ROADMAP.md](PRODUCT_ROADMAP.md).

## Migrations

| File | Contents |
|---|---|
| `supabase/migrations/20261226120000_core_schema.sql` | Types, 28 tables, constraints, indexes, `updated_at`/audit/transition triggers, `handle_new_user` |
| `supabase/migrations/20261226120100_rls_policies.sql` | RLS helpers (`is_org_member`, `has_org_role`, `shares_org_with`), policies, grants |
| `supabase/migrations/20261226120200_imports_and_constraints.sql` | `imports` history table + policies, audit-insert policy, cost/inventory natural-key unique indexes |
| `supabase/migrations/20261226120300_invitations.sql` | `invitations` (token-hash only, pending-unique email per org) + admin-gated policies |
| `supabase/migrations/20261226120400_org_isolation_hardening.sql` | Trusted org bootstrap (drops direct client org inserts), membership role-hierarchy/last-owner trigger, actor+org-scoped audit inserts |
| `supabase/tests/_local_stubs.sql` | Vanilla-Postgres-only stub `auth` schema + roles for local validation. **Never run on hosted Supabase.** |
| `supabase/tests/schema_validation.sql` | Persona assertions (owner/analyst/viewer/anon) |
| `supabase/tests/run-validation.mjs` | PGlite harness — `npm run test:schema` |

Conventions: `uuid` PKs (`gen_random_uuid()`), `timestamptz`
timestamps, money `numeric(14,2)` + ISO `char(3)` currency, rates as
percents unless the column says otherwise, `updated_at` maintained
by trigger on every mutable table.

## Tenancy model

Two table classes:

- **Tenant tables** carry `org_id` and are isolated by RLS. Access
  helpers are `SECURITY DEFINER` functions reading `memberships`
  directly (no recursive RLS): `is_org_member(org)`,
  `has_org_role(org, min_role)` with hierarchy
  **viewer < analyst < admin < owner**, and `shares_org_with(user)`
  for profile visibility.
- **Global tables** (no `org_id`): `markets`, `hs_codes`,
  `dataset_versions`, `risk_scores`, `outlook_indicators`,
  `outlook_series`, `trade_flows`, `tariffs`. Readable by `anon` +
  `authenticated` (the public explorer); writable only by
  `service_role` (no client write policies exist).

## Roles and permissions

| Action | viewer | analyst | admin | owner |
|---|:--:|:--:|:--:|:--:|
| Read org data | ✓ | ✓ | ✓ | ✓ |
| Create/edit products, costs, listings, analyses, reports, action drafts | | ✓ | ✓ | ✓ |
| Delete tenant rows | | | ✓ | ✓ |
| Manage members, channels, org settings | | | ✓ | ✓ |
| Approve/reject actions, execute approved actions | | | ✓ | ✓ |
| Delete organization | | | | ✓ |
| Read audit log | | | ✓ | ✓ |

Updates re-test the role in `WITH CHECK`, so a row cannot be moved
into another org. A membership trigger enforces the same hierarchy on
memberships: admins can manage roles up to admin, only owners can
grant/change/remove owner memberships, and the last owner can never
leave or be demoted. Organizations are created together with their
first owner through the trusted server path (clients have no direct
insert policy). `actions` additionally enforces its state machine
in a `BEFORE` trigger (`draft → pending_approval → approved/rejected
→ executing → executed/failed`, terminal states locked), stamps
`decided_by/decided_at` on decisions, and requires new actions to
start as drafts. Sensitive tables (`actions`, `memberships`,
`organizations`, `sales_channels`) write append-only `audit_log`
rows via a definer trigger; authenticated callers may only append
audit rows attributed to themselves in an org they belong to, and
cannot read the log unless they are an org admin.

## Table catalogue

**Identity:** `organizations` (slug unique, `archived_at` soft
archive) · `profiles` (1:1 with `auth.users`, created by trigger) ·
`memberships` (PK `org_id+user_id`) · `invitations` (email + role,
SHA-256 token hash only, 7-day expiry, one pending per email/org;
acceptance is a trusted server operation after token+email checks).

**Reference (global):** `markets` (ISO3 unique, region/income/coords)
· `hs_codes` (`system` HS/CN/HTS + `code` unique, self-FK parent) ·
`dataset_versions` (`source+vintage` unique, status, row counts,
checksum) · `risk_scores` (per version × market; composite/pillars
0–100, band, grade A–E, rank, percentile, trajectory jsonb) ·
`outlook_indicators` (seeded with the 9 WEO series) ·
`outlook_series` · `trade_flows` (TOTAL rows carry `hs_code_id =
NULL`; HS-level rows join `hs_codes`) · `tariffs` (regime + rate
expression preserved as text, `ad_valorem_rate` only when purely
ad valorem).

**Tenant catalog & sales:** `products` (partial unique SKU per org) ·
`product_variants` (attributes jsonb) · `cost_components` (kind ×
basis `per_unit/per_kg/per_order/percent_revenue`, amount ≥ 0,
effective dating) · `fee_schedules` (channel × category, rate % and/or
fixed, effective dating) · `sales_channels` (kind incl. `shopify`,
**ciphertext-only** credentials) · `listings` (per channel, unique
external id per org+channel) · `orders`/`order_lines` ·
`financial_lines` (settlement reality: positive = deducted,
negative = credit) · `inventory_snapshots`.

**Exposure:** `suppliers` (per org, optional market) ·
`exposure_links` (product × market × supplier × HS × role
`sell_into|source_from`; expression unique index so NULL supplier/HS
still dedupes) — the join behind the intelligence loop.

**Outputs & workflow:** `analyses` (input/result jsonb snapshots,
optionally pinned to a `dataset_version_id`) · `reports` (R2
`storage_bucket`+`storage_key`, `ready` requires a key) · `actions`
(approval workflow above) · `audit_log` · `jobs` (Postgres-backed
queue from ADR-009: `queued` partial index on `run_after`, attempts
capped by check constraint; only `service_role` writes jobs) ·
`imports` (persisted import history: dataset/mode/preview hash,
mapping, row counts, imported counts, and every invalid/duplicate
row as jsonb; `unique(org_id, preview_id)` plus the claim row lock
serialize concurrent confirmations of the same preview).

## Integrity highlights

- Money/quantity/rates bounded by `CHECK`s (costs ≥ 0, quantities
  > 0, rates 0–100%, scores 0–100, grades A–E, date ranges ordered).
- Partial unique indexes for nullable natural keys (SKU, external
  IDs) — plain `UNIQUE` would let unlimited NULL duplicates through.
- FK `ON DELETE` is deliberate: catalog children cascade with their
  product; prices/listings `SET NULL` on variant delete; reference
  joins (`markets`, `hs_codes`) restrict or cascade by dataset type.
- Indexes on every FK pair plus the query paths: membership lookup,
  org timelines (`org_id, created_at desc`), exposure lookups,
  trade/tariff lookups, job claiming.

## Validation

```bash
npm run test:schema   # PGlite (real Postgres, in-process)
```

Runs stubs → all migrations → persona assertions and currently
passes: **30 public tables, 92 RLS policies**. Assertions cover
cross-org invisibility (0-row updates), viewer/analyst write denial,
admin-only deletes and audit visibility, admin privilege-escalation
denial (owner role/last-owner guard), self-scoped audit inserts,
trusted-only org creation, SKU/check-constraint violations, the full
action lifecycle with trigger-stamped decider, anon access limited
to global tables, and authenticated writes to global tables being
denied. On a hosted Supabase project, apply the
migrations with the Supabase CLI instead and skip the stubs file.

## Deliberately not yet included

Entitlement columns beyond `organizations` (Stripe fields land with
billing, Phase 6, but the `entitlements` concept is reserved in the
roadmap), multi-step approvals (single decider in v1), token
encryption implementation (ciphertext columns + key-id are ready;
the API layer owns encrypt/decrypt), and dataset import jobs (the
ETL-to-Postgres writer is Phase 1 work; the schema already accepts
the current JSON datasets row-for-row).
