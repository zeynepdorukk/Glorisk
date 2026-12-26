-- Import history (persisted preview metadata, outcomes and every
-- rejected row) plus natural-key unique indexes that backstop the
-- application-level duplicate detection for costs and inventory.
-- The products/variants/SKU and order uniques already exist from the
-- core migration.

create table public.imports (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  dataset text not null check (dataset in ('products', 'variants', 'costs', 'inventory', 'sales')),
  mode text not null check (mode in ('strict', 'partial')),
  preview_id text not null,
  mapping jsonb not null default '{}'::jsonb,
  total_rows integer not null default 0 check (total_rows >= 0),
  valid_count integer not null default 0 check (valid_count >= 0),
  invalid_count integer not null default 0 check (invalid_count >= 0),
  duplicate_count integer not null default 0 check (duplicate_count >= 0),
  imported_counts jsonb not null default '{}'::jsonb,
  errors jsonb not null default '[]'::jsonb check (jsonb_typeof(errors) = 'array'),
  duplicates jsonb not null default '[]'::jsonb check (jsonb_typeof(duplicates) = 'array'),
  status text not null default 'previewed' check (status in ('previewed', 'completed', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, preview_id)
);

create index imports_org_created_idx on public.imports (org_id, created_at desc);

create trigger imports_set_updated_at
  before update on public.imports
  for each row execute function public.set_updated_at();

alter table public.imports enable row level security;

create policy imports_select on public.imports
  for select to authenticated
  using (public.is_org_member(org_id));

create policy imports_insert on public.imports
  for insert to authenticated
  with check (public.has_org_role(org_id, 'analyst'));

create policy imports_update on public.imports
  for update to authenticated
  using (public.has_org_role(org_id, 'analyst'))
  with check (public.has_org_role(org_id, 'analyst'));

create policy imports_delete on public.imports
  for delete to authenticated
  using (public.has_org_role(org_id, 'admin'));

grant select, insert, update, delete on public.imports to authenticated;
grant all on public.imports to service_role;

-- App-level audit appends run inside the caller's transaction as the
-- authenticated role; allow inserts only for rows the caller owns.
create policy audit_log_insert on public.audit_log
  for insert to authenticated
  with check (actor_user_id is null or actor_user_id = auth.uid());

-- Natural-key backstops for ingestion duplicate detection. Expression
-- indexes coalesce the nullable variant so NULL still dedupes.
create unique index cost_components_natural_key_idx
  on public.cost_components (
    org_id,
    product_id,
    coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid),
    kind,
    basis,
    effective_from
  );

create unique index inventory_snapshots_natural_key_idx
  on public.inventory_snapshots (org_id, variant_id, captured_at);
