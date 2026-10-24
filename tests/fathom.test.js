// Tests for the Fathom webhook helpers (run with: npm test)
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { verifySignature, readPayload, hostDomain, buildIngest, buildPrompt } = require('../api/_fathom');

const secret = 'whsec_' + Buffer.from('a-test-signing-key-of-decent-length').toString('base64');
function sign(body, { id = 'msg_1', ts = Math.floor(Date.now() / 1000), key = secret } = {}) {
  const k = Buffer.from(key.replace(/^whsec_/, ''), 'base64');
  const sig = crypto.createHmac('sha256', k).update(`${id}.${ts}.${body}`).digest('base64');
  return { 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': `v1,${sig}` };
}

// Shaped like Fathom's "new meeting content ready" payload
const payload = {
  recording_id: 123456,
  meeting_title: 'Acme Labs <> Kensara: ISO 27001',
  scheduled_start_time: '2026-10-24T05:30:00Z',
  scheduled_end_time: '2026-10-24T06:00:00Z',
  share_url: 'https://fathom.video/share/xyz',
  recorded_by: { name: 'Prince', email: 'prince@kensara.in', email_domain: 'kensara.in' },
  calendar_invitees: [
    { name: 'Prince', email: 'prince@kensara.in', email_domain: 'kensara.in', is_external: false },
    { name: 'Nitin', email: 'nitin@kensara.in', email_domain: 'kensara.in', is_external: false },
    { name: 'Priya Nair', email: 'priya@acmelabs.io', email_domain: 'acmelabs.io', is_external: true },
    { name: 'Raj', email: 'raj@acmelabs.io', email_domain: 'acmelabs.io', is_external: true },
    { name: 'Consultant', email: 'someone@gmail.com', email_domain: 'gmail.com', is_external: true },
  ],
  default_summary: { template_name: 'General', markdown_formatted: '## Summary\nAcme needs ISO 27001 by March. Budget around 4.5 lakh.' },
  action_items: [
    { description: 'Send ISO 27001 proposal', assignee: { name: 'Prince', email: 'prince@kensara.in' } },
    { description: 'Share current security policies', assignee: { name: 'Priya Nair', email: 'priya@acmelabs.io' } },
  ],
};
const ctx = {
  team: [{ name: 'Prince', email: 'prince@kensara.in' }, { name: 'Nitin Arora', email: 'nitin@kensara.in' }],
  lists: { Direction: ['We → Partner', 'Partner → Us', 'Joint'], 'Solution Area': ['AI Automation', 'Other'], 'Meeting Type': ['Introduction', 'Review'], Category: ['Proposal', 'Document'] },
  companies: ['CertPro'],
};

test('signature: accepts a genuine Fathom request, rejects tampering, wrong keys and old timestamps', () => {
  const body = JSON.stringify(payload);
  assert.equal(verifySignature(secret, sign(body), body), true);
  assert.equal(verifySignature(secret, sign(body), body.replace('ISO', 'SOC')), false, 'changed body');
  assert.equal(verifySignature(secret, sign(body, { key: 'whsec_' + Buffer.from('another-key').toString('base64') }), body), false, 'wrong key');
  assert.equal(verifySignature(secret, sign(body, { ts: Math.floor(Date.now() / 1000) - 3600 }), body), false, 'an hour old');
  const multi = sign(body);
  multi['webhook-signature'] = `v1,AAAA ${multi['webhook-signature']}`;
  assert.equal(verifySignature(secret, multi, body), true, 'any listed signature may match');
  assert.equal(verifySignature('', sign(body), body), false, 'no secret configured');
});

test('the host company is the outside business domain, ignoring personal email', () => {
  const m = readPayload(payload);
  assert.equal(m.recordingId, '123456');
  assert.deepEqual(m.internal.map(i => i.name), ['Prince', 'Nitin']);
  assert.equal(hostDomain(m.external, 'kensara.in'), 'acmelabs.io');
  assert.equal(hostDomain([{ domain: 'gmail.com' }], 'kensara.in'), null);
});

test('without AI: the summary is filed as-is and Fathom action items are used', () => {
  const { recordingId, data } = buildIngest(payload, ctx, null);
  assert.equal(recordingId, '123456');
  assert.deepEqual(data.company, { name: 'Acmelabs', domain: 'acmelabs.io', contact: 'Priya Nair', email: 'priya@acmelabs.io', focus_areas: null });
  assert.equal(data.meeting.date, '2026-10-24');
  assert.equal(data.meeting.time, '11:00 AM', 'shown in India time');
  assert.equal(data.meeting.owner, 'Prince');
  assert.equal(data.meeting.our_attendees, 'Prince, Nitin Arora', 'team names from the CRM');
  assert.equal(data.meeting.partner_attendees, 'Priya Nair, Raj, Consultant');
  assert.match(data.meeting.discussion, /ISO 27001 by March/);
  assert.match(data.meeting.notes, /fathom\.video\/share\/xyz/);
  assert.deepEqual(data.action_items.map(a => [a.item, a.owner, a.direction]), [
    ['Send ISO 27001 proposal', 'Prince', 'We → Partner'],
    ['Share current security policies', 'Priya Nair', 'Partner → Us'],
  ]);
  assert.deepEqual(data.opportunities, []);
});

test('with AI: company name, organised fields, opportunities and action items, all checked', () => {
  const ai = {
    company: { name: 'Acme Labs', focus_areas: 'Security compliance' },
    meeting: { conclusion: 'Send a proposal this week', next_meeting_date: '2026-11-05', meeting_type: 'Kick-off', discussion: '- ISO 27001 by March' },
    opportunities: [{ description: 'ISO 27001 implementation', solution_area: 'Other', value: 450000 }, { description: '' }, { description: 'Bad value', value: 'lots' }],
    action_items: [{ item: 'Send ISO 27001 proposal', owner: 'Prince', due_date: '2026-10-30', direction: 'We → Partner', category: 'Proposal' }, { item: 'Share policies', due_date: 'Friday' }],
  };
  const { data } = buildIngest(payload, ctx, ai);
  assert.equal(data.company.name, 'Acme Labs');
  assert.equal(data.meeting.conclusion, 'Send a proposal this week');
  assert.equal(data.meeting.meeting_type, null, 'not in the dropdown list');
  assert.equal(data.meeting.next_meeting_date, '2026-11-05');
  assert.deepEqual(data.opportunities.map(o => [o.description, o.value]), [['ISO 27001 implementation', 450000], ['Bad value', null]]);
  assert.deepEqual(data.action_items[1], { item: 'Share policies', owner: null, due_date: null, direction: null, category: null });
});

test('the prompt includes the attendees, the CRM companies and the notetaker action items', () => {
  const { meetingForPrompt } = buildIngest(payload, ctx);
  const p = buildPrompt(meetingForPrompt, ctx);
  assert.match(p, /Their email domain: acmelabs\.io/);
  assert.match(p, /Companies already in the CRM: CertPro/);
  assert.match(p, /- Send ISO 27001 proposal \(Prince\)/);
  assert.match(p, /ISO 27001 by March/);
});
