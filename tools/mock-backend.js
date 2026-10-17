/* In-browser stand-in for Supabase, used by `npm run dev:mock` to preview the UI
   without a Supabase project. Data lives in localStorage; nothing leaves the browser. */
window.createMockBackend = function createMockBackend() {
  const KEY = 'partner-crm-mock-v3';
  const PREFIX = { partners: 'PT', meetings: 'PM', actions: 'AI', opportunities: 'OP', engagements: 'EN' };
  const LINKS = { partners: ['meetings', 'actions', 'opportunities', 'engagements'], meetings: ['actions', 'opportunities'] };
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
    const lastRun = { id: 1, started_at: new Date(Date.now() - 9 * 60000).toISOString(), finished_at: new Date(Date.now() - 8 * 60000).toISOString(), status: 'ok', emails_scanned: 42, ai_calls: 6, events_upserted: 6 };
    return { lists, partners, meetings: [], actions: [], opportunities: [], engagements: [], scheduled_events: events, crawl_runs: [lastRun], session: { user: { email: 'prince@demo.local' } } };
  }

  let db;
  try { db = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch { db = seed(); }
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* preview only */ } };
  const clone = x => JSON.parse(JSON.stringify(x));
  const delay = () => new Promise(r => setTimeout(r, 60));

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
      const team = { prince: ['Prince', true], nitin: ['Nitin Arora', false], rudraksh: ['Rudraksh', false] };
      const m = team[email.split(/[@.]/)[0].toLowerCase()];
      return m ? { full_name: m[0], can_sync: m[1] } : null;
    },
    async loadAll() {
      await delay();
      return clone({ lists: db.lists, partners: db.partners, meetings: db.meetings, actions: db.actions, opportunities: db.opportunities, engagements: db.engagements });
    },
    async loadEvents(fromIso, toIso) {
      await delay();
      return clone(db.scheduled_events.filter(e => e.starts_at >= fromIso && e.starts_at < toIso).sort((a, b) => a.starts_at.localeCompare(b.starts_at)));
    },
    async lastRun() { return clone(db.crawl_runs[db.crawl_runs.length - 1] || null); },
    async insert(table, row) {
      await delay();
      const now = new Date().toISOString();
      const rec = { ...(table === 'partners' ? { kind: 'prospect' } : {}), ...row, id: PREFIX[table] ? nextId(table) : crypto.randomUUID(), created_at: now, updated_at: now };
      db[table].push(rec); persist();
      return clone(rec);
    },
    async update(table, id, patch) {
      await delay();
      const i = db[table].findIndex(r => r.id === id);
      if (i < 0) throw new Error(`${id} not found`);
      db[table][i] = { ...db[table][i], ...patch, id, updated_at: new Date().toISOString() };
      persist();
      return clone(db[table][i]);
    },
    async remove(table, id) {
      await delay();
      for (const t of LINKS[table] || []) {
        if (db[t].some(r => r[fk[table]] === id)) throw new Error('This record is linked to other records (meetings, action items, …). Delete or re-link those first.');
      }
      db[table] = db[table].filter(r => r.id !== id);
      persist();
    },
    async saveLists(rows) { await delay(); db.lists = clone(rows); persist(); },
    // Simulates a GitHub Actions run: "running" for a few seconds, then finds one new meeting
    async triggerSync() {
      await delay();
      const run = { id: db.crawl_runs.length + 1, started_at: new Date().toISOString(), status: 'running', emails_scanned: 0, ai_calls: 0, events_upserted: 0 };
      db.crawl_runs.push(run); persist();
      setTimeout(() => {
        const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0);
        db.scheduled_events.push({ id: crypto.randomUUID(), source_key: `demo-sync-${run.id}`, source: 'email-ai', status: 'confirmed', partner_locked: false,
          logged_meeting_id: null, title: 'Toshi Consulting – cloud partnership call', starts_at: d.toISOString(), ends_at: new Date(d.getTime() + 30 * 60000).toISOString(),
          meeting_link: 'https://meet.google.com/tsh-cloud-abc', platform: 'Google Meet', organizer: 'team@toshiconsulting.com', partner_id: 'PT-003' });
        Object.assign(run, { status: 'ok', finished_at: new Date().toISOString(), emails_scanned: 7, ai_calls: 2, events_upserted: 1 });
        persist();
      }, 4000);
      return { ok: true };
    },
  };
};
