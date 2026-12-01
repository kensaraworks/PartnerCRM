// Deterministic automated follow-up rules (email cues + CRM portfolio staleness).
import { dateInZone } from './time.js';
import { stripQuotedReply } from './partner-rules.js';

const DAY_MS = 864e5;
const FOLLOWUP_CUE_RE = /\b(follow[- ]?up|circle back|touch base|reconnect|check back|ping (?:us|me|you))\b[^.\n]{0,50}?\b(tomorrow|next week|in (\d{1,2}) days?|on (monday|tuesday|wednesday|thursday|friday))\b/i;

const WEEKDAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

function addDaysIso(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function resolveCueDate(match, baseIso) {
  const phrase = match[2].toLowerCase();
  if (phrase === 'tomorrow') return addDaysIso(baseIso, 1);
  if (phrase === 'next week') return addDaysIso(baseIso, 7);
  if (match[3]) return addDaysIso(baseIso, Math.min(30, Math.max(1, parseInt(match[3], 10))));
  if (match[4]) {
    const target = WEEKDAYS[match[4].toLowerCase()];
    const [y, m, d] = baseIso.split('-').map(Number);
    const cur = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const delta = ((target - cur + 7) % 7) || 7;
    return addDaysIso(baseIso, delta);
  }
  return addDaysIso(baseIso, 3);
}

/**
 * Extracts an explicit follow-up date cue from an email matched to a partner/prospect.
 */
export function detectEmailFollowupCue(mail, { partner, messageId, now = new Date(), timeZone = 'Asia/Kolkata' } = {}) {
  if (!partner?.id) return null;
  const fresh = `${mail.subject || ''}\n${stripQuotedReply(mail.text || '').slice(0, 2000)}`;
  const m = fresh.match(FOLLOWUP_CUE_RE);
  if (!m) return null;
  const baseDate = dateInZone(mail.date || now, timeZone);
  const dueDate = resolveCueDate(m, baseDate);
  const cleanId = String(messageId || `${baseDate}-${mail.subject || ''}`).slice(0, 80);
  return {
    partner_id: partner.id,
    title: `Follow up with ${partner.company}`,
    reason: `Email cue: "${m[0].trim()}"`,
    channel: 'Email',
    owner: partner.owner || null,
    due_date: dueDate,
    status: 'Pending',
    source: 'rule',
    rule_key: `email-cue:${partner.id}:${cleanId}`,
  };
}

function daysBetween(olderIso, newerDate) {
  if (!olderIso) return null;
  const t = new Date(olderIso).getTime();
  if (!Number.isFinite(t)) return null;
  return (newerDate.getTime() - t) / DAY_MS;
}

const isOpenStatus = s => s === 'Pending' || s === 'Snoozed';

/**
 * Evaluates deterministic CRM + email-recency follow-up rules across all partners/prospects.
 * Returns { toCreate: [...], toResolve: [{ id, status, completed_on }] }.
 */
export function evaluateFollowupRules({ partners = [], meetings = [], actions = [], events = [], followups = [], now = new Date(), timeZone = 'Asia/Kolkata' } = {}) {
  const today = dateInZone(now, timeZone);
  const nowIso = now.toISOString();

  const openManualByPartner = new Set();
  const openRuleByKey = new Map();
  const dismissedKeys = new Set();

  for (const f of followups) {
    if (f.source === 'manual' && isOpenStatus(f.status)) openManualByPartner.add(f.partner_id);
    if (f.rule_key) {
      if (isOpenStatus(f.status)) openRuleByKey.set(f.rule_key, f);
      else if (f.status === 'Dismissed') dismissedKeys.add(f.rule_key);
    }
  }

  const upcomingByPartner = new Set(
    events
      .filter(ev => ev.partner_id && ev.status !== 'cancelled' && ev.status !== 'dismissed' && ev.starts_at >= nowIso)
      .map(ev => ev.partner_id),
  );

  const toCreate = [];
  const toResolve = [];
  const plannedPartners = new Set();

  const queueCreate = (row) => {
    if (openRuleByKey.has(row.rule_key) || dismissedKeys.has(row.rule_key)) return;
    if (openManualByPartner.has(row.partner_id) || plannedPartners.has(row.partner_id)) return;
    plannedPartners.add(row.partner_id);
    toCreate.push(row);
  };
  const queueResolve = (ruleKey) => {
    const existing = openRuleByKey.get(ruleKey);
    if (existing) toResolve.push({ id: existing.id, status: 'Done', completed_on: today });
  };

  // Rule 1: NDA sent / under review with no inbound reply after 5+ days
  for (const p of partners) {
    const key = `nda-no-reply:${p.id}`;
    const waitingNda = p.kind === 'prospect' && (p.prospect_stage === 'NDA sent' || p.prospect_stage === 'NDA under review');
    const outDays = daysBetween(p.last_outbound_at, now);
    const awaitingReply = outDays !== null && outDays >= 5
      && (!p.last_inbound_at || new Date(p.last_outbound_at) > new Date(p.last_inbound_at));

    if (waitingNda && awaitingReply) {
      queueCreate({
        partner_id: p.id,
        title: `Follow up on NDA with ${p.company}`,
        reason: `Outbound NDA mail unanswered for ${Math.floor(outDays)} days`,
        channel: 'Email',
        owner: p.owner || null,
        due_date: today,
        status: 'Pending',
        source: 'rule',
        rule_key: key,
      });
    } else if (!waitingNda || (p.last_inbound_at && p.last_outbound_at && new Date(p.last_inbound_at) >= new Date(p.last_outbound_at))) {
      queueResolve(key);
    }
  }

  // Rule 2: Logged meeting (2-21 days ago) without next_meeting_date, future event, or open action since meeting
  const partnerById = new Map(partners.map(p => [p.id, p]));
  for (const m of meetings) {
    const key = `post-meeting:${m.id}`;
    const p = partnerById.get(m.partner_id);
    if (!p) continue;
    const ageDays = daysBetween(`${m.date}T00:00:00Z`, now);
    const hasNextMeeting = !!(m.next_meeting_date && m.next_meeting_date >= today);
    const hasFutureEvent = upcomingByPartner.has(m.partner_id);
    const hasOpenActionSince = actions.some(a =>
      a.partner_id === m.partner_id && a.status !== 'Done' && (!a.date_raised || a.date_raised >= m.date));

    if (ageDays !== null && ageDays >= 2 && ageDays <= 21 && !hasNextMeeting && !hasFutureEvent && !hasOpenActionSince) {
      queueCreate({
        partner_id: p.id,
        meeting_id: m.id,
        title: `Plan follow-up after meeting with ${p.company}`,
        reason: `Meeting ${m.id} (${m.date}) has no next meeting date or open action`,
        channel: 'Email',
        owner: m.owner || p.owner || null,
        due_date: today,
        status: 'Pending',
        source: 'rule',
        rule_key: key,
      });
    } else if (hasNextMeeting || hasFutureEvent || hasOpenActionSince) {
      queueResolve(key);
    }
  }

  // Latest activity timestamp per partner
  const latestMeetingByPartner = new Map();
  for (const m of meetings) {
    const prev = latestMeetingByPartner.get(m.partner_id);
    if (!prev || m.date > prev) latestMeetingByPartner.set(m.partner_id, m.date);
  }

  // Rule 3: Active prospect quiet for 14+ days; Rule 4: Active partner quiet for 45+ days
  for (const p of partners) {
    const lastMeeting = latestMeetingByPartner.get(p.id);
    const candidates = [p.last_email_at, lastMeeting ? `${lastMeeting}T00:00:00Z` : null, p.partner_since ? `${p.partner_since}T00:00:00Z` : null, p.created_at]
      .filter(Boolean)
      .map(d => new Date(d).getTime())
      .filter(Number.isFinite);
    const lastTouchIso = candidates.length ? new Date(Math.max(...candidates)).toISOString() : null;
    const idleDays = daysBetween(lastTouchIso, now);
    const hasUpcoming = upcomingByPartner.has(p.id);

    const prospectKey = `quiet-prospect:${p.id}`;
    const partnerKey = `partner-checkin:${p.id}`;

    if (p.kind === 'prospect') {
      queueResolve(partnerKey);
      const inactiveStage = p.prospect_stage === 'Not pursuing' || p.prospect_stage === 'On hold';
      if (!inactiveStage && !hasUpcoming && idleDays !== null && idleDays >= 14) {
        queueCreate({
          partner_id: p.id,
          title: `Check in with ${p.company}`,
          reason: `Prospect quiet for ${Math.floor(idleDays)} days`,
          channel: 'Email',
          owner: p.owner || null,
          due_date: today,
          status: 'Pending',
          source: 'rule',
          rule_key: prospectKey,
        });
      } else if (inactiveStage || hasUpcoming || (idleDays !== null && idleDays < 14)) {
        queueResolve(prospectKey);
      }
    } else {
      queueResolve(prospectKey);
      if (!hasUpcoming && idleDays !== null && idleDays >= 45) {
        queueCreate({
          partner_id: p.id,
          title: `Periodic check-in with ${p.company}`,
          reason: `Partner quiet for ${Math.floor(idleDays)} days`,
          channel: 'Email',
          owner: p.owner || null,
          due_date: today,
          status: 'Pending',
          source: 'rule',
          rule_key: partnerKey,
        });
      } else if (hasUpcoming || (idleDays !== null && idleDays < 45)) {
        queueResolve(partnerKey);
      }
    }
  }

  return { toCreate, toResolve };
}
