// Breaks one TikTok payout (statement) down by the day each order was placed.
// A statement has ~2,000 transactions, so this works in chunks: call again with the returned
// page_token and carry until done. Finished breakdowns never change, so they're saved
// (Settings key payout_breakdowns) and served from there afterwards.
//
// GET                         -> { breakdowns: { [statementId]: {...} } }   (saved ones)
// GET ?statement=ID[&page_token=..&carry=..]  -> { done, page_token, carry } or { done: true, breakdown }
const { json, authed, ttCall, ttTokens, getKV, setKV } = require('../lib/shared');
const TZ = process.env.TZ_NAME || 'America/New_York';
const KEY = 'payout_breakdowns', KEEP = 90;
const dayOf = s => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Number(s) * 1000));
const r2 = n => Math.round(n * 100) / 100;

exports.handler = async (event) => {
  if (!authed(event)) return json(401, { error: 'Unauthorized' });
  try {
    const q = event.queryStringParameters || {};
    const saved = (await getKV(KEY))?.value || {};
    if (!q.statement) return json(200, { breakdowns: saved });
    if (saved[q.statement]) return json(200, { done: true, breakdown: saved[q.statement] });

    const t = await ttTokens(), started = Date.now();
    // carry: { days: { date: { orders, amount, held, released } }, sumA, sumB, n }
    const c = q.carry ? JSON.parse(Buffer.from(q.carry, 'base64').toString()) : { days: {}, sumA: 0, sumB: 0, n: 0 };
    let page = q.page_token || '', head = null;
    do {
      const query = { shop_cipher: t.shopCipher, page_size: '100', sort_field: 'order_create_time' };
      if (page) query.page_token = page;
      const d = await ttCall('GET', `/finance/202501/statements/${encodeURIComponent(q.statement)}/statement_transactions`, query, null, t.accessToken);
      head = d;
      for (const x of d.transactions || []) {
        const day = x.order_create_time ? dayOf(x.order_create_time) : 'other';
        const s = Number(x.settlement_amount || 0), r = Number(x.reserve_amount || 0);
        const g = (c.days[day] ||= { orders: 0, amount: 0, alt: 0, held: 0, released: 0 });
        g.alt += s + r; c.sumB += s + r;   // second way of counting, in case releases carry both amounts
        if (x.type === 'RESERVE') {
          // a release of reserve held earlier on this order
          g.released += s; c.sumA += s; g.amount += s;
        } else {
          if (x.type === 'ORDER') g.orders++;
          if (r < 0) g.held += -r;
          g.amount += s + r; c.sumA += s + r;
        }
        c.n++;
      }
      page = d.next_page_token || '';
    } while (page && Date.now() - started < 7000);

    if (page) return json(200, { done: false, page_token: page, carry: Buffer.from(JSON.stringify(c)).toString('base64'), progress: c.n, total: head?.total_count || null });

    const payable = Number(head?.payable_amount || 0);
    // use whichever way of counting adds up to the payout
    const useAlt = Math.abs(c.sumA - payable) >= 0.05 && Math.abs(c.sumB - payable) < 0.05;
    const days = Object.entries(c.days).map(([date, v]) => ({ date, orders: v.orders, amount: r2(useAlt ? v.alt : v.amount), held: r2(v.held), released: r2(v.released) }))
      .sort((a, b) => b.date.localeCompare(a.date));
    const breakdown = {
      statement: q.statement, statementDate: head?.create_time ? dayOf(head.create_time) : null,
      payable: r2(payable), settled: r2(Number(head?.total_settlement_amount || 0)), reserve: r2(Number(head?.total_reserve_amount || 0)),
      transactions: c.n, days,
      // the per-day amounts should add up to what was paid to the bank; say so if they don't
      checks: Math.abs((useAlt ? c.sumB : c.sumA) - payable) < 0.05, counted: r2(useAlt ? c.sumB : c.sumA)
    };
    const next = { ...saved, [q.statement]: breakdown };
    const ids = Object.keys(next).sort((a, b) => (next[b].statementDate || '').localeCompare(next[a].statementDate || ''));
    ids.slice(KEEP).forEach(id => delete next[id]);
    await setKV(KEY, next);
    return json(200, { done: true, breakdown });
  } catch (e) { return json(200, { error: e.message }); }
};
