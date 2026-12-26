# Architecture — Glorisk three-product platform

Status: **decisions finalized 2026-12-26.** This document records the
target architecture for Glorisk's evolution into an integrated,
AI-powered B2B SaaS platform with three core products sharing one
company data layer and one AI intelligence engine:

1. **Glo Risk** — global economic, geopolitical, regulatory, trade and
   country-risk intelligence.
2. **Profit AI** — product-level profitability: landed cost, shipping,
   marketplace commissions and fees, returns, margin-leakage detection,
   pricing optimization, inventory profitability.
3. **Commerce AI** — e-commerce operations automation: product/catalog
   management and enrichment, marketplace integrations, workflow
   automation with human approval.

The existing Glorisk functionality and data infrastructure are kept.
Nothing in this plan is a rewrite: the current static explorer becomes
the public face of Glo Risk, and its deterministic engines
(`riskModel`, `profitModel`, `marketAnalysis`) are reused as shared
packages by the backend.

For sequencing, exit criteria and risks, see
[PRODUCT_ROADMAP.md](PRODUCT_ROADMAP.md).

---

## 1. System as built today (verified 2026-12-26)

- **Frontend:** React 19 + Vite 7 SPA, plain JavaScript, Tailwind 4 +
  shadcn/Base-UI, Leaflet map, Recharts. URL-as-state views, lazy
  modals, custom EN/TR i18n. 134 Vitest tests.
- **Data:** No database. Node ETL scripts pull World Bank WDI/WGI
  (risk score), V-Dem/UCDP (validation), IMF WEO (outlook), UN
  Comtrade TOTAL (trade), USITC HTS + EU CN 2026 (tariffs);
  precompute scores; write 389 static JSON files (~6 MB) into
  `public/data/`. The browser fetches and memory-caches them.
- **Auth:** none. No accounts, API keys or secrets in the app.
  Persistence is one `localStorage` flag (dismissed guide).
- **Outputs:** browser print-to-PDF investment report; dependency-free
  client-side `.xlsx` writer for market analysis.
- **Deployment:** GitHub Pages via Actions on push to `main`; CI runs
  lint + test + build; a daily scheduled workflow rebuilds datasets.
- **Known incident:** the daily refresh has failed since 2026-12-20
  because the IMF DataMapper API returns HTTP 403 to GitHub runners
  and the pipeline aborts before committing any dataset. The live
  site serves the last good data. Fixing this is Phase 0.

## 2. Decision log

| # | Decision | Choice | Consequence / revisit trigger |
|---|---|---|---|
| ADR-001 | Hosting | **Supabase + Cloudflare** | Cloudflare Pages (web), Workers (API), R2 (files), DNS/WAF; Supabase (Postgres/Auth/Storage). One less vendor to learn than AWS. |
| ADR-002 | Frontend | **Keep React + Vite** | No Next.js rewrite. SSR/SEO is revisited only if organic acquisition becomes a primary channel. |
| ADR-003 | Backend | **TypeScript modular monolith** (Hono on Cloudflare Workers) | One deployable, clear module boundaries (see §4). Revisit if a workload needs Node-only APIs (e.g. headless-Chrome PDF) — then that one job moves to a container, the monolith stays. |
| ADR-004 | Database & auth | **Supabase** (Postgres + Auth + RLS) | Managed Postgres gives tenancy isolation via row-level security from day one; auth (email/Google) included. |
| ADR-005 | File storage | **Cloudflare R2** | Generated reports, CSV imports, product images. S3-compatible, no egress fees. |
| ADR-006 | Marketplace first | **Shopify** | Cleanest OAuth + webhooks + API maturity. Amazon SP-API later (approval timeline is unpredictable). |
| ADR-007 | Data ingestion first | **CSV + manual entry** | Profit AI works before any connector exists; connectors enrich, they don't gate. |
| ADR-008 | AI provider | **OpenAI API behind a provider-agnostic abstraction** | Domain code depends on our `AiProvider` interface only; swapping models/providers touches one adapter. Keys server-side only. |
| ADR-009 | Background jobs | **Postgres-backed job queue first** (see §7) | No Redis until explicit triggers are met. |
| ADR-010 | Billing | **Stripe, later phase** | Entitlements (`plan`, module flags) are modelled in the schema from Phase 1 so billing bolts on without a migration rewrite. |

## 3. Target system

```mermaid
flowchart TB
    subgraph Cloudflare
        Pages[Pages — React/Vite web app]
        Workers[Workers — API + job runner]
        R2[(R2 — reports, imports, images)]
    end
    subgraph Supabase
        PG[(Postgres — unified company data layer)]
        Auth[Auth + RLS]
    end
    subgraph External
        Shopify[Shopify API/webhooks]
        OpenAI[OpenAI API via AiProvider]
        Sources[WB · IMF · Comtrade · USITC · EUR-Lex]
        Stripe[Stripe — later phase]
    end
    Pages --> Workers
    Workers --> PG
    Workers --> Auth
    Workers --> R2
    Workers --> OpenAI
    Workers --> Shopify
    Workers -. scheduled ETL & alerts .-> Sources
    Workers -. later .-> Stripe
```

## 4. Modules and boundaries

| Module | Responsibility | Builds on |
|---|---|---|
| **Glo Risk** | Datasets, scores, change detection (band movers, tariff diffs, WEO revisions), watchlists/alerts | Current ETL + `riskModel` |
| **Profit AI** | Per-product/channel P&L from real cost components; leakage flags (fee spikes, return-heavy SKUs, below-cost prices); pricing scenarios | `profitModel`, `marketAnalysis` |
| **Commerce AI** | Catalog, AI enrichment (titles/descriptions/tags/translations), Shopify sync, automation drafts | HS picker, entry modes |
| **AI Engine** | Provider-agnostic LLM adapter, prompt templates, grounding/citation rules, evals, usage metering | New (Phase 3/5) |
| **Identity/Orgs** | Supabase Auth, organizations, roles (owner/analyst/viewer), entitlements | New (Phase 1) |
| **Shared data layer** | Multi-tenant Postgres schema below; the exposure graph joins all three products | New (Phase 1) |

Dependency rules:

- Deterministic engines (`riskModel`, `profitModel`, `marketAnalysis`)
  are **pure TypeScript with no UI or network imports**, shared by the
  ETL, the API and the browser. They already follow this shape.
- The AI engine **never computes numbers**. It receives computed
  facts and writes narrative; every numeric claim in its output must
  cite a fact ID from the input packet (enforced by eval tests).
- Commerce automation is **draft → approve → execute** with an audit
  log and rollback. No silent repricing, ever.

## 5. Unified company data layer (core entities)

Tenancy: every tenant-owned table carries `org_id` and is protected by
Postgres row-level security. Core entities:

- **Identity:** `organizations`, `memberships` (role per org),
  `entitlements` (plan + module flags; Stripe fills these later).
- **Catalog:** `products`, `variants`, `channels`, `listings`
  (product × channel, external IDs, sync state).
- **Costs & sales:** `cost_components` (unit cost, freight mode/rate,
  packaging), `fee_schedules` (marketplace × category commissions,
  payment/shipping/return fees), `orders`, `order_lines`,
  `settlement_lines` (actual fees), `inventory_snapshots`,
  `returns`. CSV/manual ingestion in Phase 2; Shopify sync from
  Phase 3.
- **Markets & exposure:** `markets` (country), `hs_codes`,
  `suppliers`, `exposure_links` (product × market × supplier × HS) —
  the join that lets a risk event find affected SKUs.
- **Intelligence:** `dataset_versions` (source, vintage, retrieved_at,
  row counts, verification status), `risk_scores`, `outlook_series`,
  `trade_flows`, `tariffs` (growing beyond EU/US in Phase 6),
  `signals` (detected changes), `analyses` (saved market analyses,
  versioned), `actions` (Commerce AI drafts + approvals + audit),
  `reports` / `report_versions` (files in R2), `ai_runs` (provider,
  model, prompt version, tokens, cost, fact packet hash).
- **Platform:** `jobs` (see §7), `audit_log`.

## 6. The intelligence loop

```text
Glo Risk detects: tariff line changed / risk band jumped / WEO revised
  → exposure_links find affected products & markets
  → Profit AI recomputes landed cost, margin, leakage with new inputs
  → Commerce AI drafts actions (reprice, pause listing, supplier note)
  → human approves → connector executes → audit_log + rollback path
```

## 7. Background jobs — simplest reliable first

Start with a **Postgres-backed queue**: a `jobs` table
(`kind, payload, status, attempts, run_after, locked_at`) claimed with
`SELECT … FOR UPDATE SKIP LOCKED` by a small runner invoked on a
schedule (Workers Cron Trigger / Supabase `pg_cron`). This handles
ETL refreshes, report generation, CSV imports and Shopify sync
retries with zero extra infrastructure, transactional enqueueing, and
inspectable state in SQL.

Introduce **Redis/BullMQ** (or Cloudflare Queues) only when at least
one trigger fires: sustained > ~10 jobs/min, need for delayed/
prioritised jobs, concurrent AI generation at scale, or a second
worker process that must scale independently. The `jobs` table makes
that migration mechanical because producers already write rows, not
queue-specific calls.

## 8. AI abstraction

```ts
interface AiProvider {
  complete(request: {
    system: string;              // versioned prompt template
    facts: Fact[];               // computed, cited inputs only
    instructions: string[];
  }): Promise<{ text: string; citations: string[]; usage: Usage }>;
}
```

- One adapter (`OpenAIAdapter`) in Phase 5; domain modules never
  import provider SDKs or types.
- Prompt templates are versioned with eval golden sets: for a fixed
  fact packet, the narrative must reproduce every number exactly.
- Metering per org/plan (`ai_runs`); cache identical fact packets.

## 9. Security

- Supabase RLS on every tenant table; API always scopes by verified
  `org_id` from the session — never from client input.
- Marketplace tokens (Shopify) stored encrypted at rest, per-org,
  rotatable, never exposed to the browser.
- All secrets (OpenAI, Shopify, DB) live in Cloudflare Workers
  secrets / Supabase env — never in the client bundle.
- GDPR/KVKK: data-residency choice at Supabase project creation,
  export/delete endpoints per org, audit log retained with reports.

## 10. Environments & deployment topology

| Env | Web | API | Data |
|---|---|---|---|
| dev | Vite local / Pages preview | Workers dev | Supabase branch or local stack |
| staging | Cloudflare Pages preview deployments | Workers staging | Supabase staging project |
| prod | Cloudflare Pages (custom domain) | Workers prod | Supabase prod; R2 buckets per env |

GitHub Pages remains the production host until the Phase 1 cutover;
afterwards it is retired, not run in parallel.

## 11. Risks carried forward

Daily-refresh fragility (Phase 0), marketplace API approvals
(Amazon later, Shopify first), automation financial risk (approvals +
rollback), garbage-in profitability (confidence labels on every
Profit AI figure), LLM cost drift (metering + template-first
generation), and scope: three products ship strictly in the roadmap
order so the data layer proves itself before automation grows.
