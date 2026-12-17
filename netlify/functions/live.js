// Today's GMV as it comes in: adds up today's TikTok orders (near real time, unlike LIVE analytics,
// which run a day or two behind). Read-only: nothing is written to Airtable, so polling is free.
const { json, authed, ttCall, ttTokens, today, addDays } = require('../lib/shared');
const TZ = process.env.TZ_NAME || 'America/New_York';

const parts = ms => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
};

async function ordersFor(day, t, started = Date.now()) {
  // Pull a window wide enough to cover the whole local day, then keep that day's orders
  const ge = Math.floor(Date.parse(day + 'T00:00:00Z') / 1000) - 6 * 3600;
  const lt = Math.min(Math.floor(Date.now() / 1000) + 60, Math.floor(Date.parse(addDays(day, 1) + 'T00:00:00Z') / 1000) + 14 * 3600);
  const out = []; let pageToken = '';
  do {
    const q = { shop_cipher: t.shopCipher, page_size: '100' };
    if (pageToken) q.page_token = pageToken;
    const d = await ttCall('POST', '/order/202309/orders/search', q, { create_time_ge: ge, create_time_lt: lt }, t.accessToken);
    out.push(...(d.orders || []));
    pageToken = d.next_page_token || '';
  } while (pageToken && out.length < 4000 && Date.now() - started < 8000);  // stay under Netlify's 10s limit
  return out.filter(o => o.status !== 'UNPAID').map(o => {
    const p = o.payment || {}, ms = Number(o.create_time) * 1000;
    const tax = p.tax != null ? Number(p.tax) : Number(p.product_tax || 0) + Number(p.shipping_fee_tax || 0);
    return { ...parts(ms), ms, gmv: Number(p.total_amount || 0) - tax, cancelled: o.status === 'CANCELLED' };
  }).filter(o => o.day === day);
}

const r2 = n => Math.round(n * 100) / 100;

exports.handler = async (event) => {
  if (!authed(event)) return json(401, { error: 'Unauthorized' });
  try {
    const t = await ttTokens();
    const day = today(), now = Date.now(), nowMin = parts(now).min;
    // ?compare=1: only the same weekday last week, up to this time of day (a separate call keeps each one fast)
    if (event.queryStringParameters?.compare) {
      const prevDay = addDays(day, -7), prev = await ordersFor(prevDay, t);
      return json(200, { compare: { date: prevDay, gmvByNow: r2(prev.filter(o => o.min <= nowMin).reduce((a, o) => a + o.gmv, 0)), gmvTotal: r2(prev.reduce((a, o) => a + o.gmv, 0)) } });
    }
    const list = await ordersFor(day, t);
    const hourly = Array.from({ length: 24 }, (_, h) => ({ hour: h, gmv: 0, orders: 0 }));
    let gmv = 0, lastHour = 0, lastAt = 0;
    for (const o of list) {
      gmv += o.gmv; hourly[Math.floor(o.min / 60)].gmv += o.gmv; hourly[Math.floor(o.min / 60)].orders++;
      if (now - o.ms <= 3600e3) lastHour += o.gmv;
      lastAt = Math.max(lastAt, o.ms);
    }
    const body = {
      date: day, now: new Date(now).toISOString(), nowMin,
      gmv: r2(gmv), orders: list.filter(o => !o.cancelled).length, lastHourGmv: r2(lastHour),
      lastOrderAt: lastAt ? new Date(lastAt).toISOString() : null,
      hourly: hourly.map(h => ({ ...h, gmv: r2(h.gmv) })),
      // every order today as [time ms, GMV, 1 if not cancelled] so the page can total each break
      ticks: list.map(o => [o.ms, r2(o.gmv), o.cancelled ? 0 : 1]).sort((a, b) => a[0] - b[0])
    };
    return json(200, body);
  } catch (e) {
    return json(200, { error: e.message });
  }
};
