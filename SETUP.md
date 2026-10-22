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
