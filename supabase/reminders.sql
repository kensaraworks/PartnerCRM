-- Turns on "Log your meeting" reminders. Run once in the Supabase SQL Editor, after
-- migrations/20261023000000_activity_notes_reminders.sql. Safe to run again.
-- 1) Put your site's address on the line marked SITE below.
-- 2) Run it. The last line shows a secret: copy it into Vercel as NOTIFY_SECRET and redeploy.

create extension if not exists pg_net;    -- lets the database call the website
create extension if not exists pg_cron;   -- runs the check every 5 minutes

insert into private.reminder_settings (id, site_url, secret)
values (1,
  'https://partner-crm-lac.vercel.app',   -- SITE: your Vercel address, no trailing slash
  replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (id) do update set site_url = excluded.site_url;   -- keeps the existing secret

select cron.schedule('meeting-reminders', '*/5 * * * *', 'select public.send_meeting_reminders()');

select secret as "Copy this into Vercel as NOTIFY_SECRET" from private.reminder_settings;
