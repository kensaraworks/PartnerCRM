import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectProspectCandidate,
  detectSignedAgreement,
  classifyMailDirection,
  stripQuotedReply,
} from '../src/partner-rules.js';
import { detectEmailFollowupCue, evaluateFollowupRules } from '../src/followup-rules.js';
import { buildPartnerIndex } from '../src/partners.js';

const NOW = new Date('2026-12-01T10:00:00Z');

test('stripQuotedReply removes quoted lines and thread history', () => {
  const txt = [
    'Hi Prince,',
    'Attached is the signed NDA.',
    '',
    'On Mon, Nov 30, 2026 at 5:00 PM Prince wrote:',
    '> Please sign and return the draft NDA.',
  ].join('\n');
  assert.equal(stripQuotedReply(txt), 'Hi Prince,\nAttached is the signed NDA.');
});

test('prospect discovery: qualifies corporate domains on invite, sent, or partner-intent threads; skips bulk & freemail', () => {
  const base = {
    subject: 'Partnership & NDA discussion',
    text: 'Would love to explore a referral partnership with Kensara.',
    from: { value: [{ name: 'Priya Nair', address: 'priya@acme-cyber.in' }] },
    to: { value: [{ name: 'Prince', address: 'prince@kensara.in' }] },
    attachments: [],
    headerLines: [],
    headers: new Map(),
  };
  const p1 = detectProspectCandidate(base, { ownEmail: 'prince@kensara.in' });
  assert.equal(p1.kind, 'prospect');
  assert.equal(p1.company, 'Acme Cyber');
  assert.equal(p1.email, 'priya@acme-cyber.in');
  assert.equal(p1.email_domains, 'acme-cyber.in');
  assert.equal(p1.prospect_stage, 'New lead');

  // Outbound NDA sent advances stage to NDA sent
  const outbound = detectProspectCandidate({
    subject: 'NDA for review',
    text: 'Hi Arjun, sharing the NDA for your review and signature.',
    from: { value: [{ name: 'Prince', address: 'prince@kensara.in' }] },
    to: { value: [{ name: 'Arjun', address: 'arjun@northstar-it.com' }] },
    attachments: [],
    headerLines: [],
    headers: new Map(),
  }, { ownEmail: 'prince@kensara.in', isSent: true });
  assert.equal(outbound.prospect_stage, 'NDA sent');
  assert.equal(outbound.email, 'arjun@northstar-it.com');

  // Bulk newsletters and freemail are skipped
  assert.equal(detectProspectCandidate({
    ...base,
    headerLines: [{ key: 'list-unsubscribe' }],
  }, { ownEmail: 'prince@kensara.in' }), null);

  assert.equal(detectProspectCandidate({
    ...base,
    from: { value: [{ name: 'Alex', address: 'alex@gmail.com' }] },
  }, { ownEmail: 'prince@kensara.in' }), null);

  assert.equal(detectProspectCandidate({
    ...base,
    from: { value: [{ name: 'NoReply', address: 'noreply@acme-cyber.in' }] },
  }, { ownEmail: 'prince@kensara.in' }), null);
});

test('NDA detection: Tier 1 e-sign completion, Tier 2 signed PDF attachment, Tier 3 guarded phrase', () => {
  // Tier 1: DocuSign completion
  const t1 = detectSignedAgreement({
    subject: 'Completed: Mutual NDA - Kensara and Acme',
    from: { value: [{ address: 'dse@docusign.net' }] },
    text: 'All parties have completed the document.',
    attachments: [],
    date: new Date('2026-11-28T09:00:00Z'),
  });
  assert.equal(t1?.tier, 'esign');
  assert.equal(t1?.agreementStatus, 'NDA');
  assert.equal(t1?.signedDate, '2026-11-28');

  // Voided e-sign must NOT match
  assert.equal(detectSignedAgreement({
    subject: 'Voided: Mutual NDA - Kensara and Acme',
    from: { value: [{ address: 'dse@docusign.net' }] },
    text: 'This envelope has been voided.',
    attachments: [],
  }), null);

  // Tier 2: Signed attachment filename
  const t2 = detectSignedAgreement({
    subject: 'Re: Next steps',
    from: { value: [{ address: 'legal@acme.in' }] },
    text: 'Please see attached.',
    attachments: [{ filename: 'Kensara_Acme_Countersigned_NDA.pdf' }],
    date: new Date('2026-11-29T09:00:00Z'),
  });
  assert.equal(t2?.tier, 'attachment');
  assert.equal(t2?.agreementStatus, 'NDA');

  // Draft attachment must NOT match
  assert.equal(detectSignedAgreement({
    subject: 'Re: NDA',
    from: { value: [{ address: 'legal@acme.in' }] },
    text: 'Please review.',
    attachments: [{ filename: 'Kensara_Acme_NDA_Draft.pdf' }],
  }), null);

  // Tier 3: Guarded phrase ignores quoted history ("please sign")
  const t3 = detectSignedAgreement({
    subject: 'Re: Partnership NDA',
    from: { value: [{ address: 'priya@acme.in' }] },
    text: 'Hi Prince,\nAttached is the signed NDA from our side.\n\nOn Nov 20 Prince wrote:\n> Please sign the attached NDA.',
    attachments: [],
    date: new Date('2026-11-30T09:00:00Z'),
  });
  assert.equal(t3?.tier, 'phrase');
  assert.equal(t3?.agreementStatus, 'NDA');

  // Request to sign must NOT match Tier 3
  assert.equal(detectSignedAgreement({
    subject: 'Partnership NDA',
    from: { value: [{ address: 'prince@kensara.in' }] },
    text: 'Attached is the NDA for your signature. Once signed, send it back.',
    attachments: [],
  }), null);
});

test('partnerIndex.add indexes newly discovered prospects immediately', () => {
  const idx = buildPartnerIndex([], 'prince@kensara.in');
  assert.equal(idx.match(['priya@acme.in']), null);
  idx.add({ id: 'PT-099', website: 'https://acme.in', email_domains: 'acme.in', email: 'priya@acme.in' });
  assert.equal(idx.match(['other@acme.in']), 'PT-099');
});

test('classifyMailDirection identifies inbound vs outbound and NDA-sent cues', () => {
  const out = classifyMailDirection({
    subject: 'NDA for review',
    text: 'Sharing the NDA for your review.',
    from: { value: [{ address: 'prince@kensara.in' }] },
  }, { ownEmail: 'prince@kensara.in' });
  assert.deepEqual(out, { direction: 'outbound', ndaSent: true });
});

test('detectEmailFollowupCue extracts explicit follow-up dates', () => {
  const partner = { id: 'PT-003', company: 'Toshi Consulting', owner: 'Prince' };
  const cue1 = detectEmailFollowupCue({
    subject: 'Re: Partnership',
    text: 'Let us circle back next week.',
    date: new Date('2026-11-30T09:00:00Z'),
  }, { partner, messageId: 'msg-1' });
  assert.equal(cue1?.due_date, '2026-12-07');
  assert.equal(cue1?.source, 'rule');
  assert.equal(cue1?.rule_key, 'email-cue:PT-003:msg-1');

  const cue2 = detectEmailFollowupCue({
    subject: 'Re: Pricing',
    text: 'Please follow up in 4 days.',
    date: new Date('2026-11-30T09:00:00Z'),
  }, { partner, messageId: 'msg-2' });
  assert.equal(cue2?.due_date, '2026-12-04');
});

test('evaluateFollowupRules creates due follow-ups, respects dismissals & manual plans, and auto-resolves fixed gaps', () => {
  const partners = [
    { id: 'PT-1', kind: 'prospect', company: 'NdaWait', prospect_stage: 'NDA sent', last_outbound_at: '2026-11-20T09:00:00Z', last_email_at: '2026-11-20T09:00:00Z', owner: 'Prince' },
    { id: 'PT-2', kind: 'prospect', company: 'QuietCo', prospect_stage: 'In discussion', last_email_at: '2026-11-10T09:00:00Z' },
    { id: 'PT-3', kind: 'prospect', company: 'ManualCo', prospect_stage: 'In discussion', last_email_at: '2026-11-10T09:00:00Z' },
    { id: 'PT-4', kind: 'prospect', company: 'DismissedCo', prospect_stage: 'In discussion', last_email_at: '2026-11-10T09:00:00Z' },
    { id: 'PT-5', kind: 'partner', company: 'ResolvedCo', agreement_status: 'NDA', last_inbound_at: '2026-11-30T09:00:00Z', last_outbound_at: '2026-11-20T09:00:00Z', last_email_at: '2026-11-30T09:00:00Z' },
    { id: 'PT-6', kind: 'prospect', company: 'PostMeetCo', prospect_stage: 'In discussion', last_email_at: '2026-11-29T09:00:00Z' },
  ];
  const meetings = [
    { id: 'PM-1', partner_id: 'PT-6', date: '2026-11-26', next_meeting_date: null, owner: 'Prince' },
  ];
  const followups = [
    { id: 'FU-1', partner_id: 'PT-3', status: 'Pending', source: 'manual', rule_key: null },
    { id: 'FU-2', partner_id: 'PT-4', status: 'Dismissed', source: 'rule', rule_key: 'quiet-prospect:PT-4' },
    { id: 'FU-3', partner_id: 'PT-5', status: 'Pending', source: 'rule', rule_key: 'nda-no-reply:PT-5' },
  ];

  const { toCreate, toResolve } = evaluateFollowupRules({ partners, meetings, actions: [], events: [], followups, now: NOW });
  assert.deepEqual(toCreate.map(x => x.rule_key).sort(), [
    'nda-no-reply:PT-1',
    'post-meeting:PM-1',
    'quiet-prospect:PT-2',
  ]);
  assert.deepEqual(toResolve.map(x => x.id), ['FU-3']);
});
