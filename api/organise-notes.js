// POST /api/organise-notes: turns a meeting's quick notes into meeting fields, action items and new
// prospects, for the person to review before saving. Team members only.
// Env: GEMINI_API_KEY (and optionally GEMINI_MODEL, GEMINI_FALLBACK_MODEL, GROK_API_KEY or XAI_API_KEY, GROK_MODEL),
//      SUPABASE_URL, SUPABASE_ANON_KEY

const { reply, readJson, requireTeamMember } = require('./_team');
const { buildPrompt, sanitize, parseJsonLoose, MAX_NOTES } = require('./_notes');

const TIMEOUT_MS = 25000;

async function postJson(url, headers, body) {
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return JSON.parse(text);
}

async function askGemini(model, prompt) {
  const data = await postJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': process.env.GEMINI_API_KEY }, {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', ...(/^gemini-3/.test(model) ? { thinkingConfig: { thinkingLevel: 'low' } } : {}) },
    });
  return parseJsonLoose(data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join(''));
}

// Backup when Gemini fails: xAI's Grok, under either name in Vercel
const GROK_KEY = process.env.GROK_API_KEY || process.env.XAI_API_KEY;

// xAI retires model names often, so unless GROK_MODEL is set, ask which text models this key can use
// and take the newest, preferring the quick, cheap variants ("fast" / "mini")
let grokModel = process.env.GROK_MODEL || null;
async function pickGrokModel() {
  if (grokModel) return grokModel;
  const res = await fetch('https://api.x.ai/v1/models', { headers: { Authorization: `Bearer ${GROK_KEY}` }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} listing models`);
  const ids = ((await res.json()).data || []).map(m => m.id).filter(id => /^grok/i.test(id) && !/image|imagine|vision|video|code/i.test(id));
  const version = id => parseFloat((id.match(/grok-(\d+(?:\.\d+)?)/i) || [])[1]) || 0;
  ids.sort((a, b) => version(b) - version(a) || /fast|mini/i.test(b) - /fast|mini/i.test(a));
  if (!ids.length) throw new Error('no Grok text model available for this key');
  return (grokModel = ids[0]);
}

async function askGrok(prompt) {
  const data = await postJson('https://api.x.ai/v1/chat/completions', { Authorization: `Bearer ${GROK_KEY}` }, {
    model: await pickGrokModel(), temperature: 0,
    messages: [{ role: 'system', content: 'Reply with JSON only.' }, { role: 'user', content: prompt }],
  });
  return parseJsonLoose(data.choices?.[0]?.message?.content);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return reply(res, 405, { error: 'Use POST' });
  const email = await requireTeamMember(req, res);
  if (email === null) return;

  const providers = [];
  if (process.env.GEMINI_API_KEY) {
    const main = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
    const backup = (process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite').replace(/^none$/i, '');
    providers.push([main, p => askGemini(main, p)]);
    if (backup && backup !== main) providers.push([backup, p => askGemini(backup, p)]);
  }
  if (GROK_KEY) providers.push(['grok', askGrok]);
  if (!providers.length) return reply(res, 501, { error: 'Organising notes needs GEMINI_API_KEY (or GROK_API_KEY) in Vercel (see SETUP.md).' });

  let input;
  try { input = await readJson(req); } catch { return reply(res, 400, { error: 'Bad request' }); }
  const notes = String(input.notes || '').trim();
  if (!notes) return reply(res, 400, { error: 'Write or speak some notes first.' });
  if (notes.length > MAX_NOTES) return reply(res, 413, { error: `Notes are too long (over ${MAX_NOTES} characters).` });

  const prompt = buildPrompt({ ...input, notes });
  const errors = [];
  for (const [name, ask] of providers) {
    try {
      const out = sanitize(await ask(prompt), input);
      return reply(res, 200, { ...out, provider: name });
    } catch (err) {
      errors.push(`${name}: ${err.name === 'TimeoutError' ? 'no reply in time' : err.message}`);
    }
  }
  return reply(res, 502, { error: 'The AI could not organise the notes right now. Try again in a minute.', detail: errors.join(' | ') });
};
