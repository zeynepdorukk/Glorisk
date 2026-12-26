-- Glorisk core schema — unified company data layer (Phase 1 foundation)
-- Two groups of tables:
--   * tenant tables carry org_id and are protected by RLS (policies in
--     20261226120100_rls_policies.sql);
--   * global/reference tables (markets, HS codes, dataset versions and
--     the datasets built from them) have no org_id and are read-only
--     for clients; only the ETL/service role writes them.
-- Conventions: uuid primary keys, timestamptz timestamps, money as
-- numeric(14,2) + ISO currency code, rates as numeric percentages
-- unless the column name says otherwise.

-- ---------------------------------------------------------------- types

create type public.org_role as enum ('owner', 'admin', 'analyst', 'viewer');
create type public.confidence_level as enum ('high', 'medium', 'low');
create type public.dataset_status as enum ('staging', 'published', 'failed');
create type public.analysis_status as enum ('draft', 'finalized', 'archived');
create type public.report_status as enum ('generating', 'ready', 'failed');
create type public.action_status as enum (
  'draft', 'pending_approval', 'approved', 'rejected',
  'executing', 'executed', 'failed', 'cancelled'
);
create type public.job_status as enum ('queued', 'running', 'succeeded', 'failed', 'cancelled');
create type public.flow_direction as enum ('exports', 'imports');

-- ------------------------------------------------------------- identity

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) > 0),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]*$'),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One row per Supabase Auth user. Created by handle_new_user() below.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  avatar_url text,
  locale text not null default 'en' check (char_length(locale) between 2 and 10),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.memberships (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.org_role not null default 'viewer',
  invited_email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

create index memberships_user_id_idx on public.memberships (user_id);

-- ------------------------------------------------- global reference data

create table public.markets (
  id uuid primary key default gen_random_uuid(),
  iso3 text not null unique check (iso3 ~ '^[A-Z]{3}$'),
  iso2 text unique check (iso2 is null or iso2 ~ '^[A-Z]{2}$'),
  name text not null check (char_length(btrim(name)) > 0),
  region text,
  income_level text,
  latitude numeric(9, 6) check (latitude is null or latitude between -90 and 90),
  longitude numeric(9, 6) check (longitude is null or longitude between -180 and 180),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index markets_region_idx on public.markets (region);

create table public.hs_codes (
  id uuid primary key default gen_random_uuid(),
  system text not null check (system in ('HS', 'CN', 'HTS')),
  code text not null check (char_length(code) > 0),
  description text,
  parent_id uuid references public.hs_codes (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (system, code)
);

-- ------------------------------------------------------------ suppliers

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) > 0),
  market_id uuid references public.markets (id) on delete set null,
  contact_email text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index suppliers_org_name_idx on public.suppliers (org_id, lower(name));
create index suppliers_org_id_idx on public.suppliers (org_id);

-- -------------------------------------------------------------- catalog

create table public.products (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) > 0),
  sku text,
  product_type text,
  description text,
  hs_code_id uuid references public.hs_codes (id) on delete set null,
  status text not null default 'active' check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index products_org_sku_idx on public.products (org_id, sku) where sku is not null;
create index products_org_id_idx on public.products (org_id, created_at desc);

create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  sku text,
  name text,
  attributes jsonb not null default '{}'::jsonb check (jsonb_typeof(attributes) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index variants_org_sku_idx on public.product_variants (org_id, sku) where sku is not null;
create index variants_product_id_idx on public.product_variants (product_id);

-- -------------------------------------------------------- costs and fees

create table public.cost_components (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  variant_id uuid references public.product_variants (id) on delete cascade,
  kind text not null check (kind in ('unit_cost', 'freight', 'packaging', 'other')),
  basis text not null default 'per_unit'
    check (basis in ('per_unit', 'per_kg', 'per_order', 'percent_revenue')),
  amount numeric(14, 4) not null check (amount >= 0),
  basis_value numeric(14, 4) check (basis_value is null or basis_value >= 0),
  currency char(3) not null default 'USD',
  effective_from date not null default CURRENT_DATE,
  effective_to date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (effective_to is null or effective_to >= effective_from)
);

create index cost_components_org_product_idx on public.cost_components (org_id, product_id, kind);

create table public.fee_schedules (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  channel_kind text not null default 'manual',
  marketplace_category text,
  fee_type text not null check (fee_type in ('commission', 'payment_fee', 'shipping_fee', 'return_fee', 'other')),
  rate_percent numeric(7, 4) check (rate_percent is null or rate_percent between 0 and 100),
  fixed_amount numeric(14, 2) check (fixed_amount is null or fixed_amount >= 0),
  currency char(3) not null default 'USD',
  effective_from date not null default CURRENT_DATE,
  effective_to date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (rate_percent is not null or fixed_amount is not null),
  check (effective_to is null or effective_to >= effective_from)
);

create index fee_schedules_org_idx on public.fee_schedules (org_id, channel_kind, fee_type);

-- ------------------------------------------------- channels and listings

create table public.sales_channels (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  kind text not null check (kind in ('shopify', 'woocommerce', 'amazon', 'ebay', 'etsy', 'trendyol', 'hepsiburada', 'csv', 'manual', 'other')),
  name text not null check (char_length(btrim(name)) > 0),
  external_shop_id text,
  -- Ciphertext only. Plaintext marketplace tokens never touch the
  -- database; encryption/decryption happens in the API layer.
  credentials_encrypted text,
  credentials_key_id text,
  status text not null default 'disconnected' check (status in ('connected', 'disconnected', 'error')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index channels_org_external_idx
  on public.sales_channels (org_id, kind, external_shop_id) where external_shop_id is not null;
create index channels_org_id_idx on public.sales_channels (org_id);

create table public.listings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  variant_id uuid references public.product_variants (id) on delete set null,
  channel_id uuid not null references public.sales_channels (id) on delete cascade,
  external_id text,
  external_url text,
  status text not null default 'draft' check (status in ('draft', 'active', 'paused', 'archived')),
  listed_price numeric(14, 2) check (listed_price is null or listed_price >= 0),
  currency char(3) not null default 'USD',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index listings_org_channel_external_idx
  on public.listings (org_id, channel_id, external_id) where external_id is not null;
create index listings_org_product_idx on public.listings (org_id, product_id);
create index listings_org_channel_idx on public.listings (org_id, channel_id, status);

-- ------------------------------------------------------- sales and stock

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  channel_id uuid references public.sales_channels (id) on delete set null,
  external_order_id text,
  ordered_at timestamptz not null,
  currency char(3) not null default 'USD',
  total_amount numeric(14, 2) check (total_amount is null or total_amount >= 0),
  status text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index orders_org_channel_external_idx
  on public.orders (org_id, channel_id, external_order_id) where external_order_id is not null;
create index orders_org_ordered_idx on public.orders (org_id, ordered_at desc);

create table public.order_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  product_id uuid references public.products (id) on delete set null,
  variant_id uuid references public.product_variants (id) on delete set null,
  hs_code_id uuid references public.hs_codes (id) on delete set null,
  external_sku text,
  quantity integer not null check (quantity > 0),
  unit_price numeric(14, 4) not null check (unit_price >= 0),
  created_at timestamptz not null default now()
);

create index order_lines_order_idx on public.order_lines (order_id);
create index order_lines_org_product_idx on public.order_lines (org_id, product_id);

-- Settlement reality: what the channel actually deducted.
-- Sign convention: positive = cost deducted from payout,
-- negative = credit/refund of a fee.
create table public.financial_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  order_line_id uuid not null references public.order_lines (id) on delete cascade,
  type text not null check (type in ('commission', 'payment_fee', 'shipping', 'refund', 'discount', 'other')),
  amount numeric(14, 2) not null check (amount <> 0),
  currency char(3) not null default 'USD',
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index financial_lines_order_line_idx on public.financial_lines (order_line_id);
create index financial_lines_org_type_idx on public.financial_lines (org_id, type, occurred_at desc);

create table public.inventory_snapshots (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  variant_id uuid not null references public.product_variants (id) on delete cascade,
  quantity_on_hand numeric(14, 3) not null check (quantity_on_hand >= 0),
  unit_cost_snapshot numeric(14, 4) check (unit_cost_snapshot is null or unit_cost_snapshot >= 0),
  captured_at timestamptz not null default now()
);

create index inventory_snapshots_org_variant_idx on public.inventory_snapshots (org_id, variant_id, captured_at desc);

-- ---------------------------------------------------- exposure mappings

create table public.exposure_links (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  market_id uuid not null references public.markets (id) on delete cascade,
  supplier_id uuid references public.suppliers (id) on delete set null,
  hs_code_id uuid references public.hs_codes (id) on delete set null,
  role text not null check (role in ('sell_into', 'source_from')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Expression unique index so NULL supplier/HS still dedupe.
create unique index exposure_links_unique_idx on public.exposure_links (
  org_id,
  product_id,
  market_id,
  coalesce(supplier_id, '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce(hs_code_id, '00000000-0000-0000-0000-000000000000'::uuid),
  role
);
create index exposure_links_org_market_idx on public.exposure_links (org_id, market_id);
create index exposure_links_org_supplier_idx on public.exposure_links (org_id, supplier_id);

-- ------------------------------------------------------- dataset versions

create table public.dataset_versions (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  vintage text not null,
  retrieved_at timestamptz not null default now(),
  published_at timestamptz,
  status public.dataset_status not null default 'staging',
  row_counts jsonb not null default '{}'::jsonb,
  checksum text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, vintage)
);

create index dataset_versions_source_retrieved_idx on public.dataset_versions (source, retrieved_at desc);

create table public.risk_scores (
  id uuid primary key default gen_random_uuid(),
  dataset_version_id uuid not null references public.dataset_versions (id) on delete cascade,
  market_id uuid not null references public.markets (id) on delete cascade,
  composite numeric(5, 2) check (composite is null or composite between 0 and 100),
  economic numeric(5, 2) check (economic is null or economic between 0 and 100),
  governance numeric(5, 2) check (governance is null or governance between 0 and 100),
  band text,
  grade text check (grade is null or grade in ('A', 'B', 'C', 'D', 'E')),
  rank integer check (rank is null or rank > 0),
  percentile numeric(5, 2) check (percentile is null or percentile between 0 and 100),
  confidence public.confidence_level,
  trajectory jsonb not null default '[]'::jsonb check (jsonb_typeof(trajectory) = 'array'),
  unique (dataset_version_id, market_id)
);

create table public.outlook_indicators (
  key text primary key,
  code text not null,
  label text not null,
  unit text not null,
  kind text not null check (kind in ('flow', 'level'))
);

insert into public.outlook_indicators (key, code, label, unit, kind) values
  ('growth', 'NGDP_RPCH', 'Real GDP growth', '%', 'flow'),
  ('inflation', 'PCPIPCH', 'Inflation (average consumer prices)', '%', 'flow'),
  ('unemployment', 'LUR', 'Unemployment rate', '%', 'flow'),
  ('debt', 'GGXWDG_NGDP', 'General government gross debt', '% of GDP', 'flow'),
  ('fiscalBalance', 'GGXCNL_NGDP', 'General government net lending/borrowing', '% of GDP', 'flow'),
  ('currentAccount', 'BCA_NGDPD', 'Current account balance', '% of GDP', 'flow'),
  ('gdp', 'NGDPD', 'GDP, current prices', 'USD bn', 'level'),
  ('gdpPerCapitaPpp', 'PPPPC', 'GDP per capita, PPP', 'intl $', 'level'),
  ('population', 'LP', 'Population', 'millions', 'level');

create table public.outlook_series (
  id uuid primary key default gen_random_uuid(),
  dataset_version_id uuid not null references public.dataset_versions (id) on delete cascade,
  market_id uuid not null references public.markets (id) on delete cascade,
  indicator_key text not null references public.outlook_indicators (key) on delete restrict,
  year integer not null,
  value numeric(20, 4) not null,
  unique (dataset_version_id, market_id, indicator_key, year)
);

create index outlook_series_market_idx on public.outlook_series (market_id, indicator_key, year);

create table public.trade_flows (
  id uuid primary key default gen_random_uuid(),
  dataset_version_id uuid not null references public.dataset_versions (id) on delete cascade,
  reporter_id uuid not null references public.markets (id) on delete cascade,
  partner_id uuid not null references public.markets (id) on delete cascade,
  hs_code_id uuid references public.hs_codes (id) on delete cascade,
  year integer not null,
  flow public.flow_direction not null,
  value_usd numeric(20, 2) not null check (value_usd > 0),
  check (reporter_id <> partner_id)
);

create unique index trade_flows_unique_idx on public.trade_flows (
  dataset_version_id,
  reporter_id,
  partner_id,
  year,
  flow,
  coalesce(hs_code_id, '00000000-0000-0000-0000-000000000000'::uuid)
);
create index trade_flows_reporter_idx on public.trade_flows (reporter_id, flow, year desc);

create table public.tariffs (
  id uuid primary key default gen_random_uuid(),
  dataset_version_id uuid not null references public.dataset_versions (id) on delete cascade,
  regime text not null check (regime in ('US_HTS', 'EU_CN')),
  hs_code_id uuid not null references public.hs_codes (id) on delete cascade,
  -- The rate expression as published (e.g. "12%", "3.2¢/kg + 4%").
  -- ad_valorem_rate is set only when the expression is purely ad valorem.
  rate_text text,
  ad_valorem_rate numeric(9, 6) check (ad_valorem_rate is null or ad_valorem_rate between 0 and 1),
  units text,
  unique (dataset_version_id, regime, hs_code_id)
);

create index tariffs_hs_idx on public.tariffs (hs_code_id, regime);

-- --------------------------------------------------- analyses and reports

create table public.analyses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  title text not null check (char_length(btrim(title)) > 0),
  status public.analysis_status not null default 'draft',
  market_id uuid references public.markets (id) on delete set null,
  product_id uuid references public.products (id) on delete set null,
  dataset_version_id uuid references public.dataset_versions (id) on delete set null,
  input_payload jsonb not null default '{}'::jsonb,
  result_payload jsonb not null default '{}'::jsonb,
  currency char(3) not null default 'USD',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index analyses_org_created_idx on public.analyses (org_id, created_at desc);
create index analyses_org_market_idx on public.analyses (org_id, market_id);

create table public.reports (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  analysis_id uuid references public.analyses (id) on delete set null,
  created_by uuid references public.profiles (id) on delete set null,
  kind text not null check (kind in ('excel', 'pdf')),
  status public.report_status not null default 'generating',
  storage_bucket text not null default 'reports',
  storage_key text,
  dataset_version_id uuid references public.dataset_versions (id) on delete set null,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'ready' or storage_key is not null)
);

create index reports_org_created_idx on public.reports (org_id, created_at desc);

-- ------------------------------------------------------ actions and audit

create table public.actions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  kind text not null check (kind in ('reprice', 'pause_listing', 'resume_listing', 'update_listing', 'supplier_note', 'custom')),
  status public.action_status not null default 'draft',
  product_id uuid references public.products (id) on delete set null,
  listing_id uuid references public.listings (id) on delete set null,
  payload jsonb not null default '{}'::jsonb,
  result_payload jsonb not null default '{}'::jsonb,
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  executed_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (decided_at is null or decided_by is not null)
);

create index actions_org_status_idx on public.actions (org_id, status, created_at desc);

create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations (id) on delete cascade,
  actor_user_id uuid references public.profiles (id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default now()
);

create index audit_log_org_created_idx on public.audit_log (org_id, created_at desc);
create index audit_log_entity_idx on public.audit_log (entity_type, entity_id);

-- --------------------------------------------------------------------- jobs

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations (id) on delete cascade,
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  status public.job_status not null default 'queued',
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 3 check (max_attempts > 0),
  run_after timestamptz not null default now(),
  locked_at timestamptz,
  locked_by text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (attempts <= max_attempts)
);

create index jobs_claim_idx on public.jobs (run_after) where status = 'queued';
create index jobs_org_status_idx on public.jobs (org_id, status, created_at desc);

-- --------------------------------------------------------------- functions

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, new.raw_user_meta_data ->> 'name')
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Enforces the action state machine regardless of which role/policy
-- path performed the update; stamps decider identity on decisions.
create or replace function public.validate_action_transition()
returns trigger
language plpgsql
as $$
declare
  allowed public.action_status[];
begin
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'new actions must start as draft (got %)', new.status;
    end if;
    return new;
  end if;

  if new.status is distinct from old.status then
    allowed := case old.status
      when 'draft' then array['pending_approval', 'cancelled']::public.action_status[]
      when 'pending_approval' then array['approved', 'rejected', 'cancelled']::public.action_status[]
      when 'approved' then array['executing', 'cancelled']::public.action_status[]
      when 'executing' then array['executed', 'failed']::public.action_status[]
      else array[]::public.action_status[]  -- terminal states have no outgoing transitions
    end;
    if not (new.status = any (allowed)) then
      raise exception 'invalid action transition % -> %', old.status, new.status;
    end if;
    if new.status in ('approved', 'rejected') then
      new.decided_by = coalesce(new.decided_by, auth.uid());
      new.decided_at = coalesce(new.decided_at, now());
      if new.decided_by is null then
        raise exception 'approval requires an authenticated decider';
      end if;
    end if;
    if new.status = 'executed' then
      new.executed_at = coalesce(new.executed_at, now());
    end if;
  end if;
  return new;
end;
$$;

create trigger actions_validate_transition
  before insert or update on public.actions
  for each row execute function public.validate_action_transition();

-- Generic audit writer for sensitive tables; runs as definer so it
-- can write audit_log rows that clients cannot insert directly.
create or replace function public.audit_row_changes()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
declare
  before jsonb;
  after jsonb;
begin
  -- Field access goes through the JSON form so one function serves
  -- tables with different shapes (memberships has no surrogate id;
  -- organizations has no org_id).
  if tg_op = 'DELETE' then
    before = to_jsonb(old);
  else
    after = to_jsonb(new);
    if tg_op = 'UPDATE' then
      before = to_jsonb(old);
    end if;
  end if;
  insert into public.audit_log (org_id, actor_user_id, action, entity_type, entity_id, before_data, after_data)
  values (
    coalesce(before ->> 'org_id', after ->> 'org_id', before ->> 'id', after ->> 'id')::uuid,
    auth.uid(),
    tg_op || ' ' || tg_table_name,
    tg_table_name,
    coalesce(after ->> 'id', after ->> 'user_id', before ->> 'id', before ->> 'user_id')::uuid,
    before,
    after
  );
  return coalesce(new, old);
end;
$$;

create trigger audit_actions
  after insert or update or delete on public.actions
  for each row execute function public.audit_row_changes();
create trigger audit_memberships
  after insert or update or delete on public.memberships
  for each row execute function public.audit_row_changes();
create trigger audit_organizations
  after insert or update or delete on public.organizations
  for each row execute function public.audit_row_changes();
create trigger audit_sales_channels
  after insert or update or delete on public.sales_channels
  for each row execute function public.audit_row_changes();

-- updated_at maintenance for every mutable table
do $$
declare
  t text;
begin
  foreach t in array array[
    'organizations', 'profiles', 'memberships', 'markets', 'suppliers',
    'products', 'product_variants', 'cost_components', 'fee_schedules',
    'sales_channels', 'listings', 'orders', 'exposure_links',
    'dataset_versions', 'analyses', 'reports', 'actions', 'jobs'
  ]
  loop
    execute format(
      'create trigger %I_set_updated_at before update on public.%I
         for each row execute function public.set_updated_at()',
      t, t
    );
  end loop;
end;
$$;
