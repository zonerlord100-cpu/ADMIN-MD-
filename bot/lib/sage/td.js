// lib/sage/td.js — SAGE's market data from TWELVE DATA (twelvedata.com). Free plan: 8 requests/min, 800/day PER KEY.
//   Put keys in .env:  TWELVEDATA_API_KEY=key1   or   TWELVEDATA_API_KEYS=key1,key2   or  TWELVEDATA_API_KEY_2=…
//   Every extra (free) key adds another 8/min and 800/day; keys rotate automatically (lib/keypool.js).
// Budget savers: a candle series is only fetched again AFTER a new candle has closed (M15 → every 15 min, H1 → every hour),
// so a burst of chat questions costs nothing. Pairs Twelve Data does not carry on the free plan (indices) return null → feed.js falls back.
'use strict';
const axios = require('axios');
const { createPool, loadEnvKeys } = require('../keypool');

const pool = createPool('TWELVEDATA', loadEnvKeys(['TWELVEDATA', 'TWELVE_DATA', 'TD']));
const BASE = 'https://api.twelvedata.com';
const PER_MIN = 7, PER_DAY = 780;                    // a little under the free limits, per key
const stamps = [];                                   // request times (ms) in the last minute
const day = { key: '', n: 0 };

const enabled = () => pool.count() > 0;
const dayKey = () => new Date().toISOString().slice(0, 10);

// Twelve Data symbol for one of SAGE's instruments (null = not on the free plan)
function symbolFor(ins) {
  if (!ins) return null;
  if (ins.td) return ins.td;
  const k = String(ins.key || '').toUpperCase();
  if (ins.kind === 'index') return null;
  if (/^[A-Z]{6}$/.test(k)) return `${k.slice(0, 3)}/${k.slice(3)}`;
  if (/^[A-Z]{2,5}USD$/.test(k)) return `${k.slice(0, -3)}/USD`;
  return null;
}

async function throttle() {                          // never go over the free per-minute limit
  const cap = PER_MIN * Math.max(1, pool.readyCount() || pool.count());
  for (;;) {
    const now = Date.now();
    while (stamps.length && now - stamps[0] > 60000) stamps.shift();
    if (stamps.length < cap) { stamps.push(now); return; }
    await new Promise(r => setTimeout(r, Math.min(5000, 60000 - (now - stamps[0]) + 50)));
  }
}

async function call(path, params) {
  if (!enabled()) { const e = new Error('no Twelve Data key'); e.noKeys = true; throw e; }
  if (day.key !== dayKey()) { day.key = dayKey(); day.n = 0; }
  if (day.n >= PER_DAY * pool.count()) { const e = new Error('Twelve Data daily budget used'); e.budget = true; throw e; }
  return pool.withKey(async (key) => {
    await throttle();
    day.n++;
    const r = await axios.get(BASE + path, { params: { ...params, apikey: key }, timeout: 15000, validateStatus: () => true });
    const d = r.data;
    const code = (d && d.status === 'error' && Number(d.code)) || (r.status >= 400 ? r.status : 0);
    if (code) {
      const e = new Error(`Twelve Data ${code}: ${(d && d.message) || r.statusText || ''}`.slice(0, 200));
      e.status = code; e.response = { status: code, data: d };
      throw e;
    }
    return d;
  });
}

// [{t (sec, candle OPEN, UTC), o, h, l, c}] oldest → newest
async function series(sym, interval, size) {
  const d = await call('/time_series', { symbol: sym, interval, outputsize: size, order: 'ASC', timezone: 'UTC', format: 'JSON' });
  const rows = (d && d.values) || [];
  const out = [];
  for (const v of rows) {
    const t = Math.floor(Date.parse(String(v.datetime).replace(' ', 'T') + (String(v.datetime).length <= 10 ? 'T00:00:00Z' : 'Z')) / 1000);
    const o = +v.open, h = +v.high, l = +v.low, c = +v.close;
    if (Number.isFinite(t) && [o, h, l, c].every(Number.isFinite)) out.push({ t, o, h, l, c });
  }
  return out;
}
async function price(sym) {
  const d = await call('/price', { symbol: sym });
  const p = parseFloat(d && d.price);
  return Number.isFinite(p) ? p : null;
}

const status = () => ({ keys: pool.status(), usedToday: day.n, enabled: enabled() });
module.exports = { enabled, symbolFor, series, price, status, pool, call };
