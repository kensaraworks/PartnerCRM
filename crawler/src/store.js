// Writes crawler results to Supabase (service-role key; bypasses RLS).
import { createClient } from '@supabase/supabase-js';

const NEAR_MS = 15 * 60 * 1000;

export function createStore({ url, key }) {
  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const must = ({ data, error }) => { if (error) throw new Error(`Supabase: ${error.message}`); return data; };

  async function nearby(row) {
    const t = new Date(row.starts_at).getTime();
    return must(await sb.from('scheduled_events').select('id, source, source_key, partner_id, meeting_link, logged_meeting_id')
      .gte('starts_at', new Date(t - NEAR_MS).toISOString()).lte('starts_at', new Date(t + NEAR_MS).toISOString())
      .neq('source_key', row.source_key));
  }
  const sameMeeting = (a, b) => (a.partner_id && a.partner_id === b.partner_id) || (a.meeting_link && a.meeting_link === b.meeting_link);

  return {
    async partners() {
      return must(await sb.from('partners').select('id, kind, company, website, email, email_domains, prospect_stage, agreement_status, partner_locked, owner, last_email_at, last_inbound_at, last_outbound_at, nda_signed_on, partner_since, created_at'));
    },
    async snapshot() {
      const [partners, meetings, actions, events, followups] = await Promise.all([
        sb.from('partners').select('id, kind, company, website, email, email_domains, prospect_stage, agreement_status, partner_locked, owner, last_email_at, last_inbound_at, last_outbound_at, nda_signed_on, partner_since, created_at'),
        sb.from('meetings').select('id, partner_id, date, next_meeting_date, owner'),
        sb.from('actions').select('id, partner_id, date_raised, status'),
        sb.from('scheduled_events').select('id, partner_id, starts_at, status'),
        sb.from('followups').select('id, partner_id, meeting_id, status, source, rule_key, due_date'),
      ]).then(list => list.map(must));
      return { partners, meetings, actions, events, followups };
    },
    async createPartner(row) {
      return must(await sb.from('partners').insert(row).select('id, kind, company, website, email, email_domains, prospect_stage, agreement_status, partner_locked, owner, last_email_at, last_inbound_at, last_outbound_at, nda_signed_on, partner_since, created_at').single());
    },
    async updatePartner(id, patch) {
      return must(await sb.from('partners').update(patch).eq('id', id).select('id, kind, company, website, email, email_domains, prospect_stage, agreement_status, partner_locked, owner, last_email_at, last_inbound_at, last_outbound_at, nda_signed_on, partner_since, created_at').single());
    },
    async createFollowup(row) {
      const { data, error } = await sb.from('followups').insert(row).select('id, partner_id, rule_key, status').single();
      if (error) {
        if (error.code === '23505') return null; // already open for this rule_key
        throw new Error(`Supabase: ${error.message}`);
      }
      return data;
    },
    async updateFollowup(id, patch) {
      return must(await sb.from('followups').update(patch).eq('id', id).select('id, status').single());
    },
    async getState(key) {
      return must(await sb.from('crawler_state').select('value').eq('key', key).maybeSingle())?.value || null;
    },
    async setState(key, value) {
      must(await sb.from('crawler_state').upsert({ key, value }));
    },
    /** Deletes state entries under a prefix not updated since `before` (old AI answers). */
    async pruneState(prefix, before) {
      must(await sb.from('crawler_state').delete().like('key', `${prefix}%`).lt('updated_at', before.toISOString()));
    },
    async startRun(job = 'schedule') {
      // A run that GitHub cancelled never finished; don't leave it showing as "running"
      must(await sb.from('crawl_runs').update({ status: 'error', finished_at: new Date().toISOString(), error: 'Run was cancelled or timed out' })
        .eq('job', job).eq('status', 'running').lt('started_at', new Date(Date.now() - 20 * 60 * 1000).toISOString()));
      return must(await sb.from('crawl_runs').insert({ status: 'running', job }).select('id').single()).id;
    },
    async finishRun(id, stats, error) {
      const extra = stats.extra || null;
      must(await sb.from('crawl_runs').update({
        finished_at: new Date().toISOString(), status: error ? 'error' : 'ok', error: error ? String(error).slice(0, 1000) : null,
        emails_scanned: stats.scanned, ai_calls: stats.aiCalls || 0, events_upserted: stats.upserted || 0,
        ...(extra ? { stats: extra } : {}),
      }).eq('id', id));
    },

    /** Upsert one event without undoing what people changed in the CRM. Returns true if written. */
    async saveEvent(row) {
      row = { ...row };
      const existing = must(await sb.from('scheduled_events').select('id, partner_locked, status').eq('source_key', row.source_key).maybeSingle());
      if (existing?.partner_locked) delete row.partner_id;
      if (existing?.status === 'dismissed' && row.status !== 'cancelled') delete row.status;

      if (!existing) {
        const near = (await nearby(row)).filter(n => sameMeeting(n, row));
        // A text email about a meeting we already have from an invite: skip it
        if (row.source === 'email-ai' && near.length) return false;
        // An invite for a meeting we earlier guessed from text: replace the guess
        if (row.source === 'invite') {
          const guesses = near.filter(n => n.source === 'email-ai' && !n.logged_meeting_id).map(n => n.id);
          if (guesses.length) must(await sb.from('scheduled_events').delete().in('id', guesses));
        }
      }
      must(await sb.from('scheduled_events').upsert(row, { onConflict: 'source_key' }));
      return true;
    },

    /** Cancel every stored occurrence of an invite series (key `ics:<uid>` or `ics:<uid>:<occurrence>`). */
    async cancelSeries(key) {
      const escaped = key.replace(/[\\%_]/g, m => `\\${m}`);
      must(await sb.from('scheduled_events').update({ status: 'cancelled' }).eq('source_key', key));
      must(await sb.from('scheduled_events').update({ status: 'cancelled' }).like('source_key', `${escaped}:%`));
    },
  };
}
