// Remembers the AI's answer for each email (in crawler_state, keyed "ai:<hash>"), so a later
// run (after a dry run, a retry, or a run that stopped early) doesn't ask the AI again.
import { createHash } from 'node:crypto';

export const AI_CACHE_PREFIX = 'ai:';
export const AI_CACHE_DAYS = 60;

export function aiCacheKey(email) {
  const parts = [email.messageId, email.from, email.subject, email.date ? new Date(email.date).toISOString() : '', email.text];
  return AI_CACHE_PREFIX + createHash('sha256').update(parts.map(p => String(p ?? '')).join('\n')).digest('hex');
}

export function withAiCache(extractor, store) {
  if (!store || !extractor.enabled) return Object.assign(extractor, { cacheHits: 0 });
  let hits = 0;
  return {
    enabled: true,
    get calls() { return extractor.calls; },
    get exhausted() { return extractor.exhausted; },
    get cacheHits() { return hits; },
    async extract(email, opts) {
      const key = aiCacheKey(email);
      const cached = await store.getState(key).catch(() => null);
      if (Array.isArray(cached?.meetings)) {
        hits++;
        return { provider: `cache (${cached.provider || 'ai'})`, meetings: cached.meetings };
      }
      const res = await extractor.extract(email, opts);
      await store.setState(key, { meetings: res.meetings, provider: res.provider })
        .catch(err => console.warn(`Could not cache AI answer: ${err.message}`));
      return res;
    },
  };
}
