# Setup: Supabase + Vercel + GitHub Actions

Setup takes about 20 minutes, in this order. You need accounts on Supabase, Vercel and GitHub, a Google AI Studio key (Gemini) and, optionally, an xAI key (Grok).

## 1. Supabase (database and logins)

1. Create a project at https://supabase.com and choose the **Mumbai (ap-south-1)** region.
2. Open **SQL Editor** and run these two files in order:
   - `supabase/migrations/20261017000000_init.sql` creates the tables and security rules.
   - `supabase/seed.sql` adds the dropdown lists and your 11 partners.
   Or let GitHub Actions do it: after step 2 below, add the secrets `SUPABASE_ACCESS_TOKEN` (https://supabase.com/dashboard/account/tokens), `SUPABASE_PROJECT_REF` (the ID in your project URL) and `SUPABASE_DB_PASSWORD` (the database password you chose), then run **Actions → Supabase migrate** with **Also run seed.sql** ticked. Later schema changes go in new files under `supabase/migrations/` and are applied by running the same workflow. Use one route or the other: if you ran the SQL by hand, the workflow would try to create the tables again and fail.
3. Under **Authentication → Sign In / Providers**, turn **off** "Allow new users to sign up". Only people you add can then sign in.
4. Under **Authentication → Users → Add user → Create new user**, add each team member with an email and password, and tick "Auto confirm".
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

3. Optional settings go under **Variables**: `MAIL_TIMEZONE` (default `Asia/Kolkata`), `MAILBOXES` (default `INBOX`; e.g. `INBOX,INBOX.Partners`), `GEMINI_MODEL` (default `gemini-2.5-flash`), `GROK_MODEL` (default `grok-3-mini`) and `IMAP_HOST` (default `imap.hostinger.com`).
4. Under **Actions → Mail crawler → Run workflow**, tick **Dry run** for the first run. Check that the log lists your meetings, then run it again without Dry run.

The crawler runs **only when started manually**: from the CRM's **Sync now** button, or **Run workflow** on this Actions page. There is no automatic schedule. Each sync reads every email that arrived since the previous one, so nothing is missed between syncs. A very large backlog is spread over several syncs, up to 400 emails each. A sync uses about 1 Actions minute; private repositories get 2,000 free minutes a month.

## 3. Vercel (the CRM website), deployed by GitHub Actions

GitHub Actions builds and deploys the site: every push to `master` goes to production, and every pull request gets a preview URL. The **Deploy to Vercel** workflow runs the tests first and deploys only if they pass. `vercel.json` turns off Vercel's own Git deployments so nothing deploys twice.

1. On https://vercel.com, choose **Add New → Project** and import the GitHub repository. Leave Framework Preset as **Other**; `vercel.json` already sets the build.
2. Under the project's **Settings → Environment Variables**, add these for Production and Preview:
   - `SUPABASE_URL` = Project URL
   - `SUPABASE_ANON_KEY` = anon / publishable key
3. Collect three values for GitHub:
   - **Token:** Vercel **Account Settings → Tokens → Create**, scoped to your team.
   - **Org ID:** **Team Settings → General → Team ID** (for a personal account, **Account Settings → General → Vercel ID**).
   - **Project ID:** the project's **Settings → General → Project ID**.
4. In GitHub under **Settings → Secrets and variables → Actions → Secrets**, add `VERCEL_TOKEN`, `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`.
5. Under **Actions → Deploy to Vercel → Run workflow**, deploy for the first time. The run summary shows the site address.
6. Open the site and sign in with a user from step 1.4.
7. In Supabase under **Authentication → URL Configuration**, set **Site URL** to your Vercel address.

Without the three Vercel secrets the workflow still runs the tests and skips the deploy with a warning.

### Enable the "Sync now" button

The Schedule page's **Sync now** button is the normal way to run the crawler. Press it whenever you want the schedule updated, for example at the start of the day.

1. On GitHub, go to **Settings → Developer settings → Fine-grained tokens → Generate new token**.
   - **Repository access:** only this repository
   - **Permissions → Actions:** Read and write. No other permissions are needed.
   - **Expiration:** up to a year. Set a reminder to renew it.
2. In Vercel, add these Environment Variables, then redeploy with **Actions → Deploy to Vercel → Run workflow**:
   - `GH_DISPATCH_TOKEN` = the token
   - `GH_REPO` = `kensaraworks/PartnerCRM` (your `owner/repo`)
   - `GH_BRANCH`: optional. Defaults to the repository's default branch (`master`).

The button only works for signed-in users, and the token stays on Vercel's server. A sync takes about 1–2 minutes, mostly while GitHub starts a machine. The page shows "Syncing mail…" and refreshes on its own when the run finishes. Pressing it while a run is in progress does nothing.

## How the Schedule is built

- The crawler signs in to Hostinger over **IMAP** with read-only access. It never marks mail as read, moves it or deletes it.
- **Calendar invites** (Google Calendar, Outlook/Teams, Zoom) are read exactly, whether or not you accepted them. This covers recurring series and cancellations. "Not responded" shows when you haven't replied.
- **Plain-text emails** that look like meeting arrangements are sent to **Gemini**. If Gemini fails or hits its limit, they go to **Grok**. Offered-but-unconfirmed slots show as *Proposed*.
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
