// TikTok's actual reserve: for each payout, what TikTok settled minus what it sent to the bank.
// Positive = held in reserve that day; negative = earlier reserve released. Read-only.
const { json, authed, ttCall, ttTokens } = require('../lib/shared');
const TZ = process.env.TZ_NAME || 'America/New_York';
const dayOf = s => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(s * 1000));
const r2 = n => Math.round(n * 100) / 100;

async function all(path, key, query, t, timeField) {
  const out = []; let page = '';
  do {
    const q = { shop_cipher: t.shopCipher, page_size: '100', sort_field: timeField, ...query };
    if (page) q.page_token = page;
    const d = await ttCall('GET', path, q, null, t.accessToken);
    out.push(...(d[key] || []));
    page = d.next_page_token || '';
  } while (page && out.length < 2000);
  return out;
}

exports.handler = async (event) => {
  if (!authed(event)) return json(401, { error: 'Unauthorized' });
  try {
    const t = await ttTokens();
    // Default: since Jul 1, 2026 (as far back as the shop's statements go), so the running balance is complete
    const since = Math.floor(Date.parse((event.queryStringParameters?.since || '2026-07-01') + 'T00:00:00Z') / 1000);
    const until = Math.floor(Date.now() / 1000) + 86400;
    const [statements, payments] = await Promise.all([
      all('/finance/202309/statements', 'statements', { statement_time_ge: String(since), statement_time_lt: String(until) }, t, 'statement_time'),
      all('/finance/202309/payments', 'payments', { create_time_ge: String(since - 7 * 86400), create_time_lt: String(until) }, t, 'create_time')
    ]);
    const pay = Object.fromEntries(payments.map(p => [p.id, p]));
    // A payout can cover more than one statement: total them, and date the difference to the latest one
    const groups = {};
    for (const s of statements) {
      if (!s.payment_id || s.payment_status !== 'PAID' || !pay[s.payment_id]) continue;
      const g = (groups[s.payment_id] ||= { settled: 0, time: 0, ids: [], revenue: 0 });
      g.ids.push(s.id); g.revenue += Number(s.revenue_amount || 0);
      g.settled += Number(s.settlement_amount || 0);
      g.time = Math.max(g.time, Number(s.statement_time));
    }
    const days = {}, payouts = [];
    for (const [id, g] of Object.entries(groups)) {
      const p = pay[id], paid = Number(p.amount?.value ?? p.settlement_amount?.value ?? 0);
      const diff = g.settled - paid, d = (days[dayOf(g.time)] ||= { held: 0, released: 0, settled: 0, paid: 0 });
      d.settled += g.settled; d.paid += paid;
      if (diff > 0) d.held += diff; else d.released += -diff;
      payouts.push({ date: dayOf(g.time), statements: g.ids, revenue: r2(g.revenue), settled: r2(g.settled), paid: r2(paid), held: r2(Math.max(diff, 0)), released: r2(Math.max(-diff, 0)), paidAt: p.paid_time ? new Date(Number(p.paid_time) * 1000).toISOString() : null });
    }
    payouts.sort((a, b) => b.date.localeCompare(a.date));
    const list = Object.entries(days).sort(([a], [b]) => a.localeCompare(b))
      .map(([date, v]) => ({ date, held: r2(v.held), released: r2(v.released), settled: r2(v.settled), paid: r2(v.paid) }));
    const pending = statements.filter(s => s.payment_status !== 'PAID').reduce((a, s) => a + Number(s.settlement_amount || 0), 0);
    return json(200, {
      since: dayOf(since), days: list, payouts,
      balance: r2(list.reduce((a, d) => a + d.held - d.released, 0)),
      pendingPayout: r2(pending)
    });
  } catch (e) { return json(200, { error: e.message, days: [] }); }
};
