import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMeetingLinks } from '../src/links.js';
import { zonedTimeToUtc } from '../src/time.js';
import { buildPartnerIndex } from '../src/partners.js';
import { extractCalendar } from '../src/ics.js';
import { processMessage, worthAsking } from '../src/process.js';
import { createExtractor, parseJsonLoose } from '../src/ai.js';
import { fixtures } from './fixtures.js';
import { findSentMailbox, mailboxesToRead } from '../src/mailboxes.js';
import { withAiCache } from '../src/ai-cache.js';

const NOW = new Date('2026-10-17T09:00:00Z');
const partners = [
  { id: 'PT-004', company: 'TCSA', website: 'https://tcsa.in' },
  { id: 'PT-009', company: 'Automation Anywhere', website: 'https://www.automationanywhere.com' },
  { id: 'PT-013', company: 'CertPro', website: 'https://certpro.com' },
  { id: 'PT-006', company: 'BSI', website: 'https://www.bsigroup.com', email_domains: 'bsi-training.in' },
];
const cfg = { timezone: 'Asia/Kolkata', lookaheadDays: 90 };
const ctx = (extractor = null) => ({ partnerIndex: buildPartnerIndex(partners, 'me@ourco.in'), extractor, cfg, selfEmail: 'me@ourco.in', now: NOW });

test('meeting links: platforms, html entities, trailing punctuation', () => {
  const links = findMeetingLinks('Join: https://meet.google.com/abc-defg-hij. Or <a href="https://us02web.zoom.us/j/8123?pwd=x&amp;a=1">zoom</a>');
  assert.deepEqual(links, [
    { url: 'https://meet.google.com/abc-defg-hij', platform: 'Google Meet' },
    { url: 'https://us02web.zoom.us/j/8123?pwd=x&a=1', platform: 'Zoom' },
  ]);
});

test('time zone conversion', () => {
  assert.equal(zonedTimeToUtc('2026-10-20', '15:30', 'Asia/Kolkata').toISOString(), '2026-10-20T10:00:00.000Z');
  assert.equal(zonedTimeToUtc('2026-10-20', '09:00', 'Asia/Kuala_Lumpur').toISOString(), '2026-10-20T01:00:00.000Z');
  assert.equal(zonedTimeToUtc('2026-07-01', '10:00', 'Europe/London').toISOString(), '2026-07-01T09:00:00.000Z'); // BST
});

test('partner matching by website domain, subdomain, extra domain; ignores own and free-mail domains', () => {
  const idx = buildPartnerIndex([...partners, { id: 'PT-099', company: 'Gmail user', email: 'someone@gmail.com' }], 'me@ourco.in');
  assert.equal(idx.match(['Ravi <ravi@tcsa.in>']), 'PT-004');
  assert.equal(idx.match(['x@mail.automationanywhere.com']), 'PT-009');
  assert.equal(idx.match(['trainer@bsi-training.in']), 'PT-006');
  assert.equal(idx.match(['colleague@ourco.in', 'other@gmail.com']), null);
  assert.equal(idx.match(['someone@gmail.com']), 'PT-099'); // exact contact email still matches
});

test('Google Calendar invite (not yet accepted) -> confirmed event with Meet link, RSVP needs-action, partner', async () => {
  const res = await processMessage(fixtures.googleInvite, ctx());
  assert.equal(res.rows.length, 1);
  const r = res.rows[0];
  assert.equal(r.source, 'invite');
  assert.equal(r.title, 'ISO 27001 joint offering - intro');
  assert.equal(r.starts_at, '2026-10-20T05:00:00.000Z'); // 10:30 IST
  assert.equal(r.ends_at, '2026-10-20T05:45:00.000Z');
  assert.equal(r.meeting_link, 'https://meet.google.com/abc-defg-hij');
  assert.equal(r.platform, 'Google Meet');
  assert.equal(r.rsvp, 'needs-action');
  assert.equal(r.partner_id, 'PT-004');
  assert.equal(r.status, 'confirmed');
});

test('recurring Teams invite expands occurrences, honours EXDATE', async () => {
  const res = await processMessage(fixtures.recurringTeams, ctx());
  const starts = res.rows.map(r => r.starts_at);
  assert.ok(starts.includes('2026-10-21T09:30:00.000Z'));   // Wed 15:00 IST
  assert.ok(!starts.includes('2026-10-28T09:30:00.000Z'));  // EXDATE
  assert.ok(starts.includes('2026-11-04T09:30:00.000Z'));
  assert.equal(res.rows.length, 3); // COUNT=4 minus one EXDATE
  assert.ok(res.rows.every(r => r.platform === 'Microsoft Teams' && r.partner_id === 'PT-009'));
  assert.equal(new Set(res.rows.map(r => r.source_key)).size, 3);
});

test('cancellation invite cancels the whole series', async () => {
  const res = await processMessage(fixtures.cancelInvite, ctx());
  assert.deepEqual(res.seriesCancellations, ['ics:weekly-aa-sync@automationanywhere.com']);
  assert.ok(res.rows.every(r => r.status === 'cancelled'));
});

test('plain-text email goes to the AI; proposed slots become tentative, partner matched', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push(url);
    if (url.includes('generativelanguage')) return new Response('{"error":"quota"}', { status: 429 });
    return new Response(JSON.stringify({ choices: [{ message: { content: '```json\n{"meetings":[{"title":"SOC 2 referral discussion","date":"2026-10-20","start_time":"15:00","end_time":"15:30","timezone":"Asia/Kolkata","meeting_link":"https://zoom.us/j/1234567890","status":"proposed","confidence":0.9}]}\n```' } }] }), { status: 200 });
  };
  const extractor = createExtractor({ geminiKey: 'g', geminiModel: 'm', grokKey: 'x', grokModel: 'm', minIntervalMs: 0, maxCallsPerRun: 10, maxBodyChars: 6000 }, { fetchImpl: fakeFetch, sleep: async () => {} });
  const res = await processMessage(fixtures.plainText, ctx(extractor));
  assert.equal(calls.length, 2, 'Gemini 429 should fall back to Grok');
  assert.equal(res.rows.length, 1);
  const r = res.rows[0];
  assert.equal(r.source, 'email-ai');
  assert.equal(r.starts_at, '2026-10-20T09:30:00.000Z');
  assert.equal(r.status, 'tentative');
  assert.equal(r.platform, 'Zoom');
  assert.equal(r.partner_id, 'PT-013');
});

test('main Gemini model falls back to the backup model, and a 429 skips it for the rest of the run', async () => {
  const calls = [];
  const bodies = [];
  const fakeFetch = async (url, init) => {
    calls.push(url);
    bodies.push(JSON.parse(init.body));
    if (url.includes('gemini-3.8-flash')) return new Response('{"error":"quota"}', { status: 429 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"meetings":[]}' }] } }] }), { status: 200 });
  };
  const extractor = createExtractor({
    geminiKey: 'g', geminiModel: 'gemini-3.8-flash', geminiFallbackModel: 'gemini-3.5-flash-lite',
    minIntervalMs: 0, geminiMinIntervalMs: 0, maxCallsPerRun: 10, maxBodyChars: 6000,
  }, { fetchImpl: fakeFetch, sleep: async () => {} });
  const email = { subject: 'Call', text: 'Can we talk tomorrow at 3?', date: new Date('2026-10-17T05:00:00Z') };
  const first = await extractor.extract(email, { timeZone: 'Asia/Kolkata' });
  assert.equal(first.provider, 'gemini-3.5-flash-lite');
  assert.equal(calls.length, 2);
  assert.deepEqual(bodies[0].generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  await extractor.extract(email, { timeZone: 'Asia/Kolkata' });
  assert.equal(calls.length, 3, 'the rate-limited main model is not retried in the same run');
  assert.match(calls[2], /gemini-3\.5-flash-lite/);
});

test('newsletters are not sent to the AI', async () => {
  let called = false;
  const extractor = { enabled: true, extract: async () => { called = true; return { meetings: [] }; } };
  const res = await processMessage(fixtures.newsletter, ctx(extractor));
  assert.equal(called, false);
  assert.equal(res.skipped, 'not-meeting-like');
});

test('worthAsking heuristics', () => {
  assert.equal(worthAsking({ subject: 'Invoice #123', text: 'Please find attached', links: [], partnerMatched: true, bulk: false }), false);
  assert.equal(worthAsking({ subject: 'Re: proposal', text: 'Can we schedule a call tomorrow?', links: [], partnerMatched: true, bulk: false }), true);
  assert.equal(worthAsking({ subject: 'Webinar this week', text: 'Join on zoom', links: [{}], partnerMatched: false, bulk: true }), false);
});

test('parseJsonLoose handles fenced and wrapped JSON', () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('Sure! {"meetings":[]} done'), { meetings: [] });
});

test('extractCalendar: all-day event anchored to local midnight', () => {
  const ics = 'BEGIN:VCALENDAR\r\nMETHOD:PUBLISH\r\nBEGIN:VEVENT\r\nUID:allday-1\r\nDTSTART;VALUE=DATE:20261022\r\nDTEND;VALUE=DATE:20261023\r\nSUMMARY:Partner offsite\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  const { items } = extractCalendar(ics, { now: NOW, timeZone: 'Asia/Kolkata' });
  assert.equal(items[0].allDay, true);
  assert.equal(items[0].startsAt.toISOString(), '2026-10-21T18:30:00.000Z');
});

test('Sent folder is found by its \\Sent flag, or by name, and added once', () => {
  const flagged = [{ path: 'INBOX' }, { path: 'INBOX.Gesendet', specialUse: '\\Sent' }, { path: 'INBOX.Sent' }];
  assert.equal(findSentMailbox(flagged), 'INBOX.Gesendet');
  const named = [{ path: 'INBOX' }, { path: 'INBOX.Drafts' }, { path: 'INBOX.Sent' }];
  assert.equal(findSentMailbox(named), 'INBOX.Sent');
  assert.equal(findSentMailbox([{ path: 'INBOX' }]), null);
  assert.deepEqual(mailboxesToRead(['INBOX'], named), ['INBOX', 'INBOX.Sent']);
  assert.deepEqual(mailboxesToRead(['INBOX', 'inbox.sent'], named), ['INBOX', 'inbox.sent']);
  assert.deepEqual(mailboxesToRead(['INBOX'], named, { includeSent: false }), ['INBOX']);
});

test('AI answers are cached per email and reused by the next run', async () => {
  const state = new Map();
  const store = { getState: async k => state.get(k) ?? null, setState: async (k, v) => { state.set(k, v); } };
  let calls = 0;
  const inner = () => ({ enabled: true, calls: 0, exhausted: false,
    extract: async () => { calls++; return { provider: 'gemini-3.8-flash', meetings: [{ title: 'Call', date: '2026-10-20' }] }; } });
  const email = { messageId: 'abc@x', from: 'a@b.com', subject: 'Call', date: new Date('2026-10-17T05:00:00Z'), text: 'Tomorrow 3pm?' };

  const run1 = withAiCache(inner(), store);
  assert.equal((await run1.extract(email, {})).meetings.length, 1);
  const run2 = withAiCache(inner(), store);
  const again = await run2.extract(email, {});
  assert.equal(calls, 1, 'second run must not call the AI again');
  assert.equal(again.meetings[0].title, 'Call');
  assert.equal(run2.cacheHits, 1);
  await run2.extract({ ...email, text: 'Different body' }, {});
  assert.equal(calls, 2, 'a different email is not served from the cache');
  assert.ok([...state.keys()].every(k => k.startsWith('ai:')));
});

test('a hung AI request times out, and a model that fails twice in a row is skipped for the rest of the run', async () => {
  const calls = [];
  const okBody = JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"meetings":[]}' }] } }] });
  const fakeFetch = (url, init) => {
    calls.push(url);
    if (url.includes('gemini-3.8-flash')) {
      // Never answers: only the abort signal ends it
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    }
    return Promise.resolve(new Response(okBody, { status: 200 }));
  };
  const extractor = createExtractor({
    geminiKey: 'g', geminiModel: 'gemini-3.8-flash', geminiFallbackModel: 'gemini-3.5-flash-lite',
    minIntervalMs: 0, geminiMinIntervalMs: 0, maxCallsPerRun: 20, maxBodyChars: 6000, requestTimeoutMs: 50,
  }, { fetchImpl: fakeFetch, sleep: async () => {} });
  const email = { subject: 'Call', text: 'Can we talk tomorrow at 3?', date: new Date('2026-10-17T05:00:00Z') };
  const started = Date.now();
  // Timeout timers don't hold the process open (a real socket would), so keep it alive meanwhile
  const keepAlive = setInterval(() => {}, 1000);
  try {
    for (let i = 0; i < 4; i++) assert.equal((await extractor.extract(email, { timeZone: 'Asia/Kolkata' })).provider, 'gemini-3.5-flash-lite');
  } finally { clearInterval(keepAlive); }
  assert.ok(Date.now() - started < 2000, 'timeouts keep the run fast');
  assert.equal(calls.filter(u => u.includes('gemini-3.8-flash')).length, 2, 'main model skipped after two failures in a row');
  assert.equal(calls.length, 6);
});

test('an overloaded model error is reported briefly', async () => {
  const body = JSON.stringify({ error: { code: 503, message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.', status: 'UNAVAILABLE' } });
  const extractor = createExtractor({ geminiKey: 'g', geminiModel: 'gemini-3.8-flash', minIntervalMs: 0, geminiMinIntervalMs: 0, maxCallsPerRun: 5, maxBodyChars: 6000 },
    { fetchImpl: async () => new Response(body, { status: 503 }), sleep: async () => {} });
  await assert.rejects(extractor.extract({ subject: 's', text: 't' }, { timeZone: 'Asia/Kolkata' }),
    err => err.retryable && /^gemini-3\.8-flash: HTTP 503: This model is currently experiencing high demand/.test(err.message));
});
