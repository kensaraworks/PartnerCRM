-- Partner & Prospect mail scanner + manual & rule-based Follow-ups.
-- Run after 20261024000000_fathom.sql (or via `supabase db push`).

-- 1) Separate sync tracking for Schedule vs Partner/Prospect scanner -----------------------
alter table public.crawl_runs
  add column if not exists job text not null default 'schedule',
  add column if not exists stats jsonb;

create index if not exists crawl_runs_job_started_idx
  on public.crawl_runs (job, started_at desc);

create or replace function public.log_sync_run() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  is_partners boolean := coalesce(new.job, 'schedule') = 'partners';
  actor_lbl text := case when is_partners then 'Partner & prospect sync' else 'Mail sync' end;
  run_lbl text := case
    when new.status = 'ok' then actor_lbl || ' finished'
    else actor_lbl || ' failed'
  end;
begin
  if old.status = 'running' and new.status <> 'running' then
    insert into public.activity_log (actor_name, action, entity, record_id, label, changes)
    values (
      actor_lbl,
      'synced',
      'crawl_runs',
      new.id::text,
      run_lbl,
      coalesce(new.stats, '{}'::jsonb) || jsonb_build_object(
        'job', coalesce(new.job, 'schedule'),
        'emails_scanned', new.emails_scanned,
        'events_upserted', new.events_upserted,
        'error', new.error
      )
    );
  end if;
  return null;
end $$;

-- 2) Partner/prospect provenance, manual demote protection, and mail activity timestamps -
alter table public.partners
  add column if not exists source text not null default 'manual',
  add column if not exists partner_locked boolean not null default false,
  add column if not exists nda_source_key text,
  add column if not exists last_email_at timestamptz,
  add column if not exists last_inbound_at timestamptz,
  add column if not exists last_outbound_at timestamptz;

-- 3) Dedicated Follow-ups table (manual + rule-planned) ----------------------------------
create sequence if not exists public.followups_seq;

create table if not exists public.followups (
  id text primary key default 'FU-' || lpad(nextval('public.followups_seq')::text, 3, '0'),
  partner_id text not null references public.partners(id) on delete restrict,
  meeting_id text references public.meetings(id) on delete set null,
  title text not null,
  reason text,
  channel text default 'Email',
  owner text,
  due_date date,
  status text not null default 'Pending',   -- Pending | Snoozed | Done | Dismissed
  source text not null default 'manual',    -- manual | rule
  rule_key text,
  completed_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists followups_partner_idx on public.followups (partner_id);
create index if not exists followups_due_idx on public.followups (due_date);
create unique index if not exists followups_open_rule_idx
  on public.followups (rule_key)
  where rule_key is not null and status in ('Pending', 'Snoozed');

create trigger set_updated_at
  before update on public.followups
  for each row execute function public.set_updated_at();

create trigger log_activity
  after insert or update or delete on public.followups
  for each row execute function public.log_activity();

alter table public.followups enable row level security;
create policy "team members full access" on public.followups
  for all to authenticated
  using (public.is_team_member())
  with check (public.is_team_member());

grant usage, select on sequence public.followups_seq to authenticated;

-- Dropdown lists for Follow-ups
insert into public.lists (name, items, sort) values
  ('Follow-up Channel', array['Email', 'Call', 'Meeting', 'WhatsApp', 'LinkedIn', 'Other']::text[], 12),
  ('Follow-up Status', array['Pending', 'Snoozed', 'Done', 'Dismissed']::text[], 13)
on conflict (name) do nothing;
