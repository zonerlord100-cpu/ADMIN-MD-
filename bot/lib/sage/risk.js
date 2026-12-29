// lib/sage/risk.js — position-size calculator for SAGE. Pure maths, no network.
//   "Sage, lot size for gold, $100 balance, 1% risk"            → uses SAGE's open plan (entry + stop loss) for that pair
//   "Sage, lot size gold entry 2650 sl 2645 balance 200 risk 2%" → uses YOUR entry and stop loss
// How much one lot loses for a 1.00 price move (standard contract sizes). Crosses and JPY pairs are converted to USD as closely as the
// entry price allows, and SAGE says "approx" when it had to estimate.
'use strict';

const WANTS_LOT = /\b(lot\s*sizes?|position\s*sizes?|how\s+many\s+lots?|what\s+lots?|which\s+lots?|lots?\s+(?:should|do|can)\s+i|risk\s+calc(?:ulator)?)\b/i;

const num = (s) => { const n = parseFloat(String(s).replace(/,/g, '')); return Number.isFinite(n) ? n : null; };

// pull balance / risk / entry / stop loss out of free text
function parse(text) {
  const t = String(text || '');
  const out = { balance: null, riskPct: null, riskUsd: null, entry: null, sl: null };
  let m;
  if ((m = /\$\s*(\d[\d,]*\.?\d*)\s*(?:balance|account|capital|equity)/i.exec(t)) || (m = /(?:balance|account|capital|equity|bankroll)\s*(?:is|of|:|=)?\s*\$?\s*(\d[\d,]*\.?\d*)(?!\s*%|\d)/i.exec(t)) || (m = /\b(?:i\s+have|with)\s+\$\s*(\d[\d,]*\.?\d*)/i.exec(t))) out.balance = num(m[1]);
  if ((m = /(\d+(?:\.\d+)?)\s*%/.exec(t))) out.riskPct = num(m[1]);
  if ((m = /risk(?:ing)?\s*(?:only\s*)?\$\s*(\d+(?:\.\d+)?)/i.exec(t))) out.riskUsd = num(m[1]);
  if ((m = /\bentry\s*(?:at|price|is|:|@|=)?\s*(\d[\d,]*\.?\d*)/i.exec(t))) out.entry = num(m[1]);
  if ((m = /\b(?:sl|stop\s*loss|stoploss|stop)\s*(?:at|price|is|:|@|=)?\s*(\d[\d,]*\.?\d*)/i.exec(t))) out.sl = num(m[1]);
  return out;
}

// → { perLot, approx } what ONE standard lot loses (in USD) when price moves `dist`, at price `ref`
function perLotLoss(key, dist, ref) {
  const k = String(key || '').toUpperCase();
  if (k === 'XAUUSD') return { perLot: dist * 100, approx: false };                 // 100 oz per lot
  if (k === 'XAGUSD') return { perLot: dist * 5000, approx: false };                // 5000 oz per lot
  if (/^(BTC|ETH|SOL|BNB|XRP|ADA|DOGE|LTC|AVAX|DOT|LINK|MATIC)/.test(k) && k.endsWith('USD')) return { perLot: dist, approx: false };   // 1 coin = "1 lot"
  if (/^[A-Z]{6}$/.test(k)) {
    const quote = k.slice(3), base = k.slice(0, 3);
    if (quote === 'USD') return { perLot: dist * 100000, approx: false };
    if (base === 'USD' && ref > 0) return { perLot: (dist * 100000) / ref, approx: false };          // USDJPY, USDCHF, USDCAD
    if (quote === 'JPY') return { perLot: (dist * 100000) / 150, approx: true };                    // crosses: a rough USDJPY of 150
    return { perLot: dist * 100000, approx: true };
  }
  return { perLot: dist, approx: true };
}

// calc({ key, entry, sl, balance, riskPct, riskUsd }) → { ok, lots, riskUsd, perLot, approx, dist }  |  { ok:false, why }
function calc({ key, entry, sl, balance, riskPct, riskUsd }) {
  if (!(entry > 0) || !(sl > 0)) return { ok: false, why: 'levels' };
  const dist = Math.abs(entry - sl);
  if (!(dist > 0)) return { ok: false, why: 'levels' };
  let risk = riskUsd;
  if (!(risk > 0)) {
    if (!(balance > 0)) return { ok: false, why: 'balance' };
    const pct = riskPct > 0 ? riskPct : 1;
    if (pct > 100) return { ok: false, why: 'pct' };
    risk = balance * pct / 100;
  }
  const { perLot, approx } = perLotLoss(key, dist, entry);
  if (!(perLot > 0)) return { ok: false, why: 'levels' };
  const raw = risk / perLot;
  const lots = Math.floor(raw * 100 + 1e-9) / 100;                                  // round DOWN to 0.01: never risk more than asked
  const real = lots * perLot;
  return { ok: true, lots, raw, riskUsd: risk, realRisk: real, perLot, approx, dist, tooSmall: lots < 0.01 };
}

module.exports = { WANTS_LOT, parse, calc, perLotLoss };
