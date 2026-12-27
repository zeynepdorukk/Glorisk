-- Organization bootstrap, membership hierarchy and audit-log hardening.
--
-- 1. Organizations are created through the trusted server path along with
--    their first owner membership (createOrgWithOwner). Clients must not
--    create unowned organization rows directly; drop the old insert policy.
-- 2. A membership trigger enforces the role hierarchy and the last-owner
--    invariant for every authenticated write path (API and direct RLS):
--    admins may manage roles up to admin, only owners may grant/change/remove
--    owner memberships, and an organization can never lose its last owner.
-- 3. Audit appends from authenticated clients are limited to their own actor
--    id inside an organization they currently belong to. This closes
--    cross-organization audit forgery while keeping server appends working
--    (self-leave writes its audit row before deleting the membership).

drop policy if exists organizations_insert on public.organizations;

drop policy if exists audit_log_insert on public.audit_log;

create policy audit_log_insert on public.audit_log
  for insert to authenticated
  with check (
    org_id is not null
    and actor_user_id = auth.uid()
    and public.is_org_member(org_id)
  );

create or replace function public.guard_membership_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  actor_role public.org_role;
  owner_count integer;
begin
  if tg_op = 'INSERT' then
    if actor is not null then
      select m.role into actor_role
      from public.memberships m
      where m.org_id = new.org_id and m.user_id = actor;

      if actor_role is null or actor_role not in ('owner', 'admin') then
        raise exception 'Only organization admins can add members' using errcode = '42501';
      end if;
      if new.role = 'owner' and actor_role <> 'owner' then
        raise exception 'Only an owner can grant the owner role' using errcode = '42501';
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.org_id <> old.org_id or new.user_id <> old.user_id then
      raise exception 'Membership organization and user cannot be changed' using errcode = '23514';
    end if;

    if actor is not null then
      select m.role into actor_role
      from public.memberships m
      where m.org_id = old.org_id and m.user_id = actor;

      if actor_role is null or actor_role not in ('owner', 'admin') then
        raise exception 'Only organization admins can change member roles' using errcode = '42501';
      end if;
      if old.role = 'owner' and actor_role <> 'owner' then
        raise exception 'Only an owner can change an owner membership' using errcode = '42501';
      end if;
      if new.role = 'owner' and actor_role <> 'owner' then
        raise exception 'Only an owner can grant the owner role' using errcode = '42501';
      end if;
    end if;

    if old.role = 'owner' and new.role <> 'owner' then
      perform 1 from public.memberships
      where org_id = old.org_id and role = 'owner'
      for update;
      select count(*) into owner_count
      from public.memberships
      where org_id = old.org_id and role = 'owner';
      if owner_count <= 1 then
        raise exception 'This organization must keep at least one owner' using errcode = '23514';
      end if;
    end if;
    return new;
  end if;

  -- DELETE
  if actor is not null then
    select m.role into actor_role
    from public.memberships m
    where m.org_id = old.org_id and m.user_id = actor;

    if old.role = 'owner' and actor_role is distinct from 'owner' then
      raise exception 'Only an owner can remove an owner membership' using errcode = '42501';
    end if;
  end if;

  if old.role = 'owner' then
    perform 1 from public.memberships
    where org_id = old.org_id and role = 'owner'
    for update;
    select count(*) into owner_count
    from public.memberships
    where org_id = old.org_id and role = 'owner';
    if owner_count <= 1 then
      raise exception 'This organization must keep at least one owner' using errcode = '23514';
    end if;
  end if;
  return old;
end;
$$;

revoke all on function public.guard_membership_change() from public;

drop trigger if exists memberships_guard on public.memberships;
create trigger memberships_guard
  before insert or update or delete on public.memberships
  for each row execute function public.guard_membership_change();
