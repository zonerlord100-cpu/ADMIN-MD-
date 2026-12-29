'use strict';
const zlib = require('zlib');

const G = {
  ' ': ['.....','.....','.....','.....','.....','.....','.....'],
  '0': ['.###.','#...#','#..##','#.#.#','##..#','#...#','.###.'], '1': ['..#..','.##..','..#..','..#..','..#..','..#..','.###.'],
  '2': ['.###.','#...#','....#','...#.','..#..','.#...','#####'], '3': ['.###.','#...#','....#','..##.','....#','#...#','.###.'],
  '4': ['...#.','..##.','.#.#.','#..#.','#####','...#.','...#.'], '5': ['#####','#....','####.','....#','....#','#...#','.###.'],
  '6': ['..##.','.#...','#....','####.','#...#','#...#','.###.'], '7': ['#####','....#','...#.','..#..','.#...','.#...','.#...'],
  '8': ['.###.','#...#','#...#','.###.','#...#','#...#','.###.'], '9': ['.###.','#...#','#...#','.####','....#','...#.','.##..'],
  '.': ['.....','.....','.....','.....','.....','.##..','.##..'], ',': ['.....','.....','.....','.....','.##..','..#..','.#...'],
  '-': ['.....','.....','.....','#####','.....','.....','.....'], '+': ['.....','..#..','..#..','#####','..#..','..#..','.....'],
  ':': ['.....','.##..','.##..','.....','.##..','.##..','.....'], '/': ['....#','....#','...#.','..#..','.#...','#....','#....'],
  '%': ['##..#','##..#','...#.','..#..','.#...','#..##','#..##'], '(': ['..#..','.#...','#....','#....','#....','.#...','..#..'],
  ')': ['..#..','...#.','....#','....#','....#','...#.','..#..'],
  'A': ['.###.','#...#','#...#','#####','#...#','#...#','#...#'], 'B': ['####.','#...#','#...#','####.','#...#','#...#','####.'],
  'C': ['.###.','#...#','#....','#....','#....','#...#','.###.'], 'D': ['####.','#...#','#...#','#...#','#...#','#...#','####.'],
  'E': ['#####','#....','#....','####.','#....','#....','#####'], 'F': ['#####','#....','#....','####.','#....','#....','#....'],
  'G': ['.###.','#...#','#....','#.###','#...#','#...#','.####'], 'H': ['#...#','#...#','#...#','#####','#...#','#...#','#...#'],
  'I': ['.###.','..#..','..#..','..#..','..#..','..#..','.###.'], 'J': ['..###','...#.','...#.','...#.','...#.','#..#.','.##..'],
  'K': ['#...#','#..#.','#.#..','##...','#.#..','#..#.','#...#'], 'L': ['#....','#....','#....','#....','#....','#....','#####'],
  'M': ['#...#','##.##','#.#.#','#.#.#','#...#','#...#','#...#'], 'N': ['#...#','##..#','#.#.#','#..##','#...#','#...#','#...#'],
  'O': ['.###.','#...#','#...#','#...#','#...#','#...#','.###.'], 'P': ['####.','#...#','#...#','####.','#....','#....','#....'],
  'Q': ['.###.','#...#','#...#','#...#','#.#.#','#..#.','.##.#'], 'R': ['####.','#...#','#...#','####.','#.#..','#..#.','#...#'],
  'S': ['.####','#....','#....','.###.','....#','....#','####.'], 'T': ['#####','..#..','..#..','..#..','..#..','..#..','..#..'],
  'U': ['#...#','#...#','#...#','#...#','#...#','#...#','.###.'], 'V': ['#...#','#...#','#...#','#...#','#...#','.#.#.','..#..'],
  'W': ['#...#','#...#','#...#','#.#.#','#.#.#','##.##','#...#'], 'X': ['#...#','#...#','.#.#.','..#..','.#.#.','#...#','#...#'],
  'Y': ['#...#','#...#','.#.#.','..#..','..#..','..#..','..#..'], 'Z': ['#####','....#','...#.','..#..','.#...','#....','#####'],
};

function canvas(w, h, bg) {
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { px[i * 4] = bg[0]; px[i * 4 + 1] = bg[1]; px[i * 4 + 2] = bg[2]; px[i * 4 + 3] = 255; }
  const put = (x, y, c, a = 1) => {
    x |= 0; y |= 0; if (x < 0 || y < 0 || x >= w || y >= h) return;
    const o = (y * w + x) * 4;
    if (a >= 1) { px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; return; }
    px[o] = px[o] + (c[0] - px[o]) * a; px[o + 1] = px[o + 1] + (c[1] - px[o + 1]) * a; px[o + 2] = px[o + 2] + (c[2] - px[o + 2]) * a;
  };
  const rect = (x0, y0, x1, y1, c, a = 1) => {
    const xa = Math.floor(Math.min(x0, x1)), xb = Math.ceil(Math.max(x0, x1));
    const ya = Math.floor(Math.min(y0, y1)), yb = Math.ceil(Math.max(y0, y1));
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) put(x, y, c, a);
  };
  const hline = (x0, x1, y, c, th = 1, dash = 0, a = 1) => {
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
      if (dash && Math.floor((x - x0) / dash) % 2) continue;
      for (let t = 0; t < th; t++) put(x, y + t - Math.floor(th / 2), c, a);
    }
  };
  const vline = (x, y0, y1, c, th = 1, a = 1) => {
    for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
      for (let t = 0; t < th; t++) put(x + t - Math.floor(th / 2), y, c, a);
    }
  };
  const line = (x0, y0, x1, y1, c, th = 2, a = 1) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    const r = Math.max(0, Math.floor(th / 2));
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(x0 + ((x1 - x0) * i) / steps);
      const y = Math.round(y0 + ((y1 - y0) * i) / steps);
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r + 0.5) put(x + dx, y + dy, c, a);
    }
  };
  const circle = (cx, cy, r, fill, fa, border, ba) => {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const d2 = dx * dx + dy * dy;
      if (d2 <= r * r) {
        if (border && d2 >= (r - 1.5) * (r - 1.5)) put(cx + dx, cy + dy, border, ba);
        else put(cx + dx, cy + dy, fill, fa);
      }
    }
  };
  const arrow = (x0, y0, x1, y1, c, a = 0.8, th = 10, head = 24) => {
    const ang = Math.atan2(y1 - y0, x1 - x0);
    const sx = x1 - Math.cos(ang) * (head * 0.65), sy = y1 - Math.sin(ang) * (head * 0.65);
    line(x0, y0, sx, sy, c, th, a);
    const a1 = ang + 2.55, a2 = ang - 2.55;
    line(x1, y1, x1 + Math.cos(a1) * head, y1 + Math.sin(a1) * head, c, Math.max(3, Math.floor(th * 0.6)), a);
    line(x1, y1, x1 + Math.cos(a2) * head, y1 + Math.sin(a2) * head, c, Math.max(3, Math.floor(th * 0.6)), a);
  };
  const textW = (s, sc = 2) => String(s).length * 6 * sc - sc;
  const text = (x, y, s, c, sc = 2) => {
    let cx = x;
    for (const ch of String(s).toUpperCase()) {
      const g = G[ch] || G[' '];
      for (let r = 0; r < 7; r++) for (let q = 0; q < 5; q++) if (g[r][q] === '#') rect(cx + q * sc, y + r * sc, cx + q * sc + sc - 1, y + r * sc + sc - 1, c);
      cx += 6 * sc;
    }
  };
  return { w, h, px, put, rect, hline, vline, line, circle, arrow, text, textW };
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(cv) {
  const { w, h, px } = cv;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(px.buffer, px.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

// colours read straight off the TradingView reference chart and your TradingView style screenshots
const COL = {
  bg: [219, 219, 219], plotBg: [219, 219, 219], grid: [219, 219, 219],          // solid #DBDBDB canvas, grid lines invisible (as in the reference)
  axis: [0, 0, 0], text: [0, 0, 0],                                              // black scale text
  bull: [42, 98, 255], bear: [32, 32, 32],                                       // candle bodies: blue #2A62FF / dark #202020
  wickBull: [32, 32, 32], wickBear: [19, 23, 34],                                // wicks #202020 / #131722
  zoneFill: [76, 175, 80], zoneEdge: [128, 140, 128],
  circleFill: [41, 98, 255], circleEdge: [128, 128, 128],                        // TradingView blue #2962FF at 50%
  trend: [20, 22, 28],
  tpBox: [41, 98, 255], slBox: [242, 54, 69], slFill: [242, 54, 69], posArrow: [74, 82, 98],
  liqArrow: [67, 160, 71], priceTag: [72, 74, 80],
};

const fmtPrice = (ref) => { const d = Math.abs(ref) >= 1000 ? 2 : Math.abs(ref) >= 10 ? 3 : 5; return (x) => Number(x).toFixed(d); };
const hhmm = (t, tz) => { try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Africa/Lagos', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(t * 1000)); } catch { return ''; } };

function render({ title = 'SAGE', subtitle = '', candles = [], zone = null, levels = [], price = null, tz = 'Africa/Lagos', badge = null, chartData = null, setup = null } = {}) {
  const W = 1200, H = 720, L = 24, R = 155, T = 54, B = 52;
  const cv = canvas(W, H, COL.bg);
  const pw = W - L - R, ph = H - T - B;
  const cs = candles.slice(-110);
  if (!cs.length) { cv.text(30, 40, 'NO CANDLES', COL.text, 4); return encodePng(cv); }

  cv.rect(L, T, L + pw, T + ph, COL.plotBg);

  let lo = Math.min(...cs.map(c => c.l)), hi = Math.max(...cs.map(c => c.h));
  const span0 = hi - lo || Math.abs(hi) * 0.01;
  const near = (p) => Number.isFinite(p) && p > lo - span0 * 1.4 && p < hi + span0 * 1.4;
  const inc = [];
  if (zone && Number.isFinite(zone.lo)) inc.push(zone.lo, zone.hi);
  if (chartData?.sellingZone && near(chartData.sellingZone.lo)) inc.push(chartData.sellingZone.lo, chartData.sellingZone.hi);
  if (chartData?.originZone && near(chartData.originZone.lo)) inc.push(chartData.originZone.lo, chartData.originZone.hi);
  for (const l of levels) if (near(l.price)) inc.push(l.price);
  if (Number.isFinite(price)) inc.push(price);
  for (const p of inc) { if (p < lo) lo = p; if (p > hi) hi = p; }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const y = (p) => T + ph - ((p - lo) / (hi - lo)) * ph;
  const f = fmtPrice(hi);

  cv.text(L, 16, `${title}  ${subtitle}`.trim(), COL.axis, 2);
  if (badge) {
    const bw = cv.textW(badge.text, 2) + 20;
    cv.rect(W - bw - 14, 10, W - 14, 34, badge.color);
    cv.text(W - bw - 4, 15, badge.text, [255, 255, 255], 2);
  }

  for (let i = 0; i <= 7; i++) {
    const p = lo + ((hi - lo) * i) / 7, yy = Math.round(y(p));
    cv.hline(L, L + pw, yy, COL.grid, 1);
    cv.text(L + pw + 10, yy - 6, f(p), COL.axis, 2);
  }
  const cw = (pw * 0.82) / cs.length;
  const xAtIdx = (i) => Math.round(L + cw * i + cw / 2);
  const xAtTime = (t) => {
    let bestI = 0, bestD = Infinity;
    for (let i = 0; i < cs.length; i++) { const d = Math.abs(cs[i].t - t); if (d < bestD) { bestD = d; bestI = i; } }
    return xAtIdx(bestI);
  };
  const step = Math.max(1, Math.floor(cs.length / 7));
  for (let i = 0; i < cs.length; i += step) {
    const x = xAtIdx(i);
    cv.vline(x, T, T + ph, COL.grid, 1);
    cv.text(x - 16, T + ph + 12, hhmm(cs[i].t, tz), COL.axis, 2);
  }

  const drawGreenZone = (x0, x1, zlo, zhi, label) => {
    const y0 = Math.round(y(Math.max(zlo, zhi))), y1 = Math.round(y(Math.min(zlo, zhi)));
    cv.rect(x0, y0, x1, y1, COL.zoneFill, 0.25);
    cv.hline(x0, x1, y0, COL.zoneEdge, 1);
    cv.hline(x0, x1, y1, COL.zoneEdge, 1);
    cv.vline(x0, y0, y1, COL.zoneEdge, 1);
    cv.vline(x1, y0, y1, COL.zoneEdge, 1);
    if (label) {
      const tw = cv.textW(label, 2);
      cv.text(Math.round((x0 + x1 - tw) / 2), Math.round((y0 + y1) / 2) - 6, label, COL.text, 2);
    }
  };

  if (chartData?.sellingZone && near(chartData.sellingZone.lo)) {
    drawGreenZone(L + 80, L + pw - 30, chartData.sellingZone.lo, chartData.sellingZone.hi, chartData.sellingZone.label || 'SELLING ZONE');
  }
  if (chartData?.originZone && near(chartData.originZone.lo)) {
    drawGreenZone(L + 30, L + pw - 35, chartData.originZone.lo, chartData.originZone.hi, '');
  }
  if (zone && Number.isFinite(zone.lo)) {
    drawGreenZone(L + 95, L + pw - 35, zone.lo, zone.hi, '');
  }

  if (chartData?.trendlineLiquidity && chartData.trendlineLiquidity.length >= 2) {
    const pts = chartData.trendlineLiquidity;
    for (let i = 1; i < pts.length; i++) {
      cv.line(xAtTime(pts[i - 1].t), Math.round(y(pts[i - 1].p)), xAtTime(pts[i].t), Math.round(y(pts[i].p)), COL.trend, 2, 0.9);
    }
  }

  const bw = Math.max(2, Math.floor(cw * 0.58));
  cs.forEach((c, i) => {
    const x = xAtIdx(i), up = c.c >= c.o, col = up ? COL.bull : COL.bear;
    cv.vline(x, Math.round(y(c.h)), Math.round(y(c.l)), up ? COL.wickBull : COL.wickBear, 1);
    const yo = Math.round(y(c.o)), yc = Math.round(y(c.c));
    cv.rect(x - Math.floor(bw / 2), Math.min(yo, yc), x + Math.floor(bw / 2), Math.max(yo, yc, Math.min(yo, yc) + 1), col);
  });

  if (chartData?.liquidityCircles) {
    for (const c of chartData.liquidityCircles) {
      if (!near(c.p)) continue;
      cv.circle(xAtTime(c.t), Math.round(y(c.p)), 26, COL.circleFill, 0.5, COL.circleEdge, 0.9);
    }
  }

  if (cs.length > 10) {
    const ax0 = L + 18, ax1 = L + 68;
    const ay0 = Math.round(y(cs[2].l)), ay1 = Math.round(y((cs[2].l + hi) * 0.52));
    cv.arrow(ax0, ay0, ax1, ay1, COL.liqArrow, 0.9, 2, 10);
    cv.text(L + 10, Math.round((ay0 + ay1) / 2) - 24, 'LIQUIDITY', COL.text, 2);
  }

  // ONE clean highlighted column from current price to the target, with one bold arrow through it — matching the
  // reference chart's look, rather than two separate overlapping SL/TP-coloured bands cluttering the same space.
  if (setup && Number.isFinite(setup.entry) && Number.isFinite(setup.tp)) {
    const boxL = xAtIdx(cs.length - 1) + 6;
    const boxR = Math.min(L + pw - 20, boxL + 170);
    const ye = Math.round(y(setup.entry));
    const targetP = chartData?.sellingZone ? (setup.dir === 'BUY' ? chartData.sellingZone.hi : chartData.sellingZone.lo) : setup.tp;
    const ytp = Math.round(y(near(targetP) ? targetP : setup.tp));

    cv.rect(boxL, ye, boxR, ytp, COL.tpBox, 0.18);
    if (Number.isFinite(setup.sl)) { const ysl = Math.round(y(setup.sl)); cv.rect(boxL, ye, boxR, ysl, COL.slFill, 0.2); }   // the stop as the red band under the entry, as in the reference
    const midX = Math.round((boxL + boxR) / 2);
    const padY = setup.dir === 'BUY' ? -16 : 16;
    cv.arrow(midX, ye, midX, ytp - padY, COL.posArrow, 0.85, 22, 44);
  }

  if (Number.isFinite(price)) {
    const yy = Math.round(y(price));
    cv.hline(L, L + pw, yy, COL.priceTag, 1, 4, 0.65);
    cv.rect(L + pw + 4, yy - 12, W - 6, yy + 12, COL.priceTag);
    cv.text(L + pw + 10, yy - 7, f(price), [255, 255, 255], 2);
  }

  cv.text(L, H - 22, 'SAGE TRADINGVIEW SMC REFERENCE - NOT FINANCIAL ADVICE', COL.axis, 2);
  return encodePng(cv);
}

function forSetup(ins, c15, s, price, tz) {
  const buy = s && s.dir === 'BUY';
  const levels = [];
  if (s) {
    if (Number.isFinite(s.tp2)) levels.push({ label: 'TP2', price: s.tp2, color: COL.tpBox });
    if (Number.isFinite(s.tp)) levels.push({ label: 'TP1', price: s.tp, color: COL.tpBox });
    if (Number.isFinite(s.entry)) levels.push({ label: 'ENTRY', price: s.entry, color: COL.bull });
    if (Number.isFinite(s.sl)) levels.push({ label: 'SL', price: s.sl, color: COL.slBox });
  }
  const state = !s ? 'NO SETUP' : s.state === 'active' ? `${s.dir} ACTIVE` : `${s.dir} WAITING`;
  const badgeColor = !s ? [90, 96, 110] : s.state === 'active' ? (buy ? [46, 125, 50] : [198, 40, 40]) : [217, 119, 6];
  return render({
    title: `SAGE · ${ins.name}`,
    subtitle: 'M15 · SMC',
    candles: c15,
    zone: s && s.zone,
    levels,
    price,
    tz,
    badge: { text: state, color: badgeColor },
    chartData: s && s.chartData ? s.chartData : null,
    setup: s,
  });
}

module.exports = { render, forSetup, encodePng, canvas };
