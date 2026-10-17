-- Partner CRM schema (mirrors Partner_Meet_Tracker.xlsx) + mail-crawler schedule tables.
-- Run in the Supabase SQL editor, or with `supabase db push`.

create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- Human-readable IDs (PT-001, PM-001, …) like the Excel tracker
create sequence if not exists public.partners_seq;
create sequence if not exists public.meetings_seq;
create sequence if not exists public.actions_seq;
create sequence if not exists public.opportunities_seq;
create sequence if not exists public.engagements_seq;

-- Partners (NDA / MoU / contract agreed) and prospects (in talks) share one table,
-- so meetings, actions and schedule events stay linked when a prospect becomes a partner.
create table public.partners (
  id text primary key default 'PT-' || lpad(nextval('public.partners_seq')::text, 3, '0'),
  kind text not null default 'prospect' check (kind in ('partner', 'prospect')),
  company text not null,
  website text,
  email_domains text,           -- extra domains used to match partner emails, comma separated
  contact text,
  designation text,
  phone text,
  email text,
  city text,
  partnership_type text,
  focus_areas text,
  agreement_status text,
  nda_signed_on date,
  partner_since date,
  prospect_stage text,          -- prospects only: New lead, In discussion, NDA sent, …
  lead_source text,             -- prospects only: how we met them
  owner text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index partners_kind_idx on public.partners (kind);

create table public.meetings (
  id text primary key default 'PM-' || lpad(nextval('public.meetings_seq')::text, 3, '0'),
  date date not null,
  time text,
  partner_id text not null references public.partners(id) on delete restrict,
  meeting_type text,
  mode text,
  our_attendees text,
  partner_attendees text,
  agenda text,
  discussion text,
  conclusion text,
  details_to_share text,
  next_steps text,
  next_meeting_date date,
  owner text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.actions (
  id text primary key default 'AI-' || lpad(nextval('public.actions_seq')::text, 3, '0'),
  meeting_id text references public.meetings(id) on delete restrict,
  partner_id text not null references public.partners(id) on delete restrict,
  date_raised date,
  item text not null,
  category text,
  direction text,
  owner text,
  due_date date,
  status text default 'Open',
  completed_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.opportunities (
  id text primary key default 'OP-' || lpad(nextval('public.opportunities_seq')::text, 3, '0'),
  partner_id text not null references public.partners(id) on delete restrict,
  meeting_id text references public.meetings(id) on delete restrict,
  solution_area text,
  description text not null,
  target_client text,
  value numeric,
  stage text default 'Identified',
  our_role text,
  partner_role text,
  owner text,
  target_date date,
  last_updated date,
  remarks text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.engagements (
  id text primary key default 'EN-' || lpad(nextval('public.engagements_seq')::text, 3, '0'),
  partner_id text not null references public.partners(id) on delete restrict,
  client text not null,
  project text not null,
  engagement_type text,
  start_date date,
  end_date date,
  contract_value numeric,
  our_share numeric,
  partner_contact text,
  our_lead text,
  status text default 'On Track',
  last_review date,
  next_step text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Dropdown values (the "Lists" sheet)
create table public.lists (
  name text primary key,
  items text[] not null default '{}',
  sort int not null default 0
);

-- Meetings found in the mailbox by the crawler
create table public.scheduled_events (
  id uuid primary key default gen_random_uuid(),
  source_key text not null unique,      -- ics:<UID>[:<occurrence>] or msg:<Message-ID>:<n>
  source text not null,                 -- 'invite' | 'email-ai'
  title text,
  starts_at timestamptz not null,
  ends_at timestamptz,
  all_day boolean not null default false,
  timezone text,
  meeting_link text,
  platform text,                        -- Google Meet, Zoom, Microsoft Teams, …
  location text,
  organizer text,
  attendees text,
  status text not null default 'confirmed',   -- confirmed | tentative | cancelled | dismissed
  rsvp text,                            -- needs-action | accepted | tentative | declined
  partner_id text references public.partners(id) on delete set null,
  partner_locked boolean not null default false,  -- partner set by hand; crawler won't change it
  logged_meeting_id text references public.meetings(id) on delete set null,
  confidence numeric,
  email_subject text,
  email_from text,
  email_date timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index scheduled_events_starts_at_idx on public.scheduled_events (starts_at);

-- Crawler bookkeeping
create table public.crawl_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',     -- running | ok | error
  emails_scanned int default 0,
  ai_calls int default 0,
  events_upserted int default 0,
  error text
);

create table public.crawler_state (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['partners','meetings','actions','opportunities','engagements','scheduled_events','crawler_state'] loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()', t);
  end loop;
end $$;

-- Row level security: only signed-in team members can use the CRM.
-- (Turn off public sign-ups in Supabase Auth and invite users instead.)
do $$
declare t text;
begin
  foreach t in array array['partners','meetings','actions','opportunities','engagements','lists','scheduled_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "team full access" on public.%I for all to authenticated using (true) with check (true)', t);
  end loop;
end $$;

alter table public.crawl_runs enable row level security;
create policy "team can read crawl runs" on public.crawl_runs for select to authenticated using (true);

-- crawler_state: no policies, so only the crawler's service-role key can touch it
alter table public.crawler_state enable row level security;

grant usage, select on all sequences in schema public to authenticated;
