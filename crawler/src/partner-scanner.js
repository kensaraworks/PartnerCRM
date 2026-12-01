// Partner, Prospect & Follow-up mail scanner entry point.
//   node src/partner-scanner.js                 normal run (IMAP -> Supabase), used by partner-scanner.yml
//   node src/partner-scanner.js --dry-run       read mail, print detected changes, write nothing
//   node src/partner-scanner.js --rescan        re-read the lookback window
//
// Logs only counts and IDs, never subjects or addresses.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { simpleParser } from 'mailparser';
import { loadConfig } from './config.js';
import { buildPartnerIndex } from './partners.js';
import { extractCalendar } from './ics.js';
import { createStore } from './store.js';
import { crawlImap } from './imap.js';
import { dateInZone } from './time.js';
import { detectProspectCandidate, detectSignedAgreement, classifyMailDirection } from './partner-rules.js';
import { detectEmailFollowupCue, evaluateFollowupRules } from './followup-rules.js';

const addrList = a => (a?.value || []).map(v => v.address).filter(Boolean);
const maxIso = (a, b) => (!a ? b : !b ? a : new Date(a) >= new Date(b) ? a : b);

/**
 * Analyses one raw email and returns deterministic partner/prospect/followup actions.
 * Mutates nothing in DB; callers persist or print the returned operations.
 */
export async function analyzeMessage(source, { partnerIndex, partnersById, ownEmail, timeZone = 'Asia/Kolkata', now = new Date(), isSent = false } = {}) {
  const mail = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true });
  const from = addrList(mail.from);
  const replyTo = addrList(mail.replyTo);
  const toCc = [...addrList(mail.to), ...addrList(mail.cc)];
  const messageId = (mail.messageId || `${mail.date?.toISOString()}|${mail.subject}`).replace(/[<>]/g, '');
  const mailDate = mail.date || now;
  const mailIso = mailDate.toISOString();
  const mailDay = dateInZone(mailDate, timeZone);

  const icsParts = (mail.attachments || []).filter(a => /calendar/i.test(a.contentType || '') || /\.ics$/i.test(a.filename || ''));
  const inviteAddresses = [];
  for (const part of icsParts) {
    try {
      const cal = extractCalendar(part.content.toString('utf8'), { selfEmail: ownEmail, now, lookaheadDays: 90, timeZone });
      for (const it of cal.items) {
        if (it.organizerEmail) inviteAddresses.push(it.organizerEmail);
        inviteAddresses.push(...(it.attendeeEmails || []));
      }
    } catch { /* ignore malformed .ics */ }
  }

  const allAddrs = [...from, ...replyTo, ...inviteAddresses, ...toCc];
  let partnerId = partnerIndex.match(allAddrs);
  let newProspect = null;

  if (!partnerId) {
    newProspect = detectProspectCandidate(mail, {
      ownEmail,
      hasInvite: icsParts.length > 0,
      isSent,
      inviteAddresses,
    });
  }

  const partner = partnerId ? partnersById.get(partnerId) : null;
  const { direction, ndaSent } = classifyMailDirection(mail, { ownEmail, isSent });
  const signed = detectSignedAgreement(mail, { dateIso: mailDay });

  return {
    messageId,
    mailIso,
    mailDay,
    partnerId,
    partner,
    newProspect,
    direction,
    ndaSent,
    signed,
    mail,
  };
}

function buildPartnerPatch(partner, { mailIso, direction, ndaSent, signed, messageId }) {
  const patch = {};
  const nextEmailAt = maxIso(partner.last_email_at, mailIso);
  if (nextEmailAt !== partner.last_email_at) patch.last_email_at = nextEmailAt;

  if (direction === 'inbound') {
    const nextIn = maxIso(partner.last_inbound_at, mailIso);
    if (nextIn !== partner.last_inbound_at) patch.last_inbound_at = nextIn;
  } else {
    const nextOut = maxIso(partner.last_outbound_at, mailIso);
    if (nextOut !== partner.last_outbound_at) patch.last_outbound_at = nextOut;
    if (ndaSent && partner.kind === 'prospect' && (!partner.prospect_stage || partner.prospect_stage === 'New lead' || partner.prospect_stage === 'In discussion')) {
      patch.prospect_stage = 'NDA sent';
    }
  }

  if (signed && !partner.partner_locked) {
    const needsPromo = partner.kind !== 'partner' || !partner.agreement_status || partner.agreement_status === 'None';
    if (needsPromo) {
      patch.kind = 'partner';
      patch.agreement_status = signed.agreementStatus;
      patch.nda_signed_on = partner.nda_signed_on || signed.signedDate;
      patch.partner_since = partner.partner_since || signed.signedDate;
      patch.nda_source_key = messageId;
    }
  }

  return Object.keys(patch).length ? patch : null;
}

function need(value, name) {
  if (!value) { console.error(`Missing ${name}. See SETUP.md.`); process.exit(1); }
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const rescan = args.includes('--rescan');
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
  const useSupabase = !!(cfg.supabase.url && cfg.supabase.key);
  if (!dryRun) need(useSupabase, 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  const store = useSupabase ? createStore(cfg.supabase) : null;

  const snapshot = store
    ? await store.snapshot()
    : {
        partners: partnersFile ? JSON.parse(fs.readFileSync(partnersFile, 'utf8')) : [],
        meetings: [], actions: [], events: [], followups: [],
      };

  const partnersById = new Map(snapshot.partners.map(p => [p.id, p]));
  const partnerIndex = buildPartnerIndex(snapshot.partners, cfg.imap.user);
  const existingFollowupKeys = new Set(snapshot.followups.map(f => f.rule_key).filter(Boolean));
  const stats = { scanned: 0, prospectsAdded: 0, partnersPromoted: 0, followupsCreated: 0, followupsResolved: 0, skipped: 0, failed: 0, leftForNext: 0 };
  const deadline = Date.now() + cfg.maxRunMs;
  const now = new Date();

  async function handle(source, label, { isSent = false } = {}) {
    stats.scanned++;
    const res = await analyzeMessage(source, { partnerIndex, partnersById, ownEmail: cfg.imap.user, timeZone: cfg.timezone, now, isSent });
    let partner = res.partner;

    if (!partner && res.newProspect) {
      if (dryRun) {
        const fakeId = `DRY-${stats.prospectsAdded + 1}`;
        partner = { id: fakeId, ...res.newProspect };
        console.log(`[dry-run] ${label}: would add prospect`, JSON.stringify(res.newProspect));
      } else {
        partner = await store.createPartner(res.newProspect);
        snapshot.partners.push(partner);
      }
      partnersById.set(partner.id, partner);
      partnerIndex.add(partner);
      stats.prospectsAdded++;
    }

    if (!partner) {
      stats.skipped++;
      return;
    }

    const patch = buildPartnerPatch(partner, res);
    if (patch) {
      const promoted = partner.kind !== 'partner' && patch.kind === 'partner';
      Object.assign(partner, patch);
      if (dryRun) {
        console.log(`[dry-run] ${label}: would update ${partner.id}`, JSON.stringify(patch));
      } else if (!partner.id.startsWith('DRY-')) {
        const updated = await store.updatePartner(partner.id, patch);
        Object.assign(partner, updated);
      }
      if (promoted) stats.partnersPromoted++;
    }

    const cue = detectEmailFollowupCue(res.mail, { partner, messageId: res.messageId, now, timeZone: cfg.timezone });
    if (cue && !existingFollowupKeys.has(cue.rule_key)) {
      existingFollowupKeys.add(cue.rule_key);
      if (dryRun) {
        console.log(`[dry-run] ${label}: would create followup`, JSON.stringify(cue));
        stats.followupsCreated++;
      } else if (!partner.id.startsWith('DRY-')) {
        const created = await store.createFollowup(cue);
        if (created) {
          snapshot.followups.push(created);
          stats.followupsCreated++;
        }
      }
    }
  }

  const runId = !dryRun ? await store.startRun('partners') : null;
  let failure = null;
  try {
    if (emlFiles.length) {
      for (const f of emlFiles) await handle(fs.readFileSync(f), f);
    } else {
      need(cfg.imap.user, 'IMAP_USER');
      need(cfg.imap.password, 'IMAP_PASSWORD');
      await crawlImap({ cfg, store, statePrefix: 'partner-imap', rescan, dryRun, deadline, stats, handle });
    }

    // Portfolio + time-based follow-up rules (runs across all partners/prospects/meetings)
    const { toCreate, toResolve } = evaluateFollowupRules({
      partners: snapshot.partners,
      meetings: snapshot.meetings,
      actions: snapshot.actions,
      events: snapshot.events,
      followups: snapshot.followups,
      now,
      timeZone: cfg.timezone,
    });

    for (const row of toCreate) {
      if (dryRun) {
        console.log('[dry-run] rule followup create:', JSON.stringify(row));
        stats.followupsCreated++;
      } else if (!row.partner_id.startsWith('DRY-')) {
        const created = await store.createFollowup(row);
        if (created) stats.followupsCreated++;
      }
    }
    for (const r of toResolve) {
      if (dryRun) {
        console.log('[dry-run] rule followup resolve:', JSON.stringify(r));
        stats.followupsResolved++;
      } else {
        await store.updateFollowup(r.id, { status: r.status, completed_on: r.completed_on });
        stats.followupsResolved++;
      }
    }
  } catch (err) {
    failure = err;
  } finally {
    if (runId) {
      await store.finishRun(runId, {
        scanned: stats.scanned,
        aiCalls: 0,
        upserted: stats.prospectsAdded + stats.partnersPromoted + stats.followupsCreated,
        extra: {
          prospects_added: stats.prospectsAdded,
          partners_promoted: stats.partnersPromoted,
          followups_created: stats.followupsCreated,
          followups_resolved: stats.followupsResolved,
        },
      }, failure?.message);
    }
  }

  console.log(`Done: ${stats.scanned} emails scanned, ${stats.prospectsAdded} prospects added, ${stats.partnersPromoted} partners promoted, ${stats.followupsCreated} follow-ups planned, ${stats.followupsResolved} follow-ups auto-resolved, ${stats.skipped} skipped, ${stats.failed} failed${stats.leftForNext ? `, ${stats.leftForNext} left for next sync` : ''}.`);
  if (failure) throw failure;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error('Partner scanner failed:', err.message);
    process.exit(1);
  });
}
