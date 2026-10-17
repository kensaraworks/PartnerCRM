-- Team access: only the people listed in team_members can use the CRM, and only
-- those with can_sync may start a mail sync. Run after 20261017000000_init.sql.
-- Add the people themselves with supabase/team.sql.

create table public.team_members (
  email text primary key check (email = lower(email)),
  full_name text not null,
  can_sync boolean not null default false,
  created_at timestamptz not null default now()
);

-- Helpers used by the row-level security policies and the "Sync now" API.
-- security definer so they can read team_members whatever the caller's own rights.
create or replace function public.is_team_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.team_members where email = lower(auth.jwt() ->> 'email'));
$$;

create or replace function public.can_sync() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select can_sync from public.team_members where email = lower(auth.jwt() ->> 'email')), false);
$$;

revoke execute on function public.is_team_member(), public.can_sync() from public, anon;
grant execute on function public.is_team_member(), public.can_sync() to authenticated;

-- Replace "any signed-in user" with "signed-in team member"
do $$
declare t text;
begin
  foreach t in array array['partners','meetings','actions','opportunities','engagements','lists','scheduled_events'] loop
    execute format('drop policy if exists "team full access" on public.%I', t);
    execute format('create policy "team members full access" on public.%I for all to authenticated using (public.is_team_member()) with check (public.is_team_member())', t);
  end loop;
end $$;

drop policy if exists "team can read crawl runs" on public.crawl_runs;
create policy "team members read crawl runs" on public.crawl_runs for select to authenticated using (public.is_team_member());

-- Everyone on the team can see who is on the team; changes are made in SQL only.
alter table public.team_members enable row level security;
create policy "team members read team" on public.team_members for select to authenticated using (public.is_team_member());
