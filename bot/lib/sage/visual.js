// lib/sage/visual.js — SAGE's Visual Analysis & Chart Annotation Engine.
//   render(ins, c15, setup, price, opts) → Promise<Buffer PNG>
// Pipeline: normalize (candles + only what the engine calculated) → annotate (zone, liquidity, sweep, CHoCH, swings, entry/SL/TP box)
//           → SVG (theme: pale chart, like a TradingView screenshot) → PNG (sharp). Without sharp (Termux) it falls back to chart.js.
// RULE: nothing is drawn that the engine did not calculate. No AI draws anything.
'use strict';
const smc = require('./smc');
const chartPx = require('./chart');

const T = { bg: '#f1f3f6', grid: '#e0e3eb', text: '#131722', mute: '#787b86', up: '#26a69a', dn: '#ef5350', supply: '#ef5350', demand: '#26a69a',
  liq: '#7e57c2', entry: '#2962ff', sl: '#f23645', tp: '#089981', swing: '#2962ff', price: '#131722', ote: '#ff9800' };
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dec = (ref) => (Math.abs(ref) >= 1000 ? 2 : Math.abs(ref) >= 10 ? 3 : 5);
const hhmm = (t, tz) => { try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Africa/Lagos', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(t * 1000)); } catch { return ''; } };

// ── normalizer: closed candles only, last N, plus the pieces the engine knows ──
function normalize(c15, s, n = 110) {
  const cs = c15.filter(k => k && [k.o, k.h, k.l, k.c].every(Number.isFinite)).slice(-n);
  const piv = smc.pivots(cs, 3);
  const swings = [...piv.highs.map(p => ({ ...p, hi: true })), ...piv.lows.map(p => ({ ...p, hi: false }))].sort((a, b) => a.i - b.i);
  const zig = [];                                                              // alternate high/low swings
  for (const p of swings) { const l = zig[zig.length - 1]; if (l && l.hi === p.hi) { if (p.hi ? p.p > l.p : p.p < l.p) zig[zig.length - 1] = p; } else zig.push(p); }
  return { cs, zig };
}

function svg(ins, c15, s, price, o = {}) {
  const { cs, zig } = normalize(c15, s);
  const W = 1280, H = 760, L = 16, R = 130, TOP = 64, B = 36, pw = W - L - R, ph = H - TOP - B;
  const buy = s && s.dir === 'BUY';
  const lv = [];
  if (s) { for (const k of ['tp2', 'tp', 'entry', 'sl']) if (Number.isFinite(s[k])) lv.push(s[k]); if (s.zone) lv.push(s.zone.lo, s.zone.hi); }
  let lo = Math.min(...cs.map(c => c.l)), hi = Math.max(...cs.map(c => c.h));
  const span0 = hi - lo || 1;
  for (const p of lv) if (p > lo - span0 * 1.2 && p < hi + span0 * 1.2) { lo = Math.min(lo, p); hi = Math.max(hi, p); }
  const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
  const extra = 14;                                                           // empty room on the right for the trade box
  const cw = pw / (cs.length + extra), X = (i) => L + cw * i + cw / 2, Y = (p) => TOP + ph - ((p - lo) / (hi - lo)) * ph;
  const d = dec(hi), f = (p) => Number(p).toFixed(d);
  const idxOf = (t) => { const i = cs.findIndex(k => k.t === t); return i; };
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="DejaVu Sans, Arial, sans-serif">`);
  out.push(`<rect width="${W}" height="${H}" fill="${T.bg}"/>`);
  for (let i = 0; i <= 8; i++) { const p = lo + (hi - lo) * i / 8, y = Y(p); out.push(`<line x1="${L}" x2="${L + pw}" y1="${y}" y2="${y}" stroke="${T.grid}"/><text x="${L + pw + 8}" y="${y + 4}" font-size="13" fill="${T.mute}">${f(p)}</text>`); }
  const step = Math.max(1, Math.floor(cs.length / 8));
  for (let i = 0; i < cs.length; i += step) out.push(`<line x1="${X(i)}" x2="${X(i)}" y1="${TOP}" y2="${TOP + ph}" stroke="${T.grid}"/><text x="${X(i) - 16}" y="${H - 12}" font-size="12" fill="${T.mute}">${hhmm(cs[i].t, o.tz)}</text>`);

  const lastX = X(cs.length - 1);
  if (s && s.zone) {                                                          // POI zone (supply / demand box) from its creation to the right edge
    const zi = Math.max(0, idxOf(s.zone.t)), c = s.zone.type === 'supply' ? T.supply : T.demand;
    const x0 = X(zi < 0 ? 0 : zi), y0 = Y(s.zone.hi), y1 = Y(s.zone.lo);
    out.push(`<rect x="${x0}" y="${y0}" width="${L + pw - x0}" height="${Math.max(2, y1 - y0)}" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-opacity="0.7"/>`);
    out.push(`<text x="${x0 + 8}" y="${y0 + 16}" font-size="14" font-weight="700" fill="${c}">${s.zone.type === 'supply' ? 'Selling Zone' : 'Buying Zone'} · ${esc(s.zone.poi || 'POI')}</text>`);
  }
  if (s && s.dr && Number.isFinite(s.dr.fib62)) {                             // OTE band (62-79%)
    const a = Y(s.dr.fib62), b = Y(s.dr.fib79);
    out.push(`<rect x="${L}" y="${Math.min(a, b)}" width="${pw}" height="${Math.abs(a - b)}" fill="${T.ote}" fill-opacity="0.07"/><text x="${L + 8}" y="${Math.min(a, b) + 14}" font-size="12" fill="${T.ote}">OTE</text>`);
  }
  if (s && Array.isArray(s.liq)) for (const p of s.liq.slice(0, 4)) if (p > lo && p < hi) out.push(`<line x1="${L}" x2="${L + pw}" y1="${Y(p)}" y2="${Y(p)}" stroke="${T.liq}" stroke-dasharray="7 5"/><text x="${L + 8}" y="${Y(p) - 5}" font-size="12" fill="${T.liq}">Liquidity ${f(p)}</text>`);

  // swing zig-zag (confirmed pivots) + blue circles
  if (zig.length > 1) out.push(`<polyline fill="none" stroke="#111" stroke-width="1.6" points="${zig.map(p => `${X(p.i)},${Y(p.p)}`).join(' ')}"/>`);
  // candles
  const bw = Math.max(2, cw * 0.62);
  cs.forEach((c, i) => { const col = c.c >= c.o ? T.up : T.dn, x = X(i), yo = Y(c.o), yc = Y(c.c);
    out.push(`<line x1="${x}" x2="${x}" y1="${Y(c.h)}" y2="${Y(c.l)}" stroke="${col}"/><rect x="${x - bw / 2}" y="${Math.min(yo, yc)}" width="${bw}" height="${Math.max(1.5, Math.abs(yo - yc))}" fill="${col}"/>`); });
  for (const p of zig) out.push(`<circle cx="${X(p.i)}" cy="${Y(p.p)}" r="4.5" fill="none" stroke="${T.swing}" stroke-width="2"/>`);

  if (s) {
    const si = s.sweepLevel ? cs.findIndex(k => (buy ? k.l <= s.sweepLevel * 1.00001 : k.h >= s.sweepLevel / 1.00001) && k.t <= s.chochT) : -1;
    const sweepIdx = (() => { let best = -1; cs.forEach((k, i) => { if (k.t <= s.chochT && (buy ? k.l <= s.inv + 1e-9 : k.h >= s.inv - 1e-9)) best = i; }); return best; })();
    if (sweepIdx >= 0 && Number.isFinite(s.sweepLevel)) out.push(`<circle cx="${X(sweepIdx)}" cy="${Y(buy ? cs[sweepIdx].l : cs[sweepIdx].h)}" r="10" fill="none" stroke="${T.liq}" stroke-width="2.5"/><text x="${X(sweepIdx) - 30}" y="${Y(buy ? cs[sweepIdx].l : cs[sweepIdx].h) + (buy ? 26 : -16)}" font-size="13" font-weight="700" fill="${T.liq}">Sweep</text>`);
    const ci = idxOf(s.chochT);
    if (ci >= 0) out.push(`<line x1="${X(ci)}" x2="${X(ci)}" y1="${TOP}" y2="${TOP + ph}" stroke="${T.mute}" stroke-dasharray="3 4"/><text x="${X(ci) + 5}" y="${TOP + 14}" font-size="13" font-weight="700" fill="${T.text}">CHoCH</text>`);
    // position box (like the long/short tool): entry→TP green-ish, entry→SL red
    const xe = lastX + cw * 2, xw = cw * (extra - 3);
    if ([s.entry, s.sl, s.tp].every(Number.isFinite)) {
      out.push(`<rect x="${xe}" y="${Math.min(Y(s.entry), Y(s.tp))}" width="${xw}" height="${Math.abs(Y(s.entry) - Y(s.tp))}" fill="${T.tp}" fill-opacity="0.22"/>`);
      out.push(`<rect x="${xe}" y="${Math.min(Y(s.entry), Y(s.sl))}" width="${xw}" height="${Math.abs(Y(s.entry) - Y(s.sl))}" fill="${T.sl}" fill-opacity="0.22"/>`);
    }
    const tag = (p, label, col) => out.push(`<line x1="${L}" x2="${L + pw}" y1="${Y(p)}" y2="${Y(p)}" stroke="${col}" stroke-width="1.4" ${label === 'TP2' ? 'stroke-dasharray="6 4"' : ''}/><rect x="${L + pw + 2}" y="${Y(p) - 10}" width="${R - 6}" height="20" rx="3" fill="${col}"/><text x="${L + pw + 8}" y="${Y(p) + 4}" font-size="12" font-weight="700" fill="#fff">${label} ${f(p)}</text>`);
    if (Number.isFinite(s.tp2)) tag(s.tp2, 'TP2', T.tp);
    if (Number.isFinite(s.tp)) tag(s.tp, 'TP1', T.tp);
    if (Number.isFinite(s.entry)) tag(s.entry, s.state === 'pending' || s.state === 'tapped' ? 'PLAN' : 'ENTRY', T.entry);
    if (Number.isFinite(s.sl)) tag(s.sl, 'SL', T.sl);
    if (Number.isFinite(s.rr)) out.push(`<text x="${xe + 6}" y="${Y(s.entry) - 6}" font-size="13" font-weight="700" fill="${T.text}">RR 1:${s.rr.toFixed(2)}</text>`);
  }
  if (Number.isFinite(price)) out.push(`<line x1="${L}" x2="${L + pw}" y1="${Y(price)}" y2="${Y(price)}" stroke="${T.price}" stroke-dasharray="2 4"/><rect x="${L + pw + 2}" y="${Y(price) - 10}" width="${R - 6}" height="20" fill="${T.price}"/><text x="${L + pw + 8}" y="${Y(price) + 4}" font-size="12" font-weight="700" fill="#fff">${f(price)}</text>`);

  // header + legend
  const state = !s ? 'NO SETUP' : `${s.dir} · ${String(s.state).toUpperCase()}`;
  const bc = !s ? '#787b86' : s.state === 'pending' || s.state === 'tapped' ? '#f59e0b' : buy ? T.tp : T.sl;
  out.push(`<rect x="0" y="0" width="${W}" height="48" fill="#fff"/><text x="${L}" y="31" font-size="22" font-weight="700" fill="${T.text}">${esc(ins.label || ins.name)} · M15 · SAGE SMC v${smc.VERSION}</text>`);
  out.push(`<rect x="${W - 230}" y="9" width="214" height="30" rx="5" fill="${bc}"/><text x="${W - 123}" y="30" font-size="15" font-weight="700" fill="#fff" text-anchor="middle">${esc(state)}</text>`);
  out.push(`<text x="${L}" y="${TOP - 8}" font-size="12" fill="${T.mute}">○ swing  ━ structure  ▭ POI zone  ┅ liquidity  ◎ sweep  · drawn only from SAGE's own calculations</text>`);
  out.push('</svg>');
  return out.join('');
}

async function render(ins, c15, s, price, o = {}) {
  try {
    const sharp = require('sharp');
    return await sharp(Buffer.from(svg(ins, c15, s, price, o))).png().toBuffer();
  } catch (e) {
    if (!render.warned) { render.warned = true; console.log('[SAGE] visual engine: sharp unavailable, using the basic chart —', e && e.message); }
    return chartPx.forSetup(ins, c15, s && { ...s, state: s.state === 'active' || s.state === 'tp1-hit' ? 'active' : 'pending' }, price, o.tz);
  }
}
module.exports = { render, svg, normalize };
