// POST /api/notify: sends "Log your meeting" push notifications. Called every 5 minutes by the
// database (public.send_meeting_reminders via pg_cron), which passes the meetings that just ended and
// the team's devices. Protected by a shared secret, not a user session.
// Env: NOTIFY_SECRET (from supabase/reminders.sql), VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:…)

const crypto = require('crypto');
const webpush = require('web-push');
const { reply, readJson } = require('./_team');

const sameSecret = (a, b) => {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

function messageFor(m) {
  const tz = process.env.MAIL_TIMEZONE || 'Asia/Kolkata';
  const ended = m.ended_at ? new Date(m.ended_at).toLocaleTimeString('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit' }) : '';
  return {
    title: `Log your meeting${m.company ? ` with ${m.company}` : ''}`,
    body: `${m.title || 'Meeting'}${ended ? ` ended at ${ended}` : ' has ended'}. Tap to log the conclusion and action items.`,
    url: `/#/schedule?log=${encodeURIComponent(m.id)}`,
    tag: `meeting-${m.id}`,
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return reply(res, 405, { error: 'Use POST' });
  if (!sameSecret(req.headers['x-notify-secret'], process.env.NOTIFY_SECRET)) return reply(res, 401, { error: 'Bad secret' });
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return reply(res, 501, { error: 'VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set.' });
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

  let body;
  try { body = await readJson(req); } catch { return reply(res, 400, { error: 'Bad request' }); }
  const meetings = Array.isArray(body.meetings) ? body.meetings : [];
  const subs = (Array.isArray(body.subscriptions) ? body.subscriptions : []).filter(s => s?.endpoint && s.keys?.p256dh && s.keys?.auth);

  const results = await Promise.allSettled(meetings.flatMap(m => {
    const payload = JSON.stringify(messageFor(m));
    return subs.map(s => webpush.sendNotification(s, payload, { TTL: 12 * 3600, urgency: 'high' }));
  }));
  const sent = results.filter(r => r.status === 'fulfilled').length;
  // 404/410: the device unsubscribed; it stops getting reminders once it hasn't opened the CRM for 60 days
  const gone = results.filter(r => r.status === 'rejected' && [404, 410].includes(r.reason?.statusCode)).length;
  return reply(res, 200, { sent, failed: results.length - sent - gone, gone });
};

module.exports.messageFor = messageFor;
