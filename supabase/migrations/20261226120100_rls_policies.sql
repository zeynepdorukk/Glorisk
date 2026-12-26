-- Row-level security for the unified company data layer.
--
-- Tenancy model: every tenant-owned row carries org_id. Access is
-- decided by two SECURITY DEFINER helpers that read memberships
-- directly, which avoids recursive RLS on the memberships table
-- itself. Role hierarchy: viewer < analyst < admin < owner.
-- Global reference/dataset tables have no org_id: readable by anon
-- and authenticated (the public explorer), writable only by the
-- service role (no write policies exist for client roles).

-- ------------------------------------------------------------- helpers

create or replace function public.is_org_member(target_org_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = target_org_id and m.user_id = auth.uid()
  );
$$;

create or replace function public.has_org_role(target_org_id uuid, min_role public.org_role)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = target_org_id
      and m.user_id = auth.uid()
      and (case m.role
             when 'owner' then 3
             when 'admin' then 2
             when 'analyst' then 1
             else 0
           end) >= (case min_role
             when 'owner' then 3
             when 'admin' then 2
             when 'analyst' then 1
             else 0
           end)
  );
$$;

create or replace function public.shares_org_with(other_user_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships mine
    join public.memberships theirs on theirs.org_id = mine.org_id
    where mine.user_id = auth.uid()
      and theirs.user_id = other_user_id
  );
$$;

revoke all on function public.is_org_member(uuid) from public;
revoke all on function public.has_org_role(uuid, public.org_role) from public;
revoke all on function public.shares_org_with(uuid) from public;
grant execute on function public.is_org_member(uuid) to authenticated;
grant execute on function public.has_org_role(uuid, public.org_role) to authenticated;
grant execute on function public.shares_org_with(uuid) to authenticated;

-- ----------------------------------------------------------- enable RLS

do $$
declare
  t text;
begin
  foreach t in array array[
    'organizations', 'profiles', 'memberships',
    'markets', 'hs_codes', 'suppliers', 'products', 'product_variants',
    'cost_components', 'fee_schedules', 'sales_channels', 'listings',
    'orders', 'order_lines', 'financial_lines', 'inventory_snapshots',
    'exposure_links', 'dataset_versions', 'risk_scores',
    'outlook_indicators', 'outlook_series', 'trade_flows', 'tariffs',
    'analyses', 'reports', 'actions', 'audit_log', 'jobs'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end;
$$;

-- ------------------------------------------- global tables: world-readable

do $$
declare
  t text;
begin
  foreach t in array array[
    'markets', 'hs_codes', 'dataset_versions', 'risk_scores',
    'outlook_indicators', 'outlook_series', 'trade_flows', 'tariffs'
  ]
  loop
    execute format(
      'create policy %I_public_read on public.%I for select to anon, authenticated using (true)',
      t, t
    );
  end loop;
end;
$$;

-- ---------------------------------------------------------------- profiles

create policy profiles_select on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.shares_org_with(id));

create policy profiles_insert on public.profiles
  for insert to authenticated
  with check (id = auth.uid());

create policy profiles_update on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- ---------------------------------------------------------- organizations

create policy organizations_select on public.organizations
  for select to authenticated
  using (public.is_org_member(id));

create policy organizations_insert on public.organizations
  for insert to authenticated
  with check (auth.uid() is not null);

create policy organizations_update on public.organizations
  for update to authenticated
  using (public.has_org_role(id, 'admin'))
  with check (public.has_org_role(id, 'admin'));

create policy organizations_delete on public.organizations
  for delete to authenticated
  using (public.has_org_role(id, 'owner'));

-- ------------------------------------------------------------ memberships

create policy memberships_select on public.memberships
  for select to authenticated
  using (user_id = auth.uid() or public.is_org_member(org_id));

create policy memberships_insert on public.memberships
  for insert to authenticated
  with check (public.has_org_role(org_id, 'admin'));

create policy memberships_update on public.memberships
  for update to authenticated
  using (public.has_org_role(org_id, 'admin'))
  with check (public.has_org_role(org_id, 'admin'));

create policy memberships_delete_admin on public.memberships
  for delete to authenticated
  using (public.has_org_role(org_id, 'admin'));

create policy memberships_delete_self on public.memberships
  for delete to authenticated
  using (user_id = auth.uid());

-- ------------------------------------------- the standard tenant pattern
-- select: any member · insert/update: analyst+ · delete: admin+
-- (update WITH CHECK re-tests the role on the new row, so a client
-- cannot move a row into an org it does not belong to.)

do $$
declare
  t text;
begin
  foreach t in array array[
    'suppliers', 'products', 'product_variants', 'cost_components',
    'fee_schedules', 'sales_channels', 'listings', 'orders',
    'order_lines', 'financial_lines', 'inventory_snapshots',
    'exposure_links', 'analyses', 'reports'
  ]
  loop
    execute format(
      'create policy %1$I_select on public.%1$I for select to authenticated using (public.is_org_member(org_id))',
      t
    );
    execute format(
      'create policy %1$I_insert on public.%1$I for insert to authenticated with check (public.has_org_role(org_id, ''analyst''))',
      t
    );
    execute format(
      'create policy %1$I_update on public.%1$I for update to authenticated
         using (public.has_org_role(org_id, ''analyst''))
         with check (public.has_org_role(org_id, ''analyst''))',
      t
    );
    execute format(
      'create policy %1$I_delete on public.%1$I for delete to authenticated using (public.has_org_role(org_id, ''admin''))',
      t
    );
  end loop;
end;
$$;

-- ------------------------------------------------------------------ actions
-- Role-separated write paths; the transition trigger in the core
-- migration enforces the state machine on top of these policies:
--   analyst  drafts and submits (draft <-> pending_approval)
--   admin    decides (pending_approval -> approved/rejected/cancelled)
--   admin    executes (approved -> executing -> executed/failed)
-- Real execution is performed by the service role (bypasses RLS);
-- the admin path exists for manual execution from the dashboard.

create policy actions_select on public.actions
  for select to authenticated
  using (public.is_org_member(org_id));

create policy actions_insert on public.actions
  for insert to authenticated
  with check (
    public.has_org_role(org_id, 'analyst')
    and status = 'draft'
    and (created_by is null or created_by = auth.uid())
  );

create policy actions_update_drafting on public.actions
  for update to authenticated
  using (
    public.has_org_role(org_id, 'analyst')
    and status in ('draft', 'pending_approval')
  )
  with check (
    public.has_org_role(org_id, 'analyst')
    and status in ('draft', 'pending_approval')
  );

create policy actions_update_deciding on public.actions
  for update to authenticated
  using (
    public.has_org_role(org_id, 'admin')
    and status = 'pending_approval'
  )
  with check (
    public.has_org_role(org_id, 'admin')
    and status in ('approved', 'rejected', 'cancelled')
  );

create policy actions_update_executing on public.actions
  for update to authenticated
  using (
    public.has_org_role(org_id, 'admin')
    and status in ('approved', 'executing')
  )
  with check (
    public.has_org_role(org_id, 'admin')
    and status in ('executing', 'executed', 'failed')
  );

create policy actions_delete on public.actions
  for delete to authenticated
  using (public.has_org_role(org_id, 'admin') and status = 'draft');

-- --------------------------------------------------------------- audit log
-- Readable by org admins only. Rows are written by SECURITY DEFINER
-- triggers (and the service role); clients get no write policies.

create policy audit_log_select on public.audit_log
  for select to authenticated
  using (org_id is not null and public.has_org_role(org_id, 'admin'));

-- --------------------------------------------------------------------- jobs
-- Org members may observe their own jobs; only the service role
-- creates, claims and completes them.

create policy jobs_select on public.jobs
  for select to authenticated
  using (org_id is not null and public.is_org_member(org_id));

-- ------------------------------------------------------------------- grants

grant usage on schema public to anon, authenticated;

grant select on public.markets, public.hs_codes, public.dataset_versions,
  public.risk_scores, public.outlook_indicators, public.outlook_series,
  public.trade_flows, public.tariffs
  to anon, authenticated;

grant select, insert, update, delete on
  public.organizations, public.profiles, public.memberships,
  public.suppliers, public.products, public.product_variants,
  public.cost_components, public.fee_schedules, public.sales_channels,
  public.listings, public.orders, public.order_lines, public.financial_lines,
  public.inventory_snapshots, public.exposure_links,
  public.analyses, public.reports, public.actions, public.audit_log,
  public.jobs
  to authenticated;

grant all on all tables in schema public to service_role;

grant execute on function public.set_updated_at() to authenticated, anon;
grant execute on function public.validate_action_transition() to authenticated, anon;
