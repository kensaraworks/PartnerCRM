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
