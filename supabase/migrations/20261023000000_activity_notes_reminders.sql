-- Activity trail, quick meeting notes, and reminders after meetings end.
-- Run after 20261017010000_team.sql. Then, for reminders, run supabase/reminders.sql (see SETUP.md).

-- 1) Activity trail ---------------------------------------------------------------------------
-- Every create, edit and delete is recorded by a trigger, with who did it and what changed, so the
-- trail is complete however a change is made. Nobody can edit or delete entries (no write policies).
create table public.activity_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_email text,                 -- null: the mail crawler, or someone working directly in Supabase
  actor_name text,
  action text not null,             -- created | updated | deleted | synced
  entity text not null,             -- partners | prospects | meetings | actions | opportunities | engagements | lists | scheduled_events | crawl_runs
  record_id text,
  label text,                       -- company / item / title at the time, so deleted records still read well
  changes jsonb                     -- updates: {"field": [old, new]}; sync runs: the run's numbers
);
create index activity_log_at_idx on public.activity_log (at desc);
create index activity_log_record_idx on public.activity_log (record_id, at desc);

create or replace function public.log_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  actor text := lower(auth.jwt() ->> 'email');
  rec jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  prev jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  diff jsonb := '{}';
  k text;
  who text;
  lbl text;
begin
  -- The crawler adds and refreshes schedule entries on every sync; record only what people do there
  if tg_table_name = 'scheduled_events' and actor is null then return null; end if;

  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(rec) loop
      if k not in ('updated_at', 'created_at') and (rec -> k) is distinct from (prev -> k) then
        diff := diff || jsonb_build_object(k, jsonb_build_array(prev -> k, rec -> k));
      end if;
    end loop;
    if diff = '{}' then return null; end if;   -- saved without changes
  end if;

  lbl := coalesce(rec ->> 'company', rec ->> 'item', rec ->> 'description', rec ->> 'project', rec ->> 'title', rec ->> 'name');
  if tg_table_name = 'meetings' then
    select p.company || ' · ' || coalesce(rec ->> 'meeting_type', 'Meeting') into lbl
    from public.partners p where p.id = rec ->> 'partner_id';
  end if;
  select t.full_name into who from public.team_members t where t.email = actor;

  insert into public.activity_log (actor_email, actor_name, action, entity, record_id, label, changes)
  values (
    actor,
    coalesce(who, actor, case when auth.role() = 'service_role' then 'Mail sync' else 'Database admin' end),
    case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' else 'deleted' end,
    case when tg_table_name = 'partners' and rec ->> 'kind' = 'prospect' then 'prospects' else tg_table_name end,
    coalesce(rec ->> 'id', rec ->> 'name'),
    lbl,
    case when tg_op = 'UPDATE' then diff end
  );
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['partners','meetings','actions','opportunities','engagements','lists','scheduled_events'] loop
    execute format('create trigger log_activity after insert or update or delete on public.%I for each row execute function public.log_activity()', t);
  end loop;
end $$;

-- Finished mail syncs appear in the trail too
create or replace function public.log_sync_run() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'running' and new.status <> 'running' then
    insert into public.activity_log (actor_name, action, entity, record_id, label, changes)
    values ('Mail sync', 'synced', 'crawl_runs', new.id::text,
      case when new.status = 'ok' then 'Mail sync finished' else 'Mail sync failed' end,
      jsonb_build_object('emails_scanned', new.emails_scanned, 'events_upserted', new.events_upserted, 'error', new.error));
  end if;
  return null;
end $$;
create trigger log_sync_run after update on public.crawl_runs for each row execute function public.log_sync_run();

alter table public.activity_log enable row level security;
create policy "team members read activity" on public.activity_log for select to authenticated using (public.is_team_member());

-- 2) Quick notes on meetings (typed or spoken; the organised fields are filled from them) -----
alter table public.meetings add column notes text;

-- 3) Reminders after meetings end ------------------------------------------------------------
alter table public.scheduled_events add column reminded_at timestamptz;

-- One row per phone or computer that turned reminders on (Web Push subscription)
create table public.push_subscriptions (
  endpoint text primary key,
  email text not null,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
create policy "members manage their own devices" on public.push_subscriptions for all to authenticated
  using (public.is_team_member() and email = lower(auth.jwt() ->> 'email'))
  with check (public.is_team_member() and email = lower(auth.jwt() ->> 'email'));

-- Where to send reminders: filled in by supabase/reminders.sql. The private schema is not exposed by the API.
create schema if not exists private;
create table if not exists private.reminder_settings (
  id int primary key default 1 check (id = 1),
  site_url text not null,
  secret text not null
);

-- Called every 5 minutes by pg_cron (supabase/reminders.sql). Finds partner and prospect meetings that
-- ended in the last 3 hours and aren't logged yet, marks them reminded, and asks the site's
-- /api/notify to push "Log your meeting" to every team member's device.
create or replace function public.send_meeting_reminders() returns int
language plpgsql security definer set search_path = '' as $$
declare
  cfg private.reminder_settings;
  due jsonb;
  subs jsonb;
begin
  select * into cfg from private.reminder_settings where id = 1;
  if cfg is null then return 0; end if;

  with d as (
    update public.scheduled_events e set reminded_at = now()
    where e.partner_id is not null and e.logged_meeting_id is null and e.reminded_at is null
      and e.status in ('confirmed', 'tentative') and not e.all_day
      and coalesce(e.ends_at, e.starts_at + interval '30 minutes') between now() - interval '3 hours' and now()
    returning e.id, e.title, e.partner_id, coalesce(e.ends_at, e.starts_at + interval '30 minutes') as ended_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'title', d.title, 'company', p.company, 'ended_at', d.ended_at)), '[]')
  into due from d left join public.partners p on p.id = d.partner_id;
  if jsonb_array_length(due) = 0 then return 0; end if;

  select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'keys', jsonb_build_object('p256dh', s.p256dh, 'auth', s.auth))), '[]')
  into subs from public.push_subscriptions s
  where s.last_seen > now() - interval '60 days' and exists (select 1 from public.team_members t where t.email = s.email);
  if jsonb_array_length(subs) = 0 then return 0; end if;

  perform net.http_post(
    url := rtrim(cfg.site_url, '/') || '/api/notify',
    body := jsonb_build_object('meetings', due, 'subscriptions', subs),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-secret', cfg.secret),
    timeout_milliseconds := 10000
  );
  return jsonb_array_length(due);
end $$;
revoke execute on function public.send_meeting_reminders() from public, anon, authenticated;
