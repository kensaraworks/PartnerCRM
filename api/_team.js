// Shared by the API functions: checks that the caller is signed in and on the CRM team.
// Files starting with "_" are not turned into endpoints by Vercel.

function supabaseEnv() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY
    || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  return { url, anonKey };
}

function reply(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

/** Request body as an object: Vercel parses JSON for us; the local dev server does not. */
async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw || '{}');
}

/** Returns the caller's email, or replies 401/403 and returns null. */
async function requireTeamMember(req, res) {
  const { url, anonKey } = supabaseEnv();
  if (!url || !anonKey) { reply(res, 501, { error: 'SUPABASE_URL / SUPABASE_ANON_KEY are not set.' }); return null; }
  const jwt = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!jwt) { reply(res, 401, { error: 'Sign in first.' }); return null; }
  const headers = { apikey: anonKey, Authorization: `Bearer ${jwt}` };
  const userRes = await fetch(`${url}/auth/v1/user`, { headers });
  if (!userRes.ok) { reply(res, 401, { error: 'Your session has expired. Sign in again.' }); return null; }
  const member = await fetch(`${url}/rest/v1/rpc/is_team_member`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
  if (!member.ok || (await member.json()) !== true) { reply(res, 403, { error: 'This account is not on the CRM team.' }); return null; }
  return (await userRes.json()).email || '';
}

module.exports = { reply, readJson, requireTeamMember };
