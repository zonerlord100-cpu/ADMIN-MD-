// lib/sage/feed.js — ONE place that gives SAGE everything the SMC v4.9 engine needs:
//   candles  → Twelve Data (td.js) first; TradingView's chart feed (tv.js) only as an emergency backup if Twelve Data is down / has no key / lacks the pair
//   news     → economic calendar, converted to the engine's format  [{ time (sec), impact, currency, title }] + the time the feed was read
//   spread   → live quote from the broker bridge when connected (broker.js), else a typical spread per pair (env SAGE_SPREAD_<KEY> overrides)
//   engineOpts(ins) → everything analyze() needs (news, spread, symbol, off-session allowed because SAGE trades all sessions)
'use strict';
const tv = require('./tv');
const td = require('./td');

const MS15 = 900000, MS60 = 3600000;
const bar = new Map();           // "key|tf" -> { at, list, src }
const inflight = new Map();

// newest moment a candle of this size could have closed (+ a few seconds for the provider to publish it)
const boundary = (ms, size) => Math.floor(ms / size) * size + 4000;
const fresh = (e, size) => e && e.at >= boundary(Date.now(), size) && e.list.length > 40;

// forex / gold / indices do not trade from Friday 22:00 UTC to Sunday 22:00 UTC — no new candle can exist, so nothing is fetched
const CRYPTO = /^(BTC|ETH|SOL|XRP|LTC|BNB|DOGE|ADA)/;
function marketClosed(ins) {
  if (CRYPTO.test(String(ins.key || '').toUpperCase())) return false;
  const d = new Date(), day = d.getUTCDay(), h = d.getUTCHours();
  return day === 6 || (day === 5 && h >= 22) || (day === 0 && h < 22);
}
// the same provider message is printed at most once per half hour, so a dead key cannot flood the console every cycle
const loggedAt = new Map();
const logOnce = (msg) => { const t = loggedAt.get(msg) || 0; if (Date.now() - t > 30 * 60000) { loggedAt.set(msg, Date.now()); console.log(msg); } };

async function load(ins, tf) {
  const key = `${ins.key}|${tf}`, size = tf === '15' ? MS15 : MS60;
  const hit = bar.get(key);
  if (fresh(hit, size)) return hit;
  if (hit && hit.list.length > 40 && marketClosed(ins)) return hit;              // market shut: keep what we have, spend nothing
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    let list = null, src = null, err = null;
    const sym = td.symbolFor(ins);
    if (sym && td.enabled() && td.pool.readyCount() > 0) {          // every Twelve Data key resting → go straight to the free backup, no wasted call
      try { list = await td.series(sym, tf === '15' ? '15min' : '1h', tf === '15' ? 300 : 260); src = 'twelvedata'; }
      catch (e) { err = e; logOnce(`[SAGE] Twelve Data: ${String(e.message).slice(0, 90)}`); }
    }
    if (!list || list.length < 40) {
      try { const c = await tv.getCandles(ins); list = c && c[tf]; src = 'tradingview'; } catch (e) { err = err || e; }
    }
    if (!list || !list.length) { if (hit && Date.now() - hit.at < 3 * size) return hit; throw err || new Error('no candles'); }
    const e = { at: Date.now(), list, src };
    bar.set(key, e);
    return e;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// → { '15': [...], '60': [...], src }
async function getCandles(ins) {
  const [a, b] = await Promise.all([load(ins, '15'), load(ins, '60')]);
  return { '15': a.list, '60': b.list, src: a.src === b.src ? a.src : `${a.src}+${b.src}` };
}

// last known price: the newest candle (cheap, no extra request)
async function getPrice(ins) {
  try {
    const sym = td.symbolFor(ins);
    if (sym && td.enabled()) { const p = await td.price(sym); if (Number.isFinite(p)) return p; }
  } catch { /* fall through */ }
  const s = await tv.fetchSnapshot(ins.tv).catch(() => null);
  if (s && Number.isFinite(s.price)) return s.price;
  try { const c = await getCandles(ins); const l = c['15'][c['15'].length - 1]; return l ? l.c : null; } catch { return null; }
}

// ── news ──
const CUR = { US: 'USD', EU: 'EUR', DE: 'EUR', FR: 'EUR', IT: 'EUR', ES: 'EUR', GB: 'GBP', UK: 'GBP', JP: 'JPY', CH: 'CHF', CA: 'CAD', AU: 'AUD', NZ: 'NZD', CN: 'CNY' };
const news = new Map();            // cal key -> { at (feed read time), list }
async function getNews(ins) {
  const k = (ins.cal || ['US']).join();
  const hit = news.get(k);
  if (hit && Date.now() - hit.at < 5 * 60000) return hit;
  try {
    const raw = await tv.getNews(ins, 0);                                    // medium AND high impact
    const list = raw.map(e => ({ time: Math.floor(e.at / 1000), impact: e.importance >= 1 ? 'high' : 'medium', currency: CUR[e.country] || e.country || '', title: e.title }));
    if (!list.length) list.push({ time: Math.floor(Date.now() / 1000) + 172800, impact: 'low', currency: 'USD', title: 'calendar read OK, nothing high/medium ahead' });   // the engine treats an EMPTY list as 'no data'
    const e = { at: Date.now(), list }; news.set(k, e); return e;
  } catch (err) {
    console.log('[SAGE] news feed failed:', err && err.message);
    return hit || { at: null, list: [] };                                   // no timestamp → the engine blocks (fail-closed), by design
  }
}

// ── spread (price units) ──
const SPREAD = { XAUUSD: 0.25, XAGUSD: 0.03, BTCUSD: 20, ETHUSD: 2, EURUSD: 0.00008, GBPUSD: 0.0001, USDJPY: 0.01, USDCAD: 0.0001, AUDUSD: 0.00009, US30: 2.5, NAS100: 1.5 };
function spreadFor(ins, live) {
  if (live && Number.isFinite(live.spread) && live.spread >= 0) return { spread: live.spread, src: 'broker' };
  const env = parseFloat(process.env[`SAGE_SPREAD_${ins.key}`]);
  if (env >= 0) return { spread: env, src: 'env' };
  if (SPREAD[ins.key] != null) return { spread: SPREAD[ins.key], src: 'typical' };
  const px = null; return { spread: px, src: 'unknown' };
}

// everything analyze() needs
async function engineOpts(ins, extra = {}) {
  const n = await getNews(ins);
  let live = null; try { live = await require('./broker').quote(ins); } catch { /* broker off */ }
  const sp = spreadFor(ins, live);
  const o = {
    symbol: ins.key, news: n.list, newsFeedUpdatedAtMs: n.at, spread: sp.spread, allowOffSession: true,   // SAGE trades all sessions
    allowContraction: String(process.env.SAGE_BLOCK_CONTRACTION || '').toLowerCase() !== 'true',
    stateStore: stateStore, ...extra,
  };
  if (sp.src === 'unknown') o.allowUnknownSpread = true;
  return { opts: o, spreadSrc: sp.src };
}
const stateStore = new Map();     // the engine's duplicate-poll memory

module.exports = { getCandles, getPrice, getNews, spreadFor, engineOpts, stateStore, MS15 };
