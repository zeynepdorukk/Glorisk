-- Local validation stubs. Run ONLY against a plain PostgreSQL (this
-- repo's CI-less harness, PGlite, or a local docker postgres) — never
-- against a hosted Supabase project, where the real auth schema and
-- roles already exist. Provides: anon/authenticated/service_role
-- roles, a minimal auth.users table, and auth.uid() reading the
-- standard Supabase JWT claim setting.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
end;
$$;

create schema if not exists auth;

create table if not exists auth.users (
  id uuid primary key,
  raw_user_meta_data jsonb not null default '{}'::jsonb
);

create or replace function auth.uid()
returns uuid
language sql stable
as $$
  select (nullif(coalesce(current_setting('request.jwt.claims', true), ''), '')::jsonb ->> 'sub')::uuid;
$$;

-- Supabase grants these by default; a vanilla Postgres needs them explicit.
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to public;
