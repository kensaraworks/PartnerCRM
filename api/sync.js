// POST /api/sync — starts a GitHub Actions mail workflow on demand.
// Body (optional): { job: 'schedule' | 'partners' } (defaults to 'schedule').
// Runs as a Vercel serverless function (and inside server.js for local dev).
// Only team members with can_sync (supabase/team.sql) can call it; the GitHub token never reaches the browser.
//
// Env: SUPABASE_URL, SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY),
//      GH_DISPATCH_TOKEN  fine-grained token, this repo only, "Actions: Read and write"
//      GH_REPO            owner/name (defaults to the repo Vercel deployed from)
//      GH_BRANCH          branch holding the workflow (default: the repo's default branch)

const { reply, readJson } = require('./_team');

const WORKFLOWS = {
  schedule: 'mail-crawler.yml',
  partners: 'partner-scanner.yml',
};
const RECENT_RUN_MS = 10 * 60 * 1000;

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return reply(res, 405, { error: 'Use POST' });

  let body = {};
  try {
    body = await readJson(req);
  } catch {
    return reply(res, 400, { error: 'Invalid JSON body.' });
  }
  const job = body?.job || 'schedule';
  const workflowFile = WORKFLOWS[job];
  if (!workflowFile) return reply(res, 400, { error: 'Unknown sync job. Use "schedule" or "partners".' });

  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY
    || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const ghToken = process.env.GH_DISPATCH_TOKEN;
  const repo = process.env.GH_REPO
    || (process.env.VERCEL_GIT_REPO_OWNER && process.env.VERCEL_GIT_REPO_SLUG
      ? `${process.env.VERCEL_GIT_REPO_OWNER}/${process.env.VERCEL_GIT_REPO_SLUG}` : null);
  if (!supabaseUrl || !anonKey || !ghToken || !repo) {
    return reply(res, 501, { error: 'Sync now is not configured. Set GH_DISPATCH_TOKEN (and GH_REPO) in Vercel; see SETUP.md.' });
  }

  // 1) Caller must be a signed-in team member with sync rights
  const jwt = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return reply(res, 401, { error: 'Sign in first.' });
  const sb = (path) => fetch(`${supabaseUrl}${path}`, { headers: { apikey: anonKey, Authorization: `Bearer ${jwt}` } });
  const userRes = await sb('/auth/v1/user');
  if (!userRes.ok) return reply(res, 401, { error: 'Your session has expired. Sign in again.' });
  const syncRes = await fetch(`${supabaseUrl}/rest/v1/rpc/can_sync`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!syncRes.ok || (await syncRes.json()) !== true) {
    return reply(res, 403, { error: 'Your account is not allowed to start a mail sync.' });
  }

  // 2) Don't start another run of the same job while one is in progress
  const runsRes = await sb(`/rest/v1/crawl_runs?select=status,started_at&job=eq.${encodeURIComponent(job)}&order=started_at.desc&limit=1`);
  const [last] = runsRes.ok ? await runsRes.json() : [];
  if (last?.status === 'running' && Date.now() - new Date(last.started_at) < RECENT_RUN_MS) {
    return reply(res, 409, { error: 'This sync is already running.' });
  }

  // 3) Start the workflow on GH_BRANCH, or the repo's default branch (master/main)
  const ghHeaders = {
    Authorization: `Bearer ${ghToken}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'partner-crm-sync',
  };
  let branch = process.env.GH_BRANCH;
  if (!branch) {
    const repoRes = await fetch(`https://api.github.com/repos/${repo}`, { headers: ghHeaders });
    branch = repoRes.ok ? (await repoRes.json()).default_branch : 'main';
  }
  const gh = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${workflowFile}/dispatches`, {
    method: 'POST',
    headers: { ...ghHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: branch }),
  });
  if (gh.status !== 204) {
    const detail = (await gh.text()).slice(0, 200);
    const hint = gh.status === 401 || gh.status === 403 ? 'Check GH_DISPATCH_TOKEN permissions.'
      : gh.status === 404 || gh.status === 422 ? 'Check GH_REPO / GH_BRANCH and that the workflow file is pushed.' : '';
    return reply(res, 502, { error: `GitHub refused to start the sync (${gh.status}). ${hint}`.trim(), detail });
  }
  return reply(res, 202, { ok: true, job, requestedAt: new Date().toISOString() });
};
module.exports.WORKFLOWS = WORKFLOWS;
