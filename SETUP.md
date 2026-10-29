# Setup: Supabase + Vercel + GitHub Actions

Setup takes about 20 minutes, in this order. You need accounts on Supabase, Vercel and GitHub, a Google AI Studio key (Gemini) and, optionally, an xAI key (Grok).

## 1. Supabase (database and logins)

1. Create a project at https://supabase.com and choose the **Mumbai (ap-south-1)** region.
2. Open **SQL Editor** and run these files in order:
   - `supabase/migrations/20261017000000_init.sql` creates the tables.
   - `supabase/migrations/20261017010000_team.sql` limits the CRM to the people in the team list, and **Sync now** to those allowed to sync.
   - `supabase/seed.sql` adds the dropdown lists and your 11 companies.
   - `supabase/team.sql` is the team list: Prince (can sync), Nitin Arora and Rudraksh. **Put their real email addresses in it first.**

   Or let GitHub Actions run the first three: after step 2 below, add the secrets `SUPABASE_ACCESS_TOKEN` (https://supabase.com/dashboard/account/tokens), `SUPABASE_PROJECT_REF` (the ID in your project URL) and `SUPABASE_DB_PASSWORD` (the database password you chose), then run **Actions → Supabase migrate** with **Also run seed.sql** ticked. Then run `supabase/team.sql` in the SQL Editor. Use one route or the other: if you ran the SQL by hand, the workflow would try to create the tables again and fail.
3. Under **Authentication → Sign In / Providers**, turn **off** "Allow new users to sign up". Only people you add can then sign in.
4. Under **Authentication → Users → Add user → Create new user**, create a login for each of the three, using **the same email as in `team.sql`**, a password, and "Auto confirm" ticked. Send each person their password; the CRM's sign-in page is where they use it.

   A login whose email isn't in `team.sql` is signed straight out with "This account is not on the CRM team". To change who can sync or add someone later, edit `team.sql` and run it again.
5. Under **Project Settings → API Keys**, copy:
   - **Project URL**
   - the **anon / publishable** key. This goes to Vercel and is safe in the browser.
   - the **service_role / secret** key. This goes only to GitHub Actions. Never put it in Vercel or the front end.

## 2. GitHub (code + crawler)

1. Create a **private** repository and push this folder to it. Keep the repository private, because Actions logs live there.
2. Under **Settings → Secrets and variables → Actions → Secrets**, add:

   | Secret | Value |
   |---|---|
   | `IMAP_USER` | your Hostinger email address |
   | `IMAP_PASSWORD` | that mailbox's password |
   | `SUPABASE_URL` | Project URL from step 1.5 |
   | `SUPABASE_SERVICE_ROLE_KEY` | service_role / secret key |
   | `GEMINI_API_KEY` | from https://aistudio.google.com/apikey |
   | `XAI_API_KEY` | from https://console.x.ai (optional; used when Gemini fails or hits its limit) |

3. Optional settings go under **Variables**: `MAIL_TIMEZONE` (default `Asia/Kolkata`), `MAILBOXES` (default `INBOX`; e.g. `INBOX,INBOX.Partners`; the Sent folder is added automatically), `INCLUDE_SENT` (default `true`; `false` stops reading Sent), `GEMINI_MODEL` (default `gemini-3.8-flash`), `GEMINI_FALLBACK_MODEL` (default `gemini-3.5-flash-lite`, tried when the main model is busy or at its free-tier limit; `none` turns it off), `GROK_MODEL` (default `grok-3-mini`) and `IMAP_HOST` (default `imap.hostinger.com`).
4. Under **Actions → Mail crawler → Run workflow**, tick **Dry run** for the first run. Check that the log lists your meetings, then run it again without Dry run. The dry run's AI answers are cached, so the real run reuses them instead of asking Gemini again and finishes much faster.

   To re-read everything once (for example after a sync was cancelled, or to pick up older meetings), tick **Full rescan** and set **Days of mail to read**. It re-reads that whole period: meetings already saved are updated, never duplicated; meetings you hid or linked by hand stay as they are; and Gemini's earlier answers are reused, so it is quick. If it hits the 11-minute limit, the next sync carries on.

The crawler runs **only when started manually**: from the CRM's **Sync now** button, or **Run workflow** on this Actions page. There is no automatic schedule. Each sync reads every email that arrived since the previous one, so nothing is missed between syncs. A very large backlog is spread over several syncs, up to 400 emails each (and up to 40 AI calls each; emails over that wait for the next sync). Each email's AI answer is remembered for 60 days, so an email is never sent to the AI twice. If Gemini is overloaded, each request gives up after 45 seconds and the crawler moves to the backup model; a sync stops itself after 11 minutes and leaves any remaining emails for the next one. A sync uses about 1 Actions minute; private repositories get 2,000 free minutes a month.

## 3. Vercel (the CRM website)

Vercel deploys from GitHub on its own: every push to `master` goes to production and every pull request gets a preview URL. GitHub Actions runs the **CI** workflow (tests and build check) on the same pushes.

1. On https://vercel.com, choose **Add New → Project** and import the GitHub repository. Leave Framework Preset as **Other**; `vercel.json` already sets the build.
2. **Before pressing Deploy**, open **Environment Variables** on the import page and add:
   - `SUPABASE_URL` = Project URL
   - `SUPABASE_ANON_KEY` = anon / publishable key

   Without them the build stops with "Missing SUPABASE_URL and SUPABASE_ANON_KEY". If that already happened, add them under the project's **Settings → Environment Variables** (Production and Preview), then **Deployments → ⋯ → Redeploy**.
3. Deploy, then open the site and sign in with a user from step 1.4.
4. In Supabase under **Authentication → URL Configuration**, set **Site URL** to your Vercel address.

### Enable the "Sync now" button

The Schedule page's **Sync now** button is the normal way to run the crawler. Press it whenever you want the schedule updated, for example at the start of the day.

1. On GitHub, go to **Settings → Developer settings → Fine-grained tokens → Generate new token**.
   - **Repository access:** only this repository
   - **Permissions → Actions:** Read and write. No other permissions are needed.
   - **Expiration:** up to a year. Set a reminder to renew it.
2. In Vercel, add these Environment Variables and redeploy:
   - `GH_DISPATCH_TOKEN` = the token
   - `GH_REPO` = `kensaraworks/PartnerCRM`. Optional when Vercel deploys from that repo.
   - `GH_BRANCH`: optional. Defaults to the repository's default branch (`master`).

The button appears only for team members with sync rights (Prince); the server checks this too, and the token stays on Vercel's server. A sync takes about 1–2 minutes, mostly while GitHub starts a machine. The page shows "Syncing mail…" and refreshes on its own when the run finishes. Pressing it while a run is in progress does nothing.

## 4. Activity trail, quick notes and meeting reminders

### Activity trail and quick notes
1. In Supabase **SQL Editor**, run `supabase/migrations/20261023000000_activity_notes_reminders.sql`. From then on every change anyone makes is recorded: see the **Activity** page and the **History** box on each record.
2. In Vercel **Settings → Environment Variables**, add `GEMINI_API_KEY` (the same key as in GitHub) and redeploy. This turns on **Organise notes** in the meeting form. Optionally add `GROK_API_KEY` (an xAI key from https://console.x.ai; `XAI_API_KEY` also works): when both Gemini models fail or hit their limit, the notes go to Grok instead. The newest quick Grok model the key can use is picked automatically; set `GROK_MODEL` to choose one.

In **Log meeting**, type or press **🎤 Speak** in **Quick notes** (voice typing works in Chrome and Edge, and on phones; choose English or हिन्दी). **Organise notes** fills the discussion, conclusion, details to share and next steps, and lists the action items and new companies it heard. Untick anything you don't want, then **Save**: the meeting, its action items (linked to the meeting) and new prospects (stage *New lead*) are created together. The raw notes are kept with the meeting.

### Reminders after each meeting
A few minutes after a partner or prospect meeting in the Schedule ends, everyone who turned reminders on gets a notification: *Log your meeting with …*. Tapping it opens the Log meeting form for that meeting. Meetings already logged, hidden or cancelled get no reminder, and each meeting is reminded once.

1. **Make a key pair.** On your computer, in the `PartnerCRM` folder: `npm install`, then `npx web-push generate-vapid-keys`.
2. **In Vercel**, add `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (from step 1) and `VAPID_SUBJECT` = `mailto:prince@kensara.in`.
3. **In Supabase SQL Editor**, open `supabase/reminders.sql`, check the site address on the line marked `SITE`, and run it. Copy the secret it shows into Vercel as `NOTIFY_SECRET`.
4. **Redeploy** in Vercel.
5. **On each phone and computer**, open the CRM → **Lists & Data → Meeting reminders → Turn on for this device**, and allow notifications. **iPhone/iPad:** first tap Share → **Add to Home Screen**, open the CRM from the Home Screen icon, and turn reminders on there (Apple only allows notifications for Home Screen apps). **Send a test notification** checks the device.

Reminders come from meetings in the Schedule, so they depend on mail being synced (**Sync now**) after the invite arrives.



## 5. Fathom: meetings logged automatically

When Fathom finishes processing a recorded meeting (Zoom, Teams or Meet), it sends the meeting to the CRM, which logs it with no one typing anything:
- **Meeting**: date and time, attendees, owner, and Gemini's discussion points, conclusion, details to share, next steps and next meeting date. Fathom's summary and the recording link are kept in Quick notes. It is tagged **Auto-logged by Fathom** (Meetings → filter *Auto-logged by Fathom*).
- **Host company**: recognised from the outside attendees' email domain (website or *Other email domains*). If it isn't in the CRM yet, it is added as a prospect (stage *New lead*). Meetings with only our own team are skipped.
- **Action items** (from Fathom, with owners and due dates) and **opportunities** (stage *Identified*), linked to the meeting.
- The matching Schedule entry is marked as logged, so no reminder is sent for it.

Fathom's own summary email keeps arriving as usual. Without `GEMINI_API_KEY` in Vercel, meetings are still logged, with Fathom's summary as the discussion and Fathom's action items, but no opportunities. **Lists & Data → Fathom** shows what arrived and whether it was logged.

Setup (once):
1. In Supabase **SQL Editor**, run `supabase/migrations/20261024000000_fathom.sql`. The last line shows a secret: add it in Vercel as `FATHOM_INGEST_SECRET`.
2. Redeploy in Vercel, so `/api/fathom` is live.
3. In Fathom, create the webhook (Fathom's API docs → *Create a webhook*, with your Fathom API key):
   ```json
   {
     "destination_url": "https://partner-crm-lac.vercel.app/api/fathom",
     "triggered_for": ["my_recordings", "shared_external_recordings"],
     "include_summary": true,
     "include_action_items": true,
     "include_transcript": false,
     "include_crm_matches": false
   }
   ```
   The reply contains `"secret": "whsec_…"`: add it in Vercel as `FATHOM_WEBHOOK_SECRET` and **redeploy again**.
4. Record a short test meeting with Fathom and check **Lists & Data → Fathom**.

## 6. Recording meetings yourself (no bot)

**● Record** (top bar, or next to any upcoming meeting in the Schedule) transcribes a meeting on your own computer. Nothing joins the call, so there's no "allow to join" for the host. Works for Google Meet, Teams and Zoom, in **Chrome or Edge on a computer** (phones can't capture another app's sound, so the button is hidden there).

1. Press **● Record**, confirm, then choose what to share: the meeting's **browser tab** (Google Meet, or Teams/Zoom in the browser), or **Entire screen** for the Teams or Zoom desktop app. Tick **Share audio** / **Share system audio**. Your microphone is added for your own voice. Headphones give the cleanest transcript.
2. A bar at the bottom right shows the time and the transcript as it arrives (about 30 seconds behind). You can keep using the CRM.
3. **Stop & log** opens Log meeting with the transcript in Quick notes and runs **Organise notes**: check it and Save.

How it works: OpenAI's Whisper (base) runs **inside the browser** on your computer. The first recording downloads the model once (about 75 MB, from Hugging Face) and the browser keeps it. **The audio never leaves your computer and is not stored**; only the transcript text is saved with the meeting, and Organise notes sends that text to Gemini (`GEMINI_API_KEY` in Vercel, as in section 4). If the page is closed by accident, the transcript so far is offered again (**Log it**) the next time you open the CRM.

Tell the other participants you are taking AI notes: recording a call without telling them can be against the law in some places and against the meeting platform's or the partner's terms.



## 7. Partner CRM Recorder extension (Meet, Teams web, Zoom web: one click)

For calls in the browser (Google Meet, Teams on the web, Zoom's web client), the **Partner CRM Recorder** Chrome extension records with one click on the meeting tab: no bot, no screen picker. It captures the meeting tab and your microphone, transcribes on your computer with Whisper, and opens **Log meeting** in the CRM, organised and linked to the Schedule entry. Install and use: see `extension/README.md` (about 5 minutes, once per computer). For the Teams or Zoom desktop apps, use **● Record** in the CRM (section 6).

## How the Schedule is built

- The crawler signs in to Hostinger over **IMAP** with read-only access. It never marks mail as read, moves it or deletes it.
- It reads **Inbox and Sent**. The Sent folder is found automatically, so invites and meeting emails you send are picked up too, and a partner is recognised from the To/Cc addresses. An invite in both folders is saved once.
- **Calendar invites** (Google Calendar, Outlook/Teams, Zoom) are read exactly, whether or not you accepted them. This covers recurring series and cancellations. "Not responded" shows when you haven't replied.
- **Plain-text emails** that look like meeting arrangements are sent to **Gemini**. If `gemini-3.8-flash` is busy or hits its free-tier limit, they go to `gemini-3.5-flash-lite`, then to **Grok**. Offered-but-unconfirmed slots show as *Proposed*.
- **Partners and prospects are recognised** from the sender's or organiser's email domain matched against each company's website. If a company emails from another domain, add it in its **Other email domains** field.
- On the Schedule page, a meeting with an unknown company can be **linked** to an existing partner or prospect, or turned into a new prospect with **Add as new prospect**. **✕** hides a meeting that isn't relevant. **Log meeting** turns an event into a Meeting Log record.

**Privacy note:** only emails that look meeting-related are sent to the AI, with the body truncated to 6,000 characters. On free tiers, Google and xAI may use submitted content to improve their models. Avoid the AI step for confidential mail by leaving `GEMINI_API_KEY` and `XAI_API_KEY` empty, in which case only calendar invites are read.

## Local development

```
npm run dev:mock        # preview the UI with demo data, no Supabase needed → http://localhost:4300
npm run dev             # uses real Supabase; needs a .env with SUPABASE_URL and SUPABASE_ANON_KEY
cd crawler && npm test  # crawler tests
cd crawler && npm run dry-run   # read your real mailbox, print found meetings, write nothing (needs crawler/.env)
```
