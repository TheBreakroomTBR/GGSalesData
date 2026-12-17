// Counts helmets opened per day, per breaker, from the helmet hits site.
// Every hit = one box opened. "Hit By" on each hit says which breaker opened it.
//
// Best source: the hits site's own public feed (HITS_SITE_URL), because it includes archived hits
// that have been moved out of Airtable. Fallback: read the TBR Hits Airtable base directly.
const { json, authed } = require('../lib/shared');
const SITE = (process.env.HITS_SITE_URL || '').replace(/\/+$/, '');
const BASE = process.env.HITS_BASE_ID || 'appuDnWUowDEF4XtB';
const TABLE = process.env.HITS_TABLE || 'Hits';
const TOKEN = () => process.env.HITS_AIRTABLE_TOKEN || process.env.AIRTABLE_TOKEN;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fromSite() {
  const r = await fetch(`${SITE}/.netlify/functions/account`, { headers: { accept: 'application/json' } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !Array.isArray(d.hits)) throw new Error(`Hits site returned ${r.status}. Check HITS_SITE_URL.`);
  return d.hits.map(h => ({ date: h.date, hitBy: h.hitBy, product: h.product, created: h.created, breakNo: h.breakNo, team: h.team, helmet: h.helmet }));
}

async function fromAirtable() {
  const out = []; let offset;
  do {
    const q = new URLSearchParams({ pageSize: '100' });
    ['Break Date', 'Product', 'Hit By', 'Break #', 'Team', 'Helmet'].forEach(f => q.append('fields[]', f));
    if (offset) q.set('offset', offset);
    const r = await fetch(`https://api.airtable.com/v0/${BASE}/${encodeURIComponent(TABLE)}?${q}`, { headers: { Authorization: `Bearer ${TOKEN()}` } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 403 || r.status === 404
      ? `Can't read the hits site's Airtable (${r.status}). Set HITS_SITE_URL, or give the Airtable token access to the TBR Hits base.`
      : `Hits site Airtable ${r.status}: ${d.error?.message || d.error?.type || 'error'}`);
    out.push(...d.records.map(x => ({ date: x.fields['Break Date'], hitBy: x.fields['Hit By'], product: x.fields.Product, created: x.createdTime, breakNo: x.fields['Break #'], team: x.fields.Team, helmet: x.fields.Helmet })));
    offset = d.offset;
    if (offset) await sleep(210);
  } while (offset);
  return out;
}

exports.handler = async (event) => {
  if (!authed(event)) return json(401, { error: 'Unauthorized' });
  try {
    const hits = SITE ? await fromSite() : await fromAirtable();
    const days = {};
    for (const h of hits) {
      const date = String(h.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const breaker = String(h.hitBy || '').trim(), product = String(h.product || '').trim();
      const d = (days[date] ||= { date, total: 0, cells: {} });
      const row = (d.cells[breaker] ||= {});
      row[product] = (row[product] || 0) + 1;
      d.total++;
    }
    // Each hit of the last two days with the time it was logged, to line up sales with each break
    // ?date=YYYY-MM-DD returns that day's hits instead
    const qd = event.queryStringParameters?.date, one = /^\d{4}-\d{2}-\d{2}$/.test(qd || '') ? qd : null;
    const since = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
    const recent = hits.filter(h => (one ? String(h.date || '').slice(0, 10) === one : String(h.date || '') >= since) && h.created)
      .map(h => ({ date: String(h.date).slice(0, 10), created: h.created, breakNo: h.breakNo ?? null, hitBy: h.hitBy || '', team: h.team || '', helmet: h.helmet || '', product: h.product || '' }));
    return json(200, { recent, days: Object.values(days).sort((a, b) => a.date.localeCompare(b.date)), hasBreaker: true, source: SITE ? 'site' : 'airtable' });
  } catch (e) {
    return json(200, { days: [], error: e.message });
  }
};
