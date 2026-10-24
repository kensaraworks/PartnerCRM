-- Fathom: every recorded meeting is logged automatically (meeting, host company as a prospect,
-- opportunities, action items). Run after 20261023000000_activity_notes_reminders.sql.
-- The last line shows a secret: copy it into Vercel as FATHOM_INGEST_SECRET (see SETUP.md).

-- Meetings know where they came from
alter table public.meetings add column source text;         -- null = typed in the CRM; 'fathom' = auto-logged
alter table public.meetings add column source_id text;      -- Fathom recording id (one meeting per recording)
alter table public.meetings add column source_url text;     -- link to the Fathom recording
create unique index meetings_source_idx on public.meetings (source, source_id) where source_id is not null;

-- Every webhook Fathom sends, kept as received, so nothing is lost and failures can be retried
create table public.fathom_inbox (
  recording_id text primary key,
  received_at timestamptz not null default now(),
  status text not null default 'received',   -- received | logged | skipped | error
  meeting_id text references public.meetings(id) on delete set null,
  error text,
  payload jsonb not null
);
alter table public.fathom_inbox enable row level security;
create policy "team members read fathom inbox" on public.fathom_inbox for select to authenticated using (public.is_team_member());

-- Shared secret between the website's /api/fathom and these functions (the private schema is not exposed by the API)
create schema if not exists private;
create table if not exists private.integration_secrets (name text primary key, secret text not null);
insert into private.integration_secrets (name, secret)
values ('fathom', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (name) do nothing;

create or replace function private.fathom_secret_ok(p_secret text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.integration_secrets where name = 'fathom' and secret = p_secret and length(p_secret) >= 32);
$$;

-- Website address or "acme.com" -> "acme.com"
create or replace function private.host_of(v text) returns text
language sql immutable set search_path = '' as $$
  select nullif(split_part(regexp_replace(regexp_replace(lower(trim(coalesce(v, ''))), '^https?://', ''), '^www\.', ''), '/', 1), '');
$$;

-- The activity trail credits work done by an integration (e.g. 'Fathom') when it says so
create or replace function public.log_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  actor text := lower(auth.jwt() ->> 'email');
  via text := nullif(current_setting('app.actor', true), '');
  rec jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  prev jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  diff jsonb := '{}';
  k text;
  who text;
  lbl text;
begin
  -- The crawler adds and refreshes schedule entries on every sync; record only what people do there
  if tg_table_name = 'scheduled_events' and actor is null and via is null then return null; end if;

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
    coalesce(who, actor, via, case when auth.role() = 'service_role' then 'Mail sync' else 'Database admin' end),
    case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' else 'deleted' end,
    case when tg_table_name = 'partners' and rec ->> 'kind' = 'prospect' then 'prospects' else tg_table_name end,
    coalesce(rec ->> 'id', rec ->> 'name'),
    lbl,
    case when tg_op = 'UPDATE' then diff end
  );
  return null;
end $$;

-- Step 1, called by /api/fathom when a webhook arrives: store it, and hand back what the website needs
-- to organise it (team, dropdown values, known companies). Returns already_logged = true for repeats.
create or replace function public.fathom_receive(p_secret text, p_recording_id text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  st text;
begin
  if not private.fathom_secret_ok(p_secret) then raise exception 'not allowed' using errcode = '42501'; end if;
  insert into public.fathom_inbox (recording_id, payload) values (p_recording_id, p_payload)
  on conflict (recording_id) do update set payload = excluded.payload, received_at = now()
    where public.fathom_inbox.status <> 'logged'
  returning status into st;
  return jsonb_build_object(
    'already_logged', st is null,
    'team', (select coalesce(jsonb_agg(jsonb_build_object('name', full_name, 'email', email)), '[]') from public.team_members),
    'lists', (select coalesce(jsonb_object_agg(name, to_jsonb(items)), '{}') from public.lists
              where name in ('Meeting Type', 'Solution Area', 'Direction', 'Category')),
    'companies', (select coalesce(jsonb_agg(company order by company), '[]') from public.partners)
  );
end $$;

-- Step 2: write the organised meeting. p_data:
-- {"company": {"name", "domain", "contact", "email", "focus_areas"},
--  "meeting": {date, time, meeting_type, mode, owner, our_attendees, partner_attendees, agenda, discussion,
--              conclusion, details_to_share, next_steps, next_meeting_date, notes},
--  "starts_at", "share_url",
--  "action_items": [{item, owner, due_date, direction, category}],
--  "opportunities": [{description, solution_area, value, target_client, remarks}]}
create or replace function public.fathom_ingest(p_secret text, p_recording_id text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  co jsonb := coalesce(p_data -> 'company', '{}');
  m jsonb := coalesce(p_data -> 'meeting', '{}');
  dom text := private.host_of(co ->> 'domain');
  pid text;
  new_prospect boolean := false;
  mid text;
  ev uuid;
  a jsonb;
  o jsonb;
  n_actions int := 0;
  n_opps int := 0;
begin
  if not private.fathom_secret_ok(p_secret) then raise exception 'not allowed' using errcode = '42501'; end if;
  perform set_config('app.actor', 'Fathom', true);

  -- Already logged (Fathom can retry a delivery)
  select id into mid from public.meetings where source = 'fathom' and source_id = p_recording_id;
  if mid is not null then return jsonb_build_object('meeting_id', mid, 'duplicate', true); end if;

  -- Host company: by email domain (website or "other email domains"), then by name
  if dom is not null then
    select p.id into pid from public.partners p
    where private.host_of(p.website) = dom
       or dom = any (string_to_array(replace(lower(coalesce(p.email_domains, '')), ' ', ''), ','))
    order by p.kind = 'partner' desc limit 1;
  end if;
  if pid is null and nullif(trim(co ->> 'name'), '') is not null then
    select p.id into pid from public.partners p where lower(p.company) = lower(trim(co ->> 'name')) limit 1;
  end if;
  if pid is null then
    if nullif(trim(co ->> 'name'), '') is null then
      update public.fathom_inbox set status = 'skipped', error = 'No outside company in this meeting' where recording_id = p_recording_id;
      return jsonb_build_object('skipped', 'No outside company in this meeting');
    end if;
    insert into public.partners (kind, prospect_stage, company, website, contact, email, focus_areas, lead_source)
    values ('prospect', 'New lead', trim(co ->> 'name'), dom, nullif(co ->> 'contact', ''), nullif(co ->> 'email', ''),
            nullif(co ->> 'focus_areas', ''), 'Fathom meeting')
    returning id into pid;
    new_prospect := true;
  end if;

  insert into public.meetings (date, time, partner_id, meeting_type, mode, owner, our_attendees, partner_attendees, agenda,
    discussion, conclusion, details_to_share, next_steps, next_meeting_date, notes, source, source_id, source_url)
  values ((m ->> 'date')::date, m ->> 'time', pid, m ->> 'meeting_type', coalesce(m ->> 'mode', 'Online'), m ->> 'owner',
    m ->> 'our_attendees', m ->> 'partner_attendees', m ->> 'agenda', m ->> 'discussion', m ->> 'conclusion',
    m ->> 'details_to_share', m ->> 'next_steps', (m ->> 'next_meeting_date')::date, m ->> 'notes',
    'fathom', p_recording_id, p_data ->> 'share_url')
  returning id into mid;

  for a in select * from jsonb_array_elements(coalesce(p_data -> 'action_items', '[]')) loop
    continue when nullif(trim(a ->> 'item'), '') is null;
    insert into public.actions (meeting_id, partner_id, date_raised, item, owner, due_date, direction, category, status)
    values (mid, pid, (m ->> 'date')::date, trim(a ->> 'item'), a ->> 'owner', (a ->> 'due_date')::date,
            a ->> 'direction', a ->> 'category', 'Open');
    n_actions := n_actions + 1;
  end loop;

  for o in select * from jsonb_array_elements(coalesce(p_data -> 'opportunities', '[]')) loop
    continue when nullif(trim(o ->> 'description'), '') is null;
    insert into public.opportunities (partner_id, meeting_id, description, solution_area, value, target_client, remarks, stage, owner, last_updated)
    values (pid, mid, trim(o ->> 'description'), o ->> 'solution_area', (o ->> 'value')::numeric, o ->> 'target_client',
            o ->> 'remarks', 'Identified', m ->> 'owner', current_date);
    n_opps := n_opps + 1;
  end loop;

  -- Mark the matching Schedule entry as logged (the nearest one within 45 minutes, same or no company)
  if p_data ->> 'starts_at' is not null then
    select e.id into ev from public.scheduled_events e
    where e.logged_meeting_id is null and e.status <> 'dismissed'
      and (e.partner_id = pid or e.partner_id is null)
      and e.starts_at between (p_data ->> 'starts_at')::timestamptz - interval '45 minutes'
                          and (p_data ->> 'starts_at')::timestamptz + interval '45 minutes'
    order by e.partner_id is null, abs(extract(epoch from e.starts_at - (p_data ->> 'starts_at')::timestamptz))
    limit 1;
    if ev is not null then
      update public.scheduled_events set logged_meeting_id = mid, partner_id = coalesce(partner_id, pid),
        partner_locked = partner_locked or partner_id is null
      where id = ev;
    end if;
  end if;

  update public.fathom_inbox set status = 'logged', meeting_id = mid, error = null where recording_id = p_recording_id;
  return jsonb_build_object('meeting_id', mid, 'partner_id', pid, 'new_prospect', new_prospect,
    'action_items', n_actions, 'opportunities', n_opps, 'schedule_entry', ev);
end $$;

create or replace function public.fathom_failed(p_secret text, p_recording_id text, p_error text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.fathom_secret_ok(p_secret) then raise exception 'not allowed' using errcode = '42501'; end if;
  -- A retry that overlapped a successful delivery must not mark the meeting as failed
  update public.fathom_inbox set status = 'error', error = left(p_error, 1000) where recording_id = p_recording_id and status <> 'logged';
end $$;

-- Only the website (with the secret) calls these
revoke execute on function public.fathom_receive(text, text, jsonb), public.fathom_ingest(text, text, jsonb),
  public.fathom_failed(text, text, text) from public;
grant execute on function public.fathom_receive(text, text, jsonb), public.fathom_ingest(text, text, jsonb),
  public.fathom_failed(text, text, text) to anon, authenticated;

select secret as "Copy this into Vercel as FATHOM_INGEST_SECRET" from private.integration_secrets where name = 'fathom';
