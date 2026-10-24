// Fathom webhook → CRM records. Pure functions, tested in tests/fathom.test.js.
// Fathom signs webhooks with the Standard Webhooks scheme: HMAC-SHA256 over "id.timestamp.body",
// keyed with the base64 part of the "whsec_…" secret, sent as "v1,<base64>" in webhook-signature.

const crypto = require('crypto');

const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|aol|rediffmail|proton|protonmail|zoho|zohomail|gmx|mail|yandex)\./i;
const TOLERANCE_S = 5 * 60;

function verifySignature(secret, headers, rawBody, nowMs = Date.now()) {
  const id = headers['webhook-id'], ts = headers['webhook-timestamp'], sigs = headers['webhook-signature'];
  if (!secret || !id || !ts || !sigs) return false;
  if (Math.abs(nowMs / 1000 - Number(ts)) > TOLERANCE_S) return false;   // replayed or badly delayed
  const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.${rawBody}`).digest();
  return String(sigs).split(' ').some(part => {
    const [version, b64] = part.split(',');
    if (version !== 'v1' || !b64) return false;
    const got = Buffer.from(b64, 'base64');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
}

const str = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
const domainOf = email => (str(email) || '').toLowerCase().split('@')[1] || null;
const person = p => ({ name: str(p?.name), email: str(p?.email)?.toLowerCase() || null, domain: str(p?.email_domain)?.toLowerCase() || domainOf(p?.email) });

/** The parts of a Fathom "new meeting content ready" payload the CRM uses. */
function readPayload(p) {
  const recordedBy = person(p.recorded_by || {});
  const invitees = (Array.isArray(p.calendar_invitees) ? p.calendar_invitees : []).map(i => ({
    ...person(i),
    external: typeof i.is_external === 'boolean' ? i.is_external : null,
  }));
  // Internal = flagged by Fathom, or on the recorder's own domain
  for (const i of invitees) if (i.external === null) i.external = !!(i.domain && i.domain !== recordedBy.domain);
  const summary = p.default_summary;
  return {
    recordingId: String(p.recording_id ?? p.id ?? p.url ?? '').trim() || null,
    title: str(p.meeting_title) || str(p.title) || 'Meeting',
    startsAt: str(p.scheduled_start_time) || str(p.recording_start_time) || str(p.created_at),
    endsAt: str(p.scheduled_end_time) || str(p.recording_end_time),
    shareUrl: str(p.share_url) || str(p.url),
    summary: typeof summary === 'string' ? str(summary) : str(summary?.markdown_formatted) || str(summary?.text),
    recordedBy,
    internal: invitees.filter(i => !i.external),
    external: invitees.filter(i => i.external),
    actionItems: (Array.isArray(p.action_items) ? p.action_items : [])
      .map(a => ({ item: str(a.description) || str(a.text), assignee: person(a.assignee || {}) }))
      .filter(a => a.item),
  };
}

/** The outside company's domain: the most common business domain among external invitees. */
function hostDomain(external, ourDomain) {
  const counts = {};
  for (const e of external) {
    if (!e.domain || e.domain === ourDomain || FREE_MAIL.test(e.domain)) continue;
    counts[e.domain] = (counts[e.domain] || 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

const guessCompany = domain => (domain ? domain.split('.')[0].replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : null);

function localDateTime(iso, timeZone) {
  const d = new Date(iso);
  if (isNaN(d)) return { date: new Date().toISOString().slice(0, 10), time: null };
  const date = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const time = d.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
  return { date, time };
}

function buildPrompt(m, ctx) {
  const opt = arr => (arr && arr.length ? arr.map(v => JSON.stringify(v)).join(', ') : 'any short text');
  const lists = ctx.lists || {};
  return `You file one business meeting into a CRM from its AI notetaker summary. Reply with JSON only.

Meeting: "${m.title}" on ${m.date}. Our team: ${(ctx.team || []).map(t => t.name).join(', ') || 'unknown'}.
Our attendees: ${m.internal.map(i => i.name || i.email).join(', ') || 'unknown'}. Their attendees: ${m.external.map(i => `${i.name || ''} <${i.email || ''}>`).join(', ') || 'unknown'}.
Their email domain: ${m.domain || 'unknown'}. Companies already in the CRM: ${(ctx.companies || []).join('; ') || 'none'}.

Return exactly:
{"company":{"name":string|null,"focus_areas":string|null},
 "meeting":{"discussion":string|null,"conclusion":string|null,"details_to_share":string|null,"next_steps":string|null,"next_meeting_date":"YYYY-MM-DD"|null,"meeting_type":one of [${opt(lists['Meeting Type'])}]|null},
 "opportunities":[{"description":string,"solution_area":one of [${opt(lists['Solution Area'])}]|null,"value":number|null,"target_client":string|null}],
 "action_items":[{"item":string,"owner":string|null,"due_date":"YYYY-MM-DD"|null,"direction":one of [${opt(lists.Direction)}]|null,"category":one of [${opt(lists.Category)}]|null}]}

Rules:
- Use only what the summary says. Never invent names, amounts, dates or companies; use null when unsure.
- company.name: the other company's proper name (use the CRM's spelling if it is already there).
- discussion: key points as short lines starting with "- ". conclusion: the outcome and decisions. details_to_share: documents or information to send, as lines. next_steps: one or two sentences.
- opportunities: concrete business possibilities (a project, a deal, a referral, a joint offering, a client need we could serve). value only if an amount is stated, in INR as a number.
- action_items: start each with a verb; owner is a person's name; resolve dates like "by Friday" from the meeting date; direction says who owes whom. ${m.actionItems.length ? 'Start from the notetaker\'s action items below and keep all of them.' : ''}

NOTETAKER ACTION ITEMS
${m.actionItems.map(a => `- ${a.item}${a.assignee.name ? ` (${a.assignee.name})` : ''}`).join('\n') || 'none'}

SUMMARY
${String(m.summary || '').slice(0, 20000) || 'none'}`;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const oneOf = (v, list) => (list && list.length ? (list.includes(v) ? v : null) : str(v));
const date = v => (typeof v === 'string' && DATE.test(v.trim()) ? v.trim() : null);
const num = v => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : null);

/**
 * Everything public.fathom_ingest needs. `ai` is Gemini's reply (or null if it was unavailable):
 * without it, the summary goes into the meeting as-is and Fathom's action items are used directly.
 */
function buildIngest(payload, ctx = {}, ai = null) {
  const timeZone = ctx.timeZone || 'Asia/Kolkata';
  const m = readPayload(payload);
  const team = ctx.team || [];
  const lists = ctx.lists || {};
  const teamName = p => team.find(t => p.email && t.email === p.email)?.name || p.name;
  const domain = hostDomain(m.external, m.recordedBy.domain);
  const { date: day, time } = localDateTime(m.startsAt, timeZone);
  const am = (ai && ai.meeting) || {};
  const contact = m.external.find(e => e.domain === domain) || m.external[0] || {};

  const fathomActions = m.actionItems.map(a => {
    const ours = a.assignee.email && team.some(t => t.email === a.assignee.email);
    return { item: a.item, owner: teamName(a.assignee) || null, due_date: null, direction: a.assignee.name ? oneOf(ours ? 'We → Partner' : 'Partner → Us', lists.Direction) : null, category: null };
  });
  const aiActions = (Array.isArray(ai?.action_items) ? ai.action_items : []).filter(a => str(a?.item)).slice(0, 25).map(a => ({
    item: str(a.item), owner: str(a.owner), due_date: date(a.due_date), direction: oneOf(a.direction, lists.Direction), category: oneOf(a.category, lists.Category),
  }));

  return {
    recordingId: m.recordingId,
    data: {
      company: {
        name: str(ai?.company?.name) || (domain ? guessCompany(domain) : null),
        domain,
        contact: contact.name || null,
        email: contact.email || null,
        focus_areas: str(ai?.company?.focus_areas),
      },
      meeting: {
        date: day,
        time,
        meeting_type: oneOf(am.meeting_type, lists['Meeting Type']),
        mode: 'Online',
        owner: teamName(m.recordedBy) || null,
        our_attendees: m.internal.map(teamName).filter(Boolean).join(', ') || null,
        partner_attendees: m.external.map(e => e.name || e.email).filter(Boolean).join(', ') || null,
        agenda: m.title,
        discussion: str(am.discussion) || (ai ? null : m.summary),
        conclusion: str(am.conclusion),
        details_to_share: str(am.details_to_share),
        next_steps: str(am.next_steps),
        next_meeting_date: date(am.next_meeting_date),
        notes: [m.summary, m.shareUrl && `Fathom recording: ${m.shareUrl}`].filter(Boolean).join('\n\n') || null,
      },
      starts_at: m.startsAt,
      share_url: m.shareUrl,
      action_items: aiActions.length ? aiActions : fathomActions,
      opportunities: (Array.isArray(ai?.opportunities) ? ai.opportunities : []).filter(o => str(o?.description)).slice(0, 10).map(o => ({
        description: str(o.description), solution_area: oneOf(o.solution_area, lists['Solution Area']), value: num(o.value), target_client: str(o.target_client),
        remarks: `From Fathom meeting "${m.title}"`,
      })),
    },
    meetingForPrompt: { ...m, date: day, domain },
  };
}

function parseJsonLoose(text) {
  const s = String(text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(s); } catch { /* fall through */ }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw new Error('The AI reply was not JSON');
}

module.exports = { verifySignature, readPayload, hostDomain, buildIngest, buildPrompt, parseJsonLoose };
