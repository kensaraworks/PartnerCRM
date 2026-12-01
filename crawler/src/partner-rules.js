// Deterministic rules for discovering prospects and detecting signed NDAs / agreements from email.
import { FREE_MAIL, emailOf, domainOf } from './partners.js';

// Automated or SaaS service domains that should never be added as a prospect company.
const SERVICE_DOMAINS = new Set([
  'docusign.net', 'docusign.com', 'adobesign.com', 'echosign.com', 'pandadoc.com', 'zohosign.com',
  'hellosign.com', 'dropboxsign.com', 'signwell.com', 'digisigner.com', 'calendly.com', 'cal.com',
  'zoom.us', 'google.com', 'microsoft.com', 'teams.microsoft.com', 'github.com', 'gitlab.com',
  'vercel.com', 'supabase.com', 'supabase.io', 'slack.com', 'notion.so', 'linkedin.com',
  'hubspot.com', 'salesforce.com', 'fathom.video', 'stripe.com', 'razorpay.com', 'aws.amazon.com',
  'hostinger.com', 'godaddy.com', 'cloudflare.com', 'canva.com', 'figma.com', 'atlassian.com',
]);

const ESIGN_DOMAINS = /\b(docusign\.(?:com|net)|adobesign\.com|echosign\.com|pandadoc\.com|zohosign\.com|hellosign\.com|dropboxsign\.com|signwell\.com|digisigner\.com)\b/i;

const AUTOMATED_LOCAL = /^(no[-_.]?reply|donotreply|do[-_.]?not[-_.]?reply|notifications?|alerts?|mailer[-_]?daemon|postmaster|bounce|billing|invoices?|receipts?|newsletter|digest|marketing|support|helpdesk|updates?|system|automated)$/i;

const PARTNER_INTENT_RE = /\b(nda|non[- ]?disclosure|mou|memorandum of understanding|partner(?:ship|ing)?|alliances?|reseller|referral|co[- ]?sell|channel partner|joint offering|collaboration|master service agreement|msa)\b/i;

const NDA_SENT_RE = /\b(attached (?:is|please find) (?:the |our )?(?:draft )?nda|sharing (?:the )?nda|nda for (?:your )?(?:review|signature)|sent (?:you )?(?:the )?nda)\b/i;

const ESIGN_COMPLETE_SUBJECT_RE = /^(?:completed|signed|document completed|all parties have signed)\s*[:\-–]/i;
const ESIGN_ABORT_RE = /\b(voided|declined|cancelled|canceled|expired|rejected|reminder|please sign|action required)\b/i;
const AGREEMENT_WORD_RE = /\b(nda|non[-_ ]?disclosure|confidentiality|mou|memorandum|partner(?:ship)?[-_ ]?agreement|msa|contract)\b/i;
const SIGNED_FILE_WORD_RE = /\b(signed|countersigned|counter[-_ ]?signed|executed|fully[-_ ]?executed|final(?:ized)?|mutual[-_ ]?signed)\b/i;
const DRAFT_FILE_WORD_RE = /\b(unsigned|draft|blank|redline[sd]?|template|sample|review)\b/i;

const POSITIVE_NDA_TEXT_RE = /\b(attached (?:is|please find) (?:the |our )?(?:fully )?(?:signed|countersigned|counter[- ]?signed|executed) (?:copy of (?:the )?)?(?:nda|non[- ]?disclosure|mou|agreement|contract)|(?:nda|non[- ]?disclosure|mou|agreement|contract) (?:has been|is) (?:fully )?(?:signed|countersigned|counter[- ]?signed|executed)|(?:countersigned|executed|fully signed|signed) (?:nda|non[- ]?disclosure|mou|agreement|contract) (?:is )?attached|here is (?:the|our) (?:fully )?(?:signed|countersigned|executed) (?:nda|mou|agreement|contract))\b/i;
const NEGATIVE_NDA_GUARD_RE = /\b(please sign|kindly sign|to be signed|for (?:your )?signature|awaiting signature|pending signature|once signed|when signed|after (?:it is |the nda is )?signed|if signed|unsigned|blank|draft|redline[sd]?|marked[- ]?up|review and sign|send(?:ing)? (?:over )?(?:the )?(?:draft )?nda)\b/i;

/** Strip quoted reply blocks (`>` lines and `On ... wrote:`) so earlier thread text does not trigger rules. */
export function stripQuotedReply(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const line of lines) {
    if (/^On .+ wrote:\s*$/i.test(line.trim())) break;
    if (/^-{2,}\s*(Original Message|Forwarded message)\s*-{2,}/i.test(line.trim())) break;
    if (/^From:\s+.+@.+$/i.test(line.trim()) && out.length > 0) break;
    if (line.trimStart().startsWith('>')) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

export function isBulkMessage(mail) {
  const headerKeys = new Set((mail.headerLines || []).map(h => h.key));
  return headerKeys.has('list-unsubscribe')
    || headerKeys.has('list-id')
    || /bulk|list|junk/i.test(String(mail.headers?.get?.('precedence') || ''))
    || /auto-generated|auto-replied/i.test(String(mail.headers?.get?.('auto-submitted') || ''));
}

export function guessCompanyFromDomain(domain) {
  if (!domain) return null;
  const base = domain.replace(/\.(co|com|org|net|gov|edu)\.[a-z]{2}$/i, '').split('.')[0];
  return base.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim() || domain;
}

export function isServiceOrAutomatedAddress(address, ownDomain) {
  const email = emailOf(address);
  if (!email) return true;
  const [local, host] = email.split('@');
  if (!host || host === ownDomain || FREE_MAIL.has(host)) return true;
  if (AUTOMATED_LOCAL.test(local)) return true;
  for (const sd of SERVICE_DOMAINS) {
    if (host === sd || host.endsWith(`.${sd}`)) return true;
  }
  return false;
}

function addressEntries(field) {
  return (field?.value || []).map(v => ({
    name: String(v.name || '').replace(/^["']|["']$/g, '').trim() || null,
    address: emailOf(v.address),
  })).filter(v => v.address);
}

function deriveCompanyName(displayName, domain) {
  if (displayName) {
    const paren = displayName.match(/\(([^()]{2,50})\)\s*$/);
    if (paren && !/@/.test(paren[1])) return paren[1].trim();
    const sep = displayName.split(/\s+[|\-–]\s+/);
    if (sep.length >= 2 && sep[1].length >= 2) return sep[1].trim();
    if (/\b(inc|ltd|llp|llc|pvt|corp|technologies|tech|solutions|consulting|systems|labs|ai|cyber|group|services)\b/i.test(displayName)) {
      return displayName;
    }
  }
  return guessCompanyFromDomain(domain);
}

/**
 * Checks whether an unmatched email qualifies to auto-create a Prospect.
 * Requires a non-bulk, non-automated corporate domain plus a calendar invite,
 * an outbound/Sent message, or partnership/NDA intent keywords.
 */
export function detectProspectCandidate(mail, { ownEmail, hasInvite = false, isSent = false, inviteAddresses = [] } = {}) {
  if (isBulkMessage(mail)) return null;
  const ownDomain = domainOf(emailOf(ownEmail));
  const fromList = addressEntries(mail.from);
  const toList = [...addressEntries(mail.to), ...addressEntries(mail.cc)];
  const replyList = addressEntries(mail.replyTo);

  const senderIsOurs = isSent || fromList.some(a => domainOf(a.address) === ownDomain);
  const pool = senderIsOurs
    ? [...toList, ...inviteAddresses.map(a => ({ name: null, address: emailOf(a) }))]
    : [...replyList, ...fromList, ...inviteAddresses.map(a => ({ name: null, address: emailOf(a) })), ...toList];

  const candidate = pool.find(a => a.address && !isServiceOrAutomatedAddress(a.address, ownDomain));
  if (!candidate) return null;

  const subject = String(mail.subject || '');
  const freshBody = stripQuotedReply(mail.text || '').slice(0, 4000);
  const intentHit = PARTNER_INTENT_RE.test(subject) || PARTNER_INTENT_RE.test(freshBody);

  if (!hasInvite && !senderIsOurs && !intentHit) return null;

  const domain = domainOf(candidate.address);
  const ndaSent = senderIsOurs && NDA_SENT_RE.test(`${subject}\n${freshBody}`);

  return {
    kind: 'prospect',
    company: deriveCompanyName(candidate.name, domain),
    website: `https://${domain}`,
    email_domains: domain,
    contact: candidate.name && !/@/.test(candidate.name) ? candidate.name : null,
    email: candidate.address,
    prospect_stage: ndaSent ? 'NDA sent' : 'New lead',
    lead_source: 'Mail sync',
    source: 'mail-sync',
  };
}

function agreementTypeFrom(text) {
  if (/\b(mou|memorandum of understanding)\b/i.test(text) && !/\bnda|non[-_ ]?disclosure\b/i.test(text)) return 'MoU';
  if (/\b(msa|master service agreement|partner(?:ship)?[-_ ]?agreement|contract)\b/i.test(text) && !/\bnda|non[-_ ]?disclosure\b/i.test(text)) return 'Contract';
  return 'NDA';
}

/**
 * Deterministic check for whether an email proves an NDA / MoU / Contract is signed.
 * Returns { agreementStatus, tier, reason, signedDate } or null.
 */
export function detectSignedAgreement(mail, { dateIso } = {}) {
  const subject = String(mail.subject || '');
  const fromAddrs = addressEntries(mail.from).map(a => a.address);
  const attachments = Array.isArray(mail.attachments) ? mail.attachments : [];
  const freshBody = stripQuotedReply(mail.text || '').slice(0, 2500);
  const signedDate = dateIso || (mail.date ? mail.date.toISOString().slice(0, 10) : null);

  // Tier 1: E-signature provider completion notice
  const isEsignSender = fromAddrs.some(a => ESIGN_DOMAINS.test(domainOf(a) || ''));
  const attachmentNames = attachments.map(a => String(a.filename || '')).join(' ');
  if ((isEsignSender || ESIGN_COMPLETE_SUBJECT_RE.test(subject))
    && !ESIGN_ABORT_RE.test(subject)
    && (ESIGN_COMPLETE_SUBJECT_RE.test(subject) || /\b(completed|signed|executed)\b/i.test(subject))
    && AGREEMENT_WORD_RE.test(`${subject} ${attachmentNames}`)) {
    const agreementStatus = agreementTypeFrom(`${subject} ${attachmentNames}`);
    return { agreementStatus, tier: 'esign', reason: `E-sign completion notice (${subject.slice(0, 80)})`, signedDate };
  }

  // Tier 2: Signed agreement attachment filename (.pdf / .doc / .docx)
  for (const att of attachments) {
    const name = String(att.filename || '');
    if (!/\.(pdf|docx?|rtf)$/i.test(name)) continue;
    const normalized = name.replace(/[_-]+/g, ' ');
    if (AGREEMENT_WORD_RE.test(normalized) && SIGNED_FILE_WORD_RE.test(normalized) && !DRAFT_FILE_WORD_RE.test(normalized)) {
      const agreementStatus = agreementTypeFrom(normalized);
      return { agreementStatus, tier: 'attachment', reason: `Signed attachment (${name})`, signedDate };
    }
  }

  // Tier 3: Guarded confirmation phrase in fresh (non-quoted) text or subject
  const combined = `${subject}\n${freshBody}`;
  if (POSITIVE_NDA_TEXT_RE.test(combined) && !NEGATIVE_NDA_GUARD_RE.test(combined)) {
    const agreementStatus = agreementTypeFrom(combined);
    return { agreementStatus, tier: 'phrase', reason: `Signed agreement phrase in email (${subject.slice(0, 80)})`, signedDate };
  }

  return null;
}

/**
 * Returns { direction: 'inbound' | 'outbound', ndaSent: boolean } for a message matched to a partner.
 */
export function classifyMailDirection(mail, { ownEmail, isSent = false } = {}) {
  const ownDomain = domainOf(emailOf(ownEmail));
  const fromAddrs = addressEntries(mail.from).map(a => a.address);
  const outbound = isSent || fromAddrs.some(a => domainOf(a) === ownDomain);
  const fresh = `${mail.subject || ''}\n${stripQuotedReply(mail.text || '').slice(0, 2000)}`;
  const ndaSent = outbound && NDA_SENT_RE.test(fresh);
  return { direction: outbound ? 'outbound' : 'inbound', ndaSent };
}
