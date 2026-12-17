// When sales closed for each break (Break Cutoffs table). Orders up to a break's cutoff count toward it.
// GET ?date=YYYY-MM-DD -> { cutoffs: { "5": "2026-12-17T15:04:00.000Z", ... } }
// POST { date, n, closedAt }   (closedAt null or "" removes it, so the helmet's logged time is used again)
const { json, authed, at } = require('../lib/shared');
const T = encodeURIComponent(process.env.AIRTABLE_CUTOFFS_TABLE || 'Break Cutoffs');
const okDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

async function find(key) {
  const q = new URLSearchParams({ filterByFormula: `{Key}='${key}'`, pageSize: '1' });
  return (await at(`${T}?${q}`)).records?.[0] || null;
}

exports.handler = async (event) => {
  if (!authed(event)) return json(401, { error: 'Unauthorized' });
  try {
    if (event.httpMethod === 'GET') {
      const date = event.queryStringParameters?.date;
      if (!okDate(date)) return json(400, { error: 'date=YYYY-MM-DD required' });
      try {
        const q = new URLSearchParams({ filterByFormula: `{Date}='${date}'`, pageSize: '100' });
        const d = await at(`${T}?${q}`);
        return json(200, { cutoffs: Object.fromEntries((d.records || []).filter(r => r.fields.Break && r.fields['Closed At']).map(r => [String(r.fields.Break), r.fields['Closed At']])) });
      } catch (e) { return json(200, { cutoffs: {}, missing: true, error: e.message }); }
    }
    if (event.httpMethod === 'POST') {
      const b = JSON.parse(event.body || '{}'), n = Math.round(Number(b.n));
      if (!okDate(b.date) || !(n >= 1)) return json(400, { error: 'date and break number required' });
      const key = `${b.date}#${n}`, rec = await find(key);
      if (!b.closedAt) {
        if (rec) await at(`${T}/${rec.id}`, { method: 'DELETE' });
        return json(200, { ok: true });
      }
      const iso = new Date(b.closedAt).toISOString();
      const fields = { Key: key, Date: b.date, Break: n, 'Closed At': iso };
      if (rec) await at(T, { method: 'PATCH', body: JSON.stringify({ records: [{ id: rec.id, fields }] }) });
      else await at(T, { method: 'POST', body: JSON.stringify({ records: [{ fields }] }) });
      return json(200, { ok: true, closedAt: iso });
    }
    return json(405, { error: 'Method not allowed' });
  } catch (e) { return json(500, { error: e.message }); }
};
