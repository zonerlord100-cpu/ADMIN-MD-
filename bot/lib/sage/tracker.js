// lib/sage/tracker.js — keeps SAGE's setups honest.  (SMC v4.9)
//
// A setup is only replaced after it has ENDED. Until then every question and every 15-minute check reports THE SAME setup:
//   pending → tapped → active → tp1-hit → completed      (or: invalidated · expired · ambiguous)
// The ENGINE (lib/sage/smc.js) decides every change, one CLOSED M15 candle at a time; this file only feeds it candles, news and spread
// and writes down what happened. A POI (zone) that already had a setup is never used again.
//
// step(ins) is used by both the chat (index.js) and the 15-minute watcher (watcher.js):
//   1) the saved setup of this pair replays the closed candles that came since the last check  → events
//   2) with no open setup, the chart is analysed and a new one may be saved
'use strict';
const feed = require('./feed');
const strat = require('./strategy');
const store = require('./planstore');
const smc = require('./smc');
const tv = require('./tv');

const MS15 = 900000;
const MAX_PER_DAY = parseInt(process.env.SAGE_MAX_TRADES_DAY, 10) > 0 ? parseInt(process.env.SAGE_MAX_TRADES_DAY, 10) : 3;
const HEADSUP_ATR = parseFloat(process.env.SAGE_HEADSUP_ATR) > 0 ? parseFloat(process.env.SAGE_HEADSUP_ATR) : 1.0;

const dayStartMs = (ms = Date.now()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tv.TZ, hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return ms - ((Number(p.hour) % 24) * 3600 + Number(p.minute) * 60 + Number(p.second)) * 1000 - (ms % 1000);
};

// engine result type → what SAGE calls it (null = nothing to tell)
const KIND = { entered: 'entered', 'tp1-hit': 'tp1', 'tp2-hit': 'tp2', 'breakeven-stop': 'breakeven', stopped: 'sl', invalidated: 'invalidated', ambiguous: 'ambiguous' };
const OUTCOME = { tp2: 'tp', breakeven: 'partial', sl: 'sl', invalidated: 'invalidated', ambiguous: 'ambiguous' };
const TERMINAL = new Set(['tp2', 'breakeven', 'sl', 'invalidated', 'ambiguous']);

// the gates the engine hands to evaluateCandle for a candle that has not entered yet
function gates(o, c15) {
  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  let news = smc.newsCheck(nowSec, o.news || [], o.symbol, o.newsFeedUpdatedAtMs ?? null, now);
  // the minutes right AFTER a high/medium release are also closed to new entries (same rule the engine applies to a fresh setup)
  try {
    const { currencies: curs } = smc.currenciesFor(o.symbol);
    const lastEv = (o.news || [])
      .filter((n) => Number.isFinite(n.time) && n.time <= nowSec && ['high', 'medium'].includes(String(n.impact || '').toLowerCase()))
      .filter((n) => { const c = String(n.currency || '').toUpperCase(); return !c || c === 'ALL' || curs.includes(c); })
      .sort((x, y) => y.time - x.time)[0] || null;
    const post = smc.postNewsBlock(nowSec, lastEv);
    if (post && post.blocked) news = { ...news, blocked: true, reason: post.reason, status: 'BLOCKED' };
  } catch { /* the main news gate above still applies */ }
  const a = smc.atr(c15, 14, c15.length);
  let spread = smc.spreadCheck(o, a);
  if (spread.status !== 'PASS' && o.allowUnknownSpread && spread.status === 'UNKNOWN') spread = { ...spread, ok: true, bypassed: true };
  return { news, spread };
}

// replay the closed candles newer than the last one processed. Mutates the setup, returns the events.
function advance(s, c15, now, ctx, opts = {}) {
  const events = [];
  const closed = c15.filter(k => k.t * 1000 + MS15 <= now);
  const lastT = closed.length ? closed[closed.length - 1].t : 0;
  for (const k of closed) {
    if (Number.isFinite(s.lastProcessedT) && k.t <= s.lastProcessedT) continue;
    if (k.t <= (s.createdT || 0)) { s.lastProcessedT = k.t; continue; }                // the engine already replayed everything up to CHoCH
    const before = s.state;
    let c = ctx;
    if (opts.dayFull && (before === 'pending' || before === 'tapped')) c = { ...ctx, allowEnter: false, holdReason: `daily limit of ${MAX_PER_DAY} entries reached` };
    const r = smc.evaluateCandle(s, k, { ...c, replay: k.t !== lastT });
    s.checkedT = k.t;
    if (!r) { if (s.state === 'tapped' && before === 'pending') events.push({ kind: 'tapped', t: k.t * 1000, price: k.c }); continue; }
    if (r.type === 'blocked') { s.blockedWhy = r.why; continue; }
    const kind = KIND[r.type];
    if (r.type === 'still-active' || r.type === 'duplicate' || r.type === 'terminal' || r.type === 'already-entered') continue;
    if (!kind) continue;
    const ev = { kind, t: k.t * 1000, price: r.exitPrice || (r.partial && r.partial.tp) || r.entry || k.c, why: r.why, raw: r };
    if (kind === 'entered') { s.enteredAtMs = k.t * 1000; ev.price = r.entry; }
    events.push(ev);
    if (TERMINAL.has(kind)) { if (kind === 'invalidated' && s.state === 'tapped') s.state = 'invalidated'; return events; }
  }
  if (s.state === 'tapped' && !events.some(e => e.kind === 'tapped') && !s.tappedNotified) { /* the tap was seen on an earlier check */ }
  return events;
}

const closePrice = (e, s) => (e.kind === 'sl' ? s.sl : e.kind === 'breakeven' ? s.entry : e.kind === 'tp2' ? s.tp2 : e.price);

// how close is price to the POI, in M15 ATRs (null if it is not waiting for a retrace)
function distanceAtr(s, price, atr) {
  if (!s || !s.zone || !(atr > 0) || !['pending', 'tapped'].includes(s.state)) return null;
  const z = s.zone, buy = s.dir === 'BUY';
  const d = buy ? price - z.hi : z.lo - price;                                   // > 0: still outside the zone, on the way
  return d <= 0 ? 0 : d / atr;
}

// → { ok:false, why } | { ok:true, price, last, setup, events, analysis, news, atr, dist, src }
async function step(ins) {
  let cand;
  try { cand = await feed.getCandles(ins); } catch (e) { return { ok: false, why: 'nodata', error: e && e.message }; }
  const c15 = cand['15'], c60 = cand['60'] || [];
  if (!c15 || c15.length < 60) return { ok: false, why: 'nodata' };
  const last = c15[c15.length - 1];
  if ((Date.now() / 1000 - last.t) / 60 > 45) return { ok: false, why: 'closed', price: last.c, last };     // market closed / feed paused

  const { opts, spreadSrc } = await feed.engineOpts(ins);
  const now = Date.now();
  const closedLast = [...c15].reverse().find(k => k.t * 1000 + MS15 <= now) || last;
  const atr = smc.atr(c15.filter(k => k.t * 1000 + MS15 <= now), 14);
  let setup = store.get(ins.key);
  const events = [];
  let analysis = null;
  const dayFull = store.enteredSince(ins.key, dayStartMs()) >= MAX_PER_DAY;

  if (setup) {
    const evs = advance(setup, c15, now, gates(opts, c15), { dayFull });
    for (const e of evs) {
      if (TERMINAL.has(e.kind)) {
        const done = store.close(ins.key, OUTCOME[e.kind], closePrice(e, setup), e.t);
        events.push({ ...e, setup: done || setup });
        setup = null; break;
      }
      events.push({ ...e, setup });
    }
    if (setup) store.set(ins.key, setup);
  }

  if (!setup) {
    analysis = strat.analyze(c15, c60, { ...opts, avoid: store.usedZones(ins.key) });
    const s0 = analysis.setup;
    if (s0 && ['active', 'tp1-hit'].includes(s0.state) && dayFull) {
      analysis.signal = 'WAIT'; analysis.mode = null;
      analysis.reason = `Entry skipped: ${MAX_PER_DAY} entries already taken on ${ins.name} today.`;
      analysis.setup = null;
    }
    if (analysis.setup) {
      const s = analysis.setup, t = Date.now();
      s.pair = ins.key; s.name = ins.name; s.createdAt = t; s.src = cand.src; s.spreadSrc = spreadSrc;
      s.enteredAtMs = s.state === 'active' ? closedLast.t * 1000 : null;
      setup = store.set(ins.key, s);
      events.push({ kind: 'new', setup, t });
      if (s.state === 'active') events.push({ kind: 'entered', setup, t: closedLast.t * 1000, price: s.entry });
    }
  }
  const dist = distanceAtr(setup, closedLast.c, atr);
  return { ok: true, price: closedLast.c, last, setup, events, analysis, atr, dist, src: cand.src, headsUpAtr: HEADSUP_ATR };
}

module.exports = { step, advance, dayStartMs, distanceAtr, HEADSUP_ATR, MAX_PER_DAY, TERMINAL };
