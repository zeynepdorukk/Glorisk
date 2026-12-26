# Product roadmap: Glorisk as an AI-powered B2B platform

Glorisk is evolving from a country-risk map into an integrated,
AI-powered B2B SaaS platform with three core products sharing one
company data layer and one AI intelligence engine:

1. **Glo Risk** — global economic, geopolitical, regulatory, trade and
   country-risk intelligence.
2. **Profit AI** — product-level profitability analysis: margin
   leakage detection, pricing optimization, shipping costs,
   commissions, returns, inventory profitability.
3. **Commerce AI** — e-commerce operations automation: product
   management, catalog enrichment, marketplace integrations, workflow
   automation.

Architecture decisions behind this roadmap (hosting, backend,
database, AI, jobs, billing) are recorded in
[ARCHITECTURE.md](ARCHITECTURE.md). This document keeps the sequence,
dependencies and exit criteria.

## What exists today

- Glo Risk explorer: two-pillar risk map (210 countries), ranking,
  comparison, findings, methodology and source library, IMF WEO
  outlook, UN Comtrade TOTAL trade, US HTS + EU CN 2026 tariff
  lookup — all from versioned static datasets with per-figure source
  and date.
- Simulator: unit economics (landed cost, margin, ROI, payback,
  break-even, duty sensitivity) and an eight-section printable
  investment report.
- Market Analysis: product/audience/cost inputs analysed against
  income medians, regional markets, top import suppliers and
  cost-plus price scenarios, downloadable as a client-generated
  Excel (.xlsx) report.
- Guided first-use UX: 3-step banner, scorecard with grade and
  plain-language verdict, biggest-movers strip.

## The principle that does not bend

1. The user supplies the product's HS code; a sector label is not
   enough. The model never invents a tax, duty or fee rate.
2. Arithmetic runs in the tested deterministic engines
   (`riskModel`, `profitModel`, `marketAnalysis`). AI may interpret
   verified data around those numbers; it never computes them.
3. Every figure shows its **source and update date**, and every
   Profit AI figure states which cost components were supplied by
   the customer vs assumed.

## Shared foundation (all three products)

- **Unified company data layer** (Supabase Postgres, multi-tenant
  with RLS): organizations, products/variants, cost components,
  channels/listings, orders/fees, inventory, markets, HS codes,
  suppliers, and the exposure graph joining them.
- **AI intelligence engine:** provider-agnostic `AiProvider`
  abstraction (OpenAI first), grounded narrative generation with
  citations, evals, usage metering.
- **Jobs:** Postgres-backed queue first; Redis/BullMQ only when
  scale triggers are met (see ARCHITECTURE.md §7).

## Phases

**Phase 0 — Stabilize the data pipeline** *(critical path)*
Fix the daily refresh failure (IMF 403: retry/backoff, correct
headers, non-fatal per-dataset steps with last-good fallback so one
source cannot abort the whole refresh). Bump Actions to Node 22.
Bundle splitting pass. Shared dataset schemas (Zod) between ETL and
web. Sentry + privacy-friendly analytics.
*Exit:* 7 consecutive green daily refreshes.

**Phase 1 — Backend foundation**
Supabase project (region decided at creation for GDPR/KVKK);
TypeScript modular monolith API (Hono on Cloudflare Workers);
auth + organizations/RBAC; core schema (§5 of ARCHITECTURE.md);
ETL writes versioned datasets to Postgres (`dataset_versions`);
public explorer served from the API with the static JSON export as
fallback; frontend cut over to Cloudflare Pages; R2 buckets for
files. Entitlements modelled now, billing later.
*Exit:* signed-in user can create an org and save a market analysis
that persists server-side; public site unchanged for anonymous users.

**Phase 2 — Profit AI MVP**
Product catalog with real cost components (unit cost, freight,
commission %, return allowance, packaging); channel P&L table;
margin-leakage flags (fee spikes from settlement lines, return-heavy
SKUs, prices below the zero-profit floor); pricing scenarios from
the existing engine, now per product × channel. Ingestion: CSV
import wizard + manual entry (ADR-007). Server-side Excel/PDF
report generation (job queue, files in R2).
*Exit:* a company imports a CSV of 50 products and gets trustworthy
per-product margin and leakage answers with confidence labels.

**Phase 3 — Commerce AI MVP**
Catalog management UI; AI enrichment (titles, descriptions, tags,
translations from structured attributes — human-approved drafts);
Shopify connector (ADR-006): OAuth, product/price/inventory sync,
webhooks; CSV marketplace export for non-integrated channels.
*Exit:* enriched listings published to a Shopify dev store through
the approval workflow, with audit log and rollback.

**Phase 4 — Intelligence loop v1**
Exposure graph (product × market × supplier × HS); Glo Risk change
detection over dataset versions (band movers, tariff diffs, WEO
revisions); Profit AI impact recalculation per affected SKU;
Commerce AI action drafts (reprice, pause, supplier note) behind
the approval workflow. This is the three-product differentiator —
no competitor connects the three.
*Exit:* a simulated tariff change produces correct per-SKU impact
numbers and a draft action a user can approve end-to-end.

**Phase 5 — AI narrator & alerts**
Grounded report narratives (executive summary, risks, entry
checklist) in EN/TR via the `AiProvider` abstraction, with
numeric-fidelity evals; weekly watchlist digests; threshold alerts
per company exposure. HS-code suggestion assistant (human-confirmed).
*Exit:* eval suite passes (every number in generated text matches
its fact packet); per-org AI cost metering live.

**Phase 6 — Scale & commercialize**
Amazon SP-API and additional marketplaces (eBay, Trendyol,
Hepsiburada) behind the same connector interface; HS-level Comtrade
demand/competitors; WITS/TRAINS tariffs beyond the EU/US;
subnational income/demographics; semantic catalog search; consultant
API access; **Stripe billing** enforcing module entitlements
(Free explorer / Pro company / Team consultant / API).
*Exit:* paid plans live; alerts and reports run unattended within
metered budgets.

## Data sources in scope

World Bank WDI + WGI (live) · IMF WEO (pipeline fix in Phase 0) ·
UN Comtrade — TOTAL today, HS-level from Phase 6 · USITC HTS ·
EUR-Lex CN 2026 · EU Access2Markets · V-Dem/UCDP validation ·
WITS/UNCTAD TRAINS, OECD, national statistics (Phase 6 candidates,
each behind a license check).

## Risks and dependencies

- **Marketplace approvals** (Amazon especially) — mitigated by
  Shopify-first sequencing and CSV fallback.
- **Automation financial risk** — approvals, dry-run diffs, caps,
  rollback; no fully-autonomous mode in v1 of any connector.
- **Data quality** — Profit AI confidence labels; leakage flags only
  fire on supplied/settled fee data, never on assumptions.
- **LLM cost/fidelity** — metering, caching identical fact packets,
  template-first generation, eval gate before any prompt change ships.
- **Pipeline fragility** — Phase 0 precedes everything; event
  detection is only as good as dataset freshness.

## Open questions

- Supabase project region (EU vs US) — decide at Phase 1 creation.
- PDF engine on Workers vs a small container job — decide by Phase 2
  spike (XLSX needs no engine; PDF might).
- Pricing-model commission/fee schedule source of truth per
  marketplace (manual tables vs synced settlement data) — Phase 2.
- When does SEO justify revisiting the SPA-only frontend (ADR-002)?
