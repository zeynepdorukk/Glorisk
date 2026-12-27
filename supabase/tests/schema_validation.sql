-- Schema + RLS validation. Run after _local_stubs.sql and both
-- migrations, as the database owner (e.g. via PGlite harness or psql).
-- Every assertion raises on failure; a clean run prints one line.
--
-- Personas:
--   A = owner of org1        B = analyst of org1
--   D = viewer of org1       C = owner of org2

-- ------------------------------------------------------------ fixtures
-- (running as the owner/service context; RLS is bypassed by ownership
-- only for setup convenience — persona blocks below use SET ROLE)

insert into auth.users (id, raw_user_meta_data) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '{"name":"Owner A"}'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '{"name":"Analyst B"}'),
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', '{"name":"Viewer D"}'),
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', '{"name":"Owner C"}'),
  ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', '{"name":"Admin E"}')
on conflict (id) do nothing;

insert into public.organizations (id, name, slug) values
  ('11111111-1111-1111-1111-111111111111', 'Acme Export', 'acme-export'),
  ('22222222-2222-2222-2222-222222222222', 'Beta Distribution', 'beta')
on conflict (id) do nothing;

insert into public.memberships (org_id, user_id, role) values
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'owner'),
  ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'analyst'),
  ('11111111-1111-1111-1111-111111111111', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'viewer'),
  ('11111111-1111-1111-1111-111111111111', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'admin'),
  ('22222222-2222-2222-2222-222222222222', 'cccccccc-cccc-cccc-cccc-cccccccccccc', 'owner')
on conflict (org_id, user_id) do nothing;

insert into public.markets (iso3, iso2, name, region) values
  ('TUR', 'TR', 'Türkiye', 'Europe & Central Asia'),
  ('DEU', 'DE', 'Germany', 'Europe & Central Asia'),
  ('USA', 'US', 'United States', 'North America')
on conflict (iso3) do nothing;

insert into public.products (id, org_id, name, sku) values
  ('f1111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'Org1 Widget', 'W-1'),
  ('f2222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222', 'Org2 Secret', 'W-9');

-- ------------------------------------------------- persona A: org owner
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"}', false);
set role authenticated;

do $$
declare n int;
begin
  select count(*) into n from public.products;
  if n <> 1 then raise exception 'A owner: expected 1 visible product, saw %', n; end if;
  select count(*) into n from public.markets;
  if n < 3 then raise exception 'A owner: global markets not readable (% rows)', n; end if;
end $$;

-- owner can delete an org1 product and insert a new one
delete from public.products where id = 'f1111111-1111-1111-1111-111111111111';
do $$
begin
  if exists (select 1 from public.products where id = 'f1111111-1111-1111-1111-111111111111') then
    raise exception 'A owner: delete did not apply';
  end if;
end $$;
insert into public.products (id, org_id, name, sku)
values ('f3333333-3333-3333-3333-333333333333', '11111111-1111-1111-1111-111111111111', 'Owner Widget', 'W-2');

-- cross-org update must affect 0 rows (RLS hides org2's product)
do $$
declare n int;
begin
  update public.products set name = 'Hacked' where id = 'f2222222-2222-2222-2222-222222222222';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'A owner: cross-org update touched % rows', n; end if;
end $$;

-- duplicate SKU in same org violates the partial unique index
do $$
begin
  begin
    insert into public.products (org_id, name, sku)
    values ('11111111-1111-1111-1111-111111111111', 'Dupe', 'W-2');
    raise exception 'ASSERT FAILED: duplicate SKU inserted';
  exception when unique_violation then null;
  end;
end $$;

-- negative cost violates the check constraint
do $$
begin
  begin
    insert into public.cost_components (org_id, product_id, kind, amount)
    values ('11111111-1111-1111-1111-111111111111', 'f3333333-3333-3333-3333-333333333333', 'unit_cost', -5);
    raise exception 'ASSERT FAILED: negative cost accepted';
  exception when check_violation then null;
  end;
end $$;

reset role;

-- ---------------------------------------------- persona B: org analyst
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"}', false);
set role authenticated;

insert into public.products (id, org_id, name, sku)
values ('f4444444-4444-4444-4444-444444444444', '11111111-1111-1111-1111-111111111111', 'Analyst Widget', 'W-3');

-- RLS turns a policy-less DELETE into a silent no-op (0 rows), which
-- is the secure outcome: the row must still exist afterwards.
do $$
declare n int;
remaining int;
begin
  delete from public.products where id = 'f4444444-4444-4444-4444-444444444444';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'ASSERT FAILED: analyst deleted a row (admin-only)'; end if;
  select count(*) into remaining from public.products
  where id = 'f4444444-4444-4444-4444-444444444444';
  if remaining <> 1 then raise exception 'ASSERT FAILED: analyst delete removed the row'; end if;
end $$;

-- analyst drafts an action, may not execute it directly
insert into public.actions (id, org_id, created_by, kind, payload)
values ('a1111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111',
        'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'reprice', '{"price": 42}');

-- Denied either by the drafting policy's WITH CHECK or by the
-- transition trigger (draft -> executed is not a legal transition).
do $$
begin
  begin
    update public.actions set status = 'executed'
    where id = 'a1111111-1111-1111-1111-111111111111';
    raise exception 'ASSERT FAILED: analyst executed a draft directly';
  exception when others then
    if sqlstate = '42501' or sqlerrm like 'invalid action transition%' then
      null;
    else
      raise;
    end if;
  end;
end $$;

-- analyst may submit for approval
update public.actions set status = 'pending_approval'
where id = 'a1111111-1111-1111-1111-111111111111';

-- analyst cannot see the audit log (admin-only)
do $$
declare n int;
begin
  select count(*) into n from public.audit_log;
  if n <> 0 then raise exception 'B analyst: audit_log leaked % rows', n; end if;
end $$;

-- audit inserts are scoped to the caller's own actor id and organization
do $$
begin
  begin
    insert into public.audit_log (org_id, actor_user_id, action, entity_type)
    values ('22222222-2222-2222-2222-222222222222', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'forged', 'test');
    raise exception 'ASSERT FAILED: analyst forged an audit row in another org';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.audit_log (org_id, actor_user_id, action, entity_type)
    values ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'spoofed', 'test');
    raise exception 'ASSERT FAILED: analyst attributed an audit row to another actor';
  exception when insufficient_privilege then null;
  end;
  insert into public.audit_log (org_id, actor_user_id, action, entity_type)
  values ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'test.own', 'test');
end $$;

reset role;

-- ------------------------------------------------ persona E: org admin
select set_config('request.jwt.claims', '{"sub":"eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"}', false);
set role authenticated;

do $$
begin
  -- clients cannot create unowned organizations directly
  begin
    insert into public.organizations (name, slug) values ('Rogue Org', 'rogue-org');
    raise exception 'ASSERT FAILED: admin created an unowned organization directly';
  exception when insufficient_privilege then null;
  end;
  -- admin cannot promote self to owner
  begin
    update public.memberships set role = 'owner'
    where org_id = '11111111-1111-1111-1111-111111111111'
      and user_id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
    raise exception 'ASSERT FAILED: admin promoted self to owner';
  exception when insufficient_privilege then null;
  end;
  -- admin cannot demote an owner
  begin
    update public.memberships set role = 'admin'
    where org_id = '11111111-1111-1111-1111-111111111111'
      and user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    raise exception 'ASSERT FAILED: admin demoted an owner';
  exception when insufficient_privilege then null;
  end;
  -- admin cannot remove an owner
  begin
    delete from public.memberships
    where org_id = '11111111-1111-1111-1111-111111111111'
      and user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    raise exception 'ASSERT FAILED: admin removed an owner';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;

-- ------------------------------------------------ persona D: org viewer
select set_config('request.jwt.claims', '{"sub":"dddddddd-dddd-dddd-dddd-dddddddddddd"}', false);
set role authenticated;

do $$
begin
  begin
    insert into public.products (org_id, name, sku)
    values ('11111111-1111-1111-1111-111111111111', 'Viewer Widget', 'W-V');
    raise exception 'ASSERT FAILED: viewer inserted a product';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;

-- ------------------------------------------- persona A again: approve
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"}', false);
set role authenticated;

update public.actions set status = 'approved'
where id = 'a1111111-1111-1111-1111-111111111111';

do $$
declare act public.actions%rowtype;
begin
  select * into act from public.actions where id = 'a1111111-1111-1111-1111-111111111111';
  if act.status <> 'approved' then raise exception 'A owner: action not approved (%s)', act.status; end if;
  if act.decided_by is null or act.decided_at is null then
    raise exception 'A owner: trigger did not stamp decider on approval';
  end if;
end $$;

-- admin path: executing -> executed
update public.actions set status = 'executing'
where id = 'a1111111-1111-1111-1111-111111111111';
update public.actions set status = 'executed'
where id = 'a1111111-1111-1111-1111-111111111111';

-- audit log visible to owner and contains the action lifecycle
do $$
declare n int;
begin
  select count(*) into n from public.audit_log
  where entity_type = 'actions' and entity_id = 'a1111111-1111-1111-1111-111111111111';
  if n < 3 then raise exception 'A owner: expected >=3 audit rows for action lifecycle, saw %', n; end if;
end $$;

-- authenticated users cannot write global reference data
do $$
begin
  begin
    insert into public.markets (iso3, name) values ('FRA', 'France');
    raise exception 'ASSERT FAILED: authenticated inserted a global market';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;

-- ------------------------------------------- last-owner invariant (owner C)
select set_config('request.jwt.claims', '{"sub":"cccccccc-cccc-cccc-cccc-cccccccccccc"}', false);
set role authenticated;

do $$
begin
  begin
    delete from public.memberships
    where org_id = '22222222-2222-2222-2222-222222222222'
      and user_id = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
    raise exception 'ASSERT FAILED: last owner left the organization';
  exception when check_violation then null;
  end;
end $$;

reset role;

-- ------------------------------------------------------- anon persona
set role anon;
do $$
declare n int;
begin
  select count(*) into n from public.markets;
  if n < 3 then raise exception 'anon: global markets unreadable (% rows)', n; end if;
  -- anon has no grant on tenant tables at all: either permission
  -- denied (expected) or an empty result are both isolation wins.
  begin
    select count(*) into n from public.products;
    if n <> 0 then raise exception 'anon: tenant products leaked (% rows)', n; end if;
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select '[schema_validation] all assertions passed' as result;
