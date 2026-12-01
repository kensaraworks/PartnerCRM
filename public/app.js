'use strict';
/* Partner CRM — single-page front end on Supabase (no framework, no build step). */

// ---------- helpers ----------
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');

const localDateStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function todayStr(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return localDateStr(d);
}
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return localDateStr(new Date(y, m - 1, d + n));
}
function parseLocalDate(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
}
function fmtDate(s) {
  const d = s && parseLocalDate(s);
  return d ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : (s || '');
}
const fmtLongDate = s => parseLocalDate(s).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtTime = d => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
function fmtAgo(iso) {
  const min = Math.round((Date.now() - new Date(iso)) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}
const webUrl = v => (/^https?:\/\//i.test(v) ? v : `https://${v}`);
const INR = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const isNum = v => v !== '' && v != null && !isNaN(v);
const fmtMoney = n => (isNum(n) ? INR.format(n) : '');
function fmtCompact(n) {
  n = +n || 0;
  const trim = x => x.toFixed(2).replace(/\.?0+$/, '');
  if (Math.abs(n) >= 1e7) return `₹${trim(n / 1e7)} Cr`;
  if (Math.abs(n) >= 1e5) return `₹${trim(n / 1e5)} L`;
  return INR.format(n);
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast'), isError ? 6000 : 2500);
}

// ---------- backend (Supabase) ----------
const CFG = window.CRM_CONFIG || {};
const TABLES = ['partners', 'meetings', 'actions', 'followups', 'opportunities', 'engagements'];

function friendlyError(error) {
  if (error.code === '23503') return new Error('This record is linked to other records (meetings, action items, …). Delete or re-link those first.');
  if (error.code === '42501' || /JWT|permission/i.test(error.message)) return new Error('Not allowed. Your session may have expired; sign in again.');
  return new Error(error.message || String(error));
}

function createSupabaseBackend({ supabaseUrl, supabaseAnonKey }) {
  const sb = window.supabase.createClient(supabaseUrl, supabaseAnonKey);
  const must = ({ data, error }) => { if (error) throw friendlyError(error); return data; };
  // Calls one of the site's /api functions as the signed-in user
  async function postApi(path, payload) {
    const token = (await sb.auth.getSession()).data.session?.access_token;
    const res = await fetch(path, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const body = await res.json().catch(() => ({}));
    if (res.status === 404) throw new Error('This works on the deployed site (Vercel), not the local preview.');
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
    return body;
  }
  return {
    async session() { return (await sb.auth.getSession()).data.session; },
    async signIn(email, password) { must(await sb.auth.signInWithPassword({ email, password })); },
    async signOut() { await sb.auth.signOut(); },
    async me(email) {
      return must(await sb.from('team_members').select('full_name, can_sync').eq('email', email.toLowerCase()).maybeSingle());
    },
    async loadAll() {
      const [lists, ...rows] = await Promise.all([
        sb.from('lists').select('*').order('sort'),
        ...TABLES.map(t => sb.from(t).select('*').order('id')),
      ].map(p => p.then(must)));
      return { lists, ...Object.fromEntries(TABLES.map((t, i) => [t, rows[i]])) };
    },
    async loadEvents(fromIso, toIso) {
      return must(await sb.from('scheduled_events').select('*').gte('starts_at', fromIso).lt('starts_at', toIso).order('starts_at'));
    },
    async lastRun(job = 'schedule') {
      const res = await sb.from('crawl_runs').select('*').eq('job', job).order('started_at', { ascending: false }).limit(1);
      if (!res.error) return res.data?.[0] || null;
      if (job === 'schedule') return must(await sb.from('crawl_runs').select('*').order('started_at', { ascending: false }).limit(1))[0] || null;
      return null;
    },
    async insert(table, row) { return must(await sb.from(table).insert(row).select().single()); },
    async update(table, id, patch) { return must(await sb.from(table).update(patch).eq('id', id).select().single()); },
    async remove(table, id) { must(await sb.from(table).delete().eq('id', id)); },
    async saveLists(rows) { must(await sb.from('lists').upsert(rows)); },
    async team() { return must(await sb.from('team_members').select('full_name, email').order('full_name')); },
    async getEvent(id) { return must(await sb.from('scheduled_events').select('*').eq('id', id).maybeSingle()); },
    /** Activity trail, newest first (or oldest first); `cursor` is the last id already shown. */
    async loadActivity({ cursor, ascending = false, recordId, entities, actor, limit = 100 } = {}) {
      let q = sb.from('activity_log').select('*').order('id', { ascending }).limit(limit);
      if (cursor) q = ascending ? q.gt('id', cursor) : q.lt('id', cursor);
      if (recordId) q = q.eq('record_id', recordId);
      if (entities) q = q.in('entity', entities);
      if (actor) q = q.eq('actor_name', actor);
      return must(await q);
    },
    async organiseNotes(payload) { return postApi('/api/organise-notes', payload); },
    async savePushSubscription(sub) {
      const email = (await sb.auth.getSession()).data.session?.user?.email?.toLowerCase();
      must(await sb.from('push_subscriptions').upsert({
        endpoint: sub.endpoint, email, p256dh: sub.keys.p256dh, auth: sub.keys.auth,
        user_agent: navigator.userAgent.slice(0, 200), last_seen: new Date().toISOString(),
      }));
    },
    async removePushSubscription(endpoint) { must(await sb.from('push_subscriptions').delete().eq('endpoint', endpoint)); },
    async fathomInbox() { return must(await sb.from('fathom_inbox').select('recording_id, received_at, status, meeting_id, error').order('received_at', { ascending: false }).limit(8)); },
    async triggerSync(job = 'schedule') {
      const token = (await sb.auth.getSession()).data.session?.access_token;
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ job }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 404) throw new Error('Sync now runs on the deployed site (Vercel function /api/sync).');
      if (!res.ok) throw new Error(body.error || `Sync failed (${res.status})`);
      return body;
    },
  };
}

const backend = CFG.mock ? window.createMockBackend() : (CFG.supabaseUrl && CFG.supabaseAnonKey ? createSupabaseBackend(CFG) : null);

// ---------- state ----------
let DB = { lists: {}, partners: [], meetings: [], actions: [], followups: [], opportunities: [], engagements: [], events: [], lastRun: null, lastPartnerRun: null };
let eventsRange = { from: null, to: null };

const partnerName = id => DB.partners.find(p => p.id === id)?.company || id || '';
// Partners and prospects live in the same table, told apart by `kind`
const isProspect = p => p?.kind === 'prospect';
const orgSection = id => (isProspect(DB.partners.find(p => p.id === id)) ? 'prospects' : 'partners');
const orgHref = id => `#/${orgSection(id)}/${encodeURIComponent(id)}`;
const prospectTag = id => (orgSection(id) === 'prospects' ? ' <span class="badge purple">Prospect</span>' : '');
const tableOf = ent => SCHEMA[ent].table || ent;
function rowsOf(ent) {
  if (ent === 'partners') return DB.partners.filter(p => !isProspect(p));
  if (ent === 'prospects') return DB.partners.filter(isProspect);
  return DB[ent];
}
const byId = (ent, id) => rowsOf(ent).find(r => r.id === id);
const hasAgreement = v => !!v && v !== 'None';
const isOverdue = a => a.status !== 'Done' && a.due_date && a.due_date < todayStr();
const isOpenAction = a => a.status === 'Open' || a.status === 'In Progress';
const isOpenFollowup = f => f.status === 'Pending' || f.status === 'Snoozed';
const isOverdueFollowup = f => isOpenFollowup(f) && f.due_date && f.due_date < todayStr();
const isDueFollowup = f => isOpenFollowup(f) && f.due_date && f.due_date <= todayStr();
const isActiveOpp = o => o.stage !== 'Converted' && o.stage !== 'Dropped';
const isActiveEng = e => e.status !== 'Completed';
const evDate = ev => localDateStr(new Date(ev.starts_at));
const isOrgEvent = ev => ev.partner_id && ev.status !== 'dismissed';
const todaysOrgEvents = () => DB.events.filter(ev => isOrgEvent(ev) && ev.status !== 'cancelled' && evDate(ev) === todayStr());

const TONES = {
  Open: 'blue', 'In Progress': 'amber', Done: 'green', 'On Hold': 'gray',
  Pending: 'blue', Snoozed: 'amber', Dismissed: 'gray', Auto: 'purple', Manual: 'gray',
  Identified: 'gray', Exploring: 'blue', Proposal: 'purple', Negotiation: 'amber', Converted: 'green', Dropped: 'gray',
  'On Track': 'green', 'At Risk': 'red', Delayed: 'amber', Completed: 'blue',
  None: 'gray', NDA: 'blue', MoU: 'purple', Contract: 'green', OVERDUE: 'red', Fathom: 'purple',
};
const badge = (v, tone) => (v ? `<span class="badge ${tone || TONES[v] || ''}">${esc(v)}</span>` : '');

// ---------- schema (mirrors the Excel sheets) ----------
const ID_FIELD = { k: 'id', l: 'ID' };
const SOURCE_FIELD = { k: '_source', l: 'Source', t: 'computed', get: r => (r.source === 'fathom' ? 'Fathom' : '') };
const OVERDUE_FIELD = { k: '_overdue', l: 'Overdue', t: 'computed', get: r => (isOverdue(r) ? 'OVERDUE' : '') };
const FOLLOWUP_SOURCE_FIELD = { k: '_followup_source', l: 'Planned by', t: 'computed', get: r => (r.source === 'rule' ? 'Auto' : 'Manual') };
const FOLLOWUP_OVERDUE_FIELD = { k: '_fu_overdue', l: 'Overdue', t: 'computed', get: r => (isOverdueFollowup(r) ? 'OVERDUE' : '') };
const FOLLOWUP_ACTIONS_FIELD = { k: '_fu_actions', l: 'Quick actions', t: 'html', get: r => (isOpenFollowup(r)
  ? `<span class="fu-row-actions">
      <button type="button" class="btn small" data-fu-done="${esc(r.id)}">Done</button>
      <button type="button" class="btn small" data-fu-snooze="${esc(r.id)}" data-days="3">+3d</button>
      <button type="button" class="btn small" data-fu-dismiss="${esc(r.id)}">Dismiss</button>
    </span>` : '') };

const SCHEMA = {
  partners: {
    label: 'Partners', singular: 'Partner',
    fixed: { kind: 'partner' },
    validate: d => (hasAgreement(d.agreement_status) ? null
      : 'A partner needs an agreed NDA, MoU or contract. Keep the company under Prospects until it is signed.'),
    title: r => r.company || r.id,
    fields: [
      { k: 'company', l: 'Company', req: true },
      { k: 'website', l: 'Website', t: 'url' },
      { k: 'contact', l: 'Contact Person' },
      { k: 'designation', l: 'Designation' },
      { k: 'phone', l: 'Phone', t: 'tel' },
      { k: 'email', l: 'Email', t: 'email' },
      { k: 'city', l: 'City' },
      { k: 'partnership_type', l: 'Partnership Type', t: 'select', list: 'Partnership Type' },
      { k: 'focus_areas', l: 'Focus Areas' },
      { k: 'agreement_status', l: 'Agreement Status', t: 'select', list: 'Agreement', req: true },
      { k: 'nda_signed_on', l: 'NDA Signed On', t: 'date' },
      { k: 'partner_since', l: 'Partner Since', t: 'date' },
      { k: 'owner', l: 'Relationship Owner' },
      { k: 'email_domains', l: 'Other email domains', placeholder: 'e.g. bsigroup.co.in, bsi-training.com', hint: 'Used by the mail crawler to recognise this company. The website domain is used automatically.' },
    ],
    columns: ['id', 'company', 'website', 'focus_areas', 'contact', 'partnership_type', 'agreement_status', 'owner'],
    defaults: () => ({ agreement_status: 'NDA' }),
    sort: { k: 'company', dir: 1 },
    quick: [
      { l: 'All', fn: () => true },
      { l: 'NDA', fn: r => r.agreement_status === 'NDA' },
      { l: 'MoU / Contract', fn: r => r.agreement_status === 'MoU' || r.agreement_status === 'Contract' },
      { l: 'Agreement not recorded', fn: r => !hasAgreement(r.agreement_status) },
    ],
  },
  prospects: {
    label: 'Prospects', singular: 'Prospect', table: 'partners',
    fixed: { kind: 'prospect' },
    title: r => r.company || r.id,
    fields: [
      { k: 'company', l: 'Company', req: true },
      { k: 'website', l: 'Website', t: 'url' },
      { k: 'prospect_stage', l: 'Stage', t: 'select', list: 'Prospect Stage' },
      { k: 'contact', l: 'Contact Person' },
      { k: 'designation', l: 'Designation' },
      { k: 'phone', l: 'Phone', t: 'tel' },
      { k: 'email', l: 'Email', t: 'email' },
      { k: 'city', l: 'City' },
      { k: 'partnership_type', l: 'Intended Partnership', t: 'select', list: 'Partnership Type' },
      { k: 'focus_areas', l: 'Focus Areas' },
      { k: 'agreement_status', l: 'Agreement Status', t: 'select', list: 'Agreement' },
      { k: 'lead_source', l: 'How We Met', placeholder: 'e.g. referral, event, inbound email' },
      { k: 'owner', l: 'Owner' },
      { k: 'email_domains', l: 'Other email domains', placeholder: 'e.g. newco.in', hint: 'Used by the mail crawler to recognise this company. The website domain is used automatically.' },
    ],
    columns: ['id', 'company', 'website', 'prospect_stage', 'contact', 'focus_areas', 'owner'],
    defaults: () => ({ prospect_stage: 'New lead' }),
    sort: { k: 'company', dir: 1 },
    quick: [
      { l: 'Active', fn: r => r.prospect_stage !== 'Not pursuing' },
      { l: 'NDA in progress', fn: r => /^NDA/.test(r.prospect_stage || '') },
      { l: 'Mail synced', fn: r => r.lead_source === 'Mail sync' },
      { l: 'Not pursuing', fn: r => r.prospect_stage === 'Not pursuing' },
      { l: 'All', fn: () => true },
    ],
  },
  followups: {
    label: 'Follow-ups', singular: 'Follow-up',
    title: r => r.title || r.id,
    fields: [
      { k: 'title', l: 'Follow-up', req: true, placeholder: 'e.g. Follow up on signed NDA' },
      { k: 'partner_id', l: 'Partner / Prospect', t: 'partner', req: true },
      { k: 'meeting_id', l: 'Meeting', t: 'meeting' },
      { k: 'channel', l: 'Channel', t: 'select', list: 'Follow-up Channel' },
      { k: 'owner', l: 'Owner' },
      { k: 'due_date', l: 'Due Date', t: 'date' },
      { k: 'status', l: 'Status', t: 'select', list: 'Follow-up Status', req: true },
      { k: 'reason', l: 'Notes / Rule Reason', t: 'textarea' },
      { k: 'completed_on', l: 'Completed On', t: 'date' },
    ],
    columns: ['id', 'title', 'partner_id', 'channel', 'owner', 'due_date', 'status', '_followup_source', '_fu_overdue', '_fu_actions'],
    defaults: () => ({ status: 'Pending', channel: 'Email', due_date: todayStr(3), source: 'manual' }),
    sort: { k: 'due_date', dir: 1 },
    rowClass: r => (isOverdueFollowup(r) ? 'overdue' : ''),
    quick: [
      { l: 'Open / Due', fn: isOpenFollowup },
      { l: 'Overdue', fn: isOverdueFollowup },
      { l: 'Due this week', fn: r => isOpenFollowup(r) && r.due_date && r.due_date <= todayStr(7) },
      { l: 'Auto-planned', fn: r => r.source === 'rule' },
      { l: 'Manual', fn: r => r.source !== 'rule' },
      { l: 'Done / Dismissed', fn: r => r.status === 'Done' || r.status === 'Dismissed' },
      { l: 'All', fn: () => true },
    ],
  },
  meetings: {
    label: 'Meetings', singular: 'Meeting',
    title: r => `${partnerName(r.partner_id)} · ${r.meeting_type || 'Meeting'}`,
    fields: [
      { k: 'date', l: 'Date', t: 'date', req: true },
      { k: 'time', l: 'Time', placeholder: 'e.g. 11:00 AM' },
      { k: 'partner_id', l: 'Partner / Prospect', t: 'partner', req: true },
      { k: 'meeting_type', l: 'Meeting Type', t: 'select', list: 'Meeting Type' },
      { k: 'mode', l: 'Mode', t: 'select', list: 'Mode' },
      { k: 'owner', l: 'Meeting Owner' },
      { k: 'our_attendees', l: 'Our Attendees' },
      { k: 'partner_attendees', l: 'Partner Attendees' },
      { k: 'notes', l: 'Quick notes', t: 'notes' },
      { k: 'agenda', l: 'Agenda', t: 'textarea' },
      { k: 'discussion', l: 'Key Discussion Points', t: 'textarea' },
      { k: 'conclusion', l: 'Conclusion / Decisions', t: 'textarea' },
      { k: 'details_to_share', l: 'Details to Share (Summary)', t: 'textarea' },
      { k: 'next_steps', l: 'Next Steps', t: 'textarea' },
      { k: 'next_meeting_date', l: 'Next Meeting Date', t: 'date' },
      { k: 'source_url', l: 'Recording', t: 'url', placeholder: 'Link to the Fathom recording, if any' },
    ],
    columns: ['id', 'date', 'partner_id', 'meeting_type', 'agenda', 'next_meeting_date', 'owner', '_source'],
    defaults: () => ({ date: todayStr() }),
    sort: { k: 'date', dir: -1 },
    quick: [
      { l: 'All', fn: () => true },
      { l: 'Follow-up scheduled', fn: r => r.next_meeting_date && r.next_meeting_date >= todayStr() },
      { l: 'This month', fn: r => (r.date || '').slice(0, 7) === todayStr().slice(0, 7) },
      { l: 'Auto-logged by Fathom', fn: r => r.source === 'fathom' },
    ],
  },
  actions: {
    label: 'Action Items', singular: 'Action Item',
    title: r => r.item || r.id,
    fields: [
      { k: 'item', l: 'Item / Detail to Share', t: 'textarea', req: true },
      { k: 'partner_id', l: 'Partner / Prospect', t: 'partner', req: true },
      { k: 'meeting_id', l: 'Meeting', t: 'meeting' },
      { k: 'category', l: 'Category', t: 'select', list: 'Category' },
      { k: 'direction', l: 'Direction', t: 'select', list: 'Direction' },
      { k: 'owner', l: 'Owner' },
      { k: 'date_raised', l: 'Date Raised', t: 'date' },
      { k: 'due_date', l: 'Due Date', t: 'date' },
      { k: 'status', l: 'Status', t: 'select', list: 'Action Status' },
      { k: 'completed_on', l: 'Completed On', t: 'date' },
    ],
    columns: ['id', 'item', 'partner_id', 'direction', 'owner', 'due_date', 'status', '_overdue'],
    defaults: () => ({ date_raised: todayStr(), status: 'Open' }),
    sort: { k: 'due_date', dir: 1 },
    rowClass: r => (isOverdue(r) ? 'overdue' : ''),
    quick: [
      { l: 'Open / In progress', fn: isOpenAction },
      { l: 'Overdue', fn: isOverdue },
      { l: 'Due this week', fn: r => r.status !== 'Done' && r.due_date && r.due_date >= todayStr() && r.due_date <= todayStr(7) },
      { l: 'Done', fn: r => r.status === 'Done' },
      { l: 'All', fn: () => true },
    ],
  },
  opportunities: {
    label: 'Opportunities', singular: 'Opportunity',
    title: r => r.description || r.id,
    fields: [
      { k: 'description', l: 'Opportunity Description', t: 'textarea', req: true },
      { k: 'partner_id', l: 'Partner / Prospect', t: 'partner', req: true },
      { k: 'meeting_id', l: 'Meeting', t: 'meeting' },
      { k: 'solution_area', l: 'Solution Area', t: 'select', list: 'Solution Area' },
      { k: 'target_client', l: 'Target Client / Sector' },
      { k: 'value', l: 'Est. Value (₹)', t: 'money' },
      { k: 'stage', l: 'Stage', t: 'select', list: 'Opp Stage' },
      { k: 'our_role', l: 'Our Role' },
      { k: 'partner_role', l: 'Partner Role' },
      { k: 'owner', l: 'Owner' },
      { k: 'target_date', l: 'Target Date', t: 'date' },
      { k: 'last_updated', l: 'Last Updated', t: 'date', readonly: true },
      { k: 'remarks', l: 'Remarks', t: 'textarea' },
    ],
    columns: ['id', 'description', 'partner_id', 'solution_area', 'value', 'stage', 'target_date', 'owner'],
    defaults: () => ({ stage: 'Identified' }),
    sort: { k: 'target_date', dir: 1 },
    quick: [
      { l: 'Active', fn: isActiveOpp },
      { l: 'Converted', fn: r => r.stage === 'Converted' },
      { l: 'Dropped', fn: r => r.stage === 'Dropped' },
      { l: 'All', fn: () => true },
    ],
    totals: 'value',
  },
  engagements: {
    label: 'Engagements', singular: 'Engagement',
    title: r => r.project || r.client || r.id,
    fields: [
      { k: 'project', l: 'Project / Solution', req: true },
      { k: 'client', l: 'Client', req: true },
      { k: 'partner_id', l: 'Partner / Prospect', t: 'partner', req: true },
      { k: 'engagement_type', l: 'Engagement Type', t: 'select', list: 'Engagement Type' },
      { k: 'start_date', l: 'Start Date', t: 'date' },
      { k: 'end_date', l: 'End Date', t: 'date' },
      { k: 'contract_value', l: 'Contract Value (₹)', t: 'money' },
      { k: 'our_share', l: 'Our Share (%)', t: 'number', suffix: '%' },
      { k: 'partner_contact', l: 'Partner Contact' },
      { k: 'our_lead', l: 'Our Lead' },
      { k: 'status', l: 'Status', t: 'select', list: 'Engagement Status' },
      { k: 'last_review', l: 'Last Review', t: 'date' },
      { k: 'next_step', l: 'Next Step', t: 'textarea' },
    ],
    columns: ['id', 'project', 'client', 'partner_id', 'engagement_type', 'contract_value', 'our_share', 'status', 'end_date'],
    defaults: () => ({ status: 'On Track' }),
    sort: { k: 'end_date', dir: 1 },
    quick: [
      { l: 'Active', fn: isActiveEng },
      { l: 'At risk / Delayed', fn: r => r.status === 'At Risk' || r.status === 'Delayed' },
      { l: 'Completed', fn: r => r.status === 'Completed' },
      { l: 'All', fn: () => true },
    ],
    totals: 'contract_value',
  },
};

function fieldDef(ent, k) {
  if (k === 'id') return ID_FIELD;
  if (k === '_overdue') return OVERDUE_FIELD;
  if (k === '_source') return SOURCE_FIELD;
  if (k === '_followup_source') return FOLLOWUP_SOURCE_FIELD;
  if (k === '_fu_overdue') return FOLLOWUP_OVERDUE_FIELD;
  if (k === '_fu_actions') return FOLLOWUP_ACTIONS_FIELD;
  return SCHEMA[ent].fields.find(f => f.k === k);
}
const rawValue = (f, r) => (f.t === 'computed' || f.t === 'html' ? f.get(r) : r[f.k]);

function sortValue(f, r) {
  const v = rawValue(f, r);
  if (f.t === 'partner') return partnerName(v).toLowerCase();
  if (f.t === 'money' || f.t === 'number') return isNum(v) ? +v : -Infinity;
  return String(v ?? '').toLowerCase();
}

function displayText(f, r) {
  const v = rawValue(f, r);
  switch (f.t) {
    case 'partner': return partnerName(v);
    case 'date': return fmtDate(v);
    case 'money': return fmtMoney(v);
    case 'number': return isNum(v) ? `${v}${f.suffix || ''}` : '';
    default: return v ?? '';
  }
}

function cellHtml(f, r) {
  const v = rawValue(f, r);
  switch (f.t) {
    case 'partner': return v ? `<a href="${orgHref(v)}">${esc(partnerName(v))}</a>${prospectTag(v)}` : '';
    case 'meeting': return v ? `<a href="#/meetings/${esc(v)}">${esc(v)}</a>` : '';
    case 'url': return v ? `<a href="${esc(webUrl(v))}" target="_blank" rel="noopener">${esc(String(v).replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''))}</a>` : '';
    case 'email': return v ? `<a href="mailto:${esc(v)}">${esc(v)}</a>` : '';
    case 'tel': return v ? `<a href="tel:${esc(v)}">${esc(v)}</a>` : '';
    case 'select': case 'computed': return badge(v);
    case 'html': return v || '';
    default: return esc(displayText(f, r));
  }
}

function cellClass(f) {
  if (f.k === 'id') return 'id';
  if (f.t === 'money' || f.t === 'number') return 'num';
  if (f.t === 'html') return 'nowrap';
  if (f.t === 'textarea' || f.t === undefined || f.t === 'url') return 'wrap';
  return 'nowrap';
}

function orgOptions(selected) {
  const group = (label, list) => (!list.length ? '' : `<optgroup label="${label}">${[...list].sort((a, b) => a.company.localeCompare(b.company))
    .map(p => `<option value="${esc(p.id)}" ${p.id === selected ? 'selected' : ''}>${esc(p.company)}</option>`).join('')}</optgroup>`);
  return group('Partners', rowsOf('partners')) + group('Prospects', rowsOf('prospects'));
}

// ---------- table ----------
const VIEW = {}; // per-entity list state: search, quick filter, partner filter, sort

function tableHtml(ent, rows, { columns, sort, sortable = false, empty } = {}) {
  const cfg = SCHEMA[ent];
  const cols = (columns || cfg.columns).map(k => fieldDef(ent, k));
  if (!rows.length) return `<div class="empty">${esc(empty || `No ${cfg.label.toLowerCase()} yet.`)}</div>`;
  const head = cols.map(f => {
    const arrow = sort && sort.k === f.k ? (sort.dir > 0 ? ' ↑' : ' ↓') : '';
    return `<th class="${sortable ? 'sortable ' : ''}${cellClass(f) === 'num' ? 'num' : ''}" data-sort="${f.k}">${esc(f.l)}${arrow}</th>`;
  }).join('');
  const body = rows.map(r => `<tr data-href="#/${ent}/${esc(r.id)}" class="${cfg.rowClass ? cfg.rowClass(r) : ''}">${
    cols.map(f => `<td class="${cellClass(f)}" data-label="${esc(f.l)}">${cellHtml(f, r)}</td>`).join('')
  }</tr>`).join('');
  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function sortRows(ent, rows, sort) {
  const f = fieldDef(ent, sort.k);
  return [...rows].sort((a, b) => {
    const x = sortValue(f, a), y = sortValue(f, b);
    if (x === '' && y !== '') return 1; // empty values last
    if (y === '' && x !== '') return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || a.id.localeCompare(b.id);
  });
}

// ---------- views ----------
const view = () => $('#view');
function setTitle(t) { $('#page-title').textContent = t; document.title = `${t} · Partner CRM`; }

function eventTimeLabel(ev) {
  if (ev.all_day) return { main: 'All day', sub: '' };
  const s = new Date(ev.starts_at), e = ev.ends_at ? new Date(ev.ends_at) : null;
  const mins = e ? Math.round((e - s) / 60000) : null;
  const dur = mins ? (mins >= 60 ? `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}` : `${mins} min`) : '';
  return { main: fmtTime(s), sub: e ? `to ${fmtTime(e)} · ${dur}` : '' };
}

function eventState(ev) {
  const now = Date.now(), s = new Date(ev.starts_at).getTime();
  const e = ev.ends_at ? new Date(ev.ends_at).getTime() : s + 30 * 60000;
  if (ev.all_day) return evDate(ev) < todayStr() ? 'past' : '';
  if (now >= s && now <= e) return 'now';
  if (now > e) return 'past';
  return '';
}

function eventItemHtml(ev, { compact = false } = {}) {
  const t = eventTimeLabel(ev);
  const state = eventState(ev);
  const minsAway = Math.round((new Date(ev.starts_at) - Date.now()) / 60000);
  const soon = state === '' && !ev.all_day && minsAway >= 0 && minsAway <= 60 ? badge(`in ${minsAway} min`, 'blue') : '';
  const statusBadge = ev.status === 'cancelled' ? badge('Cancelled', 'red')
    : ev.status === 'tentative' ? badge('Proposed', 'amber') : '';
  const rsvp = { 'needs-action': ['Not responded', 'amber'], accepted: ['Accepted', 'green'], tentative: ['Maybe', 'gray'], declined: ['Declined', 'red'] }[ev.rsvp];
  const partner = ev.partner_id
    ? `<a href="${orgHref(ev.partner_id)}">${esc(partnerName(ev.partner_id))}</a>${prospectTag(ev.partner_id)}`
    : `<select data-assign="${esc(ev.id)}"><option value="">Link to partner / prospect…</option>${orgOptions('')}</select>
       <button class="link-btn" data-prospect-event="${esc(ev.id)}">Add as new prospect</button>`;
  const logged = ev.logged_meeting_id
    ? `<a class="btn small" href="#/meetings/${esc(ev.logged_meeting_id)}">Logged · ${esc(ev.logged_meeting_id)}</a>`
    : `<button class="btn small" data-log-event="${esc(ev.id)}">Log meeting</button>`;
  const join = ev.meeting_link && ev.status !== 'cancelled'
    ? `<a class="btn small ${state === 'past' ? '' : 'primary'}" href="${esc(webUrl(ev.meeting_link))}" target="_blank" rel="noopener">Join ${esc(ev.platform || 'meeting')}</a>` : '';
  const dismiss = ev.status === 'dismissed'
    ? `<button class="btn small" data-restore-event="${esc(ev.id)}">Restore</button>`
    : `<button class="icon-btn" title="Not a partner/prospect meeting — hide" data-dismiss-event="${esc(ev.id)}">✕</button>`;

  return `<li class="${state} ${ev.status === 'cancelled' ? 'cancelled' : ''}">
    <div class="when"><strong>${esc(t.main)}</strong><span>${esc(compact ? '' : t.sub)}</span></div>
    <div>
      <div class="title">${esc(ev.title || ev.email_subject || 'Meeting')} ${state === 'now' ? badge('Now', 'green') : soon} ${statusBadge}</div>
      <div class="sub">
        <span>${partner}</span>
        ${ev.platform ? `<span>${esc(ev.platform)}</span>` : ev.location ? `<span>${esc(ev.location)}</span>` : ''}
        ${!compact && ev.organizer ? `<span>Organiser: ${esc(ev.organizer)}</span>` : ''}
        ${rsvp ? badge(rsvp[0], rsvp[1]) : ''}
        <span title="${esc(ev.email_subject ? `From email: ${ev.email_subject}` : '')}">${ev.source === 'invite' ? 'Calendar invite' : 'Found in email'}</span>
      </div>
    </div>
    <div class="ev-actions">${join}${!ev.logged_meeting_id && ev.status !== 'cancelled' && state !== 'past' ? `<button class="btn small rec-btn" data-record-event="${esc(ev.id)}" title="Transcribe this meeting on this computer">● Record</button>` : ''}${compact ? '' : logged}${compact ? '' : dismiss}</div>
  </li>`;
}

// "Sync now": start a crawler workflow (schedule or partners), then watch crawl_runs until that run finishes
const SYNC = {
  schedule: { requestedAt: null, timer: null },
  partners: { requestedAt: null, timer: null },
};
const SYNC_POLL_MS = 10000, SYNC_TIMEOUT_MS = 8 * 60 * 1000;
const runForJob = job => (job === 'partners' ? DB.lastPartnerRun : DB.lastRun);
const setRunForJob = (job, run) => { if (job === 'partners') DB.lastPartnerRun = run; else DB.lastRun = run; };
// A run killed by GitHub's timeout can stay "running" in crawl_runs; ignore it after 15 min
const syncRunning = (job = 'schedule') => !!SYNC[job].requestedAt
  || (runForJob(job)?.status === 'running' && Date.now() - new Date(runForJob(job).started_at) < 15 * 60000);

async function startSync(job = 'schedule') {
  if (syncRunning(job) || !ME.can_sync) return;
  const st = SYNC[job];
  st.requestedAt = Date.now();
  route();
  try {
    await backend.triggerSync(job);
    toast(job === 'partners'
      ? 'Partner & prospect sync started. Updates appear in 1–2 minutes.'
      : 'Mail sync started. New meetings appear in 1–2 minutes.');
    st.timer = setInterval(() => pollSync(job), SYNC_POLL_MS);
  } catch (err) {
    st.requestedAt = null;
    toast(err.message, true);
    route();
  }
}

async function refreshAllData() {
  const data = await backend.loadAll();
  DB = { ...DB, ...data, lists: Object.fromEntries(data.lists.map(l => [l.name, l.items])) };
}

async function pollSync(job = 'schedule') {
  const st = SYNC[job];
  const noteId = job === 'partners' ? '#sync-partners-note' : '#sync-note';
  let run = null;
  try { run = await backend.lastRun(job); } catch { /* try again next tick */ }
  if (run) setRunForJob(job, run);
  // GitHub needs ~30 s to start the job; allow a minute of clock difference
  const ours = run && new Date(run.started_at).getTime() >= st.requestedAt - 60000;
  const finished = ours && run.status !== 'running';
  const timedOut = Date.now() - st.requestedAt > SYNC_TIMEOUT_MS;
  if (!finished && !timedOut) {
    if ($(noteId)) $(noteId).outerHTML = syncNoteHtml(job);
    return;
  }
  clearInterval(st.timer);
  st.timer = null;
  st.requestedAt = null;
  if (finished) {
    if (job === 'partners') {
      await refreshAllData();
      const s = run.stats || {};
      const label = run.status === 'error'
        ? `Partner sync failed: ${run.error || 'see GitHub Actions log'}`
        : `Partner sync done: ${run.emails_scanned} emails checked, ${s.prospects_added ?? 0} new prospects, ${s.partners_promoted ?? 0} promoted, ${s.followups_created ?? 0} follow-ups planned.`;
      toast(label, run.status === 'error');
    } else {
      await loadEvents(eventsRange.from || todayStr(-7), eventsRange.to || todayStr(60));
      toast(run.status === 'error' ? `Mail sync failed: ${run.error || 'see GitHub Actions log'}`
        : `Mail sync done: ${run.emails_scanned} new email${run.emails_scanned === 1 ? '' : 's'} checked, ${run.events_upserted} meeting${run.events_upserted === 1 ? '' : 's'} updated.`, run.status === 'error');
    }
  } else {
    toast('Sync is taking longer than usual. Check the GitHub Actions log.', true);
  }
  route();
}

function syncNoteHtml(job = 'schedule') {
  const r = runForJob(job);
  const st = SYNC[job];
  const id = job === 'partners' ? 'sync-partners-note' : 'sync-note';
  const noun = job === 'partners' ? 'Partners & prospects' : 'Mail';
  if (syncRunning(job)) return `<span class="sync-note" id="${id}">Syncing ${job === 'partners' ? 'partners & prospects' : 'mail'}…${st.requestedAt ? ` (started ${esc(fmtAgo(new Date(st.requestedAt).toISOString()))})` : ''}</span>`;
  if (!r) return `<span class="sync-note" id="${id}">${noun} not synced yet.${ME.can_sync ? ' Press Sync.' : ''}</span>`;
  if (r.status === 'error') return `<span class="sync-note warn" id="${id}" title="${esc(r.error)}">Last ${noun.toLowerCase()} sync failed ${esc(fmtAgo(r.started_at))}.</span>`;
  return `<span class="sync-note" id="${id}">${noun} last synced ${esc(fmtAgo(r.finished_at || r.started_at))}</span>`;
}

const REMINDER_NUDGE_KEY = 'crm-reminder-nudge-dismissed';
async function reminderNudge() {
  let dismissed = false;
  try { dismissed = localStorage.getItem(REMINDER_NUDGE_KEY) === '1'; } catch { /* private mode */ }
  const box = $('#reminder-nudge');
  if (dismissed || !box || !['off', 'needs-install'].includes(await reminderState())) return;
  box.innerHTML = `<div class="nudge"><span>🔔 Get a reminder on this device to log each partner meeting when it ends.</span>
    <a class="btn small primary" href="#/settings">Set up reminders</a><button class="icon-btn" id="nudge-x" aria-label="Dismiss">✕</button></div>`;
  $('#nudge-x').onclick = () => { try { localStorage.setItem(REMINDER_NUDGE_KEY, '1'); } catch { /* ignore */ } box.innerHTML = ''; };
}

function renderDashboard() {
  setTitle('Dashboard');
  const acts = DB.actions, fus = DB.followups, opps = DB.opportunities, engs = DB.engagements;
  const overdue = acts.filter(isOverdue);
  const dueFollowups = fus.filter(isDueFollowup);
  const overdueFollowups = fus.filter(isOverdueFollowup);
  const activeOpps = opps.filter(isActiveOpp);
  const pipeline = activeOpps.reduce((s, o) => s + (+o.value || 0), 0);
  const risky = engs.filter(e => e.status === 'At Risk' || e.status === 'Delayed');
  const engValue = engs.reduce((s, e) => s + (+e.contract_value || 0), 0);
  const today = todaysOrgEvents();

  const kpi = (label, value, href, alert = false) =>
    `<a class="kpi${alert ? ' alert' : ''}" href="${href}"><div class="label">${label}</div><div class="value">${value}</div></a>`;

  const attention = acts
    .filter(a => a.status !== 'Done' && a.due_date && a.due_date <= todayStr(7))
    .sort((a, b) => a.due_date.localeCompare(b.due_date));

  const followupAttention = fus
    .filter(f => isOpenFollowup(f) && f.due_date && f.due_date <= todayStr(7))
    .sort((a, b) => a.due_date.localeCompare(b.due_date));

  const bars = (listName, rows, key, valueKey) => {
    const stats = (DB.lists[listName] || []).map(s => {
      const hit = rows.filter(r => r[key] === s);
      return { s, n: hit.length, v: hit.reduce((t, r) => t + (+r[valueKey] || 0), 0) };
    });
    const max = Math.max(1, ...stats.map(x => x.v || x.n));
    return `<div class="bars">${stats.map(x => `
      <div class="bar-row"><span>${badge(x.s)}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${((x.v || x.n) / max) * 100}%"></div></div>
        <span class="num">${x.n} · ${fmtCompact(x.v)}</span></div>`).join('')}</div>`;
  };

  const recent = sortRows('meetings', DB.meetings, { k: 'date', dir: -1 }).slice(0, 5);

  view().innerHTML = `
    <div id="reminder-nudge"></div>
    <div class="kpis">
      ${kpi('Meetings today', today.length, `#/schedule?d=${todayStr()}`)}
      ${kpi('Follow-ups due', dueFollowups.length, '#/followups?q=2', overdueFollowups.length > 0)}
      ${kpi('Open action items', acts.filter(isOpenAction).length, '#/actions?q=0')}
      ${kpi('Overdue actions', overdue.length, '#/actions?q=1', overdue.length > 0)}
      ${kpi('Active opportunities', activeOpps.length, '#/opportunities?q=0')}
      ${kpi('Open pipeline', fmtCompact(pipeline), '#/opportunities?q=0')}
      ${kpi('Active engagements', engs.filter(isActiveEng).length, '#/engagements?q=0')}
      ${kpi('At risk / delayed', risky.length, '#/engagements?q=1', risky.length > 0)}
      ${kpi('Engagement value', fmtCompact(engValue), '#/engagements?q=3')}
      ${kpi('Partners (NDA)', rowsOf('partners').length, '#/partners')}
      ${kpi('Active prospects', rowsOf('prospects').filter(p => p.prospect_stage !== 'Not pursuing').length, '#/prospects')}
    </div>
    <div class="grid-2">
      <div class="stack">
        <div class="card">
          <div class="card-head"><h3>Today’s meetings <span class="sub">${esc(fmtLongDate(todayStr()))}</span></h3><a href="#/schedule?d=${todayStr()}">Full schedule</a></div>
          ${today.length ? `<ul class="agenda mini-agenda">${today.sort((a, b) => a.starts_at.localeCompare(b.starts_at)).map(ev => eventItemHtml(ev, { compact: true })).join('')}</ul>`
            : '<div class="empty">No partner or prospect meetings today.</div>'}
        </div>
        <div class="card">
          <div class="card-head"><h3>Follow-ups due <span class="sub">overdue or due within 7 days</span></h3><a href="#/followups">View all</a></div>
          ${tableHtml('followups', followupAttention, { columns: ['id', 'title', 'partner_id', 'due_date', 'status', '_followup_source'], empty: 'No follow-ups due this week.' })}
        </div>
        <div class="card">
          <div class="card-head"><h3>Action items needing attention <span class="sub">overdue or due within 7 days</span></h3><a href="#/actions?q=0">View all</a></div>
          ${tableHtml('actions', attention, { columns: ['id', 'item', 'partner_id', 'owner', 'due_date', 'status'], empty: 'Nothing overdue or due this week.' })}
        </div>
      </div>
      <div class="stack">
        <div class="card">
          <div class="card-head"><h3>Recent meetings</h3><a href="#/meetings">View all</a></div>
          ${tableHtml('meetings', recent, { columns: ['id', 'date', 'partner_id', 'meeting_type', 'conclusion'] })}
        </div>
        <div class="card">
          <div class="card-head"><h3>Pipeline by stage</h3><a href="#/opportunities">Opportunities</a></div>
          <div class="card-body">${bars('Opp Stage', opps, 'stage', 'value')}</div>
        </div>
        <div class="card">
          <div class="card-head"><h3>Engagements by status</h3><a href="#/engagements">Engagements</a></div>
          <div class="card-body">${bars('Engagement Status', engs, 'status', 'contract_value')}</div>
        </div>
      </div>
    </div>`;
  reminderNudge();
}

const SCHED = { mode: 'partner' }; // partner | all | dismissed

// The day last looked at stays selected when coming back to the Schedule (for example after making a
// meeting's company a prospect); only "Today" and the dashboard links jump back to today
const DAY_KEY = 'crm-schedule-day';
const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
function rememberedDay() {
  if (isDay(SCHED.day)) return SCHED.day;
  try { const d = sessionStorage.getItem(DAY_KEY); if (isDay(d)) return d; } catch { /* storage blocked */ }
  return null;
}

async function renderSchedule(params) {
  setTitle('Schedule');
  const day = isDay(params.get('d')) ? params.get('d') : rememberedDay() || todayStr();
  SCHED.day = day;
  try { sessionStorage.setItem(DAY_KEY, day); } catch { /* storage blocked */ }
  await ensureEvents(day, addDays(day, 8));

  const modeFilter = {
    partner: ev => isOrgEvent(ev),
    all: ev => ev.status !== 'dismissed',
    dismissed: ev => ev.status === 'dismissed',
  };
  const visible = DB.events.filter(modeFilter[SCHED.mode]);
  const sortEv = list => list.sort((a, b) => (b.all_day - a.all_day) || a.starts_at.localeCompare(b.starts_at));
  const dayEvents = sortEv(visible.filter(ev => evDate(ev) === day));
  const counts = Object.fromEntries(Object.entries(modeFilter).map(([k, fn]) => [k, DB.events.filter(ev => fn(ev) && evDate(ev) === day).length]));

  const upcoming = [];
  for (let i = 1; i <= 7; i++) {
    const d = addDays(day, i);
    const evs = sortEv(visible.filter(ev => evDate(ev) === d));
    if (evs.length) upcoming.push(`<div class="day-group">${esc(fmtLongDate(d))}</div><ul class="agenda mini-agenda">${evs.map(ev => eventItemHtml(ev, { compact: true })).join('')}</ul>`);
  }

  const modeLabel = { partner: 'Partners & prospects', all: 'All detected', dismissed: 'Hidden' };
  view().innerHTML = `
    <div class="toolbar">
      <div class="day-nav">
        <span class="day-title">${esc(fmtLongDate(day))}</span>
        <a class="btn small" href="#/schedule?d=${addDays(day, -1)}" aria-label="Previous day">‹ Prev</a>
        <a class="btn small" href="#/schedule?d=${todayStr()}">Today</a>
        <a class="btn small" href="#/schedule?d=${addDays(day, 1)}" aria-label="Next day">Next ›</a>
        <input type="date" id="sched-date" value="${day}">
      </div>
      <span class="spacer"></span>
      ${syncNoteHtml('schedule')}
      ${ME.can_sync ? `<button class="btn small" id="sync-btn" ${syncRunning('schedule') ? 'disabled' : ''} title="Read new emails from the mailbox and update the schedule">${syncRunning('schedule') ? 'Syncing…' : 'Sync now'}</button>` : ''}
    </div>
    <div class="toolbar">
      <div class="seg">${Object.keys(modeLabel).map(m =>
        `<button data-mode="${m}" class="${SCHED.mode === m ? 'active' : ''}">${modeLabel[m]}<span class="n">${counts[m]}</span></button>`).join('')}</div>
    </div>
    <div class="stack">
      <div class="card">
        ${dayEvents.length ? `<ul class="agenda">${dayEvents.map(ev => eventItemHtml(ev)).join('')}</ul>`
          : `<div class="empty">No ${SCHED.mode === 'partner' ? 'partner or prospect meetings' : 'meetings'} on this day.${
              SCHED.mode === 'partner' && counts.all ? ` ${counts.all} other meeting${counts.all > 1 ? 's were' : ' was'} found in your mail — see “All detected”.` : ''}</div>`}
      </div>
      <div class="card">
        <div class="card-head"><h3>Next 7 days</h3></div>
        ${upcoming.length ? upcoming.join('') : '<div class="empty">Nothing scheduled in the following week.</div>'}
      </div>
    </div>`;

  if ($('#sync-btn')) $('#sync-btn').onclick = () => startSync('schedule');

  // Opened from a "Log your meeting" reminder: #/schedule?log=<event id>
  const logId = params.get('log');
  if (logId) {
    history.replaceState(null, '', `#/schedule${params.get('d') ? `?d=${params.get('d')}` : ''}`);
    let ev = DB.events.find(x => x.id === logId);
    if (!ev) { try { ev = await backend.getEvent(logId); } catch { ev = null; } }
    if (!ev) toast('That meeting is no longer in the schedule.', true);
    else if (ev.logged_meeting_id) { toast(`Already logged as ${ev.logged_meeting_id}.`); location.hash = `#/meetings/${ev.logged_meeting_id}`; }
    else logMeetingFromEvent(ev);
  }
  $('#sched-date').onchange = e => e.target.value && (location.hash = `#/schedule?d=${e.target.value}`);
  $$('[data-mode]').forEach(b => b.onclick = () => { SCHED.mode = b.dataset.mode; route(); });
}

async function ensureEvents(from, to) {
  if (eventsRange.from && from >= eventsRange.from && to <= eventsRange.to) return;
  const f = from < (eventsRange.from || from) ? from : (eventsRange.from || from);
  const t = to > (eventsRange.to || to) ? to : (eventsRange.to || to);
  await loadEvents(f, t);
}

async function loadEvents(from, to) {
  const fromIso = parseLocalDate(from).toISOString(), toIso = parseLocalDate(to).toISOString();
  try {
    DB.events = await backend.loadEvents(fromIso, toIso);
    DB.lastRun = await backend.lastRun('schedule');
    DB.lastPartnerRun = await backend.lastRun('partners').catch(() => null);
    eventsRange = { from, to };
  } catch (err) { toast(err.message, true); }
}

async function updateEvent(id, patch) {
  try {
    const saved = await backend.update('scheduled_events', id, patch);
    DB.events = DB.events.map(e => (e.id === id ? saved : e));
    route();
  } catch (err) { toast(err.message, true); }
}

const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|aol|rediffmail|proton|protonmail|zoho|gmx)\./i;

// Best guess at a prospect from an address like `Priya Shah <priya@certpro.in>`
function prospectGuess(raw = '') {
  const email = (raw.match(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/i) || [''])[0].toLowerCase();
  const name = raw.replace(/<[^>]*>/, '').replace(/["']/g, '').trim();
  const domain = email.split('@')[1] || '';
  const company = domain && !FREE_MAIL.test(domain)
    ? domain.split('.')[0].replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : '';
  return { company, website: company ? domain : '', contact: name && name !== email ? name : '', email };
}

// Unknown company in a meeting invite -> new prospect, prefilled from the organiser's address
function addProspectFromEvent(ev) {
  openForm('prospects', null, {
    ...prospectGuess(ev.organizer || ev.email_from || ''),
    prospect_stage: 'In discussion',
    lead_source: 'Meeting invite / email',
  }, saved => updateEvent(ev.id, { partner_id: saved.id, partner_locked: true }));
}

function logMeetingFromEvent(ev, extra = {}) {
  const s = new Date(ev.starts_at);
  openForm('meetings', null, {
    date: evDate(ev),
    time: ev.all_day ? '' : fmtTime(s),
    partner_id: ev.partner_id || '',
    mode: ev.meeting_link ? 'Online' : '',
    agenda: ev.title || ev.email_subject || '',
    partner_attendees: ev.attendees || '',
    ...extra,
  }, saved => updateEvent(ev.id, { logged_meeting_id: saved.id, ...(ev.partner_id ? {} : { partner_id: saved.partner_id, partner_locked: true }) }));
}

// ---------- meeting recorder: Whisper in the browser, no bot joins the call ----------
// Captures the meeting's sound (a shared tab or screen, with audio) plus this computer's microphone,
// and transcribes it here with Whisper base (public/recorder-worker.js). Audio is never uploaded or kept;
// only the transcript text goes into Quick notes, where Organise notes (Gemini) files it on Stop.
const REC_CHUNK_S = 30;                 // Whisper works on 30-second windows
const REC_RATE = 16000;                 // Whisper expects 16 kHz mono
const REC_SILENCE_RMS = 0.004;          // quieter than this: nothing said, skip (Whisper invents words on silence)
const REC_SAVED_KEY = 'crm-recording-transcript';
const REC = { status: 'idle' };         // idle | starting | recording | finishing
const canRecordMeetings = !!navigator.mediaDevices?.getDisplayMedia && !matchMedia('(pointer: coarse)').matches;
document.body.classList.toggle('no-capture', !canRecordMeetings);

const fmtClock = s => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
const recTranscript = () => REC.parts.filter(Boolean).join('\n');

function saveRecDraft() {
  try { localStorage.setItem(REC_SAVED_KEY, JSON.stringify({ at: REC.startedAt, eventId: REC.event?.id || null, text: recTranscript() })); } catch { /* ignore */ }
}

/** Averages input samples into 16 kHz mono (meeting audio is usually 48 kHz). */
function resampleTo16k(input, fromRate) {
  if (fromRate === REC_RATE) return input;
  const ratio = fromRate / REC_RATE, out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio), b = Math.min(input.length, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += input[j];
    out[i] = s / Math.max(1, b - a);
  }
  return out;
}
const rms = a => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s / Math.max(1, a.length)); };

// Stand-in for the Whisper worker in the demo preview (npm run dev:mock), which has no internet model
function demoTranscriber() {
  const lines = ['Thanks for joining. Today we wanted to discuss the SOC 2 referral partnership.', 'They will send their partner deck by Friday.',
    'I will share our pricing sheet next week.', 'The conclusion is we start a referral pilot in November.', 'Priya mentioned Acme Labs needs ISO 27001 help.'];
  const w = { onmessage: null, postMessage(msg) {
    setTimeout(() => {
      if (msg.type === 'load') { w.onmessage({ data: { type: 'progress', loaded: 75, total: 75 } }); w.onmessage({ data: { type: 'ready', model: 'demo' } }); }
      if (msg.type === 'chunk') w.onmessage({ data: { type: 'text', seq: msg.seq, text: lines[msg.seq % lines.length] } });
    }, 300);
  }, terminate() {} };
  return w;
}

async function startRecording(ev = null) {
  if (REC.status !== 'idle') { toast('A recording is already running.', true); return; }
  if (!navigator.mediaDevices?.getDisplayMedia) {
    toast('Recording needs Chrome or Edge on a computer. Phones cannot capture another app\'s sound.', true);
    return;
  }
  if (!confirm('Record and transcribe this meeting on this computer?\n\n'
    + '• Tell the other participants you are taking AI notes.\n'
    + '• Next, choose what to share: the meeting\'s browser tab (Meet, or Teams/Zoom on the web), or "Entire screen" for the Teams or Zoom app, and tick "Share audio".\n'
    + '• For browser calls, the Partner CRM Recorder extension does this in one click, without this step.\n'
    + '• Headphones give the cleanest transcript.\n\n'
    + 'Audio stays on this computer; only the text is saved.')) return;

  Object.assign(REC, { status: 'starting', event: ev, parts: [], seq: 0, pending: 0, buffers: [], buffered: 0, ready: false, queue: [], language: REC.language || '', progress: null, error: null, model: null });
  drawRecorder();
  try {
    REC.display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true, systemAudio: 'include', selfBrowserSurface: 'exclude' });
  } catch {
    REC.status = 'idle'; drawRecorder(); return;   // the person cancelled the share picker
  }
  if (!REC.display.getAudioTracks().length) {
    REC.display.getTracks().forEach(t => t.stop());
    REC.status = 'idle'; drawRecorder();
    toast('No meeting sound was shared. Start again and tick "Share tab audio" or "Share system audio".', true);
    return;
  }
  try {
    REC.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    REC.mic = null;
    toast('Microphone not available: only the other participants will be transcribed.', true);
  }

  // Mix both into one mono stream and tap the raw samples
  REC.ctx = new AudioContext();
  const mix = REC.ctx.createGain();
  REC.ctx.createMediaStreamSource(new MediaStream(REC.display.getAudioTracks())).connect(mix);
  if (REC.mic) REC.ctx.createMediaStreamSource(REC.mic).connect(mix);
  const tap = `registerProcessor('tap', class extends AudioWorkletProcessor {
    process(inputs) { const ch = inputs[0]; if (ch && ch[0]) { const m = new Float32Array(ch[0].length);
      for (const c of ch) for (let i = 0; i < m.length; i++) m[i] += c[i] / ch.length; this.port.postMessage(m, [m.buffer]); } return true; } });`;
  await REC.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([tap], { type: 'text/javascript' })));
  const node = new AudioWorkletNode(REC.ctx, 'tap');
  node.port.onmessage = e => onRecordedSamples(e.data);
  mix.connect(node);
  REC.display.getTracks().forEach(t => t.addEventListener('ended', () => stopRecording()));   // "Stop sharing" in the browser

  navigator.storage?.persist?.().catch(() => {});   // ask Chrome not to clear the downloaded model when space runs low
  REC.worker = CFG.mock ? demoTranscriber() : new Worker('/recorder-worker.js', { type: 'module' });
  REC.worker.onmessage = e => onTranscriberMessage(e.data);
  REC.worker.postMessage({ type: 'load' });
  REC.startedAt = Date.now();
  REC.status = 'recording';
  REC.timer = setInterval(drawRecorder, 1000);
  window.addEventListener('beforeunload', warnWhileRecording);
  drawRecorder();
}

function warnWhileRecording(e) { if (REC.status === 'recording' || REC.status === 'finishing') { e.preventDefault(); e.returnValue = ''; } }

function onRecordedSamples(samples) {
  if (REC.status !== 'recording') return;
  REC.buffers.push(samples);
  REC.buffered += samples.length;
  if (REC.buffered >= REC_CHUNK_S * REC.ctx.sampleRate) flushRecordedChunk();
}

function flushRecordedChunk() {
  if (!REC.buffered) return;
  const all = new Float32Array(REC.buffered);
  let o = 0;
  for (const b of REC.buffers) { all.set(b, o); o += b.length; }
  REC.buffers = []; REC.buffered = 0;
  const audio = resampleTo16k(all, REC.ctx.sampleRate);
  const seq = REC.seq++;
  if (audio.length < REC_RATE || rms(audio) < REC_SILENCE_RMS) return;   // under a second, or silence
  REC.pending++;
  const msg = { type: 'chunk', seq, audio, language: REC.language || null };
  if (REC.ready) REC.worker.postMessage(msg, [audio.buffer]); else REC.queue.push(msg);
  drawRecorder();
}

function onTranscriberMessage(m) {
  if (m.type === 'progress') REC.progress = m;
  if (m.type === 'ready') {
    REC.ready = true; REC.model = m.model;
    REC.queue.splice(0).forEach(msg => REC.worker.postMessage(msg, [msg.audio.buffer]));
  }
  if (m.type === 'text') {
    REC.pending--;
    if (m.text) REC.parts[m.seq] = `[${fmtClock(m.seq * REC_CHUNK_S)}] ${m.text}`;
    saveRecDraft();
  }
  if (m.type === 'error') {
    if (m.during === 'load') { REC.error = `Could not load the transcriber: ${m.message}. Check the internet connection for the first download.`; toast(REC.error, true); }
    else REC.pending--;
  }
  drawRecorder();
  if (REC.status === 'finishing' && (REC.pending <= 0 || REC.error)) finishRecording();
}

function stopRecording() {
  if (REC.status !== 'recording') return;
  flushRecordedChunk();
  REC.status = 'finishing';
  REC.display?.getTracks().forEach(t => t.stop());
  REC.mic?.getTracks().forEach(t => t.stop());
  REC.ctx?.close();
  drawRecorder();
  if (REC.pending <= 0 || REC.error) finishRecording();
}

function finishRecording() {
  if (REC.status !== 'finishing') return;
  clearInterval(REC.timer);
  REC.worker?.terminate();
  window.removeEventListener('beforeunload', warnWhileRecording);
  const mins = Math.max(1, Math.round((Date.now() - REC.startedAt) / 60000));
  const text = recTranscript();
  const ev = REC.event;
  REC.status = 'idle';
  drawRecorder();
  if (!text) { toast('Nothing was transcribed. Was the meeting sound shared, and did anyone speak?', true); return; }
  openRecordedTranscript(`Transcript (recorded in the CRM, ${mins} min):\n${text}`, ev, new Date(REC.startedAt));
}

/**
 * Opens Log meeting with the transcript in Quick notes and organises it straight away.
 * The backup copy is kept until the meeting is saved, so closing the form loses nothing.
 */
function openRecordedTranscript(notes, ev, started) {
  if (ev) logMeetingFromEvent(ev, { notes });
  else openForm('meetings', null, { notes, date: localDateStr(started), time: fmtTime(started), mode: 'Online' });
  if (formCtx) formCtx.fromRecording = true;
  drawRecorder();
  if ($('#in-partner_id')?.value) organiseNotes();
  else setNotesStatus('Pick the partner or prospect, then press Organise notes.');
}

// Transcripts from the Partner CRM Recorder extension (extension/), handed over by its bridge script
// Same call? Google Meet code, or Zoom meeting number. (Teams web addresses carry no stable meeting id.)
function meetingKey(url) {
  const s = String(url || '');
  const meet = s.match(/meet\.google\.com\/(?:[^?#]*\/)?([a-z]{3}-[a-z]{4}-[a-z]{3})(?=[/?#]|$)/i);
  if (meet) return `meet:${meet[1].toLowerCase()}`;
  const zoom = s.match(/zoom\.us\/(?:j|wc(?:\/join)?)\/(\d{9,11})/i);
  return zoom ? `zoom:${zoom[1]}` : null;
}
window.addEventListener('message', e => {
  if (e.source !== window || e.data?.source !== 'partner-crm-recorder' || e.data.type !== 'transcript') return;
  const t = e.data.transcript || {};
  if (!t.text || $('#shell').hidden || $('#modal').open) return;   // signed in, one at a time; the extension offers it again later
  const started = new Date(t.startedAt || Date.now());
  // The Schedule entry for this call: same Meet or Zoom link, else the nearest meeting within an hour
  const key = meetingKey(t.url);
  const ev = (key && DB.events.find(x => meetingKey(x.meeting_link) === key && !x.logged_meeting_id))
    || DB.events.filter(x => !x.logged_meeting_id && x.status !== 'cancelled' && x.status !== 'dismissed' && Math.abs(new Date(x.starts_at) - started) < 3600e3)
      .sort((a, b) => Math.abs(new Date(a.starts_at) - started) - Math.abs(new Date(b.starts_at) - started))[0]
    || null;
  // Keep a copy here until the meeting is saved (same safety net as the in-page recorder), then release it
  try { localStorage.setItem(REC_SAVED_KEY, JSON.stringify({ at: started.getTime(), eventId: ev?.id || null, text: t.text })); } catch { /* ignore */ }
  window.postMessage({ source: 'partner-crm', type: 'received', id: t.id }, location.origin);
  toast('Transcript received from the recorder');
  openRecordedTranscript(`Transcript (recorded with the Partner CRM Recorder, ${t.minutes || 1} min${t.recovered ? ', recovered' : ''}):\n${t.text}`, ev, started);
});

function cancelRecording() {
  if (!confirm('Discard this recording and its transcript?')) return;
  REC.status = 'finishing';
  REC.display?.getTracks().forEach(t => t.stop());
  REC.mic?.getTracks().forEach(t => t.stop());
  REC.ctx?.close();
  clearInterval(REC.timer);
  REC.worker?.terminate();
  window.removeEventListener('beforeunload', warnWhileRecording);
  REC.status = 'idle';
  try { localStorage.removeItem(REC_SAVED_KEY); } catch { /* ignore */ }
  drawRecorder();
}

// Floating bar shown on every page while recording, or when an interrupted recording left a transcript
function drawRecorder() {
  const box = $('#recorder');
  if (!box) return;
  let saved = null;
  if (REC.status === 'idle' && !$('#modal').open) { try { saved = JSON.parse(localStorage.getItem(REC_SAVED_KEY) || 'null'); } catch { saved = null; } }
  if (REC.status === 'idle' && !saved?.text) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  if (REC.status === 'idle') {
    box.innerHTML = `<div class="rec-line"><strong>Unsaved transcript</strong> from a recording that was interrupted.</div>
      <div class="rec-actions"><button class="btn small primary" id="rec-recover">Log it</button><button class="btn small" id="rec-discard">Discard</button></div>`;
    $('#rec-recover').onclick = () => openRecordedTranscript(`Transcript (recovered):\n${saved.text}`, DB.events.find(e => e.id === saved.eventId) || null, new Date(saved.at || Date.now()));
    $('#rec-discard').onclick = () => { try { localStorage.removeItem(REC_SAVED_KEY); } catch { /* ignore */ } drawRecorder(); };
    return;
  }
  const elapsed = REC.startedAt ? (Date.now() - REC.startedAt) / 1000 : 0;
  const words = recTranscript().split(/\s+/).filter(Boolean).length;
  const last = REC.parts.filter(Boolean).slice(-1)[0] || '';
  const loading = !REC.ready && !REC.error && REC.progress?.total
    ? `${REC.progress.downloading ? 'Downloading the transcriber (first time only)' : 'Loading the transcriber'}: ${Math.round(100 * REC.progress.loaded / REC.progress.total)}%`
    : !REC.ready && !REC.error ? 'Getting the transcriber ready…' : '';
  const behind = REC.pending > 1 ? ` · ${REC.pending} pieces waiting` : '';
  const title = REC.status === 'starting' ? 'Starting…' : REC.status === 'finishing' ? `Finishing the transcript${REC.pending > 0 ? ` (${REC.pending} left)` : ''}…` : `Recording ${fmtClock(elapsed)}`;
  box.innerHTML = `
    <div class="rec-line"><span class="rec-dot ${REC.status === 'recording' ? 'on' : ''}"></span><strong>${esc(title)}</strong>
      <span class="hint">${esc(REC.error || loading || `${words} words${behind}`)}${REC.event ? ` · ${esc(REC.event.title || '')}` : ''}</span></div>
    ${last ? `<div class="rec-last">${esc(last.slice(-160))}</div>` : ''}
    ${REC.status === 'recording' ? `<div class="rec-actions">
      <select id="rec-lang" aria-label="Language spoken"><option value="">Language: auto</option><option value="english">English</option><option value="hindi">Hindi</option></select>
      <button class="btn small primary" id="rec-stop">Stop &amp; log</button><button class="btn small" id="rec-cancel">Discard</button></div>` : ''}`;
  if ($('#rec-lang')) { $('#rec-lang').value = REC.language || ''; $('#rec-lang').onchange = e => { REC.language = e.target.value; }; }
  if ($('#rec-stop')) $('#rec-stop').onclick = stopRecording;
  if ($('#rec-cancel')) $('#rec-cancel').onclick = cancelRecording;
}

function renderList(ent, params) {
  const cfg = SCHEMA[ent];
  setTitle(cfg.label);
  const st = VIEW[ent] ||= { q: '', quick: 0, partner: '', sort: { ...cfg.sort } };
  if (params.has('q')) st.quick = +params.get('q') || 0;
  if (params.has('partner')) st.partner = params.get('partner');

  const draw = () => {
    let rows = rowsOf(ent);
    const quick = cfg.quick?.[st.quick];
    if (quick) rows = rows.filter(quick.fn);
    if (st.partner && !cfg.fixed) rows = rows.filter(r => r.partner_id === st.partner);
    if (st.q) {
      const q = st.q.toLowerCase();
      rows = rows.filter(r => [ID_FIELD, ...cfg.fields].some(f => String(displayText(f, r)).toLowerCase().includes(q)));
    }
    rows = sortRows(ent, rows, st.sort);
    const totalHtml = cfg.totals ? `<span>Total <strong>${fmtMoney(rows.reduce((s, r) => s + (+r[cfg.totals] || 0), 0))}</strong></span>` : '<span></span>';
    $('#list-card').innerHTML = tableHtml(ent, rows, { sort: st.sort, sortable: true }) +
      `<div class="table-foot"><span>${rows.length} of ${rowsOf(ent).length} ${cfg.label.toLowerCase()}</span>${totalHtml}</div>`;
    $$('#list-card th.sortable').forEach(th => th.onclick = () => {
      const k = th.dataset.sort;
      st.sort = st.sort.k === k ? { k, dir: -st.sort.dir } : { k, dir: 1 };
      draw();
    });
    $$('.seg button', view()).forEach((c, i) => c.classList.toggle('active', i === st.quick));
  };

  const partnerOpts = cfg.fixed ? '' : `
    <select id="f-partner"><option value="">All partners &amp; prospects</option>${orgOptions(st.partner)}</select>`;

  const syncControls = (ent === 'partners' || ent === 'prospects')
    ? `${syncNoteHtml('partners')}${ME.can_sync ? `<button class="btn" id="sync-partners-btn" ${syncRunning('partners') ? 'disabled' : ''} title="Scan mailbox for prospects, signed NDAs and follow-ups">${syncRunning('partners') ? 'Syncing…' : 'Sync'}</button>` : ''}`
    : '';

  view().innerHTML = `
    <div class="toolbar">
      <input type="search" id="f-search" placeholder="Search ${cfg.label.toLowerCase()}…" value="${esc(st.q)}">
      ${partnerOpts}
      ${cfg.quick ? `<div class="seg">${cfg.quick.map((q, i) =>
        `<button data-i="${i}">${esc(q.l)}<span class="n">${rowsOf(ent).filter(q.fn).length}</span></button>`).join('')}</div>` : ''}
      <span class="spacer"></span>
      ${syncControls}
      <button class="btn" id="export-btn">Export CSV</button>
      <button class="btn primary" id="new-btn">New ${cfg.singular.toLowerCase()}</button>
    </div>
    <div class="card" id="list-card"></div>`;

  $('#f-search').oninput = e => { st.q = e.target.value; draw(); };
  if ($('#f-partner')) $('#f-partner').onchange = e => { st.partner = e.target.value; draw(); };
  if ($('#sync-partners-btn')) $('#sync-partners-btn').onclick = () => startSync('partners');
  $$('.seg button', view()).forEach(c => c.onclick = () => { st.quick = +c.dataset.i; draw(); });
  $('#new-btn').onclick = () => openForm(ent, null, st.partner ? { partner_id: st.partner } : {});
  $('#export-btn').onclick = () => exportCsv(ent);
  draw();
}

function relatedCard(ent, rows, columns, prefill, extraTitle = '') {
  const cfg = SCHEMA[ent];
  return `
    <div class="card">
      <div class="card-head">
        <h3>${cfg.label} <span class="sub">${rows.length}${extraTitle}</span></h3>
        <button class="btn small" data-add="${ent}" data-prefill="${esc(JSON.stringify(prefill))}">Add</button>
      </div>
      ${tableHtml(ent, sortRows(ent, rows, cfg.sort), { columns })}
    </div>`;
}

function renderDetail(ent, id) {
  const cfg = SCHEMA[ent];
  const r = byId(ent, id);
  if (!r && tableOf(ent) === 'partners' && DB.partners.some(p => p.id === id)) {
    location.replace(orgHref(id)); // opened under the wrong section (e.g. after conversion)
    return;
  }
  if (!r) {
    setTitle('Not found');
    view().innerHTML = `<div class="card empty">${esc(id)} was not found. <a href="#/${ent}">Back to ${cfg.label}</a></div>`;
    return;
  }
  setTitle(`${cfg.singular} ${r.id}`);

  const statusField = cfg.fields.find(f => f.t === 'select' && /status|stage/i.test(f.l));
  const fieldsHtml = cfg.fields.map(f =>
    `<div class="${f.t === 'textarea' || f.t === 'notes' ? 'full' : ''}"><div class="f-label">${esc(f.l)}</div><div class="f-value">${cellHtml(f, r)}</div></div>`).join('');

  let extra = '';
  if (ent === 'engagements' && isNum(r.contract_value) && isNum(r.our_share)) {
    extra = `<div><div class="f-label">Our Share Value</div><div class="f-value">${fmtMoney(r.contract_value * r.our_share / 100)}</div></div>`;
  }

  let related = '';
  if (tableOf(ent) === 'partners') {
    const p = { partner_id: r.id };
    const of = e => DB[e].filter(x => x.partner_id === r.id);
    const pipeline = of('opportunities').filter(isActiveOpp).reduce((s, o) => s + (+o.value || 0), 0);
    const upcoming = DB.events.filter(ev => ev.partner_id === r.id && ev.status !== 'dismissed' && ev.starts_at >= new Date(Date.now() - 3600e3).toISOString())
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    related = `
      <div class="card">
        <div class="card-head"><h3>Upcoming from mail <span class="sub">${upcoming.length}</span></h3><a href="#/schedule?d=${todayStr()}">Schedule</a></div>
        ${upcoming.length ? `<ul class="agenda mini-agenda">${upcoming.map(ev => eventItemHtml(ev, { compact: true }).replace('<strong>', `<strong>${esc(fmtDate(evDate(ev)))} · `)).join('')}</ul>`
          : '<div class="empty">No upcoming meetings found in mail.</div>'}
      </div>
      ${relatedCard('meetings', of('meetings'), ['id', 'date', 'meeting_type', 'mode', 'agenda', 'next_meeting_date'], p)}
      ${relatedCard('followups', of('followups'), ['id', 'title', 'channel', 'owner', 'due_date', 'status', '_followup_source', '_fu_actions'], p,
        ` · ${of('followups').filter(isOpenFollowup).length} open`)}
      ${relatedCard('actions', of('actions'), ['id', 'item', 'direction', 'owner', 'due_date', 'status', '_overdue'], p,
        ` · ${of('actions').filter(isOpenAction).length} open`)}
      ${relatedCard('opportunities', of('opportunities'), ['id', 'description', 'solution_area', 'value', 'stage', 'target_date'], p,
        ` · ${fmtCompact(pipeline)} active pipeline`)}
      ${relatedCard('engagements', of('engagements'), ['id', 'project', 'client', 'contract_value', 'status', 'end_date'], p)}`;
  } else if (ent === 'meetings') {
    const p = { partner_id: r.partner_id, meeting_id: r.id };
    related = `
      ${relatedCard('actions', DB.actions.filter(x => x.meeting_id === r.id), ['id', 'item', 'direction', 'owner', 'due_date', 'status', '_overdue'], p)}
      ${relatedCard('opportunities', DB.opportunities.filter(x => x.meeting_id === r.id), ['id', 'description', 'solution_area', 'value', 'stage'], p)}`;
  }

  view().innerHTML = `
    <div class="detail-head">
      <div>
        <div class="crumb"><a href="#/${ent}">${cfg.label}</a> / ${esc(r.id)}</div>
        <h2>${esc(cfg.title(r))}</h2>
        <div class="meta">
          ${statusField ? badge(r[statusField.k]) : ''}
          ${ent === 'actions' && isOverdue(r) ? badge('OVERDUE') : ''}
          ${ent === 'followups' && isOverdueFollowup(r) ? badge('OVERDUE') : ''}
          ${ent === 'followups' ? badge(r.source === 'rule' ? 'Auto' : 'Manual') : ''}
          ${ent === 'prospects' ? badge('Prospect', 'purple') : ''}
          ${ent === 'meetings' && r.source === 'fathom' ? `${badge('Auto-logged by Fathom', 'purple')}${r.source_url ? ` <a href="${esc(webUrl(r.source_url))}" target="_blank" rel="noopener">Open recording</a>` : ''}` : ''}
          ${r.partner_id ? `<a href="${orgHref(r.partner_id)}">${esc(partnerName(r.partner_id))}</a>${prospectTag(r.partner_id)}` : ''}
          ${r.meeting_id ? `<span>from <a href="#/meetings/${esc(r.meeting_id)}">${esc(r.meeting_id)}</a></span>` : ''}
        </div>
      </div>
      <div class="detail-actions">
        ${ent === 'actions' && r.status !== 'Done' ? '<button class="btn" id="done-btn">Mark done</button>' : ''}
        ${ent === 'followups' && isOpenFollowup(r) ? '<button class="btn primary" id="fu-done-btn">Mark done</button><button class="btn" id="fu-snooze3-btn">Snooze +3d</button><button class="btn" id="fu-snooze7-btn">Snooze +7d</button><button class="btn" id="fu-dismiss-btn">Dismiss</button>' : ''}
        ${tableOf(ent) === 'partners' ? '<button class="btn" id="plan-fu-btn">+ Follow-up</button>' : ''}
        ${ent === 'prospects' ? '<button class="btn primary" id="convert-btn">NDA signed: make partner</button>' : ''}
        ${ent === 'partners' ? '<button class="btn" id="demote-btn">Move to prospects</button>' : ''}
        <button class="btn" id="edit-btn">Edit</button>
        <button class="btn danger" id="del-btn">Delete</button>
      </div>
    </div>
    <div class="stack">
      <div class="card"><div class="card-body"><div class="fields">${fieldsHtml}${extra}</div></div></div>
      ${related}
      <div class="card"><div class="card-head"><h3>History</h3><a href="#/activity">All activity</a></div><div id="history"><div class="empty">Loading…</div></div></div>
    </div>`;
  fillHistory(ent, r.id);

  $('#edit-btn').onclick = () => openForm(ent, r);
  $('#del-btn').onclick = () => removeRecord(ent, r);
  if ($('#plan-fu-btn')) $('#plan-fu-btn').onclick = () => openForm('followups', null, { partner_id: r.id, title: `Follow up with ${r.company}`, owner: r.owner || ME.full_name || '' });
  if ($('#convert-btn')) $('#convert-btn').onclick = () => openForm('partners', r, {
    agreement_status: hasAgreement(r.agreement_status) ? r.agreement_status : 'NDA',
    nda_signed_on: r.nda_signed_on || todayStr(),
    partner_since: r.partner_since || todayStr(),
  }, saved => { if (saved.partner_locked) saveRecord('partners', saved.id, { partner_locked: false }); }, `Make ${r.company} a partner`);
  if ($('#demote-btn')) $('#demote-btn').onclick = async () => {
    if (!confirm(`Move ${r.company} back to Prospects? Its meetings, actions and history stay linked.`)) return;
    await saveRecord('prospects', r.id, { prospect_stage: r.prospect_stage || 'In discussion', partner_locked: true });
  };
  if ($('#done-btn')) $('#done-btn').onclick = () => saveRecord('actions', r.id, { status: 'Done', completed_on: r.completed_on || todayStr() });
  if ($('#fu-done-btn')) $('#fu-done-btn').onclick = () => saveRecord('followups', r.id, { status: 'Done', completed_on: r.completed_on || todayStr() });
  if ($('#fu-snooze3-btn')) $('#fu-snooze3-btn').onclick = () => snoozeFollowup(r.id, 3);
  if ($('#fu-snooze7-btn')) $('#fu-snooze7-btn').onclick = () => snoozeFollowup(r.id, 7);
  if ($('#fu-dismiss-btn')) $('#fu-dismiss-btn').onclick = () => saveRecord('followups', r.id, { status: 'Dismissed' });
}

// ---------- activity trail ----------
const ACT_TYPES = [
  ['', 'Everything', null],
  ['org', 'Partners & prospects', ['partners', 'prospects']],
  ['followups', 'Follow-ups', ['followups']],
  ['meetings', 'Meetings', ['meetings']],
  ['actions', 'Action items', ['actions']],
  ['opportunities', 'Opportunities', ['opportunities']],
  ['engagements', 'Engagements', ['engagements']],
  ['schedule', 'Schedule', ['scheduled_events']],
  ['sync', 'Mail syncs', ['crawl_runs']],
  ['lists', 'Dropdown lists', ['lists']],
];
const ACT = { type: '', actor: '', order: 'desc', items: [], more: false };
const ACT_PAGE = 100;
const HIDDEN_CHANGES = new Set(['partner_locked', 'reminded_at', 'kind']);

function actFieldDef(entity, key) {
  if (entity === 'scheduled_events') return { k: key, l: { partner_id: 'Company', logged_meeting_id: 'Logged as', status: 'Status', starts_at: 'Starts', title: 'Title' }[key] || key, t: key === 'partner_id' ? 'partner' : null };
  return SCHEMA[entity]?.fields.find(f => f.k === key) || { k: key, l: key.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) };
}

function actValue(f, v) {
  if (v === null || v === undefined || v === '') return '—';
  if (Array.isArray(v)) return `${v.length} value${v.length === 1 ? '' : 's'}`;
  if (f.t === 'partner' || f.k === 'partner_id') return partnerName(v);
  if (f.t === 'date') return fmtDate(v);
  if (f.t === 'money') return fmtMoney(v);
  const s = String(v);
  return s.length > 90 ? `${s.slice(0, 90)}…` : s;
}

function actLink(a) {
  if (a.action === 'deleted' || !a.record_id) return null;
  if (a.entity === 'partners' || a.entity === 'prospects') return DB.partners.some(p => p.id === a.record_id) ? orgHref(a.record_id) : null;
  if (a.entity === 'scheduled_events') return '#/schedule';
  if (a.entity === 'lists') return '#/settings';
  return SCHEMA[a.entity] ? `#/${a.entity}/${encodeURIComponent(a.record_id)}` : null;
}

/** One line of the trail: who did what, to which record, and what changed. */
function activityItemHtml(a, { showRecord = true } = {}) {
  const who = `<strong>${esc(a.actor_name || 'Someone')}</strong>`;
  const href = actLink(a);
  const name = SCHEMA[a.entity] ? `${esc(a.record_id)}${a.label ? ` · ${esc(a.label)}` : ''}` : esc(a.label || a.record_id || '');
  const rec = !showRecord ? '' : href ? `<a href="${href}">${name}</a>` : `<span class="act-gone">${name}</span>`;
  const ch = a.changes || {};
  let what;
  if (a.entity === 'crawl_runs') {
    const isPartnerSync = ch.job === 'partners' || /Partner/i.test(a.label || '');
    if (isPartnerSync) {
      what = /failed/i.test(a.label || '')
        ? `<span class="act-verb">partner &amp; prospect sync failed</span>${ch.error ? `: ${esc(String(ch.error).slice(0, 120))}` : ''}`
        : `<span class="act-verb">finished partner &amp; prospect sync</span>: ${esc(ch.emails_scanned ?? 0)} emails checked, ${esc(ch.prospects_added ?? 0)} prospects added, ${esc(ch.partners_promoted ?? 0)} promoted, ${esc(ch.followups_created ?? 0)} follow-ups planned`;
    } else {
      what = a.label === 'Mail sync failed'
        ? `<span class="act-verb">mail sync failed</span>${ch.error ? `: ${esc(String(ch.error).slice(0, 120))}` : ''}`
        : `<span class="act-verb">finished a mail sync</span>: ${esc(ch.emails_scanned ?? 0)} emails checked, ${esc(ch.events_upserted ?? 0)} meetings saved`;
    }
    return `<div class="act-line">${who} ${what}</div>`;
  }
  if (a.entity === 'scheduled_events' && a.action === 'updated') {
    if (ch.status?.[1] === 'dismissed') what = `hid ${rec} from the schedule`;
    else if (ch.status?.[0] === 'dismissed') what = `restored ${rec} to the schedule`;
    else if (ch.logged_meeting_id?.[1]) what = `logged ${rec} as <a href="#/meetings/${esc(ch.logged_meeting_id[1])}">${esc(ch.logged_meeting_id[1])}</a>`;
    else if (ch.partner_id?.[1]) what = `linked ${rec} to <a href="${orgHref(ch.partner_id[1])}">${esc(partnerName(ch.partner_id[1]))}</a>`;
    if (what) return `<div class="act-line">${who} ${what}</div>`;
  }
  if (a.action === 'updated' && ch.kind) {
    what = ch.kind[1] === 'partner' ? `made ${rec} a <span class="badge green">Partner</span>` : `moved ${rec} back to prospects`;
  } else {
    const noun = a.entity === 'scheduled_events' ? 'schedule entry' : a.entity === 'lists' ? 'dropdown list' : (SCHEMA[a.entity]?.singular || a.entity).toLowerCase();
    what = `<span class="act-verb">${esc(a.action)}</span> ${showRecord ? `${noun} ${rec}` : `this ${noun}`}`;
  }
  const changes = a.action === 'updated' ? Object.entries(ch).filter(([k]) => !HIDDEN_CHANGES.has(k)).map(([k, [from, to]]) => {
    const f = actFieldDef(a.entity, k);
    return `<li><span class="act-field">${esc(f.l)}</span> ${esc(actValue(f, from))} → ${esc(actValue(f, to))}</li>`;
  }).join('') : '';
  return `<div class="act-line">${who} ${what}</div>${changes ? `<ul class="act-changes">${changes}</ul>` : ''}`;
}

function activityListHtml(items, opts) {
  if (!items.length) return '<div class="empty">Nothing recorded yet.</div>';
  let day = '';
  return `<ol class="activity">${items.map(a => {
    const d = new Date(a.at);
    const ds = localDateStr(d);
    const head = ds !== day ? `<li class="act-day">${esc(ds === todayStr() ? 'Today' : ds === todayStr(-1) ? 'Yesterday' : fmtLongDate(ds))}</li>` : '';
    day = ds;
    return `${head}<li class="act-item"><time datetime="${esc(a.at)}">${esc(fmtTime(d))}</time><div>${activityItemHtml(a, opts)}</div></li>`;
  }).join('')}</ol>`;
}

async function loadActivityPage(reset) {
  const type = ACT_TYPES.find(t => t[0] === ACT.type);
  const last = ACT.items[ACT.items.length - 1];
  const rows = await backend.loadActivity({
    cursor: reset ? null : last?.id, ascending: ACT.order === 'asc', entities: type?.[2] || null, actor: ACT.actor || null, limit: ACT_PAGE,
  });
  ACT.items = reset ? rows : ACT.items.concat(rows);
  ACT.more = rows.length === ACT_PAGE;
}

async function renderActivity() {
  setTitle('Activity');
  const people = [...TEAM.map(t => t.full_name), 'Mail sync'];
  view().innerHTML = `
    <div class="toolbar">
      <select id="act-type" aria-label="What">${ACT_TYPES.map(([v, l]) => `<option value="${v}" ${ACT.type === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <select id="act-actor" aria-label="Who"><option value="">Everyone</option>${people.map(n => `<option ${ACT.actor === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
      <div class="seg">${[['desc', 'Newest first'], ['asc', 'Oldest first']].map(([v, l]) => `<button data-order="${v}" class="${ACT.order === v ? 'active' : ''}">${l}</button>`).join('')}</div>
    </div>
    <div class="card" id="act-card"><div class="empty">Loading…</div></div>`;
  const draw = () => {
    $('#act-card').innerHTML = activityListHtml(ACT.items) + (ACT.more ? '<div class="act-more"><button class="btn" id="act-more">Show more</button></div>' : '');
    if ($('#act-more')) $('#act-more').onclick = async () => { $('#act-more').disabled = true; await loadActivityPage(false); draw(); };
  };
  const reload = async () => {
    try { await loadActivityPage(true); draw(); }
    catch (err) { $('#act-card').innerHTML = `<div class="empty">${esc(err.message)}</div>`; }
  };
  $('#act-type').onchange = e => { ACT.type = e.target.value; reload(); };
  $('#act-actor').onchange = e => { ACT.actor = e.target.value; reload(); };
  $$('[data-order]').forEach(b => b.onclick = () => { ACT.order = b.dataset.order; renderActivity(); });
  await reload();
}

// History box on a record page: everything that happened to this record, newest first
async function fillHistory(ent, id) {
  const box = $('#history');
  if (!box) return;
  try {
    const rows = await backend.loadActivity({ recordId: id, entities: tableOf(ent) === 'partners' ? ['partners', 'prospects'] : [ent], limit: 50 });
    if (box.isConnected) box.innerHTML = activityListHtml(rows, { showRecord: false });
  } catch (err) {
    if (box.isConnected) box.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

// ---------- meeting reminders (Web Push) ----------
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalledApp = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try { await navigator.serviceWorker.register('/sw.js'); } catch { /* reminders just stay unavailable */ }
  // A tapped reminder with the CRM already open asks this tab to go to the meeting
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data?.type === 'open') location.hash = new URL(e.data.url).hash;
  });
}

function vapidKeyBytes(b64) {
  const s = (b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

async function currentPushSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

/** off | on | blocked | needs-install (iPhone: add to Home Screen first) | unsupported | not-configured */
async function reminderState() {
  if (isIOS && !isInstalledApp()) return 'needs-install';
  if (!pushSupported()) return 'unsupported';
  if (!CFG.vapidPublicKey) return 'not-configured';
  if (Notification.permission === 'denied') return 'blocked';
  return (await currentPushSubscription()) && Notification.permission === 'granted' ? 'on' : 'off';
}

async function turnOnReminders() {
  try {
    if (await Notification.requestPermission() !== 'granted') { toast('Notifications were not allowed. You can allow them in the browser settings for this site.', true); return false; }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription()
      || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes(CFG.vapidPublicKey) });
    await backend.savePushSubscription(sub.toJSON());
    toast('Reminders are on for this device.');
    return true;
  } catch (err) { toast(`Could not turn on reminders: ${err.message}`, true); return false; }
}

async function turnOffReminders() {
  try {
    const sub = await currentPushSubscription();
    if (sub) { await backend.removePushSubscription(sub.endpoint); await sub.unsubscribe(); }
    toast('Reminders are off for this device.');
  } catch (err) { toast(err.message, true); }
}

async function testReminder() {
  try {
    if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') { toast('Notifications were not allowed.', true); return; }
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification('Log your meeting with CertPro', {
      body: 'This is a test. Real reminders arrive a few minutes after a partner meeting ends.',
      icon: '/brand/icon-192.png', badge: '/brand/favicon-32.png', tag: 'test', data: { url: '/#/schedule' },
    });
  } catch (err) { toast(err.message, true); }
}

// Re-save this device's subscription now and then, so devices still in use keep getting reminders
async function refreshPushSubscription() {
  try {
    const sub = Notification.permission === 'granted' ? await currentPushSubscription() : null;
    if (sub) await backend.savePushSubscription(sub.toJSON());
  } catch { /* not important */ }
}

const REMINDER_TEXT = {
  on: 'On for this device. A few minutes after a partner or prospect meeting ends, you get a notification to log it.',
  off: 'Get a notification on this device a few minutes after each partner or prospect meeting ends, so it gets logged while it is fresh.',
  blocked: 'Notifications are blocked for this site. Allow them in your browser\'s site settings, then come back here.',
  'needs-install': 'On iPhone and iPad: tap Share, then “Add to Home Screen”, open the CRM from the Home Screen, and turn reminders on there.',
  unsupported: "This browser can't show reminders. Use Chrome, Edge or Safari (on iPhone, from the Home Screen).",
  'not-configured': 'Reminders are not set up yet: VAPID keys are missing in Vercel (see SETUP.md).',
};

async function remindersCardHtml() {
  const state = await reminderState();
  return `
    <div class="card" id="reminders-card">
      <div class="card-head"><h3>Meeting reminders ${state === 'on' ? badge('On', 'green') : ''}</h3></div>
      <div class="card-body">
        <p class="hint">${esc(REMINDER_TEXT[state])}</p>
        <div class="data-actions">
          ${state === 'off' ? '<button class="btn primary" id="rem-on">Turn on for this device</button>' : ''}
          ${state === 'on' ? '<button class="btn" id="rem-off">Turn off for this device</button>' : ''}
          ${['on', 'off', 'not-configured'].includes(state) ? '<button class="btn" id="rem-test">Send a test notification</button>' : ''}
        </div>
      </div>
    </div>`;
}

function bindRemindersCard() {
  const redraw = async () => { const card = $('#reminders-card'); if (card) { card.outerHTML = await remindersCardHtml(); bindRemindersCard(); } };
  if ($('#rem-on')) $('#rem-on').onclick = async () => { if (await turnOnReminders()) redraw(); };
  if ($('#rem-off')) $('#rem-off').onclick = async () => { await turnOffReminders(); redraw(); };
  if ($('#rem-test')) $('#rem-test').onclick = testReminder;
}

// Fathom: what arrived lately and whether it was logged (setup in SETUP.md)
async function fathomCardHtml() {
  let rows;
  try { rows = await backend.fathomInbox(); } catch { return ''; }   // migration not run yet
  const status = { logged: badge('Logged', 'green'), skipped: badge('Skipped', 'gray'), error: badge('Failed', 'red'), received: badge('Processing', 'amber') };
  return `
    <div class="card">
      <div class="card-head"><h3>Fathom</h3><a href="#/meetings?q=3">Auto-logged meetings</a></div>
      <div class="card-body">
        <p class="hint">Meetings Fathom records are logged here automatically, with the host company, opportunities and action items. ${rows.length ? 'Latest:' : 'Nothing received yet.'}</p>
        ${rows.length ? `<ul class="fathom-list">${rows.map(r => `<li>
          <span class="nowrap">${esc(fmtDate(localDateStr(new Date(r.received_at))))} ${esc(fmtTime(new Date(r.received_at)))}</span>
          ${status[r.status] || badge(r.status)}
          ${r.meeting_id ? `<a href="#/meetings/${esc(r.meeting_id)}">${esc(r.meeting_id)}</a>` : ''}
          ${r.error ? `<span class="hint">${esc(r.error)}</span>` : ''}</li>`).join('')}</ul>` : ''}
      </div>
    </div>`;
}

async function renderSettings() {
  setTitle('Lists & Data');
  const names = Object.keys(DB.lists);
  const reminders = await remindersCardHtml();
  const fathom = await fathomCardHtml();
  view().innerHTML = `
    <div class="stack">
      ${reminders}
      ${fathom}
      <div class="card">
        <div class="card-head"><h3>Dropdown lists</h3><button class="btn primary" id="save-lists">Save lists</button></div>
        <div class="card-body">
          <p class="hint">One value per line. These feed the dropdowns across the CRM (the “Lists” sheet of the Excel tracker).</p>
          <div class="lists-grid">${names.map(n => `
            <label>${esc(n)}<textarea data-list="${esc(n)}">${esc((DB.lists[n] || []).join('\n'))}</textarea></label>`).join('')}
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>Export</h3></div>
        <div class="card-body">
          <p class="hint">CSV files open directly in Excel. Supabase also keeps automatic database backups.</p>
          <div class="data-actions">
            ${Object.keys(SCHEMA).map(e => `<button class="btn" data-export="${e}">${SCHEMA[e].label} CSV</button>`).join('')}
            <button class="btn primary" id="backup-btn">Download all (JSON)</button>
          </div>
        </div>
      </div>
    </div>`;

  $('#save-lists').onclick = async () => {
    const rows = $$('[data-list]').map((t, i) => ({ name: t.dataset.list, items: t.value.split('\n').map(s => s.trim()).filter(Boolean), sort: i }));
    try {
      await backend.saveLists(rows);
      rows.forEach(r => (DB.lists[r.name] = r.items));
      toast('Lists saved');
    } catch (e) { toast(e.message, true); }
  };
  bindRemindersCard();
  $$('[data-export]').forEach(b => b.onclick = () => exportCsv(b.dataset.export));
  $('#backup-btn').onclick = () => {
    const { events, lastRun, ...data } = DB;
    download(`partner-crm-${todayStr()}.json`, JSON.stringify(data, null, 2), 'application/json');
  };
}

// ---------- form ----------
function fieldInput(f, value) {
  const v = value ?? '';
  const name = `name="${f.k}" id="in-${f.k}" ${f.req ? 'required' : ''} ${f.readonly ? 'readonly disabled' : ''}`;
  const ph = f.placeholder ? `placeholder="${esc(f.placeholder)}"` : '';
  switch (f.t) {
    case 'textarea': return `<textarea ${name} rows="3">${esc(v)}</textarea>`;
    case 'date': return `<input type="date" ${name} value="${esc(v)}">`;
    case 'money': case 'number': return `<input type="number" step="any" min="0" ${name} value="${esc(v)}">`;
    case 'email': return `<input type="email" ${name} value="${esc(v)}">`;
    case 'tel': return `<input type="tel" ${name} value="${esc(v)}">`;
    case 'url': return `<input type="text" inputmode="url" ${name} value="${esc(v)}" placeholder="e.g. www.example.com">`;
    case 'select': {
      const opts = [...(DB.lists[f.list] || [])];
      if (v && !opts.includes(v)) opts.push(v);
      return `<select ${name}><option value=""></option>${opts.map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    }
    case 'partner': return `<select ${name}><option value="">Select partner or prospect…</option>${orgOptions(v)}</select>`;
    case 'meeting': {
      const ms = sortRows('meetings', DB.meetings, { k: 'date', dir: -1 });
      return `<select ${name}><option value="">None</option>${ms.map(m =>
        `<option value="${esc(m.id)}" data-partner="${esc(m.partner_id)}" ${m.id === v ? 'selected' : ''}>${esc(`${m.id} · ${fmtDate(m.date)} · ${partnerName(m.partner_id)}`)}</option>`).join('')}</select>`;
    }
    default: return `<input type="text" ${name} value="${esc(v)}" ${ph}>`;
  }
}

let formCtx = null;

function openForm(ent, rec = null, prefill = {}, afterSave = null, title = null) {
  const cfg = SCHEMA[ent];
  if (cfg.fields.some(f => f.t === 'partner' && f.req) && !DB.partners.length) {
    toast('Add a partner first.', true);
    return;
  }
  const values = rec ? { ...rec, ...prefill } : { ...cfg.defaults(), ...prefill };
  formCtx = { ent, id: rec?.id || null, afterSave };
  $('#modal-title').textContent = title || (rec ? `Edit ${cfg.singular} ${rec.id}` : `New ${cfg.singular}`);
  $('#modal-body').innerHTML = cfg.fields.map(f => f.t === 'notes' ? notesBoxHtml(values[f.k]) : `
    <label class="${f.t === 'textarea' || f.hint ? 'full' : ''}" for="in-${f.k}">
      <span>${esc(f.l)}${f.req ? ' <span class="req">*</span>' : ''}</span>
      ${fieldInput(f, values[f.k])}
      ${f.hint ? `<span class="hint" style="text-transform:none;letter-spacing:0;margin:0">${esc(f.hint)}</span>` : ''}
    </label>`).join('');

  // Picking a meeting fills in its partner
  const mSel = $('#in-meeting_id'), pSel = $('#in-partner_id');
  if (pSel) bindNewProspect(pSel);
  if (mSel && pSel) mSel.onchange = () => {
    const pid = mSel.selectedOptions[0]?.dataset.partner;
    if (pid) pSel.value = pid;
  };
  // Marking an action Done stamps the completion date
  const status = $('#in-status'), done = $('#in-completed_on');
  if (ent === 'actions' && status && done) status.onchange = () => {
    if (status.value === 'Done' && !done.value) done.value = todayStr();
  };

  if ($('#in-notes')) {
    $('#mic-btn').onclick = toggleDictation;
    $('#organise-btn').onclick = organiseNotes;
  }

  $('#modal').showModal();
  $('#modal-body').querySelector('input:not([disabled]), select, textarea')?.focus();
}

// "+ New prospect" next to a partner picker: create the company without leaving this form
function bindNewProspect(pSel) {
  const label = pSel.closest('label');
  label.querySelector('span').insertAdjacentHTML('beforeend', '<button type="button" class="link-btn np-link" id="np-open">+ New prospect</button>');
  label.insertAdjacentHTML('afterend', `
    <div class="full np-box" id="np-box" hidden>
      <div class="np-title">New prospect</div>
      <div class="np-fields">
        <input id="np-company" placeholder="Company *" aria-label="Company">
        <input id="np-contact" placeholder="Contact person" aria-label="Contact person">
        <input id="np-email" type="email" placeholder="Email" aria-label="Email">
      </div>
      <div class="np-actions"><button type="button" class="btn small primary" id="np-save">Create prospect</button><button type="button" class="btn small" id="np-cancel">Cancel</button></div>
    </div>`);
  const box = $('#np-box');
  let guess = {};
  $('#np-open').onclick = () => {
    // Prefill from the first outside address among the attendees (e.g. from a calendar invite)
    const others = ($('#in-partner_attendees')?.value || '').split(/[,;\n]/).map(x => x.trim())
      .filter(x => /@/.test(x) && !/@kensara\.in\b/i.test(x));
    guess = prospectGuess(others[0] || '');
    $('#np-company').value = guess.company; $('#np-contact').value = guess.contact; $('#np-email').value = guess.email;
    box.hidden = false; $('#np-open').hidden = true;
    $('#np-company').focus();
  };
  $('#np-cancel').onclick = () => { box.hidden = true; $('#np-open').hidden = false; };
  $('#np-save').onclick = async () => {
    const company = $('#np-company').value.trim();
    if (!company) { $('#np-company').classList.add('invalid'); $('#np-company').focus(); return; }
    const email = $('#np-email').value.trim().toLowerCase();
    const domain = email.split('@')[1] || '';
    const btn = $('#np-save'); btn.disabled = true;
    const saved = await saveRecord('prospects', null, {
      company,
      contact: $('#np-contact').value.trim(),
      email,
      website: guess.website && domain === guess.website ? guess.website : (domain && !FREE_MAIL.test(domain) ? domain : ''),
      prospect_stage: 'In discussion',
      lead_source: 'Meeting',
    });
    btn.disabled = false;
    if (!saved) return;
    // Rebuild the picker so the new prospect is listed, and select it
    pSel.innerHTML = `<option value="">Select partner or prospect…</option>${orgOptions(saved.id)}`;
    pSel.value = saved.id;
    pSel.classList.remove('invalid');
    box.hidden = true; $('#np-open').hidden = false;
  };
}

// ---------- quick notes: type or speak, then organise into the meeting, action items and prospects ----------
function notesBoxHtml(value) {
  return `
    <div class="full notes-box">
      <label for="in-notes"><span>Quick notes</span><span class="notes-sub">Type or speak everything in one go: what was discussed, the conclusion, who will do what by when, and any new companies that came up.</span></label>
      <textarea name="notes" id="in-notes" rows="5" placeholder="e.g. Met Priya from CertPro. They will send their SOC 2 partner deck by Friday. I'll share our pricing next week. Conclusion: we start a referral pilot in November. She mentioned Acme Labs needs ISO 27001 help.">${esc(value ?? '')}</textarea>
      <div class="notes-actions">
        <button type="button" class="btn" id="mic-btn" aria-pressed="false">🎤 Speak</button>
        <select id="mic-lang" aria-label="Language you speak in"><option value="en-IN">English</option><option value="hi-IN">हिन्दी</option></select>
        <button type="button" class="btn primary" id="organise-btn">Organise notes</button>
        <span class="notes-status" id="notes-status" role="status"></span>
      </div>
      <div id="notes-review"></div>
    </div>`;
}

const SpeechRecognitionApi = window.SpeechRecognition || window.webkitSpeechRecognition;
let dictation = null;

function setNotesStatus(text) { if ($('#notes-status')) $('#notes-status').textContent = text; }

function toggleDictation() {
  if (dictation) { dictation.stop(); return; }
  if (!SpeechRecognitionApi) {
    toast("Voice typing isn't available in this browser. Use Chrome or Edge, or the mic on your phone's keyboard.", true);
    return;
  }
  const ta = $('#in-notes'), btn = $('#mic-btn');
  const rec = new SpeechRecognitionApi();
  rec.lang = $('#mic-lang').value;
  rec.continuous = true;
  rec.interimResults = true;
  let text = ta.value ? ta.value.replace(/\s*$/, ' ') : '';
  let keepGoing = true;
  const ctl = { stop() { keepGoing = false; rec.stop(); } };
  rec.onresult = e => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) text += r[0].transcript.trim() + ' ';
      else interim += r[0].transcript;
    }
    ta.value = text + interim;
    ta.scrollTop = ta.scrollHeight;
  };
  rec.onerror = e => {
    if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(e.error)) { keepGoing = false; toast('Allow microphone access to speak your notes.', true); }
    else if (e.error === 'network') { keepGoing = false; toast('Voice typing needs an internet connection.', true); }
  };
  // Browsers end a session after a pause; carry on until the person presses Stop
  rec.onend = () => {
    if (keepGoing && dictation === ctl) { try { rec.start(); return; } catch { /* fall through */ } }
    if (dictation === ctl) dictation = null;
    if (btn.isConnected) { btn.textContent = '🎤 Speak'; btn.classList.remove('recording'); btn.setAttribute('aria-pressed', 'false'); }
    setNotesStatus('');
  };
  dictation = ctl;
  rec.start();
  btn.textContent = '■ Stop';
  btn.classList.add('recording');
  btn.setAttribute('aria-pressed', 'true');
  setNotesStatus('Listening… speak naturally, then press Stop.');
}
$('#modal').addEventListener('close', () => { dictation?.stop(); drawRecorder(); });

let TEAM = [];

async function organiseNotes() {
  dictation?.stop();
  const notes = $('#in-notes').value.trim();
  if (!notes) { toast('Type or speak your notes first.', true); $('#in-notes').focus(); return; }
  const btn = $('#organise-btn');
  btn.disabled = true;
  setNotesStatus('Organising your notes…');
  try {
    const out = await backend.organiseNotes({
      notes,
      meeting: { company: partnerName($('#in-partner_id').value), date: $('#in-date').value, agenda: $('#in-agenda').value },
      lists: { meetingTypes: DB.lists['Meeting Type'] || [], directions: DB.lists['Direction'] || [], categories: DB.lists['Category'] || [] },
      team: TEAM.map(t => t.full_name),
      me: ME.full_name,
      companies: DB.partners.map(p => p.company),
    });
    applyOrganisedNotes(out);
    setNotesStatus('Done. Check the highlighted fields and the list below, then Save.');
  } catch (err) {
    setNotesStatus('');
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

function applyOrganisedNotes(out) {
  let filled = 0;
  for (const [k, v] of Object.entries(out.meeting || {})) {
    const el = $(`#in-${k}`);
    if (!el || !v) continue;
    if (!el.value.trim()) el.value = v;
    else if (el.tagName === 'TEXTAREA' && !el.value.includes(v)) el.value = `${el.value.trim()}\n${v}`;
    else continue;
    el.classList.add('ai-filled');
    filled++;
  }
  const actions = out.action_items || [];
  const prospects = (out.new_prospects || []).filter(p => !DB.partners.some(x => x.company.toLowerCase() === p.company.toLowerCase()));
  const row = (kind, i, inner) => `<div class="review-row"><input type="checkbox" checked data-review="${kind}" data-i="${i}" aria-label="Create this">${inner}</div>`;
  $('#notes-review').innerHTML = `
    <div class="review">
      ${filled ? `<p class="hint">${filled} meeting field${filled > 1 ? 's' : ''} filled in (highlighted below).</p>` : ''}
      <div class="review-head">Action items to create <span class="n">${actions.length}</span></div>
      ${actions.length ? actions.map((a, i) => row('action', i, `
        <input class="r-item" value="${esc(a.item)}" aria-label="Action item">
        <input class="r-owner" value="${esc(a.owner || '')}" placeholder="Owner" aria-label="Owner">
        <input class="r-due" type="date" value="${esc(a.due_date || '')}" aria-label="Due date">
        <input class="r-direction" type="hidden" value="${esc(a.direction || '')}"><input class="r-category" type="hidden" value="${esc(a.category || '')}">`)).join('')
        : '<p class="hint">None found in the notes.</p>'}
      <div class="review-head">New prospects to add <span class="n">${prospects.length}</span></div>
      ${prospects.length ? prospects.map((p, i) => row('prospect', i, `
        <input class="r-company" value="${esc(p.company)}" aria-label="Company">
        <input class="r-contact" value="${esc(p.contact || '')}" placeholder="Contact person" aria-label="Contact person">
        <input class="r-email" type="hidden" value="${esc(p.email || '')}"><input class="r-website" type="hidden" value="${esc(p.website || '')}">
        <input class="r-focus" type="hidden" value="${esc(p.focus_areas || p.why || '')}">
        ${p.why ? `<span class="review-why">${esc(p.why)}</span>` : ''}`)).join('')
        : '<p class="hint">No new companies mentioned.</p>'}
      <p class="hint">Untick anything you don't want. Save creates the meeting and the ticked items together.</p>
    </div>`;
}

/** The ticked rows of the review list, read before the form closes. */
function collectReview() {
  const val = (row, cls) => row.querySelector(cls)?.value.trim() || null;
  const ticked = kind => $$(`#notes-review [data-review="${kind}"]:checked`).map(cb => cb.closest('.review-row'));
  return {
    actions: ticked('action').map(r => ({ item: val(r, '.r-item'), owner: val(r, '.r-owner'), due_date: val(r, '.r-due'), direction: val(r, '.r-direction'), category: val(r, '.r-category') })).filter(a => a.item),
    prospects: ticked('prospect').map(r => ({ company: val(r, '.r-company'), contact: val(r, '.r-contact'), email: val(r, '.r-email'), website: val(r, '.r-website'), focus_areas: val(r, '.r-focus') })).filter(p => p.company),
  };
}

async function createFromNotes(meeting, review) {
  let actions = 0, prospects = 0;
  const problems = [];
  for (const a of review.actions) {
    try {
      DB.actions.push(await backend.insert('actions', {
        ...a, partner_id: meeting.partner_id, meeting_id: meeting.id, date_raised: meeting.date || todayStr(), status: 'Open',
      }));
      actions++;
    } catch (err) { problems.push(err.message); }
  }
  for (const p of review.prospects) {
    if (DB.partners.some(x => x.company.toLowerCase() === p.company.toLowerCase())) continue;
    try {
      DB.partners.push(await backend.insert('partners', {
        ...p, kind: 'prospect', prospect_stage: 'New lead',
        lead_source: `Mentioned in meeting ${meeting.id} with ${partnerName(meeting.partner_id)}`,
      }));
      prospects++;
    } catch (err) { problems.push(err.message); }
  }
  const made = [actions && `${actions} action item${actions > 1 ? 's' : ''}`, prospects && `${prospects} new prospect${prospects > 1 ? 's' : ''}`].filter(Boolean);
  if (problems.length) toast(`Meeting ${meeting.id} saved, but some items failed: ${problems[0]}`, true);
  else if (made.length) toast(`Meeting ${meeting.id} saved with ${made.join(' and ')}`);
  route();
}

$('#modal-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!formCtx) return;
  const { ent, id, afterSave, fromRecording } = formCtx;
  const cfg = SCHEMA[ent];
  const data = {};
  let firstInvalid = null;
  for (const f of cfg.fields) {
    if (f.readonly) continue;
    const el = $(`#in-${f.k}`);
    let v = el.value.trim();
    el.classList.remove('invalid');
    if (f.req && !v) { el.classList.add('invalid'); firstInvalid ||= el; }
    if ((f.t === 'money' || f.t === 'number') && v !== '') v = Number(v);
    data[f.k] = v === '' ? null : v;
  }
  if (firstInvalid) { firstInvalid.focus(); toast('Please fill the required fields.', true); return; }
  const problem = cfg.validate?.(data);
  if (problem) { toast(problem, true); return; }
  if (ent === 'opportunities') data.last_updated = todayStr();
  if ((ent === 'actions' || ent === 'followups') && data.status === 'Done' && !data.completed_on) data.completed_on = todayStr();
  if (ent === 'followups' && !id) data.source = 'manual';
  const review = ent === 'meetings' && $('#notes-review .review') ? collectReview() : null;
  $('#modal-save').disabled = true;
  const saved = await saveRecord(ent, id, data);
  $('#modal-save').disabled = false;
  if (saved) {
    if (fromRecording) { try { localStorage.removeItem(REC_SAVED_KEY); } catch { /* ignore */ } }
    $('#modal').close();
    if (review && (review.actions.length || review.prospects.length)) await createFromNotes(saved, review);
    if (afterSave) afterSave(saved);
    else if (!id) location.hash = `#/${ent}/${saved.id}`;
  }
});

$$('#modal [data-close]').forEach(b => b.onclick = () => $('#modal').close());

async function saveRecord(ent, id, data) {
  try {
    const table = tableOf(ent);
    data = { ...data, ...(SCHEMA[ent].fixed || {}) };
    const saved = id ? await backend.update(table, id, data) : await backend.insert(table, data);
    const list = DB[table];
    const i = list.findIndex(r => r.id === saved.id);
    if (i >= 0) list[i] = saved; else list.push(saved);
    toast(`${SCHEMA[ent].singular} ${saved.id} saved`);
    route();
    return saved;
  } catch (err) {
    toast(err.message, true);
    return null;
  }
}

async function removeRecord(ent, r) {
  if (!confirm(`Delete ${SCHEMA[ent].singular.toLowerCase()} ${r.id}? This cannot be undone.`)) return;
  try {
    const table = tableOf(ent);
    await backend.remove(table, r.id);
    DB[table] = DB[table].filter(x => x.id !== r.id);
    toast(`${r.id} deleted`);
    location.hash = `#/${ent}`;
  } catch (err) { toast(err.message, true); }
}

// ---------- export ----------
function download(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function snoozeFollowup(id, days = 3) {
  const f = DB.followups.find(x => x.id === id);
  const base = f?.due_date && f.due_date > todayStr() ? f.due_date : todayStr();
  return saveRecord('followups', id, { status: 'Snoozed', due_date: addDays(base, days) });
}

function exportCsv(ent) {
  const cfg = SCHEMA[ent];
  const extra = ent === 'actions' ? [OVERDUE_FIELD] : ent === 'followups' ? [FOLLOWUP_SOURCE_FIELD, FOLLOWUP_OVERDUE_FIELD] : [];
  const cols = [ID_FIELD, ...cfg.fields, ...extra];
  const q = v => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const value = (f, r) => (f.t === 'partner' ? partnerName(rawValue(f, r)) : rawValue(f, r));
  const lines = [cols.map(f => q(f.l)).join(','), ...rowsOf(ent).map(r => cols.map(f => q(value(f, r))).join(','))];
  download(`${cfg.label.replace(/\s+/g, '_')}_${todayStr()}.csv`, '﻿' + lines.join('\r\n'), 'text/csv;charset=utf-8');
}

// ---------- router ----------
async function route() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [section = 'dashboard', id] = path.split('/').map(decodeURIComponent);
  const params = new URLSearchParams(query);
  $$('#nav a').forEach(a => a.classList.toggle('active', a.dataset.nav === (section || 'dashboard')));
  setMenu(false);

  const overdue = DB.actions.filter(isOverdue).length;
  $('#nav-overdue').hidden = !overdue;
  $('#nav-overdue').textContent = overdue;
  const dueFu = DB.followups.filter(isDueFollowup).length;
  if ($('#nav-followups')) {
    $('#nav-followups').hidden = !dueFu;
    $('#nav-followups').textContent = dueFu;
  }
  const today = todaysOrgEvents().length;
  $('#nav-today').hidden = !today;
  $('#nav-today').textContent = today;

  if (SCHEMA[section]) id ? renderDetail(section, id) : renderList(section, params);
  else if (section === 'schedule') await renderSchedule(params);
  else if (section === 'settings') await renderSettings();
  else if (section === 'activity') await renderActivity();
  else renderDashboard();
}

// Row clicks, "Add" buttons and schedule actions (delegated)
document.addEventListener('click', e => {
  const t = e.target;
  if (t.closest('a, button, input, select, textarea')) {
    const add = t.closest('[data-add]');
    if (add) openForm(add.dataset.add, null, JSON.parse(add.dataset.prefill || '{}'));
    const quick = t.closest('[data-quick]');
    if (quick) openForm(quick.dataset.quick);
    const rec = t.closest('[data-record-event], #rec-start');
    if (rec) startRecording(rec.dataset.recordEvent ? DB.events.find(ev => ev.id === rec.dataset.recordEvent) : null);
    const logEv = t.closest('[data-log-event]');
    if (logEv) logMeetingFromEvent(DB.events.find(ev => ev.id === logEv.dataset.logEvent));
    const dismiss = t.closest('[data-dismiss-event]');
    if (dismiss) updateEvent(dismiss.dataset.dismissEvent, { status: 'dismissed' });
    const newProspect = t.closest('[data-prospect-event]');
    if (newProspect) addProspectFromEvent(DB.events.find(ev => ev.id === newProspect.dataset.prospectEvent));
    const restore = t.closest('[data-restore-event]');
    if (restore) updateEvent(restore.dataset.restoreEvent, { status: 'confirmed' });
    const fuDone = t.closest('[data-fu-done]');
    if (fuDone) saveRecord('followups', fuDone.dataset.fuDone, { status: 'Done', completed_on: todayStr() });
    const fuSnooze = t.closest('[data-fu-snooze]');
    if (fuSnooze) snoozeFollowup(fuSnooze.dataset.fuSnooze, Number(fuSnooze.dataset.days) || 3);
    const fuDismiss = t.closest('[data-fu-dismiss]');
    if (fuDismiss) saveRecord('followups', fuDismiss.dataset.fuDismiss, { status: 'Dismissed' });
    return;
  }
  const row = t.closest('tr[data-href]');
  if (row) location.hash = row.dataset.href;
});
document.addEventListener('change', e => {
  const sel = e.target.closest('[data-assign]');
  if (sel && sel.value) updateEvent(sel.dataset.assign, { partner_id: sel.value, partner_locked: true });
});

// Phone menu: the sidebar slides in over a backdrop; tap outside or press Esc to close
const setMenu = open => { $('#sidebar').classList.toggle('open', open); document.body.classList.toggle('menu-open', open); };
$('#menu-btn').onclick = () => setMenu(!$('#sidebar').classList.contains('open'));
$('#backdrop').onclick = () => setMenu(false);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#sidebar').classList.contains('open')) setMenu(false); });
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });

// ---------- auth + boot ----------
// The signed-in person's row in team_members (supabase/team.sql)
let ME = { full_name: '', can_sync: false };

function showLogin(message) {
  $('#shell').hidden = true;
  $('#login').hidden = false;
  $('#login-error').hidden = !message;
  $('#login-error').textContent = message || '';
  $('#login-email').focus();
}

$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = e.target.querySelector('button');
  btn.disabled = true;
  try {
    await backend.signIn($('#login-email').value.trim(), $('#login-password').value);
    $('#login-password').value = '';
    await boot();
  } catch (err) {
    showLogin(err.message);
  } finally {
    btn.disabled = false;
  }
});

$('#signout-btn').onclick = async () => { await backend.signOut(); showLogin(); };

async function boot() {
  if (!backend) {
    document.body.innerHTML = '<div class="login"><div class="login-card"><img class="login-logo" src="brand/kensara-logo.png" alt="Kensara"><div class="login-title">Partner CRM</div><p class="login-sub">Not configured: set SUPABASE_URL and SUPABASE_ANON_KEY (see SETUP.md).</p></div></div>';
    return;
  }
  const session = await backend.session();
  if (!session) return showLogin();
  try {
    const me = await backend.me(session.user?.email || '');
    if (!me) {
      await backend.signOut();
      return showLogin('This account is not on the CRM team. Ask Prince to add you.');
    }
    ME = me;
    $('#user-email').textContent = me.full_name;
    $('#user-email').title = session.user.email;
    TEAM = await backend.team().catch(() => []);
    const data = await backend.loadAll();
    DB = { ...DB, ...data, lists: Object.fromEntries(data.lists.map(l => [l.name, l.items])) };
    await loadEvents(todayStr(-7), todayStr(60));
  } catch (err) {
    return showLogin(err.message);
  }
  $('#login').hidden = true;
  $('#shell').hidden = false;
  await registerServiceWorker();
  refreshPushSubscription();
  drawRecorder();
  window.postMessage({ source: 'partner-crm', type: 'ready' }, location.origin);   // the recorder extension may have a transcript waiting
  await route();
}

// Refresh the mail schedule every 5 minutes while the tab is open
setInterval(async () => {
  if ($('#shell').hidden || document.hidden || $('#modal').open) return;
  await loadEvents(eventsRange.from || todayStr(-7), eventsRange.to || todayStr(60));
  const section = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0] || 'dashboard';
  if (section === 'schedule' || section === 'dashboard') route();
}, 5 * 60 * 1000);

boot();
