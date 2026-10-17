// Calendar invites (.ics) -> meeting occurrences. Works whether or not the invite was accepted.
import ical from 'node-ical';
import { findMeetingLinks } from './links.js';
import { emailOf } from './partners.js';
import { zonedTimeToUtc } from './time.js';

const val = v => (v && typeof v === 'object' && 'val' in v ? v.val : v);
const asArray = v => (v == null ? [] : Array.isArray(v) ? v : [v]);
const pad = n => String(n).padStart(2, '0');

function person(p) {
  if (!p) return null;
  const email = emailOf(val(p));
  const name = (typeof p === 'object' && p.params?.CN) ? String(p.params.CN).replace(/^"|"$/g, '') : null;
  const partstat = typeof p === 'object' ? p.params?.PARTSTAT : null;
  return { email, name, partstat: partstat ? String(partstat).toLowerCase() : null };
}

function mapStatus(event, method) {
  if (method === 'CANCEL' || String(event.status || '').toUpperCase() === 'CANCELLED') return 'cancelled';
  if (String(event.status || '').toUpperCase() === 'TENTATIVE') return 'tentative';
  return 'confirmed';
}

/**
 * @returns {{ method: string, items: Array<object>, seriesCancellations: string[] }}
 *   items: one per occurrence; seriesCancellations: UIDs whose whole series was cancelled
 */
export function extractCalendar(icsText, { selfEmail, now = new Date(), lookaheadDays = 90, timeZone = 'Asia/Kolkata' } = {}) {
  const method = (icsText.match(/^METHOD:([A-Z-]+)/mi)?.[1] || 'PUBLISH').toUpperCase();
  const parsed = ical.sync.parseICS(icsText);
  const self = emailOf(selfEmail);
  const items = [];
  const seriesCancellations = [];
  const from = new Date(now.getTime() - 2 * 864e5);
  const to = new Date(now.getTime() + lookaheadDays * 864e5);

  for (const ev of Object.values(parsed)) {
    if (!ev || ev.type !== 'VEVENT' || !ev.start) continue;
    const uid = String(ev.uid || '').trim();
    if (!uid) continue;
    const status = mapStatus(ev, method);

    let instances;
    if (ev.rrule) {
      if (status === 'cancelled' && !ev.recurrenceid) seriesCancellations.push(uid);
      instances = ical.expandRecurringEvent(ev, { from, to }).map(i => ({
        key: `${uid}:${i.start.toISOString()}`, start: i.start, end: i.end, allDay: i.isFullDay, event: i.event || ev,
      }));
    } else {
      const isAllDay = ev.datetype === 'date' || ev.start.dateOnly;
      const key = ev.recurrenceid ? `${uid}:${new Date(ev.recurrenceid).toISOString()}` : uid;
      if (status === 'cancelled' && !ev.recurrenceid) seriesCancellations.push(uid);
      instances = [{ key, start: ev.start, end: ev.end, allDay: isAllDay, event: ev }];
    }

    for (const inst of instances) {
      const e = inst.event;
      const attendees = asArray(e.attendee).map(person).filter(Boolean);
      const organizer = person(e.organizer);
      const me = self && attendees.find(a => a.email === self);
      const link = findMeetingLinks(val(e.url), val(e.location), val(e.description),
        e['X-GOOGLE-CONFERENCE'], e['x-google-conference'], e['X-MICROSOFT-SKYPETEAMSMEETINGURL'])[0];

      let startsAt = new Date(inst.start);
      let endsAt = inst.end ? new Date(inst.end) : null;
      if (inst.allDay) {
        // date-only values: keep the calendar date, anchored at midnight in the mail time zone
        const d = new Date(inst.start);
        startsAt = zonedTimeToUtc(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, '00:00', timeZone);
        endsAt = null;
      }

      items.push({
        key: inst.key,
        uid,
        title: String(val(e.summary) || '').trim() || null,
        startsAt,
        endsAt,
        allDay: !!inst.allDay,
        timezone: e.start?.tz || null,
        status: inst.event !== ev ? mapStatus(e, method) : status,
        location: String(val(e.location) || '').trim() || null,
        meetingLink: link?.url || null,
        platform: link?.platform || null,
        organizer: organizer ? (organizer.name ? `${organizer.name} <${organizer.email}>` : organizer.email) : null,
        organizerEmail: organizer?.email || null,
        attendeeEmails: attendees.map(a => a.email).filter(Boolean),
        attendees: attendees.map(a => a.name || a.email).filter(Boolean).join(', ') || null,
        rsvp: method === 'REPLY' ? null : (me?.partstat || null),
      });
    }
  }
  return { method, items, seriesCancellations };
}
