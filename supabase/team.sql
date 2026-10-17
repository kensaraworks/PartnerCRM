-- The CRM team. Only these people can sign in and see data; only can_sync = true may press "Sync now".
-- 1) Put each person's real email below (lower case), then run this file in the Supabase SQL Editor.
-- 2) Create each login under Authentication → Users → Add user → Create new user, with the SAME email
--    and "Auto confirm" ticked. A login whose email is not listed here sees nothing.
-- Safe to run again: it updates names and sync rights. To remove someone, delete their row
-- here (delete from public.team_members where email = '…';) and delete their login in Authentication → Users.

insert into public.team_members (email, full_name, can_sync) values
  ('prince@kensara.in',        'Prince',      true),
  ('nitin@kensara.in',         'Nitin Arora', false),
  ('rudraksh@kensara.in',      'Rudraksh',    false)
on conflict (email) do update set full_name = excluded.full_name, can_sync = excluded.can_sync;
