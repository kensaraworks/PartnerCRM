// Turning a meeting's quick notes (typed or spoken) into meeting fields, action items and new prospects.
// Pure functions, so they can be tested without calling the AI (see tests/notes.test.js).

const MAX_NOTES = 80000;   // about 90 minutes of recorded transcript
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function buildPrompt({ notes, meeting = {}, lists = {}, team = [], me = '', companies = [] }) {
  const opt = arr => (arr && arr.length ? arr.map(v => JSON.stringify(v)).join(', ') : 'any short text');
  return `You organise the notes from one business meeting into a CRM. Reply with JSON only.

Meeting: with ${meeting.company || 'a partner'} on ${meeting.date || 'an unknown date'}${meeting.agenda ? `, agenda "${meeting.agenda}"` : ''}.
Our team: ${team.join(', ') || 'unknown'}. The person who wrote or spoke these notes is ${me || 'one of the team'}; "I", "me" and "we" refer to them and our company.
Companies already in the CRM: ${companies.join('; ') || 'none'}.

Return exactly:
{"meeting":{"discussion":string|null,"conclusion":string|null,"details_to_share":string|null,"next_steps":string|null,"next_meeting_date":"YYYY-MM-DD"|null,"meeting_type":one of [${opt(lists.meetingTypes)}]|null,"our_attendees":string|null,"partner_attendees":string|null},
 "action_items":[{"item":string,"owner":string|null,"due_date":"YYYY-MM-DD"|null,"direction":one of [${opt(lists.directions)}]|null,"category":one of [${opt(lists.categories)}]|null}],
 "new_prospects":[{"company":string,"contact":string|null,"email":string|null,"website":string|null,"focus_areas":string|null,"why":string}]}

Rules:
- Use only what the notes say. Never invent people, dates, amounts or companies. Leave a field null if the notes don't cover it.
- discussion: the key points discussed, as short lines starting with "- ".
- conclusion: the outcome and decisions. If the notes say "the conclusion is …" or "we agreed …", that goes here.
- details_to_share: what we or they will send or share (documents, pricing, decks), as short lines.
- next_steps: what happens next, in one or two sentences.
- action_items: one per concrete task. Start "item" with a verb. owner: a team member's name if one is named or implied ("I will" = ${me || 'the writer'}), else the partner's contact if they own it, else null. Resolve relative dates ("by Friday", "next week") from the meeting date. direction: who owes whom, using the allowed values.
- new_prospects: other companies mentioned as possible partners, clients or leads, that are not the meeting's company and not already in the CRM. "why": one line on why they came up.
- Keep the notes' language for free text, but write dates as YYYY-MM-DD.

NOTES
${String(notes || '').slice(0, MAX_NOTES)}`;
}

const str = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
const date = v => (typeof v === 'string' && DATE.test(v.trim()) ? v.trim() : null);
const oneOf = (v, list) => (list && list.length ? (list.includes(v) ? v : null) : str(v));
const sameCompany = (a, b) => a.toLowerCase().replace(/[^a-z0-9]/g, '') === b.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Keeps only well-formed values from the AI's reply, and drops prospects already in the CRM. */
function sanitize(raw, { lists = {}, companies = [], meeting = {} } = {}) {
  const m = raw && typeof raw.meeting === 'object' && raw.meeting ? raw.meeting : {};
  const known = [...companies, meeting.company].filter(Boolean);
  return {
    meeting: {
      discussion: str(m.discussion),
      conclusion: str(m.conclusion),
      details_to_share: str(m.details_to_share),
      next_steps: str(m.next_steps),
      next_meeting_date: date(m.next_meeting_date),
      meeting_type: oneOf(m.meeting_type, lists.meetingTypes),
      our_attendees: str(m.our_attendees),
      partner_attendees: str(m.partner_attendees),
    },
    action_items: (Array.isArray(raw?.action_items) ? raw.action_items : [])
      .filter(a => a && str(a.item))
      .slice(0, 25)
      .map(a => ({
        item: str(a.item),
        owner: str(a.owner),
        due_date: date(a.due_date),
        direction: oneOf(a.direction, lists.directions),
        category: oneOf(a.category, lists.categories),
      })),
    new_prospects: (Array.isArray(raw?.new_prospects) ? raw.new_prospects : [])
      .filter(p => p && str(p.company) && !known.some(k => sameCompany(k, p.company)))
      .slice(0, 10)
      .map(p => ({
        company: str(p.company),
        contact: str(p.contact),
        email: str(p.email),
        website: str(p.website),
        focus_areas: str(p.focus_areas),
        why: str(p.why),
      })),
  };
}

function parseJsonLoose(text) {
  const s = String(text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(s); } catch { /* fall through */ }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw new Error('The AI reply was not JSON');
}

module.exports = { buildPrompt, sanitize, parseJsonLoose, MAX_NOTES };
