// lib/sage/smc.js — SAGE SMC v4.9
// v4.9 — the nine acceptance items. Each one is reproduced on v4.8, fixed, and proven by a named test group in selfTest()
//       (`node smc.js --selftest`); every group was also checked by re-introducing its bug and confirming the group fails.
//       [#1] No look-ahead: opts.backtest (setup built with data up to now, replayed over history) is REMOVED — use walkForward(): it polls
//            analyze() at the close of every candle with only that moment's data and carries opts.state like a live bot (one code path).
//       [#2] A setup's stop, buffer, ATR and sweep extreme are frozen at its CHoCH candle — not recomputed with 'now' on every poll.
//       [#3] analyze() can resume: pass the previous out.setup as opts.state. out.events = what happened this call (act on 'entered' once),
//            out.closed = a trade that finished this call. A tracked trade is never rebuilt; its zone is never re-detected.
//       [#4] News / spread / session / volatility / H1-trend gates stop ENTRIES only; every candle, blocked or not, is consumed (a candle
//            blocked at its close can never be entered later at its stale price) and a block no longer hides an invalidation.
//       [#5] One rule (eventDeath) for 'this event ends or freezes the setup' in live replay, backtest replay, walk-forward and resume.
//       [#6] One identifier: VERSION → MODEL ('smc-v4.9') is used for the header, setup.engine, out.mode and the entered event.
//            (Anything that matched the old label 'smc-v4.6' must now match MODEL / out.mode.)
//       [#7] The 'analyze(truncated) == analyze(full, now=T)' claim is now asserted in selfTest() (plus a poisoned-future variant).
//       [#8] backtestSetup() throws unless you pass ctx.gatesAt(candle, i) or ctx.ungated = true; walkForward() applies every live gate.
//       [#9] Off-grid timestamps are rejected by default (opts.allowMisaligned = true accepts them and reports 'alignment' in gatesBypassed).
//       Hardening refinements included: O(1) backwards-scan prevDay/asiaRange, O(log N) getClosedEnd, bounded pivot window in scanBuy,
//       single-validation walkForward path, rolling _retired zone memory across sequential setups, unmirrored SELL s.poi bounds,
//       counter-trend invalidation for un-entered pending setups, zero-ATR guard in biasOf, and UTC-aligned Asia session window.
// v4.8 (all measured against v4.7 on thousands of random markets across 21 option variants: identical output apart from the points below):
//       · opts.symbol is REQUIRED: a missing symbol is blocked as SYMBOL_UNCERTAIN (v4.7 silently assumed XAUUSD); opt-in allowUncertainSymbol.
//       · opts.preset 'standard' (default, = v4.7 gates) | 'strict' (liq 70 / dq 70 / poi 80); opts.thresholds still overrides single values.
//       · opts.pick 'latest' (default: most recent sweep) | 'best' (highest-scoring valid setup). Unknown values are rejected.
//       · opts.costs = {spread, slippage} (price units) + backtest → backtest.result = {status, grossR, costR, netR}; ambiguous = 'unresolved'.
//       · Score weight tables moved into CFG.score; analyze() split into inputError / feedGates / gateBlock / scanSide; long lines wrapped.
//       · Built-in test suite: `node smc.js --selftest` (also exported as selfTest()).
// v4.7 (behaviour changes, all covered by test_step1.js / test_step2to5.js; engine labels stay 'smc-v4.6' so existing matchers keep working):
//       · normalizeSymbol strips undotted broker suffixes (EURUSDm, GBPJPYpro, NAS100m…); an unrecognised symbol is BLOCKED
//         as SYMBOL_UNCERTAIN instead of silently matching USD news only (opt-in: opts.allowUncertainSymbol → reported as 'news-symbol').
//       · TP1 and TP2 reached in ONE candle now complete the trade (or freeze it as ambiguous if that candle also touched breakeven).
//       · Synthetic TP2 is always beyond TP1 (v4.6 put it at 3.5R even when TP1 was farther — 12 of 56 fuzz setups were affected).
//       · SELL retrace buffer uses |price| (v4.6 used the signed, negative mirrored price so the price floor never applied).
//       · PDL/Asia "untouched" bonus uses the window actually verified (was a hard-coded 30).
//       · CFG holds every decision-critical number; opts.thresholds = {liq, dq, poi} tunes the score gates (defaults unchanged).
//       · scanBuy split into small helpers; per-candle as-of values cached. Output is identical to v4.6 apart from the points above.
// v4.6: everything that DEFINES a setup (sweep, liquidity score, displacement, FVG/OB, discount) is scored with the ATR as of that candle
//       (Aj at the sweep, Am at the CHoCH) — never the ATR at 'now'. (v4.9 extends this to the buffer, SL and invalidation level.)
//       KNOWN LIMITS: entries fill at the candle CLOSE (model real fills with opts.costs = {spread, slippage}, see tradeResult);
//       zone choice, POI scores and liquidity targets of a NOT-YET-TRACKED setup are re-evaluated on every poll (a tracked one is frozen);
//       TP2 may be 'synthetic' (see tp2Type). walkForward() is only as honest as the calendar and spread you give it.
// v4.4: hourInZone midnight wrap; bypassed news/spread are reported (blocked:false/ok:true + bypassed:true); backtestSetup().
// v4.5: ambiguous candle FREEZES the trade; duplicate/old candles are ignored (lastProcessedT); liquidity levels, MSS and
//       liquidity score are evaluated AS OF the sweep candle (no pivots confirmed later, no later-day Asia/PDL); post-news cooldown only for high/medium.
// Contract (unchanged from the original): analyze(c15, c60, opts) / step(s,k,hist,now,opts) / checklist(s,ctx)
// RULE 0: no function reads beyond evalIdx.  RULE 1: t = candle OPEN in seconds; price = last CLOSED close.
// State machine: pending → tapped → active → tp1-hit → completed | invalidated | expired | ambiguous (frozen for manual review)
//
// step()/evaluateCandle() result types:
//   entered · still-active · tp1-hit · tp2-hit (completed, win) · breakeven-stop (completed, partial win)
//   stopped (invalidated, loss) · ambiguous (TP and SL in one candle — manual review) · invalidated
//   blocked (news/spread) · terminal (already finished) · null (nothing happened)
// Old trackers only know "entered" and "invalidated": use legacyEvent(r) to map the new types.
//
// NEWS / SPREAD ARE FAIL-CLOSED. The caller MUST pass opts.news, opts.newsFeedUpdatedAtMs (ms) and opts.spread.
// If your feed is not wired yet, pass opts.allowUnknownNews / opts.allowUnknownSpread (reported in out.gatesBypassed
// and the checklist item stays FAILED so it is never hidden).
// Honest limit: mechanical reading of one SMC interpretation. NOT a proven profitable system.
'use strict';

const VERSION = '4.9';
const MODEL = `smc-v${VERSION}`;   // the ONLY engine label: setup.engine, out.mode, entered-event model

const MIN_RR = parseFloat(process.env.SAGE_MIN_RR) > 0 ? parseFloat(process.env.SAGE_MIN_RR) : 2.0;
const MS15 = 15 * 60000, MS60 = 60 * 60000;
const MAX_AGE = 48;
const TREND_WORD = { up: 'Bullish', down: 'Bearish', range: 'Sideways' };
const NEWS_STALE_MS = 6 * 3600 * 1000;

// Every decision-critical number lives here (scoring weight tables stay next to their scoring functions).
// Defaults reproduce v4.6 exactly; only `thresholds` can be overridden per call via opts.thresholds.
const THRESHOLDS = Object.freeze({ liq: 60, dq: 65, poi: 65 });
const CFG = Object.freeze({
  scan: Object.freeze({
    minCandles: 60, lookback: 180, pivotLen: 3, pivotLookback: 220,
    bufAtr: 0.5, bufPriceFrac: 0.00005,          // retrace buffer = max(0.5 ATR, 0.005% of |price|)
    sweepTolAtr: 0.02, takenLookback: 40, backWindow: 3, sweepLowWindow: 4,
    inducementLookback: 15, inducementAtr: 0.5,
    chochWindow: 12, holdWindow: 4,
    fvgMinAtr: 0.1, impulseBodyAtr: 0.4, wideObAtr: 1.5, obLookback: 3, discountTolAtr: 0.1,
    deadSweepAtr: 0.2, liqDedupeAtr: 0.05, h1PivotLen: 2,
  }),
  bias: Object.freeze({ pivotLen: 2, minMoveAtr: 0.3 }),
  thresholds: THRESHOLDS,
  // opts.preset selects a threshold set; opts.thresholds then overrides single values. 'strict' is a stricter tuning for the
  // lenient score gates — synthetic data cannot tell you the best numbers, so default stays 'standard'; calibrate on YOUR history.
  presets: Object.freeze({ standard: THRESHOLDS, strict: Object.freeze({ liq: 70, dq: 70, poi: 80 }) }),
  // Score weight tables (v4.7 kept these inline). Defaults reproduce v4.6 exactly.
  score: Object.freeze({
    liq: Object.freeze({ base: 40, tolAtr: 0.15, eq3: 25, eq2: 15, pdl: 20, asia: 15, untouchedAge: 20, untouched: 10, inducement: 10 }),
    dq: Object.freeze({ body: [[0.8, 30], [0.5, 15]], impulse: [[2.5, 30], [1.8, 20], [1.2, 10]], direction: [[0.7, 20], [0.5, 10]], bodyRatio: [[0.6, 20], [0.4, 10]] }),
    poi: Object.freeze({
      base: 40,
      obFvg: 30,
      fvg: 15,
      ob: 10,
      wideGapAtr: 0.4,
      wideGap: 15,
      normalGapAtr: 0.15,
      normalGap: 8,
      fresh: 10,
      firstMitigation: 5,
      overMitigated: -15,
      oteWeight: 0.15,
      ote: Object.freeze({ inOte: 100, shallow: 75, deep: 50, premium: 20 })
    }),
    final: Object.freeze({ liq: 0.3, dq: 0.3, poi: 0.25, session: 0.15 }),
  }),
  lifecycle: Object.freeze({ invalidateAtr: 0.2, bodyAtr: 0.3, slPadAtr: 0.1, tp1Pct: 60, syntheticTp2R: 3.5, tp2MinGapR: 1 }),
});
function resolveThresholds(opts = {}) {
  const t = { ...(CFG.presets[opts.preset] || CFG.thresholds) }, o = opts.thresholds;
  for (const k of Object.keys(t)) if (o && Number.isFinite(o[k])) t[k] = o[k];
  return t;
}

const CHECK_NAMES = [
  'H1 bias confirmed (not range)', 'Liquidity score >= 60', 'Sweep + inducement', 'Displacement quality >= 65',
  'CHoCH + close-hold confirmed', 'POI score >= 65 (best, no look-ahead)', 'OTE 62-79% + Discount/Premium', 'Retrace + confirmation close',
  'SL valid side + RR 1:2+ to real liquidity', 'News FRESH + Spread PASS + Session ok + Vol ok',
];
const SHORT = ['H1 bias', 'Liquidity', 'Sweep', 'Displacement', 'CHoCH+Hold', 'POI Score', 'OTE', 'Retrace', 'SL + RR', 'News/Spread/Session'];

const fmt = (x) => (!Number.isFinite(x) ? '—' : Math.abs(x) >= 100 ? x.toFixed(2) : x.toFixed(5));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mirror = (c) => c.map((k) => ({ t: k.t, o: -k.o, h: -k.l, l: -k.h, c: -k.c }));
const unmirrorPrice = (p) => -p;
const normImpact = (v) => String(v || '').trim().toLowerCase();

function getClosedEnd(candles, durationMs, now) {
  let lo = 0, hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].t * 1000 + durationMs <= now) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function validateCandles(c, name) {
  if (!Array.isArray(c) || !c.length) return `${name}: empty`;
  for (let i = 0; i < c.length; i++) {
    const k = c[i];
    if (!Number.isFinite(k.t) || !Number.isFinite(k.o) || !Number.isFinite(k.h) || !Number.isFinite(k.l) || !Number.isFinite(k.c)) return `${name}[${i}]: non-finite OHLC/t`;
    if (!(k.h >= Math.max(k.o, k.c) && k.l <= Math.min(k.o, k.c))) return `${name}[${i}]: high/low inconsistent`;
    if (i > 0 && k.t <= c[i - 1].t) return `${name}[${i}]: timestamps not strictly increasing`;
  }
  return null;
}
function atr(c, n = 14, endIdx = c.length) {
  const s = c.slice(Math.max(0, endIdx - (n + 1)), endIdx); let sum = 0, cnt = 0;
  for (let i = 1; i < s.length; i++) { sum += Math.max(s[i].h - s[i].l, Math.abs(s[i].h - s[i - 1].c), Math.abs(s[i].l - s[i - 1].c)); cnt++; }
  return cnt ? sum / cnt : 0;
}
function pivots(c, L, endIdx = c.length, startIdx = L) {
  const highs = [], lows = [];
  const from = Math.max(L, startIdx);
  for (let i = from; i < endIdx - L; i++) {
    let hi = true, lo = true;
    for (let x = 1; x <= L; x++) {
      if (!(c[i].h > c[i - x].h) || !(c[i].h >= c[i + x].h)) hi = false;
      if (!(c[i].l < c[i - x].l) || !(c[i].l <= c[i + x].l)) lo = false;
    }
    if (hi) highs.push({ i, p: c[i].h });
    if (lo) lows.push({ i, p: c[i].l });
  }
  return { highs, lows };
}
function hourInZone(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(date);
    return (Number(parts.find(p => p.type === 'hour')?.value || 0) % 24) + Number(parts.find(p => p.type === 'minute')?.value || 0) / 60;   // %24: some engines print midnight as 24
  } catch { return date.getUTCHours() + date.getUTCMinutes() / 60; }
}
function sessionOf(t) {
  const date = new Date(t * 1000);
  const londonH = hourInZone(date, 'Europe/London');
  const nyH = hourInZone(date, 'America/New_York');
  const utcH = date.getUTCHours() + date.getUTCMinutes() / 60;
  if (londonH >= 8 && londonH < 16.5 && nyH >= 8 && nyH < 16.5) return { name: 'london-ny-overlap', score: 100, killzone: true, allow: true, londonH, nyH };
  if (londonH >= 8 && londonH < 16.5) return { name: 'london', score: 90, killzone: true, allow: true, londonH, nyH };
  if (nyH >= 8 && nyH < 16.5) return { name: 'newyork', score: 95, killzone: true, allow: true, londonH, nyH };
  if (utcH >= 0 && utcH < 7) return { name: 'asia', score: 35, killzone: false, allow: false, londonH, nyH };
  return { name: 'off', score: 50, killzone: false, allow: false, londonH, nyH };
}
const KNOWN_SUFFIXES = ['.M', '.PRO', '.ECN', '.PLUS', '.RAW', '.STD', '+', '.R', '.A'];
const KNOWN_BASES = ['XAU', 'XAG', 'EUR', 'GBP', 'USD', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'BTC', 'ETH', 'US30', 'NAS100', 'SPX500', 'DJI', 'UK100'];
const KNOWN_INDEXES = ['US30', 'NAS100', 'SPX500', 'DJI', 'UK100'];
function normalizeSymbol(symbol) {
  let s = String(symbol || '').toUpperCase().trim();
  for (const suf of KNOWN_SUFFIXES) if (s.endsWith(suf)) { s = s.slice(0, -suf.length); break; }
  s = s.replace(/[^A-Z0-9]/g, '');
  // Undotted broker suffixes (EURUSDm, GBPJPYpro, NAS100m, US30cash): strip ONLY when the symbol still starts with a
  // recognised pair/index. Anything else is left untouched so it is flagged as uncertain instead of guessed.
  if (s.length > 6 && KNOWN_BASES.includes(s.slice(0, 3)) && KNOWN_BASES.includes(s.slice(3, 6)) && /^[A-Z]{1,6}$/.test(s.slice(6))) return s.slice(0, 6);
  for (const idx of KNOWN_INDEXES) if (s.length > idx.length && s.startsWith(idx) && /^[A-Z]{1,6}$/.test(s.slice(idx.length))) return idx;
  return s;
}
function currenciesFor(symbol) {
  const s = normalizeSymbol(symbol);
  if (s === 'XAUUSD' || s === 'XAGUSD') return { currencies: [s.slice(0, 3), 'USD'], uncertain: false, normalized: s };
  if (s === 'BTCUSD' || s === 'ETHUSD') return { currencies: [s.slice(0, 3), 'USD'], uncertain: false, normalized: s };
  if (s === 'US30' || s === 'NAS100' || s === 'SPX500' || s === 'DJI' || s === 'UK100') return { currencies: ['USD'], uncertain: false, normalized: s };
  if (s.length === 6) {
    const b = s.slice(0, 3), q = s.slice(3, 6);
    return { currencies: [b, q], uncertain: !(KNOWN_BASES.includes(b) && KNOWN_BASES.includes(q)), normalized: s };
  }
  return { currencies: ['USD'], uncertain: true, normalized: s };
}
function newsCheck(nowSec, news, symbol = '', feedUpdatedAtMs = null, nowMs = null) {   // no symbol = uncertain = blocked (v4.7 silently assumed XAUUSD)
  const nowForFreshness = Number.isFinite(nowMs) ? nowMs : nowSec * 1000;
  if (!Number.isFinite(feedUpdatedAtMs)) return {
    blocked: true,
    status: 'UNKNOWN',
    freshness: 'UNKNOWN',
    score: 50,
    reason: 'news feed timestamp unavailable — cannot verify freshness, BLOCKED',
    nextNewsInMin: null,
    hasData: !!news?.length
  };
  if (nowForFreshness - feedUpdatedAtMs > NEWS_STALE_MS) return { blocked: true, status: 'STALE', freshness: 'STALE', score: 50, reason: 'news feed stale >6h — BLOCKED', nextNewsInMin: null, hasData: true };
  if (!news || !news.length) return { blocked: true, status: 'MISSING', freshness: 'MISSING', score: 50, reason: 'no news data supplied — BLOCKED', nextNewsInMin: null, hasData: false };
  const { currencies: curs, uncertain } = currenciesFor(symbol);
  const upcoming = news
    .filter(n => Number.isFinite(n.time) && n.time >= nowSec)
    .filter(n => { const imp = normImpact(n.impact); return imp === 'high' || imp === 'medium'; })
    .filter(n => { const cur = String(n.currency || '').trim().toUpperCase(); if (!cur || cur === 'ALL') return true; return curs.includes(cur); })
    .sort((a, b) => a.time - b.time);
  const uncertainBlock = (why) => ({
    blocked: true,
    status: 'SYMBOL_UNCERTAIN',
    freshness: 'FRESH',
    score: 50,
    reason: `${symbol ? `symbol "${symbol}" not recognised` : 'no symbol given (opts.symbol)'} — cannot tell which currencies' news apply, BLOCKED (${why})`,
    nextNewsInMin: null,
    hasData: true,
    symbolUncertain: true
  });
  if (!upcoming.length) return uncertain ? uncertainBlock('nothing upcoming for USD') : {
    blocked: false,
    status: 'CLEAR',
    freshness: 'FRESH',
    score: 100,
    reason: 'no upcoming high-impact news for this pair',
    nextNewsInMin: null,
    hasData: true,
    symbolUncertain: false
  };
  const next = upcoming[0];
  const diffMin = (next.time - nowSec) / 60;
  const before = normImpact(next.impact) === 'high' ? 30 : 15;
  if (diffMin < before) return {
    blocked: true,
    status: 'BLOCKED',
    freshness: 'FRESH',
    score: 0,
    reason: `${normImpact(next.impact).toUpperCase()} ${next.currency || ''} news in ${Math.round(diffMin)}min: ${next.title || 'News'} — blocked`,
    nextNewsInMin: diffMin,
    event: next,
    hasData: true
  };
  if (uncertain) return uncertainBlock(`next USD-matched news in ${Math.round(diffMin)}min`);
  return {
    blocked: false,
    status: 'CLEAR',
    freshness: 'FRESH',
    score: clamp(100 - Math.max(0, 60 - diffMin) * 1.2, 30, 100),
    reason: `next ${normImpact(next.impact)} ${next.currency || ''} news in ${Math.round(diffMin)}min`,
    nextNewsInMin: diffMin,
    event: next,
    hasData: true,
    symbolUncertain: false
  };
}
function postNewsBlock(nowSec, lastEvent) {
  if (!lastEvent || !Number.isFinite(lastEvent.time)) return { blocked: false };
  const imp = normImpact(lastEvent.impact);
  if (imp !== 'high' && imp !== 'medium') return { blocked: false };   // low / unknown impact never triggers a cooldown
  const diffMin = (nowSec - lastEvent.time) / 60;
  const after = imp === 'high' ? 15 : 5;
  if (diffMin >= 0 && diffMin < after) return { blocked: true, reason: `${normImpact(lastEvent.impact)} news ${Math.round(diffMin)}min ago — post-news block` };
  return { blocked: false };
}
function spreadCheck(opts = {}, A) {
  const spread = opts.spread, maxSpread = opts.maxSpread != null ? opts.maxSpread : A * 0.15;
  const validSpread = Number.isFinite(spread) && spread >= 0;
  const validMax = Number.isFinite(maxSpread) && maxSpread > 0;
  if (!validSpread || !validMax) return { status: 'UNKNOWN', ok: false, score: 50, reason: 'spread unavailable/invalid — UNKNOWN, does NOT pass', spread: spread ?? null, maxSpread };
  if (spread > maxSpread) return { status: 'BLOCK', ok: false, score: 0, reason: `spread ${fmt(spread)} > max ${fmt(maxSpread)} — BLOCKED`, spread, maxSpread };
  return { status: 'PASS', ok: true, score: clamp(100 - (spread / maxSpread) * 50, 50, 100), reason: `spread ${fmt(spread)} <= max ${fmt(maxSpread)}`, spread, maxSpread };
}
function volatilityRegime(c15, evalIdx) {
  const a15 = atr(c15, 14, evalIdx);
  const baselineEnd = Math.max(0, evalIdx - 20);
  const aBase = atr(c15, 20, baselineEnd);
  const hasBaseline = evalIdx >= 40 && aBase > 0;     // a zero baseline is 'no baseline', never silently replaced by the current ATR
  const expansion = !hasBaseline ? 'unknown' : aBase > 0 && a15 > aBase * 1.25 ? 'expansion' : aBase > 0 && a15 < aBase * 0.75 ? 'contraction' : 'normal';
  return {
    a15,
    aBase,
    hasBaseline,
    expansion,
    allow: expansion !== 'contraction' && expansion !== 'unknown',
    score: expansion === 'contraction' ? 40 : expansion === 'expansion' ? 85 : 75,
    reason: !hasBaseline ? 'insufficient baseline history' : `volatility ${expansion} (ATR ${fmt(a15)} vs baseline ${fmt(aBase)})`
  };
}
function dealingRange(sweepLow, legHigh) {
  const range = legHigh - sweepLow;
  return { lo: sweepLow, hi: legHigh, eq: (sweepLow + legHigh) / 2, fib50: sweepLow + range * 0.5, fib62: sweepLow + range * 0.62, fib705: sweepLow + range * 0.705, fib79: sweepLow + range * 0.79, range };
}
function oteScore(zoneMid, dr) {
  const W = CFG.score.poi.ote;
  if (zoneMid >= dr.fib62 && zoneMid <= dr.fib79) return W.inOte;
  if (zoneMid >= dr.fib50 && zoneMid < dr.fib62) return W.shallow;
  if (zoneMid < dr.fib50) return W.deep;
  return W.premium;
}
function biasOf(c60, evalIdx = c60.length) {
  const p = pivots(c60, CFG.bias.pivotLen, evalIdx);
  const H = p.highs.slice(-2), Lw = p.lows.slice(-2);
  if (H.length < 2 || Lw.length < 2) return { dir: 'range', strength: 0 };
  const A = atr(c60, 14, evalIdx);
  if (!(A > 0)) return { dir: 'range', strength: 0 };
  const min = A * CFG.bias.minMoveAtr;
  if (H[1].p > H[0].p + min && Lw[1].p > Lw[0].p + min) return { dir: 'up', strength: clamp((H[1].p - H[0].p) / A * 20, 0, 100) };
  if (H[1].p < H[0].p - min && Lw[1].p < Lw[0].p - min) return { dir: 'down', strength: clamp((H[0].p - H[1].p) / A * 20, 0, 100) };
  return { dir: 'range', strength: 30 };
}
function prevDay(cc, evalIdx) {
  if (evalIdx < 1) return null;
  const day = (k) => Math.floor(k.t / 86400);
  const today = day(cc[evalIdx - 1]);
  let target = -Infinity, hi = -Infinity, lo = Infinity;
  for (let i = evalIdx - 1; i >= 0; i--) {
    const k = cc[i], d = day(k);
    if (d >= today) continue;
    if (target === -Infinity) target = d;
    else if (d < target) break;
    hi = Math.max(hi, k.h);
    lo = Math.min(lo, k.l);
  }
  return target === -Infinity ? null : { hi, lo };
}
// FIX: real Asia session = UTC 00:00-07:00 of the most recent COMPLETED Asia window (needs >= 8 M15 candles).
// While Asia is still forming (last candle before 07:00 UTC) the previous day's completed window is used.
function asiaRange(cc, evalIdx) {
  if (evalIdx < 1) return null;
  const lastT = cc[evalIdx - 1].t;
  const lastDay = Math.floor(lastT / 86400);
  const forming = new Date(lastT * 1000).getUTCHours() < 7;
  let target = -Infinity, hi = -Infinity, lo = Infinity, n = 0;
  for (let i = evalIdx - 1; i >= 0; i--) {
    const k = cc[i], d = Math.floor(k.t / 86400);
    if (forming && d === lastDay) continue;
    if (target !== -Infinity && d < target) break;
    if (new Date(k.t * 1000).getUTCHours() >= 7) continue;
    if (target === -Infinity) target = d;
    hi = Math.max(hi, k.h);
    lo = Math.min(lo, k.l);
    n++;
  }
  if (target === -Infinity || n < 8) return null;
  return { hi, lo, mid: (hi + lo) / 2 };
}
function liquidityScore(level, cc, day, asia, A, j, evalIdx, pivAsOf = null) {
  const W = CFG.score.liq, details = [], tol = A * W.tolAtr;
  let score = W.base, eqCount = 0;
  const piv = pivAsOf || pivots(cc, CFG.scan.pivotLen, evalIdx);   // pivAsOf: caller-cached pivots confirmed by candle j (identical result, no recompute)
  for (const p of piv.lows) if (Math.abs(p.p - level.p) < tol) eqCount++;
  if (eqCount >= 3) { score += W.eq3; details.push(`${eqCount}x equal lows`); }
  else if (eqCount === 2) { score += W.eq2; details.push('2x equal lows'); }
  if (day && Math.abs(day.lo - level.p) < tol) { score += W.pdl; details.push('PDL confluence'); }
  if (asia && Math.abs(asia.lo - level.p) < tol) { score += W.asia; details.push('Asia low confluence'); }
  // PDL / Asia levels have no pivot index: the verified untouched span is the take-out look-back window actually scanned (v4.6 hard-coded 30).
  const age = level.i < 0 ? Math.min(CFG.scan.takenLookback, j) : j - level.i;
  if (age > W.untouchedAge) { score += W.untouched; details.push(`untouched ${age} candles`); }
  if (level.inducement) { score += W.inducement; details.push('inducement above'); }
  return { score: clamp(score, 0, 100), details };
}
// First tier whose threshold the value reaches (tiers sorted high → low), scaled by `scale`; 0 if none.
function tierPoints(value, tiers, scale = 1) { for (const [min, pts] of tiers) if (value >= min * scale) return pts; return 0; }
function displacementQuality(cc, j, m, sweepLow, A) {
  const W = CFG.score.dq;
  let maxBody = 0, totalRange = 0, closesUp = 0, total = 0, peak = -Infinity;
  for (let x = j; x <= m; x++) {
    const body = Math.abs(cc[x].c - cc[x].o);
    maxBody = Math.max(maxBody, body); totalRange += cc[x].h - cc[x].l; peak = Math.max(peak, cc[x].h);
    if (cc[x].c > cc[x].o) closesUp++;
    total++;
  }
  const bodyRatio = totalRange ? (maxBody / (totalRange / Math.max(1, total))) : 0;
  const impulseRatio = (peak - sweepLow) / A;
  const directionality = total ? closesUp / total : 0;
  const score = tierPoints(maxBody, W.body, A) + tierPoints(impulseRatio, W.impulse) + tierPoints(directionality, W.direction) + tierPoints(bodyRatio, W.bodyRatio);
  return { score: clamp(score, 0, 100), maxBody, impulse: peak - sweepLow, impulseRatio, directionality, bodyRatio };
}
function scoreOnePoi(cand, cc, j, m, A, dr, evalIdx) {
  const W = CFG.score.poi, details = [];
  let score = W.base;
  if (cand.poi === 'OB+FVG') { score += W.obFvg; details.push('OB+FVG'); }
  else if (cand.poi === 'FVG') { score += W.fvg; details.push('FVG'); }
  else if (cand.poi === 'OB') { score += W.ob; details.push('OB'); }
  const gap = cand.hi - cand.lo;
  if (gap >= W.wideGapAtr * A) { score += W.wideGap; details.push(`wide gap ${fmt(gap)}`); }
  else if (gap >= W.normalGapAtr * A) { score += W.normalGap; details.push('normal gap'); }
  let taps = 0;
  for (let x = m + 1; x < evalIdx; x++) if (cc[x].l <= cand.hi && cc[x].c >= cand.lo) taps++;
  if (taps === 0) { score += W.fresh; details.push('fresh'); }
  else if (taps === 1) { score += W.firstMitigation; details.push('1st mitigation'); }
  else { score += W.overMitigated; details.push(`${taps}x mitigated`); }
  const ote = oteScore((cand.lo + cand.hi) / 2, dr);
  score += ote * W.oteWeight; details.push(`OTE ${ote}`);
  return { ...cand, score: clamp(Math.round(score), 0, 100), details, taps, gap, ote };
}
function planSmc(s, entry, sl) {
  const buy = s.dir === 'BUY'; const risk = Math.abs(entry - sl);
  if (!(risk > 0) || !Number.isFinite(entry) || !Number.isFinite(sl)) return { ok: false, why: 'invalid entry/SL distance' };
  if (buy && !(sl < entry)) return { ok: false, why: 'BUY SL must be below entry' };
  if (!buy && !(sl > entry)) return { ok: false, why: 'SELL SL must be above entry' };
  const lv = (s.liq || []).filter((p) => (buy ? p > entry : p < entry)).sort((a, b) => (buy ? a - b : b - a));
  for (let i = 0; i < lv.length; i++) {
    const rr = Math.abs(lv[i] - entry) / risk;
    if (rr >= MIN_RR - 1e-9) {
      const hasTp2 = lv[i + 1] != null;
      // A synthetic TP2 must lie BEYOND TP1 (v4.6 bug: when the only target was >3.5R away, TP2 sat below TP1).
      const synth = buy ? Math.max(entry + CFG.lifecycle.syntheticTp2R * risk, lv[i] + CFG.lifecycle.tp2MinGapR * risk) : Math.min(entry - CFG.lifecycle.syntheticTp2R * risk, lv[i] - CFG.lifecycle.tp2MinGapR * risk);
      const tp2 = hasTp2 ? lv[i + 1] : synth;
      const t1 = CFG.lifecycle.tp1Pct;
      return {
        ok: true,
        entry,
        sl,
        tp: lv[i],
        tp2,
        tpType: 'liquidity',
        tp2Type: hasTp2 ? 'liquidity' : 'synthetic',
        rr,
        partials: [{ tp: lv[i], pct: t1, type: 'liquidity' }, { tp: tp2, pct: 100 - t1, type: hasTp2 ? 'liquidity' : 'synthetic' }],
        beAfterTp1: true
      };
    }
  }
  return { ok: false, why: `no liquidity target gives 1:${MIN_RR}` };
}
function slFor(s) {
  const buy = s.dir === 'BUY', z = s.zone;
  const pad = s.a15 * CFG.lifecycle.slPadAtr;
  return buy ? Math.min(s.inv, z.lo) - s.buf - pad : Math.max(s.inv, z.hi) + s.buf + pad;
}
const TRADE_STATES = ['pending', 'tapped', 'active', 'tp1-hit', 'invalidated', 'expired', 'completed', 'ambiguous'];
const FINISHED = ['invalidated', 'expired', 'completed', 'ambiguous'];

// Freeze = SAGE never invents a winner; a frozen trade can never be resolved later by another candle.
function freezeAmbiguous(s, k, from, effSl, effTp, reason) {
  s.ambiguousFrom = from; s.state = 'ambiguous'; s.outcome = 'unknown'; s.exitT = k.t;
  s.exitReason = reason;
  s.review = { needed: true, reason, candle: { t: k.t, o: k.o, h: k.h, l: k.l, c: k.c }, from, entry: s.entry, sl: s.sl, effSl, tp: s.tp, tp2: s.tp2, effTp, remainingPct: s.remainingPct, dir: s.dir };
  return { type: 'ambiguous', state: 'ambiguous', ambiguous: true, outcome: 'unknown', why: reason, review: s.review };
}
function fillTp1(s, k, price) {
  const t1 = CFG.lifecycle.tp1Pct, rest = 100 - t1;
  s.state = 'tp1-hit';
  s.tp1Hit = true; s.tp1Price = price; s.tp1T = k.t;
  s.partialsFilled = [{ tp: price, pct: t1, type: s.tpType || 'liquidity', t: k.t }];
  s.remainingPct = rest; s.slAfterTp1 = s.entry;
  return { type: 'tp1-hit', state: 'tp1-hit', partial: { tp: price, pct: t1 }, remainingPct: rest, beSl: s.entry, why: `TP1 hit: ${t1}% closed, remaining ${rest}% SL moved to breakeven, now managing to TP2.` };
}
function completeTp2(s, k, price) {
  const rest = 100 - CFG.lifecycle.tp1Pct;
  s.state = 'completed'; s.outcome = 'win'; s.exitReason = 'TP2';
  s.tp2Hit = true; s.tp2Price = price; s.tp2T = k.t; s.exitPrice = price; s.exitT = k.t;
  s.partialsFilled = [...(s.partialsFilled || []), { tp: price, pct: rest, type: s.tp2Type || 'synthetic', t: k.t }];
  s.remainingPct = 0;
  return { type: 'tp2-hit', state: 'completed', outcome: 'win', why: `TP2 hit: remaining ${rest}% closed. Trade completed.` };
}
// exitReason is decided BEFORE state changes; a BE stop after TP1 is a COMPLETED partial win, not "invalidated".
function updateTradeLifecycle(s, k) {
  if (s.state !== 'active' && s.state !== 'tp1-hit') return null;
  const buy = s.dir === 'BUY';
  const afterTp1 = s.state === 'tp1-hit';
  const effSl = afterTp1 && s.beAfterTp1 ? s.entry : s.sl;
  const effTp = afterTp1 ? s.tp2 : s.tp;
  const hitTp = buy ? k.h >= effTp : k.l <= effTp;
  const hitSl = buy ? k.l <= effSl : k.h >= effSl;
  if (hitTp && hitSl) {
    return freezeAmbiguous(s, k, s.state, effSl, effTp, 'TP and SL crossed in the same candle — intrabar order unknown, trade frozen for manual review');
  }
  if (hitSl) {
    s.exitPrice = effSl; s.exitT = k.t; s.remainingPct = 0;
    if (afterTp1) {
      s.state = 'completed'; s.outcome = 'partial-win'; s.exitReason = `breakeven after TP1 (remaining ${100 - CFG.lifecycle.tp1Pct}%)`;
      return { type: 'breakeven-stop', state: 'completed', exitPrice: effSl, outcome: 'partial-win', why: s.exitReason };
    }
    s.state = 'invalidated'; s.outcome = 'loss'; s.exitReason = 'stopped at SL';
    return { type: 'stopped', state: 'invalidated', exitPrice: effSl, outcome: 'loss', why: s.exitReason };
  }
  if (hitTp) {
    if (afterTp1) return completeTp2(s, k, effTp);
    const tp1 = fillTp1(s, k, effTp);
    // v4.7: the SAME candle may already have travelled on to TP2 (v4.6 needed a second candle to re-reach it).
    const tp2Reached = buy ? k.h >= s.tp2 : k.l <= s.tp2;
    if (!tp2Reached) return tp1;
    // Once TP1 filled, the BE stop is live. If this candle also touched the entry price, whether that happened before
    // TP1 (harmless) or after it (stopped at BE) is unknowable from OHLC → freeze the remaining part, never guess.
    const beTouched = buy ? k.l <= s.entry : k.h >= s.entry;
    if (beTouched) return freezeAmbiguous(s, k, 'tp1-hit', s.entry, s.tp2, 'TP1 and TP2 reached in one candle that also touched breakeven — intrabar order unknown (TP1 filled, remaining part frozen for manual review)');
    return { ...completeTp2(s, k, s.tp2), sameCandle: true, tp1: tp1.partial };
  }
  return { type: 'still-active', state: s.state, remainingPct: afterTp1 ? 100 - CFG.lifecycle.tp1Pct : 100 };
}
// ctx.replay = true  → re-reading history: remember the tap, NEVER enter (only the last closed candle may enter, as in the original).
function evaluateCandleInner(s, k, ctx = {}) {
  if (s.state === 'active' || s.state === 'tp1-hit') return updateTradeLifecycle(s, k) || { type: 'still-active', state: s.state };
  if (FINISHED.includes(s.state)) return { type: 'terminal', state: s.state, why: `trade already ${s.state}, no re-entry` };
  const buy = s.dir === 'BUY', z = s.zone;
  if (buy ? k.c < s.inv - CFG.lifecycle.invalidateAtr * s.a15 : k.c > s.inv + CFG.lifecycle.invalidateAtr * s.a15) { s.state = 'invalidated'; return { type: 'invalidated', why: 'price closed beyond sweep extreme — invalid' }; }
  if (buy ? k.c < z.lo - s.buf : k.c > z.hi + s.buf) { s.state = 'invalidated'; return { type: 'invalidated', why: `price closed through ${z.poi} — POI broken` }; }
  if (k.t - s.chochT > MAX_AGE * 900) { s.state = 'expired'; return { type: 'invalidated', why: 'setup expired without retrace' }; }
  const tapped = buy ? (k.l <= z.hi && k.c >= z.lo - s.buf) : (k.h >= z.lo && k.c <= z.hi + s.buf);
  if (!tapped) return null;
  s.touched = true; s.stage = 'tapped'; if (s.state === 'pending') s.state = 'tapped';
  const dirClose = buy ? k.c > k.o : k.c < k.o;
  const holds = buy ? k.c >= z.lo : k.c <= z.hi;
  const bodyOk = Math.abs(k.c - k.o) >= s.a15 * CFG.lifecycle.bodyAtr;
  if (!(dirClose && holds && bodyOk)) { s.why = `Price in ${z.poi} ${fmt(z.lo)} - ${fmt(z.hi)}. SAGE waits for M15 close ${buy ? 'up' : 'down'} with body >= ${CFG.lifecycle.bodyAtr} ATR.`; return null; }
  const p = planSmc(s, k.c, slFor(s));
  if (!p.ok) { s.why = p.why; return null; }
  if (ctx.replay) { s.why = `Historical tap of ${z.poi} ${fmt(z.lo)} - ${fmt(z.hi)} already passed — SAGE only enters on the latest closed candle.`; return null; }
  if (s.enteredOnce) return { type: 'already-entered', state: s.state, why: 'already entered — subsequent candles manage the trade, not re-enter' };
  // Gates come LAST and only ever stop an ENTRY. (v4.8 checked them first, so a blocked candle skipped invalidation/expiry, and the
  // candle was not consumed: once the block lifted, the same closed candle could still be entered at its stale close.)
  if (ctx.allowEnter === false) return { type: 'blocked', why: ctx.holdReason || 'Entry held by news/daily limit.' };
  if (ctx.news && ctx.news.blocked) return { type: 'blocked', why: ctx.news.reason };
  if (ctx.spread && ctx.spread.status !== 'PASS' && !ctx.spread.bypassed) return { type: 'blocked', why: `spread ${ctx.spread.status}: ${ctx.spread.reason}` };
  Object.assign(s, {
    entry: p.entry, sl: p.sl, tp: p.tp, tp2: p.tp2, tpType: p.tpType, tp2Type: p.tp2Type,
    rr: p.rr, partials: p.partials, beAfterTp1: true,
    enteredAt: k.t, enteredOnce: true, state: 'active',
    tp1Hit: false, tp2Hit: false, remainingPct: 100, partialsFilled: [], exitReason: null,
  });
  s.why = `Retrace into ${z.poi} ${fmt(z.lo)} - ${fmt(z.hi)} after ${s.sweepKind} sweep + CHoCH. Liq ${s.liqScore?.score} · POI ${s.poi?.score} · Disp ${s.dq?.score}.`;
  return { type: 'entered', entry: p.entry, sl: p.sl, tp: p.tp, tp2: p.tp2, tpType: p.tpType, tp2Type: p.tp2Type, rr: p.rr, partials: p.partials, beAfterTp1: true, model: MODEL };
}
// Each candle is processed AT MOST ONCE per setup (lastProcessedT). Re-feeding the same or an older candle is a no-op,
// so a retried poll can never double-count TP1/TP2/SL. A 'blocked' candle (news/spread) is consumed too: the next entry chance is the next candle.
function evaluateCandle(s, k, ctx = {}) {
  if (Number.isFinite(s.lastProcessedT) && k.t <= s.lastProcessedT) return { type: 'duplicate', state: s.state, why: `candle ${k.t} already processed (last ${s.lastProcessedT}) — ignored` };
  const r = evaluateCandleInner(s, k, ctx);
  s.lastProcessedT = k.t;   // EVERY candle is consumed, including a 'blocked' one: a candle blocked at its close can never be entered later
  return r;
}
function step(s, k, hist, now, opts = {}) {
  // hist/now intentionally unused: evaluateCandle uses only k + s so replay and live stay identical.
  return evaluateCandle(s, k, opts);
}
// Maps the v4.3 event types onto the two types an older tracker understands ('entered' / 'invalidated').
function legacyEvent(r) {
  if (!r) return null;
  if (r.type === 'entered' || r.type === 'invalidated') return r;
  if (r.type === 'stopped') return { type: 'invalidated', why: r.why };
  return r;   // tp1-hit, tp2-hit, breakeven-stop, ambiguous... have no legacy equivalent: the tracker must handle them
}
function checklist(s, ctx = {}) {
  if (!s) return CHECK_NAMES.map((name, i) => ({ name, short: SHORT[i], ok: i === 0 ? !!ctx.trendKnown : i === 9 ? !!(ctx.newsClear && ctx.spreadOk && ctx.sessionOk && ctx.volOk) : false }));
  const TH = s.thresholds || CFG.thresholds;
  const ok = [
    ctx.trendKnown === true,
    (s.liqScore?.score || 0) >= TH.liq, !!s.sweepKind, (s.dq?.score || 0) >= TH.dq, !!(s.choch && s.held),
    (s.poi?.score || 0) >= TH.poi, !!s.pdOk, !!(s.touched || s.state === 'active'),
    Number.isFinite(s.sl) && (s.rr || 0) >= MIN_RR - 1e-9 && (s.dir === 'BUY' ? s.sl < s.entry : s.sl > s.entry),
    ctx.newsClear === true && ctx.spreadOk === true && ctx.sessionOk === true && ctx.volOk === true,
  ];
  return CHECK_NAMES.map((name, i) => ({ name, short: SHORT[i], ok: !!ok[i] }));
}
// AS-OF helpers: use only information that existed when candle j had closed.
// A fractal pivot (L=3) at index i is only CONFIRMED once candle i+3 has closed.
function mssAsOf(cc, piv, j) {
  const ph = piv.highs.filter((p) => p.i + CFG.scan.pivotLen <= j && p.i >= j - 25);
  let mss = ph.length ? ph[ph.length - 1].p : -Infinity;
  if (!Number.isFinite(mss)) { for (let x = Math.max(0, j - 10); x < j; x++) mss = Math.max(mss, cc[x].h); }
  return mss;
}
// Sell-side liquidity visible at candle j: confirmed swing lows, the previous-day low relative to j's own day,
// and the last COMPLETED Asia window before j. Later days / later pivots can never leak in.
function levelsAsOf(cc, piv, j, lo = 0, hi = Infinity, asOf = null) {   // asOf: optional {day, asia} the caller already computed for j
  const lv = piv.lows.filter((p) => p.i >= lo && p.i <= hi && p.i + CFG.scan.pivotLen < j).map((p) => ({ p: p.p, i: p.i, kind: 'swing low' }));
  const d = asOf ? asOf.day : prevDay(cc, j + 1), a = asOf ? asOf.asia : asiaRange(cc, j);
  if (d) lv.push({ p: d.lo, i: -1, kind: 'previous-day low' });
  if (a) lv.push({ p: a.lo, i: -2, kind: 'asia low' });
  return lv;
}
// ---- scanBuy building blocks: each returns null / {fail} instead of nested `continue`s ----
// Sweep of level L by candle j: not already taken out, closed back above within the window. Returns {sweepLow, inducement} or null.
function confirmSweep(cc, L, j, Aj, n) {
  const C = CFG.scan, k = cc[j];
  if (L.i >= 0 && L.i >= j - 1) return null;
  if (!(k.l < L.p - C.sweepTolAtr * Aj)) return null;
  for (let x = (L.i < 0 ? Math.max(0, j - C.takenLookback) : L.i + 1); x < j; x++) if (cc[x].l < L.p - C.sweepTolAtr * Aj) return null;
  let back = k.c > L.p;
  for (let x = j + 1; !back && x <= Math.min(j + C.backWindow, n - 1); x++) if (cc[x].c > L.p) back = true;
  if (!back) return null;
  const sweepLow = Math.min(...cc.slice(j, Math.min(j + C.sweepLowWindow, n)).map((x) => x.l));
  let inducement = false;
  for (let x = Math.max(0, j - C.inducementLookback); x < j; x++) if (cc[x].h > L.p + Aj * C.inducementAtr && cc[x].c < cc[x].o) { inducement = true; break; }
  return { sweepLow, inducement };
}
// CHoCH = first close above the as-of MSS level; "held" = a later close (within the hold window) is still above it.
// ("held" is a hold-confirmation of the CHoCH, NOT a separate higher-structure break — mislabelled "BOS" in v4.2.)
function findChoch(cc, piv, j, n) {
  const C = CFG.scan, mss = mssAsOf(cc, piv, j);
  if (!Number.isFinite(mss)) return { skip: true };
  let m = -1; for (let x = j; x <= Math.min(j + C.chochWindow, n - 1); x++) if (cc[x].c > mss) { m = x; break; }
  if (m < 0) return { fail: 'liquidity was swept but there is no CHoCH yet' };
  let held = false; for (let x = m + 1; x <= Math.min(m + C.holdWindow, n - 1); x++) if (cc[x].c > mss) { held = true; break; }
  if (!held) return { fail: 'CHoCH did not hold (no later close above the MSS level)' };
  return { mss, m, held };
}
// Unmitigated FVGs created between the sweep and one candle after the CHoCH, plus the last bearish candle before the impulse (OB).
// (v4.2 "Breaker" removed: it was a bearish FVG inside the leg, not a breaker block.)
function findPoiShapes(cc, j, m, Am, n) {
  const C = CFG.scan, fvgs = [];
  for (let t = j + 1; t <= Math.min(m + 1, n - 2); t++) {
    if (cc[t + 1].l > cc[t - 1].h && cc[t + 1].l - cc[t - 1].h >= C.fvgMinAtr * Am) {
      let used = false; for (let x = t + 2; x < n; x++) if (cc[x].c < cc[t - 1].h) { used = true; break; }
      if (!used) fvgs.push({ lo: cc[t - 1].h, hi: cc[t + 1].l });
    }
  }
  let u = -1; for (let x = j; x <= m; x++) if (cc[x].c > cc[x].o && cc[x].c - cc[x].o >= C.impulseBodyAtr * Am) { u = x; break; }
  let ob = null;
  for (let x = (u < 0 ? m : u) - 1; x >= Math.max(0, j - C.obLookback); x--) {
    if (cc[x].c < cc[x].o) { const wide = cc[x].h - cc[x].l > C.wideObAtr * Am; ob = { lo: wide ? Math.min(cc[x].o, cc[x].c) : cc[x].l, hi: wide ? Math.max(cc[x].o, cc[x].c) : cc[x].h }; break; }
  }
  return { fvgs, ob };
}
function poiCandidates(fvgs, ob) {
  const raw = [];
  if (ob) for (const g of fvgs) if (Math.max(g.lo, ob.lo) < Math.min(g.hi, ob.hi)) raw.push({ lo: Math.max(g.lo, ob.lo), hi: Math.min(g.hi, ob.hi), poi: 'OB+FVG' });
  for (const g of fvgs) raw.push({ ...g, poi: 'FVG' });
  if (ob) raw.push({ ...ob, poi: 'OB' });
  return raw;
}
function firstTap(cc, m, n, zone, buf) { for (let x = m + 1; x < n; x++) if (cc[x].l <= zone.hi && cc[x].c >= zone.lo - buf) return x; return -1; }
// Invalidation of a still-open setup (ATR and buffer are the setup's own, frozen at its CHoCH candle).
function deadReason(cc, j, m, n, sweepLow, A, zone, buf, tappedIdx) {
  for (let x = j + 1; x < n; x++) if (cc[x].c < sweepLow - CFG.scan.deadSweepAtr * A) return 'price closed back below swept low — invalid';
  if (tappedIdx >= 0) for (let x = tappedIdx; x < n; x++) if (cc[x].c < zone.lo - buf) return 'price closed through POI';
  if (n - 1 - m > MAX_AGE) return 'setup too old';
  return null;
}
// Unswept buy-side liquidity above price: M15 pivot highs, H1 pivot highs, previous-day high, Asia high (de-duplicated, ascending).
function liquidityTargets(cc, hh, piv, n, evalIdxH1, day, asia, A) {
  const C = CFG.scan, last = cc[n - 1].c, liq = [];
  const maxAfter = (idx) => { let h = -Infinity; for (let x = idx + 1; x < n; x++) h = Math.max(h, cc[x].h); return h; };
  for (const p of piv.highs) if (p.i >= n - C.pivotLookback && p.p > maxAfter(p.i)) liq.push(p.p);
  const hp = pivots(hh, C.h1PivotLen, evalIdxH1).highs;
  for (const q of hp) { let ex = false; for (let x = q.i + 1; x < evalIdxH1; x++) if (hh[x].h > q.p) { ex = true; break; } if (!ex && q.p > last) liq.push(q.p); }
  if (day && day.hi > last) liq.push(day.hi);
  if (asia && asia.hi > last) liq.push(asia.hi);
  liq.sort((a, b) => a - b);
  const uniq = []; for (const p of liq) if (!uniq.length || p - uniq[uniq.length - 1] > C.liqDedupeAtr * A) uniq.push(p);
  return uniq;
}
// Retrace buffer = max(0.5 ATR, 0.005% of |price|). |price|: SELL runs on mirrored (negative) prices — v4.6 used the signed
// price, so the price floor silently never applied to SELL.
function retraceBuffer(cc, n, A) { return Math.max(A * CFG.scan.bufAtr, Math.abs(cc[n - 1].c) * CFG.scan.bufPriceFrac); }
// BUY-side scan (SELL = same scan on mirrored candles). opts.pick: 'latest' (default) = most recent valid setup, 'best' = highest-scoring one.
// Returns the setup, or {why, diagnostics}.
// Everything that DEFINES the setup is measured with the ATR as of its own candle (Aj at the sweep, Am at the CHoCH).
function scanBuy(cc, hh, opts = {}, evalIdx = cc.length, evalIdxH1 = hh.length) {
  const C = CFG.scan, TH = resolveThresholds(opts), FW = CFG.score.final;
  const n = evalIdx; const A = atr(cc, 14, n);
  if (n < C.minCandles || !(A > 0)) return { why: 'not enough clean candles' };
  const start = Math.max(3, n - C.lookback);
  const pivStart = Math.max(C.pivotLen, Math.min(start - 25, n - C.pivotLookback));
  const piv = pivots(cc, C.pivotLen, n, pivStart);
  const day = prevDay(cc, n); const asia = asiaRange(cc, n);
  let why = 'no liquidity sweep with a CHoCH yet', whySet = false, best = null; const diagnostics = [];
  const fail = (msg, j) => { diagnostics.push({ j, msg }); if (!whySet) { why = msg; whySet = true; } };
  for (let j = n - 2; j >= start; j--) {
    const Aj = atr(cc, 14, j + 1);            // ATR as of the sweep candle
    if (!(Aj > 0)) continue;
    // computed once per candle j (v4.6 recomputed them per level)
    const asOf = { day: prevDay(cc, j + 1), asia: asiaRange(cc, j), piv: { lows: piv.lows.filter((p) => p.i <= j - C.pivotLen) } };
    for (const L of levelsAsOf(cc, piv, j, start - 20, n - 6, asOf)) {
      const sw = confirmSweep(cc, L, j, Aj, n); if (!sw) continue;
      const liqScore = liquidityScore({ ...L, inducement: sw.inducement }, cc, asOf.day, asOf.asia, Aj, j, j + 1, asOf.piv);
      if (liqScore.score < TH.liq) { fail(`liquidity score ${liqScore.score} < ${TH.liq} (${liqScore.details.join(', ')})`, j); continue; }
      const ch = findChoch(cc, piv, j, n);
      if (ch.skip) continue;
      if (ch.fail) { fail(ch.fail, j); continue; }
      const { mss, m, held } = ch;
      // The sweep extreme is fixed AS OF the CHoCH candle (v4.8 looked up to 3 candles past the sweep even when the CHoCH came sooner,
      // so a young setup's invalidation level could still move while new candles arrived).
      const sweepLow = Math.min(...cc.slice(j, Math.min(j + C.sweepLowWindow, m + 1)).map((x) => x.l));
      const Am = atr(cc, 14, m + 1);            // ATR as of the CHoCH candle
      if (!(Am > 0)) continue;
      // Buffer, ATR and H1 ATR are frozen at the CHoCH candle: the same setup gets the same stop whenever it is evaluated (v4.8 used 'now').
      const bufM = retraceBuffer(cc, m + 1, Am);
      let h1n = evalIdxH1; while (h1n > 0 && hh[h1n - 1].t + 3600 > cc[m].t + 900) h1n--;
      const aHm = h1n >= 15 ? atr(hh, 14, h1n) : null;
      const dq = displacementQuality(cc, j, m, sweepLow, Am);
      if (dq.score < TH.dq) { fail(`displacement quality ${dq.score} < ${TH.dq} (impulse ${dq.impulseRatio.toFixed(2)} ATR)`, j); continue; }
      const { fvgs, ob } = findPoiShapes(cc, j, m, Am, n);
      if (!fvgs.length && !ob) { fail('no FVG / OB after CHoCH', j); continue; }
      let legHigh = -Infinity; for (let x = j; x <= m; x++) legHigh = Math.max(legHigh, cc[x].h);
      const dr = dealingRange(sweepLow, legHigh); const eq = dr.eq;
      const inDiscount = (z) => (z.lo + z.hi) / 2 <= eq + C.discountTolAtr * Am;
      const scored = poiCandidates(fvgs, ob).map((c) => scoreOnePoi(c, cc, j, m, Am, dr, n)).filter(inDiscount).sort((a, b) => b.score - a.score);
      if (!scored.length) { fail('POI in premium, not discount — skipped', j); continue; }
      const zone = scored[0];
      if (zone.score < TH.poi) { fail(`best POI score ${zone.score} < ${TH.poi} (${zone.details.join(', ')})`, j); continue; }
      const tappedIdx = firstTap(cc, m, n, zone, bufM);
      const dead = deadReason(cc, j, m, n, sweepLow, Am, zone, bufM, tappedIdx);
      if (dead) { fail(dead, j); continue; }
      const liq = liquidityTargets(cc, hh, piv, n, evalIdxH1, day, asia, Am);
      const cand = {
        j,
        m,
        A: Am,
        buf: bufM,
        AH: aHm,
        zone: { lo: zone.lo, hi: zone.hi, poi: zone.poi },
        sweepLevel: L.p,
        sweepKind: L.kind,
        sweepLow,
        mss,
        legHigh,
        eq,
        liq,
        touched: tappedIdx >= 0,
        chochT: cc[m].t,
        liqScore,
        dq,
        poi: zone,
        dr,
        held,
        inducement: sw.inducement,
        diagnostics,
        Aj,
        Am,
        thresholds: TH
      };
      if (opts.pick !== 'best') return cand;                     // default 'latest': the most recent valid setup (v4.6 behaviour)
      const sc = liqScore.score * FW.liq + dq.score * FW.dq + zone.score * FW.poi;   // 'best': highest quality; ties keep the more recent one
      if (!best || sc > best.sc) best = { sc, cand };
    }
  }
  if (best) return best.cand;
  return { why, diagnostics };
}
function build(res, dir, trend, price, aH, extra = {}) {
  const buy = dir === 'BUY'; const sg = buy ? 1 : -1;
  const zone = buy ? res.zone : { lo: -res.zone.hi, hi: -res.zone.lo, poi: res.zone.poi };
  const poi = buy ? res.poi : { ...res.poi, lo: -res.poi.hi, hi: -res.poi.lo };
  const dr = res.dr ? (buy
    ? { lo: res.dr.lo, hi: res.dr.hi, eq: res.dr.eq, fib62: res.dr.fib62, fib79: res.dr.fib79 }
    : { lo: -res.dr.hi, hi: -res.dr.lo, eq: -res.dr.eq, fib62: -res.dr.fib79, fib79: -res.dr.fib62 }
  ) : null;
  const s = {
    engine: MODEL, dir, kind: 'smc', state: 'pending', stage: res.touched ? 'tapped' : 'waiting', trend: TREND_WORD[trend],
    zone: { id: `${buy ? 'D' : 'S'}-${res.chochT}-${Math.round(zone.lo * 1e5)}`, type: buy ? 'demand' : 'supply', lo: zone.lo, hi: zone.hi, t: res.chochT, poi: zone.poi, visitsBefore: 0 },
    inv: sg * res.sweepLow, buf: res.buf, a15: res.A, aH: res.AH ?? aH, chochT: res.chochT, createdT: res.chochT,
    sweepKind: buy ? res.sweepKind : res.sweepKind.replace('low', 'high'), sweepLevel: sg * res.sweepLevel,
    displaced: true, choch: true, held: !!res.held, bos: !!res.held /* legacy alias */, inducement: !!res.inducement, pdOk: true, touched: !!res.touched, enteredOnce: false,
    liq: res.liq.map((p) => sg * p).sort((a, b) => (buy ? a - b : b - a)),
    liqScore: res.liqScore, dq: res.dq, poi, dr, thresholds: res.thresholds,
    support: buy ? zone.lo : null, resistance: buy ? null : zone.hi, obs: [],
    range: { lo: buy ? res.sweepLow : -res.legHigh, hi: buy ? res.legHigh : -res.sweepLow },
    news: extra.news, session: extra.session, volatility: extra.volatility, spread: extra.spread, diagnostics: res.diagnostics || [],
  };
  s.zoneId = s.zone.id; s.sl = slFor(s);
  const ce = (zone.lo + zone.hi) / 2;
  const p = planSmc(s, ce, s.sl); if (!p.ok) return null;
  Object.assign(s, { entry: p.entry, tp: p.tp, tp2: p.tp2, tpType: p.tpType, tp2Type: p.tp2Type, rr: p.rr, partials: p.partials, beAfterTp1: true });
  s.why = `After ${s.sweepKind} sweep + CHoCH, wait retrace into ${zone.poi} ${fmt(zone.lo)} - ${fmt(zone.hi)} (${buy ? 'discount' : 'premium'}), OTE ${dr ? fmt(dr.fib62) + ' - ' + fmt(dr.fib79) : ''}. Scores: Liq ${s.liqScore.score} · Disp ${s.dq.score} · POI ${s.poi.score}.`;
  return s;
}
// ONE rule, used by every path (replay, backtest replay, walk-forward, resume): an event that invalidates the setup or freezes it
// as ambiguous ends it; nothing else does. (v4.8: live replay and backtest wiring each had their own, different list.)
function eventDeath(r) { return r && (r.type === 'invalidated' || r.type === 'ambiguous') ? r.why : null; }
// Only the LAST closed candle may produce an entry; earlier candles only mark taps/invalidations. `events` (optional) collects what happened.
function replaySetup(s, cc, m, events = null) {
  let dead = null;
  for (let i = m + 1; i < cc.length && !dead; i++) {
    const last = i === cc.length - 1;
    const r = evaluateCandle(s, cc[i], { news: null, spread: null, replay: !last });
    if (r && r.type !== 'duplicate' && events) events.push({ i, t: cc[i].t, zoneId: s.zoneId, ...r });
    dead = eventDeath(r);
  }
  return dead;
}
// Replays an ALREADY-FIXED setup candle by candle (entries allowed on any candle). It is NOT a source of statistics: a setup that was
// built with data up to 'now' already knows its future. Use walkForward() for results.
// Result in R-multiples for a finished trade. costs = {spread, slippage} in PRICE units: one spread plus slippage on entry and on exit.
// An open trade has no result yet; an ambiguous (frozen) trade is 'unresolved' — SAGE never guesses its outcome.
function tradeResult(s, costs = null) {
  const risk = Math.abs(s.entry - s.sl);
  if (!(risk > 0) || !Number.isFinite(risk)) return null;
  const buy = s.dir === 'BUY', t1 = CFG.lifecycle.tp1Pct / 100;
  const R = (px) => (buy ? px - s.entry : s.entry - px) / risk;
  let gross;
  if (s.state === 'completed' && s.outcome === 'win') gross = t1 * R(s.tp1Price) + (1 - t1) * R(s.tp2Price);
  else if (s.state === 'completed' && s.outcome === 'partial-win') gross = t1 * R(s.tp1Price);   // remainder stopped at breakeven = 0R
  else if (s.state === 'invalidated' && s.outcome === 'loss') gross = R(s.exitPrice);
  else return { status: s.state === 'ambiguous' ? 'unresolved' : 'open', grossR: null, costR: null, netR: null };
  const c = costs || {}, pos = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  const costR = (pos(c.spread) + 2 * pos(c.slippage)) / risk;
  return { status: 'closed', grossR: gross, costR, netR: gross - costR };
}
function backtestSetup(s, cc, m, ctx = {}) {
  // Fail closed: replaying without the news / spread gates takes trades live execution would block (v4.8 did that silently).
  const gated = typeof ctx.gatesAt === 'function' || ctx.news != null || ctx.spread != null;
  if (!gated && ctx.ungated !== true) throw new Error('backtestSetup: pass ctx.gatesAt(candle, i) -> {news, spread} (the SAME gates live uses), or ctx.ungated = true to replay WITHOUT news/spread gates on purpose');
  const events = [];
  for (let i = m + 1; i < cc.length; i++) {
    const g = typeof ctx.gatesAt === 'function' ? (ctx.gatesAt(cc[i], i) || {}) : {};
    const r = evaluateCandle(s, cc[i], { news: g.news ?? ctx.news ?? null, spread: g.spread ?? ctx.spread ?? null, replay: false });
    if (r && r.type !== 'duplicate') events.push({ i, t: cc[i].t, zoneId: s.zoneId, ...r });
    if (FINISHED.includes(s.state)) break;
  }
  return { events, finalState: s.state, outcome: s.outcome || null, exitReason: s.exitReason || null, result: tradeResult(s, ctx.costs), gated };
}
// Input validation: candles, optional grid alignment, history length, and the option values that would otherwise fail silently.
// Candle timestamps must sit on the grid (M15 on :00/:15/:30/:45, H1 on the hour): everything downstream (sessions, previous day,
// Asia range, closed-candle detection) assumes it. Returns a message for the first off-grid candle, or null.
function alignmentIssue(c15, c60) {
  const b15 = c15.findIndex((k) => k.t % 900 !== 0), b60 = c60.findIndex((k) => k.t % 3600 !== 0);
  if (b15 >= 0) return `c15[${b15}]: timestamp ${c15[b15].t} not aligned to the M15 grid`;
  if (b60 >= 0) return `c60[${b60}]: timestamp ${c60[b60].t} not aligned to the H1 grid`;
  return null;
}
function stateError(st) {
  if (st != null && (typeof st !== 'object' || typeof st.zoneId !== 'string' || (st.dir !== 'BUY' && st.dir !== 'SELL') || !TRADE_STATES.includes(st.state))) {
    return 'opts.state must be the setup object a previous analyze() returned in out.setup';
  }
  return null;
}
// Input validation: candles, grid alignment, history length, and the option values that would otherwise fail silently.
function inputError(c15, c60, opts) {
  const err15 = validateCandles(c15, 'c15'); if (err15) return err15;
  const err60 = validateCandles(c60, 'c60'); if (err60) return err60;
  const mis = alignmentIssue(c15, c60);
  if (mis && !opts.allowMisaligned) return `${mis} (v4.9 checks this by default; set opts.allowMisaligned = true only if your broker really sends off-grid candles)`;
  if (c15.length < 60) return 'not enough candles';
  if (c60.length < 30) return 'not enough H1 candles';
  if (opts.preset != null && !CFG.presets[opts.preset]) return `unknown opts.preset "${opts.preset}" (use ${Object.keys(CFG.presets).join(' | ')})`;
  if (opts.pick != null && opts.pick !== 'latest' && opts.pick !== 'best') return `unknown opts.pick "${opts.pick}" (use latest | best)`;
  if (opts.backtest) return 'opts.backtest was removed in v4.9: it built the setup with data up to "now" and replayed it over history (look-ahead). Use walkForward(c15, c60, opts).';
  return stateError(opts.state);
}
// News + spread gates, fail-closed: UNKNOWN / MISSING / STALE / BLOCKED never pass. Only the explicit opt-ins can, and each is reported.
function feedGates(opts, cc, nowSec, now, bypassed) {
  let news = newsCheck(nowSec, opts.news || [], opts.symbol, opts.newsFeedUpdatedAtMs ?? null, now);
  let lastEv = opts.lastNewsEvent || null;
  if (!lastEv && Array.isArray(opts.news) && opts.news.length) {
    const { currencies: curs } = currenciesFor(opts.symbol);
    lastEv = opts.news
      .filter((n) => Number.isFinite(n.time) && n.time <= nowSec && ['high', 'medium'].includes(normImpact(n.impact)))
      .filter((n) => { const c = String(n.currency || '').toUpperCase(); return !c || c === 'ALL' || curs.includes(c); })
      .sort((x, y) => y.time - x.time)[0] || null;
  }
  const postNews = postNewsBlock(nowSec, lastEv);
  if (postNews.blocked) news = { ...news, blocked: true, reason: postNews.reason, status: 'BLOCKED' };
  let spread = spreadCheck(opts, atr(cc, 14, cc.length));
  const newsUnknown = news.status === 'UNKNOWN' || news.status === 'MISSING';
  const symbolUncertain = news.status === 'SYMBOL_UNCERTAIN';
  const newsPass = news.status === 'CLEAR' || (!!opts.allowUnknownNews && newsUnknown) || (!!opts.allowUncertainSymbol && symbolUncertain);
  if (news.status !== 'CLEAR' && newsPass) { bypassed.push(symbolUncertain ? 'news-symbol' : 'news'); news = { ...news, blocked: false, bypassed: true }; }
  const spreadPass = spread.status === 'PASS' || (!!opts.allowUnknownSpread && spread.status === 'UNKNOWN');
  if (spread.status !== 'PASS' && spreadPass) { bypassed.push('spread'); spread = { ...spread, ok: true, bypassed: true }; }
  return { news, spread, newsPass, spreadPass, newsUnknown, symbolUncertain };
}
// First failing gate in priority order (news, spread, volatility, session, H1 range) or null. `diag` feeds out.diagnostics.
function gateBlock(g, vol, sess, trend, opts) {
  const { news, spread, newsUnknown, symbolUncertain } = g;
  if (!g.newsPass) return { reason: `NEWS ${news.status}: ${news.reason}${newsUnknown ? ' (pass opts.news + opts.newsFeedUpdatedAtMs, or opts.allowUnknownNews)' : ''}${symbolUncertain ? ' (fix opts.symbol, or opts.allowUncertainSymbol to accept USD-only news matching)' : ''}`, diag: { gate: 'news', status: news.status, reason: news.reason } };
  if (!g.spreadPass) return { reason: `SPREAD ${spread.status}: ${spread.reason}${spread.status === 'UNKNOWN' ? ' (pass opts.spread, or opts.allowUnknownSpread)' : ''}`, diag: { gate: 'spread', status: spread.status, reason: spread.reason } };
  if (!vol.allow && !opts.allowContraction) return { reason: `VOLATILITY BLOCK: ${vol.reason}` };
  if (!sess.allow && !opts.allowOffSession) return { reason: `SESSION BLOCK: ${sess.name} (London ${sess.londonH.toFixed(2)}h, NY ${sess.nyH.toFixed(2)}h)` };
  if (trend === 'range') return { reason: 'H1 RANGE: no directional setup permitted.' };
  return null;
}
// One direction end to end: scan → build → de-dupe → replay → final score. Returns {s, m} or {why, diagnostics?}. `events` collects replay events.

// Chart overlay (real prices, both directions): everything lib/sage/chart.js draws on top of the candles.
// Selling Zone (BUY) / Buying Zone (SELL) at the liquidity target, the swept origin zone, blue liquidity circles on the swing
// highs (SELL: lows) + the sweep, and the trendline-liquidity that was built into the sweep.
function buildChartOverlay(cc, s, dir) {
  const buy = dir === 'BUY', n = cc.length;
  const piv = pivots(cc, 3, n, Math.max(3, n - 140));
  const prior = (x) => (!s.chochT || cc[x.i].t <= s.chochT);
  const sweepIdx = cc.findIndex((k) => k.t >= (s.chochT || 0));
  const circles = [];
  const sideSw = buy ? piv.highs : piv.lows;
  for (const h of sideSw.filter(prior).slice(-3)) circles.push({ t: cc[h.i].t, p: h.p, kind: buy ? 'high' : 'low' });
  if (Number.isFinite(s.inv)) {
    const j = sweepIdx > 0 ? Math.max(0, sweepIdx - 3) : Math.max(0, n - 10);
    let best = null;
    for (let x = Math.max(0, j - 12); x <= Math.min(n - 1, j + 3); x++) { const v = buy ? cc[x].l : cc[x].h; if (best == null || (buy ? v < best.p : v > best.p)) best = { t: cc[x].t, p: v }; }
    if (best) circles.push({ ...best, kind: 'sweep' });
  }
  const lead = (buy ? piv.lows : piv.highs).filter(prior).slice(-5);
  const tl = [];
  for (const l of lead) if (!tl.length || (buy ? l.p < tl[tl.length - 1].p : l.p > tl[tl.length - 1].p)) tl.push({ t: cc[l.i].t, p: l.p });
  const A = s.a15 || atr(cc, 14, n) || Math.abs(cc[n - 1].c) * 0.002;
  const target = (Array.isArray(s.liq) && s.liq.length ? s.liq[s.liq.length - 1] : null) ?? s.tp2 ?? s.tp;
  let sellingZone = null;
  if (Number.isFinite(target)) {
    sellingZone = buy
      ? { lo: target - A * 1.2, hi: target + A * 0.4, label: 'Selling Zone' }
      : { lo: target - A * 0.4, hi: target + A * 1.2, label: 'Buying Zone' };
  }
  const originZone = Number.isFinite(s.inv) && Number.isFinite(s.sweepLevel)
    ? { lo: Math.min(s.inv, s.sweepLevel), hi: Math.max(s.inv, s.sweepLevel) } : null;
  return { sellingZone, originZone, liquidityCircles: circles, trendlineLiquidity: tl.length >= 2 ? tl : [] };
}
function scanSide(dir, ctx, opts, events = null) {
  const { cc, hh, trend, price, aH, news, sess, vol, spread } = ctx, buy = dir === 'BUY';
  const res = scanBuy(buy ? cc : mirror(cc), buy ? hh : mirror(hh), opts, cc.length, hh.length);
  if (res.why) return { why: res.why, diagnostics: (res.diagnostics || []).map((d) => ({ dir, ...d })) };
  const s = build(res, dir, trend, price, aH, { news, session: sess, volatility: vol, spread });
  if (!s) return { why: `no liquidity gives 1:${MIN_RR}` };
  try { s.chartData = buildChartOverlay(cc, s, dir); } catch { /* the overlay is cosmetic */ }
  if ((opts.avoid || []).includes(s.zone.id)) return { why: 'POI already traded' };
  const m = cc.findIndex((k) => k.t === s.chochT);
  const dead = replaySetup(s, cc, m, events);
  if (dead) return { why: dead };
  const FW = CFG.score.final;
  s.checkedT = cc[cc.length - 1].t;
  s.finalScore = Math.round(s.liqScore.score * FW.liq + s.dq.score * FW.dq + s.poi.score * FW.poi + sess.score * FW.session);
  return { s, m: s.chochT };
}
// Fills the public result fields from a setup (fresh or tracked).
function presentSetup(out, s, gx) {
  s.checklist = checklist(s, gx());
  const live = s.state === 'active' || s.state === 'tp1-hit';
  Object.assign(out, {
    signal: live ? s.dir : 'WAIT', mode: live ? MODEL : null, zone: s.zone, support: s.support, resistance: s.resistance,
    entry: s.entry, sl: s.sl, tp: s.tp, tp2: s.tp2, tpType: s.tpType, tp2Type: s.tp2Type, rr: s.rr, partials: s.partials,
    setup: s, checklist: s.checklist, score: s.finalScore, reason: s.why, liqScore: s.liqScore, dq: s.dq, poi: s.poi, dr: s.dr, diagnostics: s.diagnostics,
  });
}
// Advances a setup a PREVIOUS poll returned (opts.state) over the candles it has not seen yet. It is never rebuilt: its zone, stop and
// targets stay exactly as they were at formation, and lastProcessedT survives across polls (v4.8 rebuilt the setup every call, so the
// duplicate guard and the open trade were forgotten). Gates (news, spread, session, volatility, H1 trend) stop ENTRIES only — an open
// trade is always managed, whatever the session says. An un-entered pending/tapped setup is invalidated if H1 flips opposite.
function trackSetup(prev, cc, news, spread, blocked, trend, opts = {}) {
  const s = JSON.parse(JSON.stringify(prev)), events = [];
  if (FINISHED.includes(s.state)) return { s, events };
  const seen = Number.isFinite(s.lastProcessedT) ? s.lastProcessedT : (s.chochT ?? -Infinity);
  const want = s.dir === 'BUY' ? 'up' : 'down';
  const opp = s.dir === 'BUY' ? 'down' : 'up';
  const gate = blocked ? { blocked: true, reason: blocked.reason } : (trend !== want ? { blocked: true, reason: `H1 trend is no longer ${want}` } : news);
  for (let i = 0; i < cc.length; i++) {
    const k = cc[i]; if (k.t <= seen) continue;
    const last = i === cc.length - 1;
    const r = evaluateCandle(s, k, last ? { news: gate, spread, replay: false } : { news: null, spread: null, replay: true });
    if (r && r.type !== 'duplicate' && r.type !== 'still-active') events.push({ i, t: k.t, zoneId: s.zoneId, ...r });
    if (FINISHED.includes(s.state)) break;
  }
  if (!FINISHED.includes(s.state) && (s.state === 'pending' || s.state === 'tapped') && trend === opp && opts.invalidateOnTrendFlip !== false) {
    const lastK = cc[cc.length - 1];
    s.state = 'invalidated';
    s.exitReason = `H1 trend flipped to ${TREND_WORD[trend].toLowerCase()}`;
    s.lastProcessedT = lastK.t;
    events.push({ i: cc.length - 1, t: lastK.t, zoneId: s.zoneId, type: 'invalidated', why: s.exitReason });
  }
  return { s, events };
}
function analyzeCore(c15, c60, opts = {}, misaligned = false) {
  const out = { ok: false, signal: 'WAIT', mode: null, checklist: checklist(null), score: 0, diagnostics: [], gatesBypassed: [], events: [] };
  if (opts.allowMisaligned && misaligned) out.gatesBypassed.push('alignment');
  const now = Number.isFinite(opts.now) ? opts.now : Date.now(), nowSec = Math.floor(now / 1000);
  const end15 = getClosedEnd(c15, MS15, now), end60 = getClosedEnd(c60, MS60, now);
  if (end15 < 60 || end60 < 30) { out.error = 'not enough CLOSED candles'; return out; }
  const cc = c15.slice(0, end15), hh = c60.slice(0, end60);
  const price = cc[cc.length - 1].c, aH = atr(hh, 14, hh.length);
  const bias = biasOf(hh, hh.length), trend = bias.dir;
  const vol = volatilityRegime(cc, cc.length);
  const sess = sessionOf(cc[cc.length - 1].t + 900);
  const g = feedGates(opts, cc, nowSec, now, out.gatesBypassed), { news, spread } = g;
  Object.assign(out, { ok: true, price, trend, trendline: TREND_WORD[trend], atr: atr(cc, 14, cc.length), session: sess, news, volatility: vol, spread, biasStrength: bias.strength, closedCandles: { m15: end15, h1: end60 } });
  const gx = () => ({ trendKnown: trend !== 'range', newsClear: news.status === 'CLEAR', spreadOk: spread.status === 'PASS', sessionOk: sess.allow, volOk: vol.allow });
  const blocked = gateBlock(g, vol, sess, trend, opts);
  const lastClosedT = cc[cc.length - 1].t;
  const cutoff = lastClosedT - (CFG.scan.lookback + MAX_AGE) * 900;
  const retiredIn = Array.isArray(opts.state?._retired) ? opts.state._retired : [];
  let activeRetired = retiredIn.filter((r) => r && typeof r.id === 'string' && Number.isFinite(r.t) && r.t >= cutoff);
  let avoid = [...new Set([...(opts.avoid || []), ...activeRetired.map((r) => r.id)])];
  if (opts.state) {
    const tr = trackSetup(opts.state, cc, news, spread, blocked, trend, opts);
    out.events.push(...tr.events);
    if (!FINISHED.includes(tr.s.state)) {
      if (activeRetired.length) tr.s._retired = activeRetired;
      presentSetup(out, tr.s, gx);
      out.tracked = true;
      return out;
    }
    avoid = [...new Set([...avoid, tr.s.zoneId])];                 // finished zones are never re-detected
    if (!activeRetired.some((r) => r.id === tr.s.zoneId)) {
      activeRetired = [...activeRetired, { id: tr.s.zoneId, t: tr.s.chochT || lastClosedT }];
    }
    tr.s._retired = activeRetired;
    if (tr.events.length) out.closed = tr.s;         // reported once, in the call that finished it
  }
  if (blocked) { out.reason = blocked.reason; out.checklist = checklist(null, gx()); if (blocked.diag) out.diagnostics.push(blocked.diag); return out; }
  const dir = trend === 'up' ? 'BUY' : 'SELL';
  const fresh = [];
  const side = scanSide(dir, { cc, hh, trend, price, aH, news, sess, vol, spread }, { ...opts, avoid }, fresh);
  const found = [], whys = [];
  if (side.s) { found.push(side); out.events.push(...fresh); }
  else { whys.push(`${dir}: ${side.why}`); if (side.diagnostics) out.diagnostics.push(...side.diagnostics); }
  if (!found.length) {
    out.reason = `H1 ${TREND_WORD[trend].toLowerCase()} · Session ${sess.name} · News: ${news.reason} · Vol: ${vol.expansion} · Spread: ${spread.reason}. No valid SMC v${VERSION} setup (${whys.join(' · ') || 'nothing formed'}).`;
    out.checklist = checklist(null, gx());
    return out;
  }
  found.sort((a, b) => (b.s.finalScore - a.s.finalScore) || (b.m - a.m));
  if (activeRetired.length) found[0].s._retired = activeRetired;
  presentSetup(out, found[0].s, gx);
  return out;
}
// analyze(c15, c60, opts) — one poll. Stateless unless you pass opts.state (out.setup or out.closed of the previous poll, JSON-safe):
//   out.events = what happened to the tracked/new setup on the candles processed in THIS call (act on 'entered' exactly once);
//   out.closed = a tracked trade that finished in this call; out.setup = the setup to persist for the next poll.
function analyze(c15, c60, opts = {}) {
  const err = inputError(c15, c60, opts);
  if (err) return { ok: false, signal: 'WAIT', mode: null, checklist: checklist(null), score: 0, diagnostics: [], gatesBypassed: [], events: [], error: err };
  return analyzeCore(c15, c60, opts, !!alignmentIssue(c15, c60));
}
// Walk-forward backtest: polls analyzeCore() at the close of EVERY historical candle with that moment's data only (now = candle close),
// carrying opts.state between polls exactly like a live bot — so decisions can never depend on later candles, every live gate (symbol,
// news, spread, session, volatility, H1 trend, alignment) applies, and live and backtest share one code path.
//   opts.news = the full historical calendar (treated as fresh at every poll); opts.spread or opts.spreadAt(candle, i) = spread per poll;
//   opts.costs = {spread, slippage} for netR; opts.startIndex (default 130 = enough H1 history). Missing news/spread blocks every entry
//   (fail closed) unless you pass allowUnknownNews / allowUnknownSpread — and then gatesBypassed says so.
function walkForward(c15, c60, opts = {}) {
  const err = inputError(c15, c60, { ...opts, state: null });
  if (err) return { ok: false, error: err, trades: [] };
  const misaligned = !!alignmentIssue(c15, c60);
  const trades = [], open = new Map(), bypassed = new Set(); let state = null, polls = 0, unusable = 0, skipped = 0;
  const first = Math.max(60, Number.isInteger(opts.startIndex) ? opts.startIndex : 130);
  for (let e = first; e < c15.length; e++) {
    const nowMs = (c15[e].t + 900) * 1000, o = { ...opts, now: nowMs, state };
    if (Array.isArray(opts.news)) o.newsFeedUpdatedAtMs = nowMs - 60000;
    if (typeof opts.spreadAt === 'function') o.spread = opts.spreadAt(c15[e], e);
    const out = analyzeCore(c15, c60, o, misaligned); polls++;
    if (!out.ok) { unusable++; continue; }
    out.gatesBypassed.forEach((x) => bypassed.add(x));
    for (const ev of out.events) {
      if (ev.type === 'entered') open.set(ev.zoneId, { dir: out.setup.dir, zoneId: ev.zoneId, enteredT: ev.t, entry: ev.entry, sl: ev.sl, tp: ev.tp, tp2: ev.tp2, rr: ev.rr, events: [] });
      else if (open.has(ev.zoneId)) open.get(ev.zoneId).events.push({ t: ev.t, type: ev.type });
    }
    if (out.closed) {
      const t = open.get(out.closed.zoneId);
      if (t) { Object.assign(t, { finalState: out.closed.state, outcome: out.closed.outcome || null, exitT: out.closed.exitT || null, exitReason: out.closed.exitReason || null, result: tradeResult(out.closed, opts.costs) }); trades.push(t); open.delete(out.closed.zoneId); }
      else skipped++;                                // a setup that ended without ever entering is not a trade
    }
    state = out.setup || out.closed || state;
  }
  for (const t of open.values()) { Object.assign(t, { finalState: state && state.zoneId === t.zoneId ? state.state : 'active', outcome: null, exitT: null, exitReason: null, result: state && state.zoneId === t.zoneId ? tradeResult(state, opts.costs) : { status: 'open', grossR: null, costR: null, netR: null } }); trades.push(t); }
  const closed = trades.filter((t) => t.result && t.result.status === 'closed');
  const sum = (k) => closed.reduce((a, t) => a + t.result[k], 0);
  const summary = {
    trades: trades.length, closed: closed.length, open: trades.filter((t) => t.result && t.result.status === 'open').length, unresolved: trades.filter((t) => t.result && t.result.status === 'unresolved').length,
    wins: closed.filter((t) => t.outcome === 'win').length, partialWins: closed.filter((t) => t.outcome === 'partial-win').length, losses: closed.filter((t) => t.outcome === 'loss').length,
    grossR: sum('grossR'), costR: sum('costR'), netR: sum('netR'), avgNetR: closed.length ? sum('netR') / closed.length : null,
  };
  return { ok: true, trades, summary, polls, unusablePolls: unusable, setupsNeverEntered: skipped, gatesBypassed: [...bypassed] };
}
function assertMirror() {
  const base = []; let t = 1700000000;
  for (let i = 0; i < 80; i++) { const c = 100 + Math.sin(i / 5) * 2 + i * 0.05; base.push({ t: t + i * 900, o: c, h: c + 0.5, l: c - 0.5, c: c + 0.1 }); }
  const mirrored = mirror(base);
  for (let i = 0; i < base.length; i++) {
    if (Math.abs(unmirrorPrice(mirrored[i].c) - base[i].c) > 1e-9) throw new Error(`mirror not reversible at ${i}`);
    if (Math.abs(unmirrorPrice(mirrored[i].h) - base[i].l) > 1e-9) throw new Error(`mirror h/l swap failed at ${i}`);
  }
  return true;
}
// ---------------------------------------------------------------------------------------------------------------------
// Test fixtures (deterministic, used only by selfTest): a structured random market on the M15 grid, and hand-made candles that push a
// real setup through entry → TP1 → breakeven / SL / TP2, so every proof below runs on a real setup, not an empty market.
function fxMarket(seed, n15 = 520, base = 1.1) {
  let st = seed >>> 0;
  const R = () => { st = (st + 0x6D2B79F5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const T0 = 19675 * 86400 + 6 * 3600;                 // grid-aligned: a UTC day start + 6h
  const c15 = []; let p = base * (0.9 + R() * 0.2), drift = (R() - 0.5) * 0.6, vol = base * 0.0006 * (0.5 + R()), leg = 0;
  for (let i = 0; i < n15; i++) {
    if (leg <= 0) { leg = 8 + Math.floor(R() * 40); drift = (R() - 0.5) * vol * 1.2; if (R() < 0.25) vol *= 0.6 + R() * 1.2; }
    leg--;
    const spike = R() < 0.06 ? (R() - 0.5) * vol * 5 : 0, o = p, c = o + drift + (R() - 0.5) * vol * 1.4 + spike;
    c15.push({ t: T0 + i * 900, o, h: Math.max(o, c) + R() * vol * 0.6, l: Math.min(o, c) - R() * vol * 0.6, c }); p = c;
  }
  const c60 = [];
  for (let i = 0; i + 4 <= c15.length; i += 4) { const g = c15.slice(i, i + 4); c60.push({ t: g[0].t, o: g[0].o, h: Math.max(...g.map((x) => x.h)), l: Math.min(...g.map((x) => x.l)), c: g[3].c }); }
  return { c15, c60 };
}
function fxOpts(c15, extra = {}) {
  const last = c15[c15.length - 1], now = (last.t + 900) * 1000 + 1000;
  return { now, news: [{ time: last.t + 3 * 86400, impact: 'low', currency: 'USD', title: 'fixture' }], newsFeedUpdatedAtMs: now - 60000, spread: 0.0001, maxSpread: 5, symbol: 'EURUSD', allowOffSession: true, allowContraction: true, ...extra };
}
// A candle that makes the tracked setup `s` do `kind` ('entry' | 'neutral' | 'tp1' | 'tp2' | 'be' | 'sl' | 'ambiguous'), following candle `prev`.
function fxCandle(s, kind, prev, t) {
  const sg = s.dir === 'BUY' ? 1 : -1, a = s.a15, z = s.zone, pad = 0.01 * a;
  let o = prev.c, c = prev.c, padE = pad;
  if (kind === 'entry') { o = sg > 0 ? z.lo - 0.1 * a : z.hi + 0.1 * a; c = sg > 0 ? z.lo + 0.3 * a : z.hi - 0.3 * a; padE = 0.05 * a; }
  else if (kind === 'neutral') c = prev.c + sg * 0.1 * a;
  else if (kind === 'tp1') c = s.tp;
  else if (kind === 'tp2') c = s.tp2;
  else if (kind === 'be') { o = s.tp; c = s.entry; }
  else if (kind === 'sl') c = s.sl - sg * pad;
  else if (kind === 'ambiguous') { o = s.entry; c = s.entry; return { t, o, c, h: sg > 0 ? s.tp + pad : s.sl + pad, l: sg > 0 ? s.sl - pad : s.tp - pad }; }
  return { t, o, c, h: Math.max(o, c) + padE, l: Math.min(o, c) - padE };
}
// Base market + hand-made candles, pushed ONE POLL AT A TIME with the tracked setup carried between polls like a real bot. Each candle is
// built from the REAL entry/SL/TP. Returns {c15, c60, base, polls: [{kind, out}]}, or null if the base market has no pending setup.
function fxTradeRun(seed, kinds, extra = {}) {
  const { c15, c60 } = fxMarket(seed), ext = [...c15];
  let out = analyze(ext, c60, fxOpts(ext, extra)), state = out.setup;
  if (!state || (state.state !== 'pending' && state.state !== 'tapped')) return null;
  const polls = [];
  for (const kind of kinds) {
    ext.push(fxCandle(state, kind, ext[ext.length - 1], ext[ext.length - 1].t + 900));
    out = analyze(ext, c60, fxOpts(ext, { ...extra, state }));
    polls.push({ kind, out });
    state = out.setup || out.closed;
    if (!state) return null;
  }
  return { c15: ext, c60, base: c15.length, polls };
}

// ---------------------------------------------------------------------------------------------------------------------
// Built-in test suite: `node smc.js --selftest` (exit code 1 on failure). Pure logic only: no network, no files, no dependencies.
function selfTest() {
  const rows = [];
  const ok = (name, cond, extra = '') => rows.push({ name, ok: !!cond, extra });
  const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e * Math.max(1, Math.abs(a), Math.abs(b));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  try {

  // --- symbols & news gate ---
  ok('normalizeSymbol strips dotted + undotted broker suffixes',
    ['XAUUSD.M', 'XAUUSDm', 'EURUSD+', 'GBPJPYpro', 'EURUSDecn'].map(normalizeSymbol).join() === 'XAUUSD,XAUUSD,EURUSD,GBPJPY,EURUSD');
  ok('normalizeSymbol handles indexes and leaves unknown symbols alone',
    normalizeSymbol('NAS100m') === 'NAS100' && normalizeSymbol('US30cash') === 'US30' && normalizeSymbol('FOOBARX') === 'FOOBARX');
  ok('currenciesFor(EURUSDm) = EUR + USD, certain', same(currenciesFor('EURUSDm').currencies, ['EUR', 'USD']) && currenciesFor('EURUSDm').uncertain === false);
  const nowMs = 1700000000000, nowSec = nowMs / 1000, feed = nowMs - 60000;
  const eurNews = [{ time: nowSec + 600, impact: 'high', currency: 'EUR', title: 'ECB' }];
  const quiet = [{ time: nowSec + 99999, impact: 'low', currency: 'USD', title: 'x' }];
  ok('EUR high-impact news blocks EURUSDm', newsCheck(nowSec, eurNews, 'EURUSDm', feed, nowMs).status === 'BLOCKED');
  ok('unknown symbol is blocked, not CLEAR', newsCheck(nowSec, quiet, 'FOOBARX', feed, nowMs).status === 'SYMBOL_UNCERTAIN');
  ok('missing symbol is blocked, not assumed XAUUSD', newsCheck(nowSec, quiet, undefined, feed, nowMs).status === 'SYMBOL_UNCERTAIN');
  ok('known symbol with quiet calendar is CLEAR', newsCheck(nowSec, quiet, 'EURUSDm', feed, nowMs).status === 'CLEAR');

  // --- trade lifecycle ---
  const base = { BUY: { dir: 'BUY', state: 'active', entry: 100, sl: 99, tp: 102, tp2: 105, beAfterTp1: true, remainingPct: 100 },
                 SELL: { dir: 'SELL', state: 'active', entry: 100, sl: 101, tp: 98, tp2: 95, beAfterTp1: true, remainingPct: 100 } };
  const trade = (dir, over = {}) => ({ ...base[dir], ...over });
  const life = (s, k) => updateTradeLifecycle(s, { t: 1, o: 100, c: 100, ...k });
  let s = trade('BUY'), r = life(s, { l: 100.5, h: 102.5 });
  ok('TP1 only → tp1-hit, 60/40 split', r.type === 'tp1-hit' && s.remainingPct === 40 && s.partialsFilled[0].pct === 60);
  s = trade('BUY'); r = life(s, { l: 100.5, h: 105.5 });
  ok('TP1+TP2 in one candle (BUY) → completed win, both partials', r.type === 'tp2-hit' && r.sameCandle === true && s.outcome === 'win' && s.partialsFilled.length === 2 && s.remainingPct === 0);
  s = trade('SELL'); r = life(s, { l: 94.5, h: 99.5 });
  ok('TP1+TP2 in one candle (SELL) → completed win', r.type === 'tp2-hit' && r.sameCandle === true && s.outcome === 'win');
  s = trade('BUY'); r = life(s, { l: 99.8, h: 105.5 });
  ok('TP1+TP2 in one candle that touched breakeven → ambiguous, TP1 filled', r.type === 'ambiguous' && s.tp1Hit === true && s.review.from === 'tp1-hit');
  ok('a frozen (ambiguous) trade is never resolved by a later candle', evaluateCandle(s, { t: 99, o: 100, h: 110, l: 90, c: 100 }).type === 'terminal');
  s = trade('BUY'); r = life(s, { l: 98.5, h: 102.5 });
  ok('TP1 + SL in one candle → ambiguous from active', r.type === 'ambiguous' && s.review.from === 'active' && s.remainingPct === 100);
  s = trade('BUY'); r = life(s, { l: 98.5, h: 101 });
  ok('SL only → stopped / loss', r.type === 'stopped' && s.outcome === 'loss');
  s = trade('BUY', { state: 'tp1-hit', remainingPct: 40 }); r = life(s, { l: 99.9, h: 101 });
  ok('breakeven stop after TP1 → completed partial-win', r.type === 'breakeven-stop' && s.outcome === 'partial-win');
  s = trade('BUY', { state: 'tp1-hit', remainingPct: 40 }); r = life(s, { l: 101, h: 105.1 });
  ok('TP2 after TP1 → completed win', r.type === 'tp2-hit' && s.outcome === 'win');

  // --- planning, buffers, thresholds ---
  let p = planSmc({ dir: 'BUY', liq: [105] }, 100, 99);
  ok('planSmc BUY: synthetic TP2 lies beyond a far TP1', p.ok && p.tp === 105 && p.tp2 > p.tp && p.partials[0].pct + p.partials[1].pct === 100);
  p = planSmc({ dir: 'SELL', liq: [95] }, 100, 101);
  ok('planSmc SELL: synthetic TP2 lies beyond a far TP1', p.ok && p.tp === 95 && p.tp2 < p.tp);
  const px = [{ t: 0, o: 1000, h: 1000.1, l: 999.9, c: 1000 }];
  ok('retraceBuffer is identical for BUY and SELL and uses the price floor', near(retraceBuffer(px, 1, 0.0001), retraceBuffer(mirror(px), 1, 0.0001)) && near(retraceBuffer(px, 1, 0.0001), 1000 * CFG.scan.bufPriceFrac));
  ok('thresholds: defaults / strict preset / override / invalid ignored',
    same(resolveThresholds({}), { liq: 60, dq: 65, poi: 65 }) && same(resolveThresholds({ preset: 'strict' }), { liq: 70, dq: 70, poi: 80 })
    && resolveThresholds({ preset: 'strict', thresholds: { poi: 75 } }).poi === 75 && resolveThresholds({ thresholds: { liq: NaN, dq: 'x' } }).liq === 60);
  ok('tierPoints picks the first reached tier (scaled)', tierPoints(0.9, [[0.8, 30], [0.5, 15]]) === 30 && tierPoints(0.6, [[0.8, 30], [0.5, 15]]) === 15 && tierPoints(0.1, [[0.8, 30]]) === 0 && tierPoints(1.7, [[0.8, 30]], 2) === 30);

  // --- results in R, with costs ---
  const win = { dir: 'BUY', entry: 100, sl: 99, state: 'completed', outcome: 'win', tp1Price: 102, tp2Price: 105 };
  const w = tradeResult(win, { spread: 0.1, slippage: 0.05 });
  ok('tradeResult: win = 0.6×2R + 0.4×5R = 3.2R gross, costs deducted', w.status === 'closed' && near(w.grossR, 3.2) && near(w.costR, 0.2) && near(w.netR, 3.0));
  ok('tradeResult: SELL mirrors BUY', near(tradeResult({ dir: 'SELL', entry: 100, sl: 101, state: 'completed', outcome: 'win', tp1Price: 98, tp2Price: 95 }).grossR, 3.2));
  ok('tradeResult: partial-win = 0.6×2R, loss = −1R', near(tradeResult({ ...win, outcome: 'partial-win' }).grossR, 1.2) && near(tradeResult({ dir: 'BUY', entry: 100, sl: 99, state: 'invalidated', outcome: 'loss', exitPrice: 99 }).grossR, -1));
  ok('tradeResult: ambiguous = unresolved, active = open, never a guessed number', tradeResult({ ...win, state: 'ambiguous', outcome: 'unknown' }).status === 'unresolved' && tradeResult({ ...win, state: 'active', outcome: undefined }).netR === null);
  ok('tradeResult: negative / NaN costs are ignored', near(tradeResult(win, { spread: -5, slippage: NaN }).netR, 3.2));

  // --- hardened helpers (O(1) prevDay/asiaRange, zero-ATR biasOf, UTC Asia session, SELL poi bounds, retired avoid, trend flip) ---
  { const D0 = 19675 * 86400;
    const mkBar = (t, lo, hi) => ({ t, o: (lo + hi) / 2, h: hi, l: lo, c: (lo + hi) / 2 });
    const pdBars = [
      mkBar(D0 + 1 * 3600, 10, 20), mkBar(D0 + 2 * 3600, 9, 21),
      mkBar(D0 + 2 * 86400 + 1 * 3600, 30, 40), // weekend gap: skips day D0+1
    ];
    ok('prevDay handles multi-day gaps in O(1) scan', same(prevDay(pdBars, pdBars.length), { hi: 40, lo: 9 }) === false && same(prevDay(pdBars, pdBars.length), { hi: 21, lo: 9 }));
    const asiaFull = Array.from({ length: 10 }, (_, i) => mkBar(D0 + i * 900, 100 - i, 110 + i));
    const asiaShort = Array.from({ length: 4 }, (_, i) => mkBar(D0 + 86400 + i * 900, 50, 60));
    const asiaForming = [...asiaFull, mkBar(D0 + 86400 + 2 * 3600, 80, 90)];
    ok('asiaRange uses previous completed day when current Asia is forming', same(asiaRange(asiaForming, asiaForming.length), { hi: 119, lo: 91, mid: 105 }));
    const asiaAfterShort = [...asiaFull, ...asiaShort, mkBar(D0 + 86400 + 8 * 3600, 105, 106)];
    ok('asiaRange returns null if most recent completed Asia has < 8 candles', asiaRange(asiaAfterShort, asiaAfterShort.length) === null);
    const flat60 = Array.from({ length: 35 }, (_, i) => ({ t: D0 + i * 3600, o: 1.1, h: 1.1, l: 1.1, c: 1.1 }));
    ok('biasOf returns sideways with 0 strength on flat H1 candles (no NaN)', same(biasOf(flat60, flat60.length), { dir: 'range', strength: 0 }));
    ok('sessionOf classifies 02:00 UTC as asia', sessionOf(D0 + 2 * 3600).name === 'asia'); }

  // ==================================================================================================================
  // The 9 acceptance items. Every group runs on REAL setups / REAL entries built by the fixtures above (each group asserts it found some).
  // ==================================================================================================================
  const SETUP_SEEDS = [132, 304, 9, 172, 320, 448], TRADE_SEEDS = [203, 30];   // BUY and SELL trade fixtures
  const types = (o) => o.events.map((e) => e.type);
  const closeMs = (c15, e) => (c15[e].t + 900) * 1000 + 1000;
  const scale = (k) => ({ t: k.t, o: k.o * 1.5, h: k.h * 1.5, l: k.l * 1.5, c: k.c * 1.5 });
  const poisonFuture = (arr, period, nowMs) => arr.map((k) => ((k.t + period) * 1000 <= nowMs ? k : scale(k)));   // candles NOT closed by now → garbage
  const closedOnly = (arr, period, nowMs) => arr.filter((k) => (k.t + period) * 1000 <= nowMs);
  const mkPending = (over = {}) => ({ dir: 'BUY', kind: 'smc', state: 'pending', zoneId: 'D-1-1', zone: { id: 'D-1-1', lo: 99, hi: 100, poi: 'FVG' }, inv: 97, buf: 0.2, a15: 1, chochT: 1000, liq: [104, 107], sl: 96.7, entry: 99.5, tp: 104, tp2: 107, rr: 2.5, partials: [], ...over });
  const entryK = (t) => ({ t, o: 98.9, h: 99.45, l: 98.85, c: 99.4 });

  // --- [#1][#7] NO LOOK-AHEAD: the header claim, asserted. A decision at time T may not depend on any candle that closes after T. ---
  { let cuts = 0, withSetup = 0, truncOk = 0, poisonOk = 0, scanCuts = 0, scanSetups = 0, scanOk = 0;
    for (const seed of SETUP_SEEDS) {
      const { c15, c60 } = fxMarket(seed);
      for (const e of [c15.length - 40, c15.length - 25, c15.length - 12, c15.length - 1]) {
        const now = closeMs(c15, e), o = fxOpts(c15, { now, newsFeedUpdatedAtMs: now - 60000 }); cuts++;
        const full = analyze(c15, c60, o), fj = JSON.stringify(full); if (full.setup) withSetup++;
        if (JSON.stringify(analyze(closedOnly(c15, 900, now), closedOnly(c60, 3600, now), o)) === fj) truncOk++;
        if (JSON.stringify(analyze(poisonFuture(c15, 900, now), poisonFuture(c60, 3600, now), o)) === fj) poisonOk++;
        // the functions behind findPoiShapes / scoreOnePoi / liquidityTargets: scanBuy(evalIdx) must not read past evalIdx
        const cc = c15.slice(0, e + 1), hh = closedOnly(c60, 3600, now), pc = poisonFuture(c15, 900, now), ph = poisonFuture(c60, 3600, now);
        for (const mir of [false, true]) {
          const a = scanBuy(mir ? mirror(cc) : cc, mir ? mirror(hh) : hh, {}, cc.length, hh.length);
          const b = scanBuy(mir ? mirror(pc) : pc, mir ? mirror(ph) : ph, {}, cc.length, hh.length);
          scanCuts++; if (a.zone) scanSetups++; if (JSON.stringify(a) === JSON.stringify(b)) scanOk++;
        }
      }
    }
    ok(`[#1/#7] analyze(truncated) == analyze(full, now=T) on ${cuts} cuts (${withSetup} with a live setup)`, truncOk === cuts && withSetup >= 6, `${truncOk}/${cuts}, setups ${withSetup}`);
    ok(`[#1] garbage in every not-yet-closed candle never changes a decision (${cuts} cuts)`, poisonOk === cuts, `${poisonOk}/${cuts}`);
    ok(`[#1] scanBuy() (FVG/OB shapes, POI scores, liquidity targets) reads nothing past evalIdx (${scanCuts} scans, ${scanSetups} setups)`, scanOk === scanCuts && scanSetups >= 3, `${scanOk}/${scanCuts}, setups ${scanSetups}`); }
  { // Direct guards: each function gets an array that continues PAST evalIdx with extreme candles built to change its answer if they were read.
    const T = 19675 * 86400, mk = (n, f) => Array.from({ length: n }, (_, i) => { const p = f(i); return { t: T + i * 900, o: p, c: p + 0.1, h: p + 0.5, l: p - 0.5 }; });
    const tailAt = (n, c) => Array.from({ length: 5 }, (_, i) => ({ t: T + (n + i) * 900, o: c, c, h: 1000, l: 1 }));
    const peak = mk(60, (i) => (i <= 40 ? 100 + i * 0.5 : 120 - (i - 40) * 0.5)), rise = mk(60, (i) => 100 + i * 0.75);
    const lt = (arr) => liquidityTargets(arr, [], pivots(arr, 3, 60), 60, 0, null, null, 1);
    const ltA = lt(peak), ltB = lt([...peak, ...tailAt(60, 100)]);
    ok('[#1] liquidityTargets(): an unswept high stays a target when LATER candles (not yet closed) exceed it', ltA.length > 0 && same(ltA, ltB), `A=${JSON.stringify(ltA)} B=${JSON.stringify(ltB)}`);
    const fvA = findPoiShapes(rise, 10, 12, 1, 60), fvB = findPoiShapes([...rise, ...tailAt(60, 100)], 10, 12, 1, 60);
    ok('[#1] findPoiShapes(): an FVG is not marked mitigated by candles after evalIdx', fvA.fvgs.length > 0 && same(fvA, fvB), `A=${fvA.fvgs.length} B=${fvB.fvgs.length}`);
    const dr = dealingRange(100, 140), cand = { lo: 120, hi: 121, poi: 'FVG' };
    const spA = scoreOnePoi(cand, rise, 10, 12, 1, dr, 60), spB = scoreOnePoi(cand, [...rise, ...tailAt(60, 120.5)], 10, 12, 1, dr, 60);
    ok('[#1] scoreOnePoi(): mitigation taps are counted only up to evalIdx', Number.isFinite(spA.score) && same(spA, spB), `A=${spA.taps} taps B=${spB.taps} taps`); }
  { const { c15, c60 } = fxMarket(SETUP_SEEDS[0]); const a = analyze(c15, c60, fxOpts(c15, { backtest: true }));
    ok('[#1] opts.backtest (setup built with data up to now, replayed over history) is rejected and points to walkForward()', a.ok === false && /walkForward/.test(a.error || '')); }
  const wfBase = (c15, extra = {}) => ({ symbol: 'EURUSD', news: [{ time: c15[c15.length - 1].t + 3 * 86400, impact: 'low', currency: 'USD', title: 'fixture' }], spread: 0.0001, maxSpread: 5, allowOffSession: true, allowContraction: true, costs: { spread: 0.00002, slippage: 0.00001 }, ...extra });
  const tradeKey = (t) => [t.dir, t.enteredT, t.entry, t.sl, t.tp, t.tp2].join('|');
  { let n = 0, sameRun = 0, wins = 0;
    for (const seed of TRADE_SEEDS) {
      const run = fxTradeRun(seed, ['entry', 'neutral', 'tp1', 'be']), L = run.base, o = wfBase(run.c15, { startIndex: L - 4 });
      const full = walkForward(run.c15, run.c60, o), pre = walkForward(run.c15.slice(0, L + 1), run.c60, o), poi = walkForward(run.c15.map((k, i) => (i <= L ? k : scale(k))), run.c60, o);
      n++; if (full.trades.length === 1 && pre.trades.length === 1 && poi.trades.length === 1 && tradeKey(full.trades[0]) === tradeKey(pre.trades[0]) && tradeKey(full.trades[0]) === tradeKey(poi.trades[0])) sameRun++;
      const t = full.trades[0]; if (t && t.events.some((e) => e.type === 'tp1-hit') && t.outcome === 'partial-win' && t.result.status === 'closed' && t.result.netR > 0) wins++;
    }
    ok(`[#1] walkForward: the entry, stop and targets of a trade are identical with the future removed or garbled (${n} markets, BUY+SELL)`, sameRun === n && n === TRADE_SEEDS.length, `${sameRun}/${n}`);
    ok('[#1] walkForward registers TP1 → breakeven as a net-positive partial win (v4.8\'s look-ahead backtest could never hit TP1)', wins === TRADE_SEEDS.length, `${wins}/${TRADE_SEEDS.length}`); }

  // --- [#2] SL / buffer / ATR are the setup's own (frozen at its CHoCH), not "now"'s ---
  { let cmp = 0, drift = 0;
    for (const seed of SETUP_SEEDS) {
      const { c15, c60 } = fxMarket(seed); let ref = null;
      for (let e = c15.length - 30; e < c15.length; e++) {
        const a = analyze(c15, c60, fxOpts(c15, { now: closeMs(c15, e), newsFeedUpdatedAtMs: closeMs(c15, e) - 60000 }));
        if (!a.setup) continue;
        if (!ref) { ref = a.setup; continue; }
        if (a.setup.zone.id !== ref.zone.id) continue;
        cmp++; if (a.setup.sl !== ref.sl || a.setup.buf !== ref.buf || a.setup.a15 !== ref.a15 || a.setup.inv !== ref.inv || a.setup.aH !== ref.aH) drift++;
      } }
    ok(`[#2] the same setup keeps the same stop, buffer, ATR and invalidation level on ${cmp} later evaluations (v4.8: all of them drifted)`, cmp >= 6 && drift === 0, `${drift} drifted of ${cmp}`); }

  // --- [#3] state survives separate polls; an entry is reported exactly once; SELL poi matches zone; trend flip + retired avoid ---
  { const run = fxTradeRun(TRADE_SEEDS[0], ['entry', 'neutral', 'tp1', 'be']), P = run.polls.map((x) => x.out), c60 = run.c60, up = (n) => run.c15.slice(0, run.base + n);
    const E = P[0], st = JSON.parse(JSON.stringify(E.setup));          // what a bot would store between polls
    ok('[#3] first poll: one "entered" event, trade active, signal = direction', types(E).join() === 'entered' && E.setup.state === 'active' && E.signal === E.setup.dir && Number.isFinite(E.setup.lastProcessedT));
    const again = analyze(up(1), c60, fxOpts(up(1), { state: st }));
    ok('[#3] the SAME closed candle polled again (state restored from JSON) → no event, no second entry, stop unchanged', again.events.length === 0 && again.setup.state === 'active' && again.setup.entry === E.setup.entry && again.setup.sl === E.setup.sl && again.signal === E.setup.dir);
    ok('[#3] neutral candle → trade stays tracked: same entry, same stop, no new event', types(P[1]).length === 0 && P[1].setup.state === 'active' && P[1].setup.entry === E.setup.entry && P[1].setup.sl === E.setup.sl);
    const stateless = analyze(up(2), c60, fxOpts(up(2)));
    ok('[#3] (contrast) without opts.state a later poll no longer knows the trade — which is why the state is passed', !(stateless.setup && stateless.setup.state === 'active' && stateless.setup.zoneId === E.setup.zoneId));
    ok('[#3] TP1 reported once; polling that candle again reports nothing', types(P[2]).join() === 'tp1-hit' && analyze(up(3), c60, fxOpts(up(3), { state: JSON.parse(JSON.stringify(P[2].setup)) })).events.length === 0);
    const B = P[3], fin = JSON.parse(JSON.stringify(B.closed)), after = analyze(up(4), c60, fxOpts(up(4), { state: fin }));
    ok('[#3] breakeven stop closes it once (partial-win); next poll reports nothing and never re-detects that zone', types(B).includes('breakeven-stop') && B.closed.outcome === 'partial-win' && after.events.length === 0 && !after.closed && !(after.setup && after.setup.zoneId === fin.zoneId));
    ok('[#3] exactly ONE "entered" event over the whole run', P.reduce((a, o) => a + types(o).filter((t) => t === 'entered').length, 0) === 1);
    ok('[#3] _retired records closed zoneId and survives across sequential setups', Array.isArray(fin._retired) && fin._retired.some((r) => r.id === fin.zoneId));

    // SELL poi bounds unmirrored + opposite trend flip invalidates pending setup but spares active trade
    const sellRun = fxTradeRun(TRADE_SEEDS[1], ['entry']);
    const sellSetup = sellRun.polls[0].out.setup;
    ok('SELL setup s.poi bounds match unmirrored s.zone bounds (positive prices)', sellSetup.dir === 'SELL' && near(sellSetup.poi.lo, sellSetup.zone.lo) && near(sellSetup.poi.hi, sellSetup.zone.hi) && sellSetup.poi.lo > 0);
    const flipPend = trackSetup(mkPending({ chochT: 1000 }), [{ t: 1900, o: 102, h: 102.2, l: 101.8, c: 102 }], null, { status: 'PASS' }, null, 'down');
    ok('trackSetup invalidates un-entered pending setup when H1 trend flips opposite', flipPend.s.state === 'invalidated' && flipPend.events.some((e) => e.type === 'invalidated'));
    const flipAct = trackSetup(mkPending({ state: 'active', enteredOnce: true, chochT: 1000 }), [{ t: 1900, o: 102, h: 102.2, l: 101.8, c: 102 }], null, { status: 'PASS' }, null, 'down');
    ok('trackSetup keeps active trade alive even when H1 trend flips opposite', flipAct.s.state === 'active'); }

  // --- [#4] blocked candles: gates stop ENTRIES only, and a blocked candle is consumed ---
  { let s1 = mkPending(), k = entryK(2000);
    const r1 = evaluateCandle(s1, k, { news: { blocked: true, reason: 'NFP in 3 min' } }), r2 = evaluateCandle(s1, k, { news: { blocked: false } });
    ok('[#4] a candle blocked by news can NOT be entered later once the block lifts (v4.8: it was entered at the stale close)', r1.type === 'blocked' && r2.type === 'duplicate' && s1.state !== 'active' && s1.lastProcessedT === 2000);
    const next = evaluateCandle(s1, entryK(2900), { news: { blocked: false } });
    ok('[#4] the NEXT candle is a fresh chance', next.type === 'entered');
    const s2 = mkPending(), brk = evaluateCandle(s2, { t: 2000, o: 99, h: 99.2, l: 97.5, c: 97.8 }, { news: { blocked: true, reason: 'x' } });
    ok('[#4] a block does not hide an invalidation (price closed through the POI)', brk.type === 'invalidated' && s2.state === 'invalidated');
    ok('[#4] a block only reports when an entry was actually prevented (no spam on far-away candles)', evaluateCandle(mkPending(), { t: 2000, o: 110, h: 110.5, l: 109.5, c: 110.2 }, { news: { blocked: true, reason: 'x' } }) === null);
    const { c15, c60 } = fxMarket(TRADE_SEEDS[0]); let a = analyze(c15, c60, fxOpts(c15)); const ext = [...c15];
    ext.push(fxCandle(a.setup, 'entry', ext[ext.length - 1], ext[ext.length - 1].t + 900));
    const nowE = fxOpts(ext).now, bad = fxOpts(ext, { state: a.setup, news: [{ time: Math.floor(nowE / 1000) + 300, impact: 'high', currency: 'EUR', title: 'ECB' }] });
    const blockedPoll = analyze(ext, c60, bad), later = analyze(ext, c60, fxOpts(ext, { state: JSON.parse(JSON.stringify(blockedPoll.setup)) }));
    ok('[#4] end to end: news-blocked entry candle → "blocked", then the same candle with news clear does NOT enter', types(blockedPoll).includes('blocked') && !types(blockedPoll).includes('entered') && blockedPoll.signal === 'WAIT' && !types(later).includes('entered') && later.signal === 'WAIT'); }

  // --- [#5] ambiguous / ended trades: live polling, backtest replay and walk-forward classify them identically ---
  { const live = () => mkPending({ state: 'active', enteredOnce: true, entry: 100, sl: 99, tp: 102, tp2: 105, beAfterTp1: true, remainingPct: 100, zone: { id: 'z', lo: 99, hi: 100, poi: 'FVG' }, zoneId: 'z' });
    const scen = { 'TP and SL in one candle': [{ l: 98.5, h: 103.5 }], 'SL only': [{ l: 98.5, h: 101 }], 'TP1 then breakeven': [{ l: 100.5, h: 102.5 }, { l: 99.9, h: 101 }], 'TP1 then TP2': [{ l: 100.5, h: 102.5 }, { l: 101, h: 105.5 }], 'TP1+TP2 and breakeven in one candle': [{ l: 99.8, h: 105.5 }] };
    let agree = 0, total = 0, deathAgree = 0;
    for (const [name, ks] of Object.entries(scen)) {
      const cc = [{ t: 1000, o: 100, h: 100, l: 100, c: 100 }, ...ks.map((k, i) => ({ t: 1900 + i * 900, o: 100, c: 100, ...k }))];
      const s1 = live(), ev1 = []; for (const k of cc.slice(1)) { const r = step(s1, k, [], 0, {}); if (r && r.type !== 'duplicate' && r.type !== 'still-active') ev1.push(r); }
      const s2 = live(), bt = backtestSetup(s2, cc, 0, { ungated: true }), ev2 = bt.events.filter((e) => e.type !== 'still-active');
      const s3 = live(), dead3 = replaySetup(s3, cc, 0);
      total++; if (same(ev1.map((e) => e.type), ev2.map((e) => e.type)) && s1.state === s2.state && s2.state === s3.state && s1.outcome === s2.outcome && s2.outcome === s3.outcome) agree++;
      if (!!dead3 === ev2.some((e) => !!eventDeath(e))) deathAgree++;
    }
    ok(`[#5] live step-by-step, backtest replay and replay agree on events + final state + outcome in ${total} scenarios (ambiguous, SL, TP1/BE, TP1/TP2)`, agree === total, `${agree}/${total}`);
    ok('[#5] "this event ends / freezes the setup" is ONE rule (eventDeath) across live replay and backtest', deathAgree === total, `${deathAgree}/${total}`);
    const run = fxTradeRun(TRADE_SEEDS[0], ['entry', 'ambiguous']), last = run.polls[1].out, o = wfBase(run.c15, { startIndex: run.base - 4 }), wf = walkForward(run.c15, run.c60, o);
    ok('[#5] live polling and walkForward both end the same ambiguous trade as "ambiguous / unresolved" (no guessed R, zone not re-traded)',
      last.closed && last.closed.state === 'ambiguous' && tradeResult(last.closed).status === 'unresolved' && wf.trades.length === 1 && wf.trades[0].finalState === 'ambiguous' && wf.trades[0].result.status === 'unresolved' && wf.summary.unresolved === 1 && wf.summary.netR === 0); }

  // --- [#6] ONE version identifier everywhere ---
  { let src = null; try { src = require('fs').readFileSync(__filename, 'utf8'); } catch (e) { src = null; }
    const run = fxTradeRun(TRADE_SEEDS[0], ['entry']), E = run.polls[0].out;
    ok('[#6] MODEL is derived from VERSION', MODEL === `smc-v${VERSION}`);
    ok('[#6] out.mode, setup.engine and the entered event all carry that same label', E.mode === MODEL && E.setup.engine === MODEL && E.events.find((e) => e.type === 'entered').model === MODEL);
    ok('[#6] the file header names the same version', !!src && new RegExp(`^// lib/sage/smc\\.js — SAGE SMC v${VERSION.replace('.', '\\.')}\\b`).test(src.split('\n')[0]), src ? src.split('\n')[0] : 'source unreadable');
    const code = src ? src.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n') : '';
    ok('[#6] no hard-coded version string left in executable code', !!src && !/smc-v\d|['"`]v?\d+\.\d+['"`]\s*[;,)]/.test(code.replace(/const VERSION = '\d+\.\d+';/, '')), 'a literal version is still in the code'); }

  // --- [#8] backtests use the SAME gates as live (or say loudly that they do not) ---
  { const cc = [{ t: 1000, o: 100, h: 100, l: 100, c: 100 }, entryK(1900)]; let threw = false; try { backtestSetup(mkPending(), cc, 0); } catch (e) { threw = /gatesAt|ungated/.test(e.message); }
    ok('[#8] backtestSetup() without gates fails closed (v4.8 silently skipped news/spread)', threw);
    const un = backtestSetup(mkPending(), cc, 0, { ungated: true }), gated = backtestSetup(mkPending(), cc, 0, { gatesAt: () => ({ news: { blocked: true, reason: 'NFP' } }) });
    ok('[#8] explicit ungated replay is labelled gated:false; with a gate the entry is blocked', un.gated === false && un.events.some((e) => e.type === 'entered') && gated.gated === true && gated.events.some((e) => e.type === 'blocked') && !gated.events.some((e) => e.type === 'entered'));
    const run = fxTradeRun(TRADE_SEEDS[0], ['entry']), L = run.base, nowSecE = run.c15[L].t + 900;
    const wf = (extra, drop = []) => { const o = wfBase(run.c15, { startIndex: L - 3, ...extra }); drop.forEach((k) => delete o[k]); return walkForward(run.c15, run.c60, o); };
    ok('[#8] walkForward baseline: all gates clear → the entry is taken', wf({}).trades.length === 1);
    ok('[#8] high-impact news right after the entry candle → walkForward takes NO trade', wf({ news: [{ time: nowSecE + 300, impact: 'high', currency: 'EUR', title: 'ECB' }] }).trades.length === 0);
    ok('[#8] spread above the limit → no trade', wf({ spread: 99 }).trades.length === 0);
    const noSpread = wf({}, ['spread']), noSpreadOk = wf({ allowUnknownSpread: true }, ['spread']);
    ok('[#8] unknown spread blocks (fail closed); allowUnknownSpread takes it and reports the bypass', noSpread.trades.length === 0 && noSpreadOk.trades.length === 1 && noSpreadOk.gatesBypassed.includes('spread'));
    const noNews = wf({}, ['news']), noNewsOk = wf({ allowUnknownNews: true }, ['news']);
    ok('[#8] no news calendar blocks (fail closed); allowUnknownNews takes it and reports the bypass', noNews.trades.length === 0 && noNewsOk.trades.length === 1 && noNewsOk.gatesBypassed.includes('news')); }

  // --- [#9] timestamp alignment is checked by default ---
  { const { c15, c60 } = fxMarket(SETUP_SEEDS[0]), shift = (arr, d) => arr.map((k) => ({ ...k, t: k.t + d })), bad15 = shift(c15, 7);
    const a = analyze(bad15, c60, fxOpts(bad15)), b = analyze(bad15, c60, fxOpts(bad15, { allowMisaligned: true })), c = analyze(c15, shift(c60, 1800), fxOpts(c15));
    ok('[#9] off-grid M15 timestamps are rejected by default, with the reason', a.ok === false && /not aligned to the M15 grid/.test(a.error || ''));
    ok('[#9] off-grid H1 timestamps are rejected by default', c.ok === false && /not aligned to the H1 grid/.test(c.error || ''));
    ok('[#9] allowMisaligned = true accepts them and REPORTS it in gatesBypassed', b.ok === true && b.gatesBypassed.includes('alignment'));
    ok('[#9] walkForward refuses misaligned data too; aligned data is unaffected', walkForward(bad15, c60, { symbol: 'EURUSD' }).ok === false && analyze(c15, c60, fxOpts(c15)).ok === true && !analyze(c15, c60, fxOpts(c15)).gatesBypassed.includes('alignment')); }

  // --- symbol / option handling on a real market ---
  { const { c15, c60 } = fxMarket(SETUP_SEEDS[0]), o = fxOpts(c15), noSym = { ...o }; delete noSym.symbol;
    let a = analyze(c15, c60, { ...o, symbol: 'FOOBARX' });
    ok('analyze: unknown symbol blocked at the news gate, nothing bypassed', /NEWS SYMBOL_UNCERTAIN/.test(a.reason || '') && a.gatesBypassed.length === 0);
    a = analyze(c15, c60, noSym);
    ok('analyze: missing opts.symbol blocked (no silent XAUUSD)', /NEWS SYMBOL_UNCERTAIN/.test(a.reason || '') && /no symbol given/.test(a.news.reason));
    a = analyze(c15, c60, { ...o, symbol: 'FOOBARX', allowUncertainSymbol: true });
    ok('analyze: explicit opt-in passes the symbol gate and is reported', !/NEWS /.test(a.reason || '') && a.gatesBypassed.includes('news-symbol'));
    ok('analyze: EURUSDm passes the news gate', analyze(c15, c60, { ...o, symbol: 'EURUSDm' }).ok === true && !/NEWS /.test(analyze(c15, c60, { ...o, symbol: 'EURUSDm' }).reason || ''));
    ok('analyze: unknown preset / pick rejected', /unknown opts.preset/.test(analyze(c15, c60, { ...o, preset: 'turbo' }).error || '') && /unknown opts.pick/.test(analyze(c15, c60, { ...o, pick: 'worst' }).error || ''));
    ok('analyze: opts.state that is not a setup is rejected', /opts.state must be/.test(analyze(c15, c60, { ...o, state: { nope: 1 } }).error || ''));
    ok('analyze: broken candle rejected', analyze(c15.map((k, i) => (i === 5 ? { ...k, h: k.l - 1 } : k)), c60, o).ok === false);
    ok('analyze: deterministic', same(analyze(c15, c60, o), analyze(c15, c60, o)));
    ok('analyze: never mutates its inputs (frozen candles + opts)', (() => { try { analyze(Object.freeze(c15.map((k) => Object.freeze({ ...k }))), Object.freeze(c60.map((k) => Object.freeze({ ...k }))), Object.freeze({ ...o, news: Object.freeze(o.news) })); return true; } catch (e) { return false; } })()); }
  ok('mirror self-test (assertMirror)', assertMirror() === true);

  } catch (e) { rows.push({ name: `self-test ABORTED by an exception: ${e.message}`, ok: false, extra: String(e.stack || '').split('\n')[1] || '' }); }
  const failures = rows.filter((x) => !x.ok);
  return { total: rows.length, passed: rows.length - failures.length, failed: failures.length, failures };
}

module.exports = {
  analyze, backtestSetup, levelsAsOf, mssAsOf, step, evaluateCandle, updateTradeLifecycle,
  replaySetup, legacyEvent, checklist, scanBuy, build, CHECK_NAMES, SHORT,
  MIN_RR, TREND_WORD, atr, pivots, biasOf, mirror,
  unmirrorPrice, planSmc, newsCheck, postNewsBlock, sessionOf, asiaRange, prevDay,
  volatilityRegime, spreadCheck, dealingRange, liquidityScore, displacementQuality, currenciesFor, normalizeSymbol,
  getClosedEnd, validateCandles, assertMirror, TRADE_STATES, CFG, retraceBuffer, VERSION, MODEL, tradeResult, resolveThresholds, walkForward, eventDeath, buildChartOverlay, alignmentIssue, selfTest,
};

if (require.main === module && process.argv.includes('--selftest')) {
  const res = selfTest();
  for (const f of res.failures) console.log(`FAIL  ${f.name}${f.extra ? '  ' + f.extra : ''}`);
  console.log(`SAGE SMC v${VERSION} self-test: ${res.passed}/${res.total} passed`);
  process.exit(res.failed ? 1 : 0);
}
