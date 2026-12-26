-- Organization invitations. Rows are created by org admins; the raw
-- token is never stored (only its SHA-256 hash). Acceptance is a
-- trusted server-side operation: the backend looks the invitation up
-- by token hash (owner connection), verifies the caller's email
-- claim matches, then inserts the membership and stamps acceptance.
-- Client roles therefore get admin-gated policies only, and token
-- lookup by non-members is impossible through RLS.

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  email text not null check (char_length(btrim(email)) > 3 and email like '%@%'),
  role public.org_role not null default 'viewer',
  token_hash text not null,
  invited_by uuid references public.profiles (id) on delete set null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (expires_at > created_at)
);

create unique index invitations_pending_unique_idx
  on public.invitations (org_id, lower(email))
  where accepted_at is null;

create index invitations_org_idx on public.invitations (org_id, created_at desc);
create index invitations_token_hash_idx on public.invitations (token_hash);

create trigger invitations_set_updated_at
  before update on public.invitations
  for each row execute function public.set_updated_at();

alter table public.invitations enable row level security;

create policy invitations_select on public.invitations
  for select to authenticated
  using (public.has_org_role(org_id, 'admin'));

create policy invitations_insert on public.invitations
  for insert to authenticated
  with check (public.has_org_role(org_id, 'admin'));

create policy invitations_update on public.invitations
  for update to authenticated
  using (public.has_org_role(org_id, 'admin'))
  with check (public.has_org_role(org_id, 'admin'));

create policy invitations_delete on public.invitations
  for delete to authenticated
  using (public.has_org_role(org_id, 'admin'));

grant select, insert, update, delete on public.invitations to authenticated;
grant all on public.invitations to service_role;
