// Plain-text emails -> meetings, using Gemini free-tier models (main, then backup) and Grok as the last fallback.
import { dateInZone } from './time.js';

const SYSTEM = `You extract scheduled business meetings from one email. Reply with JSON only, no prose.`;

export function buildPrompt(email, { timeZone, now = new Date(), maxBodyChars = 6000 }) {
  const body = String(email.text || '')
    .replace(/\r/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .slice(0, maxBodyChars);
  return `Today is ${dateInZone(now, timeZone)}. The email was sent on ${email.date ? email.date.toISOString() : 'unknown date'}.
Default time zone: ${timeZone} (use it when the email gives none).

Return exactly: {"meetings":[{"title":string,"date":"YYYY-MM-DD","start_time":"HH:MM" or null,"end_time":"HH:MM" or null,"timezone":IANA time zone,"meeting_link":string or null,"location":string or null,"attendees":string or null,"status":"confirmed"|"proposed"|"cancelled","confidence":number 0-1}]}

Rules:
- Only meetings/calls with a specific date. Resolve relative dates ("tomorrow", "next Tuesday") from the sent date.
- Use 24-hour HH:MM. If a time zone or city is stated (IST, GMT, SGT, "Malaysia time"), give the matching IANA zone.
- Slots offered but not yet agreed: status "proposed" (one entry per slot). Called off: "cancelled".
- Include the join link (Google Meet, Zoom, Teams, …) if present.
- Ignore newsletters, marketing webinars, past-meeting recaps without a new date, and delivery/billing reminders.
- If there is no meeting, return {"meetings":[]}.

EMAIL
From: ${email.from || ''}
To: ${email.to || ''}
Subject: ${email.subject || ''}

${body}`;
}

export function parseJsonLoose(text) {
  const s = String(text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(s); } catch { /* fall through */ }
  const start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(s.slice(start, end + 1));
  throw new Error('AI reply was not JSON');
}

class AiError extends Error {
  constructor(message, retryable, status) { super(message); this.retryable = retryable; this.status = status; }
}

// Short reason from an API error body, e.g. 'This model is currently experiencing high demand.'
const errorReason = text => {
  try { const e = JSON.parse(text); return String(e.error?.message || e.error || e.message || text).slice(0, 120); }
  catch { return String(text).slice(0, 120); }
};

async function postJson(fetchImpl, url, headers, body, timeoutMs = 45000) {
  let res, text;
  try {
    res = await fetchImpl(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs), // an overloaded model can otherwise hang for minutes
    });
    text = await res.text();
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') throw new AiError(`no reply within ${Math.round(timeoutMs / 1000)} s`, true, 'timeout');
    throw new AiError(`network error: ${err.message}`, true, 'network');
  }
  if (!res.ok) {
    const retryable = res.status === 429 || res.status >= 500;
    throw new AiError(`HTTP ${res.status}: ${errorReason(text)}`, retryable, res.status);
  }
  return JSON.parse(text);
}

async function callGemini(prompt, cfg, fetchImpl, model) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const generationConfig = { temperature: 0, responseMimeType: 'application/json' };
  // Gemini 3.x: low thinking is enough for date extraction and keeps replies fast
  if (/^gemini-3/.test(model)) generationConfig.thinkingConfig = { thinkingLevel: 'low' };
  const data = await postJson(fetchImpl, url, { 'x-goog-api-key': cfg.geminiKey }, {
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig,
  }, cfg.requestTimeoutMs);
  const text = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
  return parseJsonLoose(text);
}

async function callGrok(prompt, cfg, fetchImpl) {
  const data = await postJson(fetchImpl, 'https://api.x.ai/v1/chat/completions', { Authorization: `Bearer ${cfg.grokKey}` }, {
    model: cfg.grokModel,
    temperature: 0,
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }],
  }, cfg.requestTimeoutMs);
  return parseJsonLoose(data.choices?.[0]?.message?.content);
}

/**
 * Creates an extractor that spaces out calls and falls back from the main Gemini model
 * to the backup Gemini model, then Grok. A provider is skipped for the rest of the run once
 * it answers 429 (free-tier limit reached) or fails twice in a row (overloaded, timing out).
 */
export function createExtractor(cfg, { fetchImpl = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const providers = [];
  if (cfg.geminiKey) {
    providers.push([cfg.geminiModel, (p, c, f) => callGemini(p, c, f, cfg.geminiModel), cfg.geminiMinIntervalMs]);
    if (cfg.geminiFallbackModel && cfg.geminiFallbackModel !== cfg.geminiModel) {
      providers.push([cfg.geminiFallbackModel, (p, c, f) => callGemini(p, c, f, cfg.geminiFallbackModel)]);
    }
  }
  if (cfg.grokKey) providers.push(['grok', callGrok]);
  const lastCall = {};
  const limited = new Set();
  const failsInRow = {};
  let calls = 0;
  const bench = (name, why) => {
    if (limited.has(name)) return;
    limited.add(name);
    console.warn(`${name}: ${why}; using the next AI for the rest of this sync`);
  };

  return {
    enabled: providers.length > 0,
    get calls() { return calls; },
    get exhausted() { return calls >= cfg.maxCallsPerRun; },
    async extract(email, opts) {
      if (!providers.length) throw new AiError('No AI key configured (GEMINI_API_KEY / XAI_API_KEY)', false);
      if (calls >= cfg.maxCallsPerRun) throw new AiError('AI call budget for this run used up', true);
      const prompt = buildPrompt(email, { ...opts, maxBodyChars: cfg.maxBodyChars });
      const errors = [];
      for (const [name, fn, interval = cfg.minIntervalMs] of providers) {
        if (limited.has(name)) continue;
        const wait = (lastCall[name] || 0) + interval - Date.now();
        if (wait > 0) await sleep(wait);
        lastCall[name] = Date.now();
        calls++;
        try {
          const out = await fn(prompt, cfg, fetchImpl);
          failsInRow[name] = 0;
          return { provider: name, meetings: Array.isArray(out?.meetings) ? out.meetings : [] };
        } catch (err) {
          errors.push(`${name}: ${err.message}`);
          failsInRow[name] = (failsInRow[name] || 0) + 1;
          if (err.status === 429) bench(name, 'free-tier limit reached');
          else if (err.retryable && failsInRow[name] >= 2) bench(name, 'busy or not answering');
          if (calls >= cfg.maxCallsPerRun) break;
        }
      }
      throw new AiError(errors.join(' | '), true);
    },
  };
}
