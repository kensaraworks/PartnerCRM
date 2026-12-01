// Tests for the Vercel API helpers (run with: npm test)
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPrompt, sanitize, parseJsonLoose } = require('../api/_notes');

const lists = { meetingTypes: ['Introduction', 'Review'], directions: ['We → Partner', 'Partner → Us', 'Joint'], categories: ['Pricing', 'Document', 'Follow-up'] };

test('sanitize keeps well-formed values and drops invented or malformed ones', () => {
  const out = sanitize({
    meeting: { conclusion: '  Start a referral pilot in November. ', next_meeting_date: '20 Nov', meeting_type: 'Kick-off', discussion: '' },
    action_items: [
      { item: 'Send SOC 2 partner deck', owner: 'Priya', due_date: '2026-10-30', direction: 'Partner → Us', category: 'Document' },
      { item: 'Share pricing', owner: 'Prince', due_date: 'next week', direction: 'Them', category: 'Pricing' },
      { item: '   ' },
    ],
    new_prospects: [
      { company: 'Acme Labs', why: 'Needs ISO 27001 help' },
      { company: 'certpro', why: 'the meeting company itself' },
      { company: 'Toshi Consulting.', why: 'already in the CRM' },
    ],
  }, { lists, companies: ['Toshi Consulting'], meeting: { company: 'CertPro' } });

  assert.equal(out.meeting.conclusion, 'Start a referral pilot in November.');
  assert.equal(out.meeting.next_meeting_date, null, 'non-ISO dates are dropped');
  assert.equal(out.meeting.meeting_type, null, 'values outside the dropdown list are dropped');
  assert.equal(out.meeting.discussion, null);
  assert.equal(out.action_items.length, 2);
  assert.deepEqual(out.action_items[1], { item: 'Share pricing', owner: 'Prince', due_date: null, direction: null, category: 'Pricing' });
  assert.deepEqual(out.new_prospects.map(p => p.company), ['Acme Labs'], 'existing and meeting companies are not proposed again');
});

test('sanitize copes with an empty or broken reply', () => {
  const out = sanitize(null, {});
  assert.deepEqual(out.action_items, []);
  assert.deepEqual(out.new_prospects, []);
  assert.equal(out.meeting.conclusion, null);
});

test('the prompt carries the meeting context, the team and the allowed values', () => {
  const p = buildPrompt({ notes: 'I will send pricing by Friday.', meeting: { company: 'CertPro', date: '2026-10-23' }, lists, team: ['Prince', 'Nitin Arora'], me: 'Prince', companies: ['CertPro'] });
  assert.match(p, /with CertPro on 2026-10-23/);
  assert.match(p, /"I", "me" and "we" refer to them/);
  assert.match(p, /"We → Partner", "Partner → Us", "Joint"/);
  assert.match(p, /NOTES\nI will send pricing by Friday\./);
});

test('parseJsonLoose reads fenced or wrapped JSON', () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('Here you go: {"a":2} thanks'), { a: 2 });
});

test('notify: rejects a wrong secret and words the reminder clearly', async () => {
  process.env.NOTIFY_SECRET = 'right-secret';
  process.env.MAIL_TIMEZONE = 'Asia/Kolkata';
  const notify = require('../api/notify');
  const res = { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
  await notify({ method: 'POST', headers: { 'x-notify-secret': 'wrong' }, body: {} }, res);
  assert.equal(res.statusCode, 401);

  const msg = notify.messageFor({ id: 'abc-1', title: 'SOC 2 referral discussion', company: 'CertPro', ended_at: '2026-10-23T10:30:00Z' });
  assert.equal(msg.title, 'Log your meeting with CertPro');
  assert.match(msg.body, /SOC 2 referral discussion ended at 4:00 pm/i);
  assert.equal(msg.url, '/#/schedule?log=abc-1');
});

test('organise-notes: falls back to Grok (GROK_API_KEY) when Gemini fails, picking a current model', async () => {
  Object.assign(process.env, { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', GEMINI_API_KEY: 'g', GROK_API_KEY: 'xai-test' });
  delete process.env.XAI_API_KEY; delete process.env.GROK_MODEL;
  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    calls.push(String(url));
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/auth/v1/user')) return json({ email: 'prince@kensara.in' });
    if (url.endsWith('/rpc/is_team_member')) return json(true);
    if (url.includes('generativelanguage')) return json({ error: 'quota' }, 429);
    if (url.endsWith('/v1/models')) return json({ data: [{ id: 'grok-3-mini' }, { id: 'grok-4.3' }, { id: 'grok-4.3-fast' }, { id: 'grok-2-image' }] });
    if (url.endsWith('/chat/completions')) {
      assert.equal(JSON.parse(opts.body).model, 'grok-4.3-fast');
      assert.equal(opts.headers.Authorization, 'Bearer xai-test');
      return json({ choices: [{ message: { content: '{"meeting":{"conclusion":"Start a pilot."},"action_items":[],"new_prospects":[]}' } }] });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  try {
    delete require.cache[require.resolve('../api/organise-notes')];
    const handler = require('../api/organise-notes');
    const res = { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
    await handler({ method: 'POST', headers: { authorization: 'Bearer jwt' }, body: { notes: 'We agreed to start a pilot.' } }, res);
    assert.equal(res.statusCode, 200, res.body);
    const out = JSON.parse(res.body);
    assert.equal(out.provider, 'grok');
    assert.equal(out.meeting.conclusion, 'Start a pilot.');
    assert.equal(calls.filter(u => u.includes('generativelanguage')).length, 2, 'both Gemini models were tried first');
  } finally { global.fetch = realFetch; }
});

test('sync: routes schedule vs partners workflows and rejects invalid jobs or non-sync users', async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'anon-key';
  process.env.GH_DISPATCH_TOKEN = 'gh-token';
  process.env.GH_REPO = 'acme/partner-crm';
  process.env.GH_BRANCH = 'main';

  const sync = require('../api/sync');
  assert.deepEqual(sync.WORKFLOWS, { schedule: 'mail-crawler.yml', partners: 'partner-scanner.yml' });

  const makeRes = () => ({ statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } });
  const origFetch = global.fetch;
  const dispatched = [];
  let canSync = true;
  global.fetch = async (url, opts) => {
    if (url.endsWith('/auth/v1/user')) return new Response(JSON.stringify({ email: 'prince@kensara.in' }), { status: 200 });
    if (url.endsWith('/rest/v1/rpc/can_sync')) return new Response(JSON.stringify(canSync), { status: 200 });
    if (url.includes('/rest/v1/crawl_runs')) return new Response('[]', { status: 200 });
    if (url.includes('/actions/workflows/')) {
      dispatched.push({ url, body: opts?.body });
      return new Response(null, { status: 204 });
    }
    return new Response('{}', { status: 404 });
  };
  try {
    // Rejects unknown job
    const badRes = makeRes();
    await sync({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { job: 'unknown' } }, badRes);
    assert.equal(badRes.statusCode, 400);

    // Enforces can_sync
    canSync = false;
    const denyRes = makeRes();
    await sync({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { job: 'partners' } }, denyRes);
    assert.equal(denyRes.statusCode, 403);

    // Dispatches partner-scanner.yml for job='partners'
    canSync = true;
    const okRes = makeRes();
    await sync({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { job: 'partners' } }, okRes);
    assert.equal(okRes.statusCode, 202);
    assert.equal(JSON.parse(okRes.body).job, 'partners');
    assert.match(dispatched[0].url, /\/workflows\/partner-scanner\.yml\/dispatches$/);
  } finally {
    global.fetch = origFetch;
  }
});
