// Shared IMAP crawling loop with per-prefix UID cursor, retries, and clean deadline stops.
import { ImapFlow } from 'imapflow';
import { findSentMailbox, mailboxesToRead } from './mailboxes.js';

export async function crawlImap({ cfg, store, statePrefix = 'imap', rescan = false, dryRun = false, deadline, stats, handle }) {
  const client = new ImapFlow({
    host: cfg.imap.host, port: cfg.imap.port, secure: cfg.imap.secure,
    auth: { user: cfg.imap.user, pass: cfg.imap.password },
    logger: false,
  });
  await client.connect();
  try {
    const listed = await client.list();
    const sentBox = findSentMailbox(listed);
    const mailboxes = mailboxesToRead(cfg.imap.mailboxes, listed, { includeSent: cfg.imap.includeSent });
    console.log(`Reading: ${mailboxes.join(', ')}`);
    for (const mailbox of mailboxes) {
      if (Date.now() > deadline) { console.log(`${mailbox}: skipped this time (time limit reached)`); continue; }
      const isSent = !!(sentBox && mailbox.toLowerCase() === sentBox.toLowerCase());
      const lock = await client.getMailboxLock(mailbox, { readOnly: true }); // never marks mail as read
      try {
        await crawlMailbox(client, mailbox, { cfg, store, statePrefix, rescan, dryRun, deadline, stats, handle, isSent });
      } finally {
        lock.release();
      }
    }
  } finally {
    await client.logout().catch(() => {});
  }
}

async function crawlMailbox(client, mailbox, { cfg, store, statePrefix, rescan, dryRun, deadline, stats, handle, isSent }) {
  const stateKey = `${statePrefix}:${cfg.imap.user}:${mailbox}`;
  const uidValidity = String(client.mailbox.uidValidity);
  let state = store ? await store.getState(stateKey) : null;
  let newUids;

  const known = state && state.uidValidity === uidValidity;
  if (known && !rescan) {
    newUids = (await client.search({ uid: `${state.lastUid + 1}:*` }, { uid: true }) || []).filter(u => u > state.lastUid);
  } else {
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
    if (Date.now() > deadline) {
      stats.leftForNext += queue.length - i;
      console.log(`${mailbox}: time limit reached, ${queue.length - i} emails left for the next sync`);
      break;
    }
    try {
      if ((sizes[uid] || 0) <= cfg.maxMessageBytes) {
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (msg?.source) await handle(msg.source, `${mailbox} uid ${uid}`, { mailbox, isSent });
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
