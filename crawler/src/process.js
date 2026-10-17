// One raw email -> scheduled_events rows (invites first, AI for plain-text emails).
import { simpleParser } from 'mailparser';
import { extractCalendar } from './ics.js';
import { findMeetingLinks, platformFor } from './links.js';
import { zonedTimeToUtc, isValidTimeZone } from './time.js';

const MEETING_WORDS = /\b(meeting|meet|call|demo|discussion|catch[- ]?up|sync[- ]?up|appointment|schedul\w*|invit\w*|conference|agenda|slot|availability|available|reschedul\w*|postpon\w*|zoom|teams|google meet|webex|connect on)\b/i;

const addrList = a => (a?.value || []).map(v => v.address).filter(Boolean);

/** Should a plain-text email be sent to the AI? Keeps free-tier usage and data sharing low. */
export function worthAsking({ subject, text, links, partnerMatched, bulk }) {
  if (bulk && !partnerMatched) return false;
  const subjectHit = MEETING_WORDS.test(subject || '');
  const bodyHit = MEETING_WORDS.test(String(text || '').slice(0, 4000));
  if (links.length && (partnerMatched || subjectHit || bodyHit)) return true;
  if (partnerMatched && (subjectHit || bodyHit)) return true;
  return subjectHit && !bulk;
}

export async function processMessage(source, { partnerIndex, extractor, cfg, selfEmail, now = new Date() }) {
  const mail = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true });
  const from = addrList(mail.from);
  const replyTo = addrList(mail.replyTo);
  const toCc = [...addrList(mail.to), ...addrList(mail.cc)];
  const messageId = (mail.messageId || `${mail.date?.toISOString()}|${mail.subject}`).replace(/[<>]/g, '');
  const headerKeys = new Set((mail.headerLines || []).map(h => h.key));
  const bulk = headerKeys.has('list-unsubscribe') || headerKeys.has('list-id')
    || /bulk|list|junk/i.test(String(mail.headers.get('precedence') || ''));
  const emailMeta = {
    email_subject: mail.subject || null,
    email_from: mail.from?.text || null,
    email_date: mail.date ? mail.date.toISOString() : null,
  };
  const text = mail.text || '';
  const bodyLinks = findMeetingLinks(text, mail.html || '');

  const result = { rows: [], seriesCancellations: [], aiUsed: false, skipped: null };

  // 1) Calendar invites — exact data, no AI needed
  const icsParts = (mail.attachments || []).filter(a => /calendar/i.test(a.contentType || '') || /\.ics$/i.test(a.filename || ''));
  if (icsParts.length) {
    const seen = new Set();
    for (const part of icsParts) {
      const cal = extractCalendar(part.content.toString('utf8'), { selfEmail, now, lookaheadDays: cfg.lookaheadDays, timeZone: cfg.timezone });
      result.seriesCancellations.push(...cal.seriesCancellations.map(uid => `ics:${uid}`));
      for (const it of cal.items) {
        if (seen.has(it.key)) continue; // same invite attached twice (inline + .ics file)
        seen.add(it.key);
        const link = it.meetingLink ? { url: it.meetingLink, platform: it.platform } : bodyLinks[0];
        const partnerId = partnerIndex.match([it.organizerEmail, ...from, ...replyTo, ...it.attendeeEmails, ...toCc]);
        result.rows.push({
          source_key: `ics:${it.key}`,
          source: 'invite',
          title: it.title || mail.subject || null,
          starts_at: it.startsAt.toISOString(),
          ends_at: it.endsAt ? it.endsAt.toISOString() : null,
          all_day: it.allDay,
          timezone: it.timezone,
          meeting_link: link?.url || null,
          platform: link?.platform || null,
          location: it.location,
          organizer: it.organizer || mail.from?.text || null,
          attendees: it.attendees,
          status: it.status,
          rsvp: it.rsvp,
          confidence: 1,
          ...(partnerId ? { partner_id: partnerId } : {}),
          ...emailMeta,
        });
      }
    }
    return result;
  }

  // 2) Plain-text email — ask the AI only when it looks like a meeting
  const partnerId = partnerIndex.match([...from, ...replyTo, ...toCc]);
  if (!worthAsking({ subject: mail.subject, text, links: bodyLinks, partnerMatched: !!partnerId, bulk })) {
    result.skipped = 'not-meeting-like';
    return result;
  }
  if (!extractor?.enabled) {
    result.skipped = 'no-ai-key';
    return result;
  }

  result.aiUsed = true;
  const { meetings } = await extractor.extract(
    { messageId, from: mail.from?.text, to: mail.to?.text, subject: mail.subject, date: mail.date, text },
    { timeZone: cfg.timezone, now },
  );

  meetings.forEach((m, i) => {
    if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(m.date || '')) return;
    if (typeof m.confidence === 'number' && m.confidence < 0.4) return;
    const tz = m.timezone && isValidTimeZone(m.timezone) ? m.timezone : cfg.timezone;
    const hasTime = /^\d{1,2}:\d{2}$/.test(m.start_time || '');
    let startsAt, endsAt = null;
    try {
      startsAt = zonedTimeToUtc(m.date, hasTime ? m.start_time : '00:00', tz);
      if (hasTime && /^\d{1,2}:\d{2}$/.test(m.end_time || '')) endsAt = zonedTimeToUtc(m.date, m.end_time, tz);
    } catch { return; }
    if (endsAt && endsAt <= startsAt) endsAt = null;
    const link = m.meeting_link && /^https?:\/\//i.test(m.meeting_link) ? m.meeting_link : bodyLinks[0]?.url || null;
    result.rows.push({
      source_key: `msg:${messageId}:${i}`,
      source: 'email-ai',
      title: m.title || mail.subject || null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt ? endsAt.toISOString() : null,
      all_day: !hasTime,
      timezone: tz,
      meeting_link: link,
      platform: platformFor(link),
      location: m.location || null,
      organizer: mail.from?.text || null,
      attendees: m.attendees || null,
      status: m.status === 'cancelled' ? 'cancelled' : m.status === 'proposed' ? 'tentative' : 'confirmed',
      rsvp: null,
      confidence: typeof m.confidence === 'number' ? m.confidence : null,
      ...(partnerId ? { partner_id: partnerId } : {}),
      ...emailMeta,
    });
  });
  return result;
}
