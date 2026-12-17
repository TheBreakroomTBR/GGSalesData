// Orders for one day, small enough to poll every minute. The page keeps the day's orders and only asks
// for what's new: ?since=<unix seconds> returns orders created from then on (the page re-asks for the
// last 20 minutes, so orders that get paid or cancelled after they're placed are picked up).
// GET ?date=YYYY-MM-DD[&since=unix][&page_token=..]
//   -> { date, past, orders: [[id, createdMs, gmv, paid 1/0]], page_token | null }
// One call stops after ~7s and hands back page_token; the page calls again with it until it's null.
// Read-only; nothing is written to Airtable.
const { json, authed, ttCall, ttTokens, today, addDays, orderPaid, orderGmv } = require('../lib/shared');
const TZ = process.env.TZ_NAME || 'America/New_York';
const dayOf = ms => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const r2 = n => Math.round(n * 100) / 100;

exports.handler = async (event) => {
  if (!authed(event)) return json(401, { error: 'Unauthorized' });
  try {
    const q = event.queryStringParameters || {}, t0 = today();
    const day = /^\d{4}-\d{2}-\d{2}$/.test(q.date || '') && q.date <= t0 ? q.date : t0;
    // a window wide enough to cover the whole local day; orders outside the day are dropped below
    let ge = Math.floor(Date.parse(day + 'T00:00:00Z') / 1000) - 6 * 3600;
    const lt = Math.min(Math.floor(Date.now() / 1000) + 60, Math.floor(Date.parse(addDays(day, 1) + 'T00:00:00Z') / 1000) + 14 * 3600);
    if (Number(q.since) > ge) ge = Math.floor(Number(q.since));

    const t = await ttTokens(), started = Date.now(), out = [];
    let page = q.page_token || '';
    do {
      const query = { shop_cipher: t.shopCipher, page_size: '100' };
      if (page) query.page_token = page;
      const d = await ttCall('POST', '/order/202309/orders/search', query, { create_time_ge: ge, create_time_lt: lt }, t.accessToken);
      for (const o of d.orders || []) {
        const ms = Number(o.create_time) * 1000;
        if (dayOf(ms) !== day) continue;
        out.push([o.id, ms, r2(orderGmv(o)), orderPaid(o) ? 1 : 0]);
      }
      page = d.next_page_token || '';
    } while (page && Date.now() - started < 7000);

    return json(200, { date: day, past: day < t0, orders: out, page_token: page || null });
  } catch (e) {
    return json(200, { error: e.message });
  }
};
