// POST /api/fathom: Fathom's "new meeting content ready" webhook. Each recorded meeting is logged
// automatically: the meeting, the host company (new prospect if unknown), opportunities and action items.
// Env: FATHOM_WEBHOOK_SECRET (whsec_… from Fathom), FATHOM_INGEST_SECRET (from the fathom migration),
//      SUPABASE_URL, SUPABASE_ANON_KEY, GEMINI_API_KEY (optional; without it the summary is filed as-is)

const { verifySignature, buildIngest, buildPrompt, parseJsonLoose } = require('./_fathom');

const AI_TIMEOUT_MS = 20000;

function reply(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

// The signature covers the exact bytes Fathom sent, so read the stream before anything parses it.
// (On Vercel, even looking at req.body makes it parse the body and use up the stream.)
async function rawBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (raw) return raw;
  const b = req.body;   // a host that parsed it already
  if (typeof b === 'string') return b;
  if (Buffer.isBuffer(b)) return b.toString('utf8');
  return b ? JSON.stringify(b) : '';
}

async function rpc(name, args) {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
  const res = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Supabase ${name}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

async function askAi(prompt) {
  const models = [process.env.GEMINI_MODEL || 'gemini-3.8-flash', (process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite').replace(/^none$/i, '')]
    .filter((m, i, all) => m && all.indexOf(m) === i);
  if (!process.env.GEMINI_API_KEY) return null;
  for (const model of models) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0, responseMimeType: 'application/json', ...(/^gemini-3/.test(model) ? { thinkingConfig: { thinkingLevel: 'low' } } : {}) },
        }),
        signal: AbortSignal.timeout(AI_TIMEOUT_MS),
      });
      if (!res.ok) continue;
      const data = await res.json();
      return parseJsonLoose(data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join(''));
    } catch { /* try the next model */ }
  }
  return null;   // file the meeting without AI rather than lose it
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return reply(res, 405, { error: 'Use POST' });
  const ingestSecret = process.env.FATHOM_INGEST_SECRET;
  if (!process.env.FATHOM_WEBHOOK_SECRET || !ingestSecret) return reply(res, 501, { error: 'FATHOM_WEBHOOK_SECRET / FATHOM_INGEST_SECRET are not set.' });

  const raw = await rawBody(req);
  if (!verifySignature(process.env.FATHOM_WEBHOOK_SECRET, req.headers, raw)) return reply(res, 401, { error: 'Bad signature' });

  let payload;
  try { payload = JSON.parse(raw); } catch { return reply(res, 400, { error: 'Body is not JSON' }); }
  const first = buildIngest(payload);
  if (!first.recordingId) return reply(res, 400, { error: 'No recording id in the payload' });

  try {
    const ctx = await rpc('fathom_receive', { p_secret: ingestSecret, p_recording_id: first.recordingId, p_payload: payload });
    if (ctx.already_logged) return reply(res, 200, { ok: true, duplicate: true });

    const base = buildIngest(payload, ctx);
    const ai = await askAi(buildPrompt(base.meetingForPrompt, ctx));
    const { data } = buildIngest(payload, ctx, ai);
    const result = await rpc('fathom_ingest', { p_secret: ingestSecret, p_recording_id: first.recordingId, p_data: data });
    return reply(res, 200, { ok: true, ai: !!ai, ...result });
  } catch (err) {
    await rpc('fathom_failed', { p_secret: ingestSecret, p_recording_id: first.recordingId, p_error: err.message }).catch(() => {});
    return reply(res, 500, { error: err.message });   // Fathom retries; the inbox keeps the payload meanwhile
  }
};

// Vercel: don't parse the body (the signature check needs the raw bytes)
module.exports.config = { api: { bodyParser: false } };
