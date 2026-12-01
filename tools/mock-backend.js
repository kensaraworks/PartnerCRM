/* In-browser stand-in for Supabase, used by `npm run dev:mock` to preview the UI
   without a Supabase project. Data lives in localStorage; nothing leaves the browser. */
window.createMockBackend = function createMockBackend() {
  const KEY = 'partner-crm-mock-v5';
  const PREFIX = { partners: 'PT', meetings: 'PM', actions: 'AI', followups: 'FU', opportunities: 'OP', engagements: 'EN' };
  const LINKS = { partners: ['meetings', 'actions', 'followups', 'opportunities', 'engagements'], meetings: ['actions', 'opportunities'] };
  const fk = { partners: 'partner_id', meetings: 'meeting_id' };

  function seed() {
    const lists = [
      ['Meeting Type', ['Introduction', 'Solution Discussion', 'Review', 'Demo', 'Negotiation', 'Escalation']],
      ['Mode', ['In-person', 'Online', 'Phone']],
      ['Category', ['Document', 'Proposal', 'Pricing', 'Demo', 'Technical Info', 'Introduction', 'Follow-up']],
      ['Direction', ['We → Partner', 'Partner → Us', 'Joint']],
      ['Action Status', ['Open', 'In Progress', 'Done', 'On Hold']],
      ['Solution Area', ['Oracle EBS', 'Oracle Fusion', 'Oracle NetSuite', 'PeopleSoft', 'JD Edwards', 'SAP', 'Other ERP', 'HIMS', 'AI Automation', 'Cloud / OCI', 'Other']],
      ['Opp Stage', ['Identified', 'Exploring', 'Proposal', 'Negotiation', 'Converted', 'Dropped']],
      ['Engagement Type', ['Implementation', 'Support', 'Resale', 'Joint Bid', 'Referral', 'Staffing']],
      ['Engagement Status', ['On Track', 'At Risk', 'Delayed', 'On Hold', 'Completed']],
      ['Partnership Type', ['Technology', 'Implementation', 'Reseller', 'Referral', 'Consulting']],
      ['Agreement', ['None', 'NDA', 'MoU', 'Contract']],
      ['Prospect Stage', ['New lead', 'In discussion', 'NDA sent', 'NDA under review', 'On hold', 'Not pursuing']],
      ['Follow-up Channel', ['Email', 'Call', 'Meeting', 'WhatsApp', 'LinkedIn', 'Other']],
      ['Follow-up Status', ['Pending', 'Snoozed', 'Done', 'Dismissed']],
    ].map(([name, items], sort) => ({ name, items, sort }));
    const partners = [
      ['PT-003', 'Toshi Consulting', 'https://toshiconsulting.com'],
      ['PT-004', 'TCSA (Tranquility Cybersecurity)', 'https://tcsa.in'],
      ['PT-005', 'TNV', 'https://tnvcert.com'],
      ['PT-006', 'BSI (British Standards Institution)', 'https://www.bsigroup.com'],
      ['PT-007', 'TopCertifier', 'https://www.topcertifier.com'],
      ['PT-008', 'NicheBrains', 'https://nichebrains.ai'],
      ['PT-009', 'Automation Anywhere', 'https://www.automationanywhere.com'],
      ['PT-010', 'PECB Malaysia', 'https://pecb.com'],
      ['PT-011', 'SoftExpert', 'https://www.softexpert.com'],
      ['PT-012', 'Reset AI', 'https://reset-ai.com'],
      ['PT-013', 'CertPro', 'https://certpro.com'],
    ].map(([id, company, website]) => ({ id, kind: 'prospect', prospect_stage: 'In discussion', company, website }));
    partners.push({ id: 'PT-014', kind: 'prospect', company: 'Lumen Analytics (demo prospect)', website: 'https://lumen-analytics.example', prospect_stage: 'NDA sent', contact: 'Priya Nair', lead_source: 'Referral' });

    // Sample mail-detected events around today (demo data only)
    const at = (dayOffset, h, m) => { const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d.toISOString(); };
    const ev = (o) => ({ id: crypto.randomUUID(), status: 'confirmed', partner_locked: false, logged_meeting_id: null, ...o });
    const events = [
      ev({ source_key: 'demo1', source: 'invite', title: 'ISO 27001 joint offering – intro call', starts_at: at(0, 10, 30), ends_at: at(0, 11, 15), meeting_link: 'https://meet.google.com/abc-defg-hij', platform: 'Google Meet', organizer: 'partnerships@tcsa.in', partner_id: 'PT-004', rsvp: 'accepted' }),
      ev({ source_key: 'demo2', source: 'invite', title: 'Automation Anywhere partner enablement', starts_at: at(0, 15, 0), ends_at: at(0, 16, 0), meeting_link: 'https://teams.microsoft.com/l/meetup-join/demo', platform: 'Microsoft Teams', organizer: 'alliances@automationanywhere.com', partner_id: 'PT-009', rsvp: 'needs-action' }),
      ev({ source_key: 'demo3', source: 'email-ai', title: 'CertPro – SOC 2 referral discussion', starts_at: at(0, 17, 30), ends_at: at(0, 18, 0), meeting_link: 'https://zoom.us/j/1234567890', platform: 'Zoom', organizer: 'sales@certpro.com', partner_id: 'PT-013', status: 'tentative' }),
      ev({ source_key: 'demo4', source: 'invite', title: 'Intro: possible ISO training partnership', starts_at: at(0, 12, 0), ends_at: at(0, 12, 30), meeting_link: 'https://zoom.us/j/999', platform: 'Zoom', organizer: 'Arjun Mehta <arjun@qualitybridge-demo.in>', partner_id: null, rsvp: 'needs-action' }),
      ev({ source_key: 'demo7', source: 'email-ai', title: 'Lumen Analytics – NDA walkthrough', starts_at: at(1, 16, 0), ends_at: at(1, 16, 30), meeting_link: 'https://meet.google.com/lmn-opqr-stu', platform: 'Google Meet', organizer: 'priya@lumen-analytics.example', partner_id: 'PT-014' }),
      ev({ source_key: 'demo5', source: 'invite', title: 'BSI audit planning', starts_at: at(1, 11, 0), ends_at: at(1, 12, 0), meeting_link: 'https://teams.microsoft.com/l/meetup-join/demo2', platform: 'Microsoft Teams', organizer: 'auditor@bsigroup.com', partner_id: 'PT-006', rsvp: 'needs-action' }),
      ev({ source_key: 'demo6', source: 'email-ai', title: 'SoftExpert demo for GRC suite', starts_at: at(3, 14, 0), ends_at: at(3, 15, 0), meeting_link: 'https://meet.google.com/xyz-uvwx-rst', platform: 'Google Meet', organizer: 'india@softexpert.com', partner_id: 'PT-011' }),
    ];
    const lastRun = { id: 1, job: 'schedule', started_at: new Date(Date.now() - 9 * 60000).toISOString(), finished_at: new Date(Date.now() - 8 * 60000).toISOString(), status: 'ok', emails_scanned: 42, ai_calls: 6, events_upserted: 6 };
    const lastPartnerRun = { id: 2, job: 'partners', started_at: new Date(Date.now() - 25 * 60000).toISOString(), finished_at: new Date(Date.now() - 24 * 60000).toISOString(), status: 'ok', emails_scanned: 30, ai_calls: 0, events_upserted: 2, stats: { prospects_added: 1, partners_promoted: 0, followups_created: 1, followups_resolved: 0 } };
    const meetings = [{ id: 'PM-001', date: at(-1, 11, 0).slice(0, 10), time: '11:00 AM', partner_id: 'PT-013', meeting_type: 'Introduction', mode: 'Online', owner: 'Prince',
      our_attendees: 'Prince', partner_attendees: 'Sales team, CertPro', agenda: 'CertPro x Kensara: SOC 2 referrals', discussion: '- SOC 2 referrals for BFSI clients\n- CertPro audits, we implement',
      conclusion: 'Start a referral pilot in November.', next_steps: 'Prince sends the pricing sheet.', notes: 'Fathom summary (demo).', source: 'fathom', source_id: 'demo-1', source_url: 'https://fathom.video/share/demo' }];
    const actions = [{ id: 'AI-001', meeting_id: 'PM-001', partner_id: 'PT-013', date_raised: meetings[0].date, item: 'Send pricing sheet', owner: 'Prince', direction: 'We → Partner', status: 'Open' }];
    const followups = [
      { id: 'FU-001', partner_id: 'PT-014', title: 'Follow up on NDA with Lumen Analytics (demo prospect)', reason: 'Outbound NDA mail unanswered for 5 days', channel: 'Email', owner: 'Prince', due_date: new Date().toISOString().slice(0, 10), status: 'Pending', source: 'rule', rule_key: 'nda-no-reply:PT-014' },
      { id: 'FU-002', partner_id: 'PT-003', title: 'Share cloud case studies with Toshi Consulting', reason: 'Planned after intro discussion', channel: 'Email', owner: 'Prince', due_date: at(2, 10, 0).slice(0, 10), status: 'Pending', source: 'manual' },
    ];
    const fathom_inbox = [{ recording_id: 'demo-1', received_at: at(-1, 11, 40), status: 'logged', meeting_id: 'PM-001', error: null }];
    return { lists, partners, meetings, actions, followups, opportunities: [], engagements: [], scheduled_events: events, crawl_runs: [lastRun, lastPartnerRun], fathom_inbox, session: { user: { email: 'prince@demo.local' } } };
  }

  let db;
  try { db = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch { db = seed(); }
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* preview only */ } };
  const clone = x => JSON.parse(JSON.stringify(x));
  const delay = () => new Promise(r => setTimeout(r, 60));

  // Mirrors the database's activity trigger (supabase/migrations/20261023000000_activity_notes_reminders.sql)
  const TEAM = { prince: ['Prince', true], nitin: ['Nitin Arora', false], rudraksh: ['Rudraksh', false] };
  const actorName = () => TEAM[(db.session?.user?.email || '').split(/[@.]/)[0].toLowerCase()]?.[0] || 'Someone';
  function logActivity(action, table, rec, prev) {
    db.activity_log ||= [];
    let changes = null;
    if (action === 'updated') {
      changes = {};
      for (const k of Object.keys(rec)) {
        if (k !== 'updated_at' && k !== 'created_at' && JSON.stringify(rec[k] ?? null) !== JSON.stringify(prev[k] ?? null)) changes[k] = [prev[k] ?? null, rec[k] ?? null];
      }
      if (!Object.keys(changes).length) return;
    }
    const company = id => db.partners.find(p => p.id === id)?.company;
    db.activity_log.push({
      id: (db.activity_log[db.activity_log.length - 1]?.id || 0) + 1, at: new Date().toISOString(),
      actor_name: actorName(), action, changes,
      entity: table === 'partners' && rec.kind === 'prospect' ? 'prospects' : table,
      record_id: rec.id || rec.name,
      label: table === 'meetings' ? `${company(rec.partner_id)} · ${rec.meeting_type || 'Meeting'}` : rec.company || rec.item || rec.description || rec.project || rec.title || rec.name,
    });
  }

  function nextId(table) {
    const max = db[table].reduce((m, r) => Math.max(m, parseInt(String(r.id).split('-')[1], 10) || 0), table === 'partners' ? 14 : 0);
    return `${PREFIX[table]}-${String(max + 1).padStart(3, '0')}`;
  }

  return {
    async session() { await delay(); return db.session; },
    async signIn(email) { await delay(); db.session = { user: { email } }; persist(); },
    async signOut() { db.session = null; persist(); },
    // Demo team: prince@… can sync; nitin@… and rudraksh@… can't; other emails aren't on the team
    async me(email) {
      const m = TEAM[email.split(/[@.]/)[0].toLowerCase()];
      return m ? { full_name: m[0], can_sync: m[1] } : null;
    },
    async team() { return Object.values(TEAM).map(([full_name]) => ({ full_name })); },
    async getEvent(id) { return clone(db.scheduled_events.find(e => e.id === id) || null); },
    async loadActivity({ cursor, ascending = false, recordId, entities, actor, limit = 100 } = {}) {
      await delay();
      let rows = (db.activity_log || []).filter(a => (!recordId || a.record_id === recordId) && (!entities || entities.includes(a.entity)) && (!actor || a.actor_name === actor));
      rows = ascending ? rows.filter(a => !cursor || a.id > cursor) : rows.filter(a => !cursor || a.id < cursor).reverse();
      return clone(rows.slice(0, limit));
    },
    // Stand-in for /api/organise-notes (Gemini): a few simple rules, enough to try the flow offline
    async organiseNotes({ notes, me }) {
      await new Promise(r => setTimeout(r, 400));
      const sentences = notes.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
      const pick = re => sentences.filter(s => re.test(s));
      const conclusion = pick(/conclu|agreed|decided|decision/i).map(s => s.replace(/^(the )?conclusion( is)?:?\s*/i, '')).join(' ') || null;
      const tasks = pick(/\b(will|to send|send|share|follow up|prepare|schedule)\b/i).filter(s => !/conclu/i.test(s));
      const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
      const prospects = [...notes.matchAll(/\b(?:mentioned|introduced us to|referred us to|lead from)\s+([A-Z][\w&]*(?:\s+[A-Z][\w&]*)*)/g)].map(m => ({ company: m[1], why: m[0] }));
      return {
        meeting: {
          discussion: sentences.filter(s => !tasks.includes(s) && !/conclu|agreed|decided/i.test(s)).map(s => `- ${s}`).join('\n') || null,
          conclusion,
          details_to_share: pick(/\b(deck|pricing|proposal|document|brochure)\b/i).map(s => `- ${s}`).join('\n') || null,
          next_steps: tasks[0] || null,
          next_meeting_date: null, meeting_type: null, our_attendees: me || null, partner_attendees: null,
        },
        action_items: tasks.map(s => ({
          item: s.replace(/^(I|we|they|he|she)\s+(will|'ll)\s+/i, '').replace(/^./, c => c.toUpperCase()),
          owner: /^(I|we)\b/i.test(s) ? me : null,
          due_date: /friday|this week/i.test(s) ? day(3) : /next week/i.test(s) ? day(7) : null,
          direction: /^(I|we)\b/i.test(s) ? 'We → Partner' : /^(they|he|she)\b/i.test(s) ? 'Partner → Us' : null,
          category: /pricing/i.test(s) ? 'Pricing' : /deck|document/i.test(s) ? 'Document' : /proposal/i.test(s) ? 'Proposal' : 'Follow-up',
        })),
        new_prospects: prospects,
        provider: 'demo',
      };
    },
    async savePushSubscription(sub) { db.push_subscriptions = [...(db.push_subscriptions || []).filter(s => s.endpoint !== sub.endpoint), sub]; persist(); },
    async fathomInbox() { return clone(db.fathom_inbox || []); },
    async removePushSubscription(endpoint) { db.push_subscriptions = (db.push_subscriptions || []).filter(s => s.endpoint !== endpoint); persist(); },
    async loadAll() {
      await delay();
      return clone({ lists: db.lists, partners: db.partners, meetings: db.meetings, actions: db.actions, followups: db.followups || [], opportunities: db.opportunities, engagements: db.engagements });
    },
    async loadEvents(fromIso, toIso) {
      await delay();
      return clone(db.scheduled_events.filter(e => e.starts_at >= fromIso && e.starts_at < toIso).sort((a, b) => a.starts_at.localeCompare(b.starts_at)));
    },
    async lastRun(job = 'schedule') {
      const list = db.crawl_runs.filter(r => (r.job || 'schedule') === job);
      return clone(list[list.length - 1] || null);
    },
    async insert(table, row) {
      await delay();
      const now = new Date().toISOString();
      const rec = { ...(table === 'partners' ? { kind: 'prospect' } : {}), ...row, id: PREFIX[table] ? nextId(table) : crypto.randomUUID(), created_at: now, updated_at: now };
      db[table].push(rec);
      logActivity('created', table, rec);
      persist();
      return clone(rec);
    },
    async update(table, id, patch) {
      await delay();
      const i = db[table].findIndex(r => r.id === id);
      if (i < 0) throw new Error(`${id} not found`);
      const prev = db[table][i];
      db[table][i] = { ...prev, ...patch, id, updated_at: new Date().toISOString() };
      logActivity('updated', table, db[table][i], prev);
      persist();
      return clone(db[table][i]);
    },
    async remove(table, id) {
      await delay();
      for (const t of LINKS[table] || []) {
        if (db[t].some(r => r[fk[table]] === id)) throw new Error('This record is linked to other records (meetings, action items, …). Delete or re-link those first.');
      }
      const gone = db[table].find(r => r.id === id);
      db[table] = db[table].filter(r => r.id !== id);
      if (gone) logActivity('deleted', table, gone);
      persist();
    },
    async saveLists(rows) { await delay(); db.lists = clone(rows); persist(); },
    // Simulates a GitHub Actions run: "running" for a few seconds, then updates schedule or partners/prospects
    async triggerSync(job = 'schedule') {
      await delay();
      const run = { id: db.crawl_runs.length + 1, job, started_at: new Date().toISOString(), status: 'running', emails_scanned: 0, ai_calls: 0, events_upserted: 0 };
      db.crawl_runs.push(run); persist();
      setTimeout(() => {
        db.activity_log ||= [];
        if (job === 'partners') {
          let added = 0, promoted = 0, planned = 0;
          if (!db.partners.some(p => /qualitybridge/i.test(p.website || ''))) {
            const p = { id: nextId('partners'), kind: 'prospect', company: 'QualityBridge', website: 'https://qualitybridge-demo.in', email_domains: 'qualitybridge-demo.in', contact: 'Arjun Mehta', email: 'arjun@qualitybridge-demo.in', prospect_stage: 'New lead', lead_source: 'Mail sync', source: 'mail-sync' };
            db.partners.push(p);
            added++;
            db.followups ||= [];
            db.followups.push({ id: nextId('followups'), partner_id: p.id, title: 'Follow up with QualityBridge', reason: 'New prospect discovered from mailbox', channel: 'Email', owner: 'Prince', due_date: new Date().toISOString().slice(0, 10), status: 'Pending', source: 'rule', rule_key: `new-prospect:${p.id}` });
            planned++;
          }
          const lumen = db.partners.find(p => p.id === 'PT-014' && p.kind === 'prospect' && !p.partner_locked);
          if (lumen) {
            lumen.kind = 'partner';
            lumen.agreement_status = 'NDA';
            lumen.nda_signed_on = new Date().toISOString().slice(0, 10);
            lumen.partner_since = new Date().toISOString().slice(0, 10);
            promoted++;
          }
          const stats = { prospects_added: added, partners_promoted: promoted, followups_created: planned, followups_resolved: 0 };
          Object.assign(run, { status: 'ok', finished_at: new Date().toISOString(), emails_scanned: 14, ai_calls: 0, events_upserted: added + promoted + planned, stats });
          db.activity_log.push({ id: (db.activity_log[db.activity_log.length - 1]?.id || 0) + 1, at: new Date().toISOString(), actor_name: 'Partner & prospect sync', action: 'synced', entity: 'crawl_runs', record_id: String(run.id), label: 'Partner & prospect sync finished', changes: { job: 'partners', emails_scanned: 14, ...stats } });
        } else {
          const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0);
          db.scheduled_events.push({ id: crypto.randomUUID(), source_key: `demo-sync-${run.id}`, source: 'email-ai', status: 'confirmed', partner_locked: false,
            logged_meeting_id: null, title: 'Toshi Consulting – cloud partnership call', starts_at: d.toISOString(), ends_at: new Date(d.getTime() + 30 * 60000).toISOString(),
            meeting_link: 'https://meet.google.com/tsh-cloud-abc', platform: 'Google Meet', organizer: 'team@toshiconsulting.com', partner_id: 'PT-003' });
          Object.assign(run, { status: 'ok', finished_at: new Date().toISOString(), emails_scanned: 7, ai_calls: 2, events_upserted: 1 });
          db.activity_log.push({ id: (db.activity_log[db.activity_log.length - 1]?.id || 0) + 1, at: new Date().toISOString(), actor_name: 'Mail sync', action: 'synced', entity: 'crawl_runs', record_id: String(run.id), label: 'Mail sync finished', changes: { job: 'schedule', emails_scanned: 7, events_upserted: 1 } });
        }
        persist();
      }, 2500);
      return { ok: true, job };
    },
  };
};
