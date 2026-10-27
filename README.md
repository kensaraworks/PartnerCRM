# Partner CRM


A CRM built from `Partner_Meet_Tracker.xlsx`. It covers Partners, Meetings, Action Items, Opportunities and Engagements, plus a **Schedule** of upcoming partner meetings read automatically from the Hostinger mailbox.

| Part | Where it runs | Folder |
|---|---|---|
| Web app (static HTML/JS, team sign-in) | Vercel (Git integration; CI tests on GitHub Actions) | `public/`, `api/` |
| Database + logins | Supabase (migrations can be applied from GitHub Actions) | `supabase/` |
| Mail crawler (IMAP → invites + Gemini/Grok → schedule) | GitHub Actions, on demand (**Sync now** button) | `crawler/`, `.github/workflows/` |

See **[SETUP.md](SETUP.md)** for deployment steps. To preview locally with demo data, run `npm run dev:mock` and open http://localhost:4300.

## Branding

The Kensara logo lives in `public/brand/`: `kensara-logo-original.webp` (as supplied), `kensara-logo.png` (full logo, transparent), `kensara-mark.png` (the K mark), `kensara-wordmark.png`, `favicon-32.png` and `apple-touch-icon.png`. The sign-in page shows the full logo, and the sidebar and browser tab show the mark. To change the logo, replace these files and keep the names.

## Who can use it

Only the three people in `supabase/team.sql` can sign in: Prince, Nitin Arora and Rudraksh. All three can view and edit everything; only Prince sees **Sync now**.

## Pages

- **Activity**: everything everyone did, in time order (who created, edited or deleted what, and the exact changes), plus finished mail syncs. Each record also has a **History** box.
- **Dashboard**: today's partner meetings, the Excel tracker's metrics, action items due, and pipeline and engagement status.
- **Schedule**: one day at a time with times, join links (Meet, Zoom, Teams…), RSVP status, *Log meeting*, and the next 7 days.
- **Partners**: companies with an agreed NDA, MoU or contract, with everything linked to each one, including upcoming meetings from mail.
- **Prospects**: companies you are meeting while exploring a partnership, tracked by stage (New lead → In discussion → NDA sent → …). **NDA signed: make partner** moves a prospect to Partners and keeps its history.
- **Log meeting → Quick notes**: type or speak the meeting in one box; **Organise notes** fills the conclusion and other fields and proposes action items and new prospects to create with the meeting.
- **Fathom**: every meeting Fathom records is logged automatically: the meeting, the host company as a prospect, opportunities and action items (setup in SETUP.md section 5).
- **● Record**: transcribe a meeting on your own computer with Whisper running in the browser (no bot joins, audio never leaves the PC), then file it with Organise notes (SETUP.md section 6).
- **Partner CRM Recorder** (Chrome extension, `extension/`): one click on a Google Meet, Teams (web) or Zoom (web) tab records it the same way, without the screen picker.
- **Meeting reminders**: a push notification on phone or desktop when a partner meeting ends, to log it (turn on in **Lists & Data**).
- **Meetings / Action Items / Opportunities / Engagements**: same fields as the Excel sheets, with search, filters, sorting and CSV export.
- **Lists & Data**: dropdown values and exports.
