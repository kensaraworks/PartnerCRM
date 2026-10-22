// Mail crawler entry point.
//   node src/index.js                         normal run (IMAP -> Supabase), used by GitHub Actions
//   node src/index.js --dry-run               read mail, print what would be saved, write nothing
//   node src/index.js --dry-run --eml a.eml b.eml [--partners partners.json]   test on saved emails
//
// Logs only counts and IDs, never subjects or addresses: GitHub Actions logs may be visible to others.
import fs from 'node:fs';
import { ImapFlow } from 'imapflow';
import { loadConfig } from './config.js';
import { buildPartnerIndex } from './partners.js';
import { createExtractor } from './ai.js';
import { withAiCache, AI_CACHE_PREFIX, AI_CACHE_DAYS } from './ai-cache.js';
import { processMessage } from './process.js';
import { createStore } from './store.js';
import { mailboxesToRead } from './mailboxes.js';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const rescan = args.includes('--rescan'); // re-read the whole lookback period, ignoring where the last sync stopped
const flagValues = flag => {
  const i = args.indexOf(flag);
  if (i < 0) return [];
  const out = [];
  for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) out.push(args[j]);
  return out;
};
const emlFiles = flagValues('--eml');
const partnersFile = flagValues('--partners')[0];

const cfg = loadConfig();
const stats = { scanned: 0, aiCalls: 0, upserted: 0, skipped: 0, failed: 0, leftForNext: 0 };
const deadline = Date.now() + cfg.maxRunMs;

function need(value, name) {
  if (!value) { console.error(`Missing ${name}. See SETUP.md.`); process.exit(1); }
}

async function main() {
  const useSupabase = !!(cfg.supabase.url && cfg.supabase.key);
  if (!dryRun) need(useSupabase, 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  const store = useSupabase ? createStore(cfg.supabase) : null;

  const partners = partnersFile ? JSON.parse(fs.readFileSync(partnersFile, 'utf8'))
    : store ? await store.partners() : [];
  const partnerIndex = buildPartnerIndex(partners, cfg.imap.user);
  // AI answers are cached even in a dry run, so the real run after it doesn't ask again
  const extractor = withAiCache(createExtractor(cfg.ai), store);
  if (store) await store.pruneState(AI_CACHE_PREFIX, new Date(Date.now() - AI_CACHE_DAYS * 864e5)).catch(() => {});
  if (!extractor.enabled) console.warn('No GEMINI_API_KEY / XAI_API_KEY: only calendar invites will be read.');

  const ctx = { partnerIndex, extractor, cfg, selfEmail: cfg.imap.user };

  async function handle(source, label) {
    stats.scanned++;
    const res = await processMessage(source, ctx);
    if (res.skipped) stats.skipped++;
    if (dryRun) {
      if (res.rows.length || res.seriesCancellations.length) console.log(`\n${label}:`, JSON.stringify(res, null, 2));
      return;
    }
    for (const key of res.seriesCancellations) await store.cancelSeries(key);
    for (const row of res.rows) if (await store.saveEvent(row)) stats.upserted++;
  }

  const runId = !dryRun ? await store.startRun() : null;
  let failure = null;
  try {
    if (emlFiles.length) {
      for (const f of emlFiles) await handle(fs.readFileSync(f), f);
    } else {
      need(cfg.imap.user, 'IMAP_USER');
      need(cfg.imap.password, 'IMAP_PASSWORD');
      await crawlImap({ store, handle });
    }
  } catch (err) {
    failure = err;
  } finally {
    stats.aiCalls = extractor.calls;
    if (runId) await store.finishRun(runId, stats, failure?.message);
  }
  console.log(`Done: ${stats.scanned} emails scanned, ${stats.aiCalls} AI calls, ${extractor.cacheHits} AI answers reused, ${stats.upserted} events saved, ${stats.skipped} skipped, ${stats.failed} failed${stats.leftForNext ? `, ${stats.leftForNext} left for the next sync` : ''}.`);
  if (failure) throw failure;
}

async function crawlImap({ store, handle }) {
  const client = new ImapFlow({
    host: cfg.imap.host, port: cfg.imap.port, secure: cfg.imap.secure,
    auth: { user: cfg.imap.user, pass: cfg.imap.password },
    logger: false,
  });
  await client.connect();
  try {
    const mailboxes = mailboxesToRead(cfg.imap.mailboxes, await client.list(), { includeSent: cfg.imap.includeSent });
    console.log(`Reading: ${mailboxes.join(', ')}`);
    for (const mailbox of mailboxes) {
      if (Date.now() > deadline) { console.log(`${mailbox}: skipped this time (time limit reached)`); continue; }
      const lock = await client.getMailboxLock(mailbox, { readOnly: true }); // never marks mail as read
      try {
        await crawlMailbox(client, mailbox, { store, handle });
      } finally {
        lock.release();
      }
    }
  } finally {
    await client.logout().catch(() => {});
  }
}

async function crawlMailbox(client, mailbox, { store, handle }) {
  const stateKey = `imap:${cfg.imap.user}:${mailbox}`;
  const uidValidity = String(client.mailbox.uidValidity);
  let state = store ? await store.getState(stateKey) : null;
  let newUids;

  const known = state && state.uidValidity === uidValidity;
  if (known && !rescan) {
    newUids = (await client.search({ uid: `${state.lastUid + 1}:*` }, { uid: true }) || []).filter(u => u > state.lastUid);
  } else {
    // First run or full rescan. Saved events are matched by their keys, so re-reading never duplicates them,
    // and cached AI answers are reused. A rescan keeps lastUid, so stopping early never re-reads older mail twice.
    const since = new Date(Date.now() - cfg.lookbackDays * 864e5);
    newUids = await client.search({ since }, { uid: true }) || [];
    if (!known) state = { uidValidity, lastUid: 0, retry: {} };
    console.log(`${mailbox}: ${known ? 'full rescan' : 'first run'}, reading the last ${cfg.lookbackDays} days`);
  }
  state.retry ||= {};

  const retryUids = Object.keys(state.retry).map(Number);
  const queue = [...new Set([...retryUids, ...newUids])].sort((a, b) => a - b).slice(0, cfg.maxMessagesPerRun);
  console.log(`${mailbox}: ${newUids.length} new, ${retryUids.length} to retry, processing ${queue.length}`);
  if (!queue.length) { if (store && !dryRun) await store.setState(stateKey, state); return; }

  const sizes = {};
  for await (const m of client.fetch(queue.join(','), { uid: true, size: true }, { uid: true })) sizes[m.uid] = m.size;

  let sinceSave = 0;
  for (const [i, uid] of queue.entries()) {
    // Stop cleanly before the workflow's time limit; unread emails stay queued (lastUid isn't advanced past them)
    if (Date.now() > deadline) {
      stats.leftForNext += queue.length - i;
      console.log(`${mailbox}: time limit reached, ${queue.length - i} emails left for the next sync`);
      break;
    }
    try {
      if ((sizes[uid] || 0) <= cfg.maxMessageBytes) {
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (msg?.source) await handle(msg.source, `${mailbox} uid ${uid}`);
      }
      delete state.retry[uid];
    } catch (err) {
      stats.failed++;
      const tries = (state.retry[uid] || 0) + 1;
      if (err.retryable && tries < 4) state.retry[uid] = tries;
      else delete state.retry[uid];
      console.warn(`${mailbox} uid ${uid}: ${err.retryable ? 'will retry' : 'skipped'} (${String(err.message).slice(0, 400)})`);
    }
    if (!retryUids.includes(uid)) state.lastUid = Math.max(state.lastUid, uid);
    if (store && !dryRun && ++sinceSave >= 20) { await store.setState(stateKey, state); sinceSave = 0; }
  }
  if (store && !dryRun) await store.setState(stateKey, state);
}

main().catch(err => {
  console.error('Crawler failed:', err.message);
  process.exit(1);
});
