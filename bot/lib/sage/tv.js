// lib/sage/tv.js — SAGE's eyes: everything comes from TradingView. No API key needed.
//   candles   → TradingView's chart feed (the same one tradingview.com uses), 15-minute and 1-hour
//   price     → the last candle; if the chart feed is down, TradingView's scanner gives a price-only snapshot
//   news      → TradingView's economic calendar (high-impact events)
// If TradingView cannot be reached SAGE says so and gives NO TRADE — it never invents a price.
'use strict';
const axios = require('axios');

const TZ = process.env.BOT_TIMEZONE || 'Africa/Lagos';
const ORIGIN = 'https://www.tradingview.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// ═══ the pairs SAGE knows ═══
const FX = { USD: 'US', EUR: 'EU', GBP: 'GB', JPY: 'JP', CHF: 'CH', CAD: 'CA', AUD: 'AU', NZD: 'NZ' };
const INSTRUMENTS = [
  { key: 'XAUUSD', name: 'GOLD',   label: 'GOLD (XAU/USD)', tv: 'OANDA:XAUUSD',    kind: 'metal',  cal: ['US'],       re: /\b(gold|xau\s*\/?\s*usd|xau)\b/i },
  { key: 'XAGUSD', name: 'SILVER', label: 'SILVER (XAG/USD)', tv: 'OANDA:XAGUSD',  kind: 'metal',  cal: ['US'],       re: /\b(silver|xag\s*\/?\s*usd|xag)\b/i },
  { key: 'BTCUSD', name: 'BTC',    label: 'BTC/USD',        tv: 'BITSTAMP:BTCUSD', kind: 'crypto', cal: ['US'],       re: /\b(btc\s*\/?\s*usdt?|btc|bitcoin)\b/i },
  { key: 'ETHUSD', name: 'ETH',    label: 'ETH/USD',        tv: 'BITSTAMP:ETHUSD', kind: 'crypto', cal: ['US'],       re: /\b(eth\s*\/?\s*usdt?|eth|ethereum)\b/i },
  { key: 'EURUSD', name: 'EUR/USD', label: 'EUR/USD',       tv: 'OANDA:EURUSD',    kind: 'fx',     cal: ['US', 'EU'], re: /\b(eur\s*\/?\s*usd|euro|fiber)\b/i },
  { key: 'GBPUSD', name: 'GBP/USD', label: 'GBP/USD',       tv: 'OANDA:GBPUSD',    kind: 'fx',     cal: ['US', 'GB'], re: /\b(gbp\s*\/?\s*usd|pound|cable)\b/i },
  { key: 'USDJPY', name: 'USD/JPY', label: 'USD/JPY',       tv: 'OANDA:USDJPY',    kind: 'fx',     cal: ['US', 'JP'], re: /\b(usd\s*\/?\s*jpy|yen)\b/i },
  { key: 'USDCAD', name: 'USD/CAD', label: 'USD/CAD',       tv: 'OANDA:USDCAD',    kind: 'fx',     cal: ['US', 'CA'], re: /\b(usd\s*\/?\s*cad|loonie)\b/i },
  { key: 'AUDUSD', name: 'AUD/USD', label: 'AUD/USD',       tv: 'OANDA:AUDUSD',    kind: 'fx',     cal: ['US', 'AU'], re: /\b(aud\s*\/?\s*usd|aussie)\b/i },
  { key: 'US30',   name: 'US30',   label: 'US30 (Dow Jones)', tv: 'OANDA:US30USD', kind: 'index',  cal: ['US'],       re: /\b(us\s*30|dow(\s*jones)?|dji)\b/i },
  { key: 'NAS100', name: 'NAS100', label: 'NAS100 (Nasdaq)', tv: 'OANDA:NAS100USD', kind: 'index',  cal: ['US'],       re: /\b(nas\s*100|us\s*100|nasdaq|ndx)\b/i },
];
const CRYPTO_EXTRA = ['SOL', 'XRP', 'BNB', 'DOGE', 'ADA', 'LTC', 'AVAX', 'LINK', 'DOT', 'TRX'];
const CRYPTO_NAMES = { SOL: 'solana', XRP: 'ripple', DOGE: 'dogecoin', ADA: 'cardano', LTC: 'litecoin', BNB: 'binance coin', AVAX: 'avalanche', TRX: 'tron' };
const PAIR_LIST = 'GOLD, BTC, EUR/USD, XAG/USD (silver), GBP/USD, USD/JPY, USD/CAD, AUD/USD, US30, NAS100, ETH';

// the pairs named in a piece of text (in the order they appear), e.g. "analyze gold and btc" → [GOLD, BTC]
function findPairs(text) {
  const t = String(text || '');
  const hits = [];
  for (const ins of INSTRUMENTS) { const m = ins.re.exec(t); if (m) hits.push({ at: m.index, ins }); }
  // any other forex pair written with two currency codes (NZD/USD, EUR/GBP, GBPJPY …)
  const re = /\b([a-z]{3})\s*\/?\s*([a-z]{3})\b/gi;
  let m;
  while ((m = re.exec(t))) {
    const a = m[1].toUpperCase(), b = m[2].toUpperCase();
    if (FX[a] && FX[b] && a !== b && !INSTRUMENTS.some(i => i.key === a + b)) {
      hits.push({ at: m.index, ins: { key: a + b, name: `${a}/${b}`, label: `${a}/${b}`, tv: `OANDA:${a}${b}`, kind: 'fx', cal: [...new Set(['US', FX[a], FX[b]])] } });
    }
  }
  for (const s of CRYPTO_EXTRA) {
    const mm = new RegExp(`\\b(?:${s}\\s*\\/?\\s*(?:usdt?)?${CRYPTO_NAMES[s] ? '|' + CRYPTO_NAMES[s] : ''})\\b`, 'i').exec(t);
    if (mm) hits.push({ at: mm.index, ins: { key: s + 'USD', name: `${s}/USD`, label: `${s}/USD`, tv: `BINANCE:${s}USDT`, kind: 'crypto', cal: ['US'] } });
  }
  hits.sort((x, y) => x.at - y.at);
  const seen = new Set(), out = [];
  for (const h of hits) if (!seen.has(h.ins.key)) { seen.add(h.ins.key); out.push(h.ins); }
  return out;
}

// ═══ candles (TradingView chart feed) ═══
const frameOf = (obj) => { const s = typeof obj === 'string' ? obj : JSON.stringify(obj); return `~m~${s.length}~m~${s}`; };
function parseFrames(data) {
  const str = String(data), out = [];
  let pos = 0;
  while (pos < str.length) {
    const mm = /^~m~(\d+)~m~/.exec(str.slice(pos, pos + 24));
    if (!mm) break;
    const len = Number(mm[1]), start = pos + mm[0].length;
    out.push(str.substr(start, len));
    pos = start + len;
  }
  return out;
}
const rnd = () => Math.random().toString(36).slice(2, 14);
function wsClass() { try { return require('ws'); } catch { return globalThis.WebSocket || null; } }

// fetchCandles('OANDA:XAUUSD', [{ tf: '15', n: 300 }, { tf: '60', n: 260 }]) → { '15': [{t,o,h,l,c}], '60': [...] }
// WS = a WebSocket class (only passed in by tests)
function fetchCandles(symbol, series, { timeoutMs = 15000, WS } = {}) {
  return new Promise((resolve, reject) => {
    const W = WS || wsClass();
    if (!W) return reject(new Error('no WebSocket available (run: npm install)'));
    let ws;
    try { ws = new W('wss://data.tradingview.com/socket.io/websocket', { headers: { Origin: ORIGIN, 'User-Agent': UA } }); }
    catch (e) { return reject(e); }
    const bars = {}, done = {}, sess = {};
    let finished = false;
    const finish = (err) => {
      if (finished) return; finished = true; clearTimeout(timer);
      try { ws.close(); } catch { /* ignore */ }
      const out = {};
      for (const s of series) {
        const m = bars[s.tf];
        out[s.tf] = m ? [...m.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => ({ t: v[0], o: v[1], h: v[2], l: v[3], c: v[4] })) : [];
      }
      if (err && !out[series[0].tf].length) return reject(err);
      resolve(out);
    };
    const timer = setTimeout(() => finish(new Error('TradingView did not answer in time')), timeoutMs);
    const send = (m, p) => { try { ws.send(frameOf({ m, p })); } catch { /* the close handler reports it */ } };

    const onOpen = () => {
      send('set_auth_token', ['unauthorized_user_token']);
      series.forEach((s, k) => {
        const cs = 'cs_' + rnd(); sess[cs] = s.tf; bars[s.tf] = new Map();
        send('chart_create_session', [cs, '']);
        send('resolve_symbol', [cs, 'sds_sym_1', '=' + JSON.stringify({ symbol, adjustment: 'splits', session: 'regular' })]);
        send('create_series', [cs, 'sds_1', 's1', 'sds_sym_1', s.tf, s.n, '']);
      });
    };
    const onMessage = (ev) => {
      const data = ev && ev.data !== undefined ? ev.data : ev;
      for (const f of parseFrames(data)) {
        if (/^~h~/.test(f)) { try { ws.send(frameOf(f)); } catch { /* ignore */ } continue; }       // heartbeat: answer with the same text
        let o; try { o = JSON.parse(f); } catch { continue; }
        if (!o || !o.m) continue;
        if (o.m === 'symbol_error' || o.m === 'series_error' || o.m === 'critical_error') {
          return finish(new Error(`TradingView: ${o.m} ${JSON.stringify(o.p).slice(0, 120)}`));
        }
        const tf = sess[o.p && o.p[0]];
        if (!tf) continue;
        if (o.m === 'timescale_update' || o.m === 'du') {
          const s = o.p[1] && o.p[1].sds_1 && o.p[1].sds_1.s;
          if (Array.isArray(s)) for (const b of s) if (b && Array.isArray(b.v) && b.v.length >= 5) bars[tf].set(b.v[0], b.v);
        }
        if (o.m === 'series_completed') { done[tf] = true; if (series.every(s => done[s.tf])) finish(); }
      }
    };
    const onError = (e) => finish(new Error('TradingView connection error: ' + ((e && e.message) || e)));
    const onClose = () => finish(new Error('TradingView closed the connection'));
    if (ws.on) { ws.on('open', onOpen); ws.on('message', onMessage); ws.on('error', onError); ws.on('close', onClose); }
    else { ws.onopen = onOpen; ws.onmessage = onMessage; ws.onerror = onError; ws.onclose = onClose; }
  });
}

// ═══ price-only snapshot (fallback) ═══
async function fetchSnapshot(symbol) {
  for (const market of ['forex', 'cfd', 'crypto', 'global']) {
    try {
      const r = await axios.post(`https://scanner.tradingview.com/${market}/scan`, { symbols: { tickers: [symbol] }, columns: ['close', 'high', 'low', 'change'] }, { headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'User-Agent': UA }, timeout: 8000 });
      const row = r.data && r.data.data && r.data.data[0];
      if (row && row.d && Number.isFinite(row.d[0])) return { price: row.d[0], high: row.d[1], low: row.d[2], change: row.d[3] };
    } catch { /* try the next market */ }
  }
  return null;
}

// ═══ news (TradingView economic calendar) ═══
// → [{ title, country, at: ms, importance }]  (high-impact only, today and the next day)
async function fetchNews(countries, minImportance = 1) {
  const from = new Date(Date.now() - 3 * 3600 * 1000), to = new Date(Date.now() + 36 * 3600 * 1000);
  const r = await axios.get('https://economic-calendar.tradingview.com/events', {
    params: { from: from.toISOString(), to: to.toISOString(), countries: countries.join(',') },
    headers: { Origin: ORIGIN, 'User-Agent': UA }, timeout: 8000,
  });
  const list = (r.data && r.data.result) || [];
  return list.filter(e => e && Number.isFinite(e.importance) && e.importance >= minImportance && e.date)
    .map(e => ({ title: String(e.title || e.indicator || 'News').slice(0, 60), country: e.country, at: Date.parse(e.date), importance: e.importance }))
    .filter(e => Number.isFinite(e.at)).sort((a, b) => a.at - b.at);
}
const clock = (ms) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ }).format(new Date(ms)).replace(/\s/g, '').toLowerCase();
const dayKey = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(ms));

// small cache so a burst of questions does not hit TradingView again and again
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const v = await fn();
  cache.set(key, { t: Date.now(), v });
  if (cache.size > 60) cache.delete(cache.keys().next().value);
  return v;
}
const getCandles = (ins) => cached('c|' + ins.tv, 20000, () => fetchCandles(ins.tv, [{ tf: '15', n: 300 }, { tf: '60', n: 260 }]));
const getNews = (ins, minImportance = 1) => cached('n|' + ins.cal.join() + '|' + minImportance, 300000, () => fetchNews(ins.cal, minImportance));

module.exports = { INSTRUMENTS, PAIR_LIST, findPairs, fetchCandles, fetchSnapshot, fetchNews, getCandles, getNews, parseFrames, frameOf, clock, dayKey, TZ };
