// lib/sage/watcher.js — SAGE always watching the market.  (v1.0.0 · APA + Supply & Demand)
//
//   • every 15 minutes (a few seconds after each quarter hour, so the candle has closed) it checks GOLD (XAUUSD), BTC, EUR/USD and GBP/USD
//   • it runs lib/sage/tracker.js on each: the saved setup moves forward, or a new one is made once the old one has ended
//   • SAGE ONLY MESSAGES THE OWNER WHEN THERE IS A VALID SETUP: when all 10 checklist items are ticked and price gives the ENTRY, the owner gets
//     ONE alert with the chart. Nothing for a zone that is only being watched, nothing for a setup that was never entered, no daily spam.
//     SAGE never opens a trade himself: the alert is all he does, you decide.
//   • when an entered setup hits Take Profit or Stop Loss, the owner is told in one short message (with the chart)
//   • the daily summary is NOT pushed any more (ask: "Sage, summary"). Set SAGE_DAILY_SUMMARY=true to get it again at 21:00 (Lagos time)
//   • a message that cannot be sent (phone offline) waits in a small outbox and is retried at the next check
'use strict';
const fs = require('fs');
const path = require('path');
const tv = require('./tv');
const tracker = require('./tracker');
const store = require('./planstore');
const visual = require('./visual');
const feed = require('./feed');
const index = require('./index');
const say = (...a) => index.say(...a), fmtFor = (...a) => index.fmtFor(...a), factsOf = (...a) => index.factsOf(...a);

const WATCH = String(process.env.SAGE_WATCH || 'XAUUSD,BTCUSD,EURUSD,GBPUSD').split(/[\s,]+/).filter(Boolean);
const SUMMARY_HOUR = 21;
const STAMP = path.join(__dirname, '../../data/sage_summary_day.txt');
const outbox = [];
let started = false, running = false, getSock = null, timers = [];

const ownerJid = () => {      // OWNER_NUMBER, or the number the bot is logged in as when that is blank
  let n = String(process.env.OWNER_NUMBER || '').replace(/\D/g, '');
  if (!n) { const sk = getSock && getSock(); n = sk && sk.user ? String(sk.user.id).split(':')[0].split('@')[0] : ''; }
  return n ? `${n}@s.whatsapp.net` : null;
};
const parts = (ms) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tv.TZ, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)).map(p => [p.type, p.value]));
const dayKey = (ms) => { const p = parts(ms); return `${p.year}-${p.month}-${p.day}`; };
const dayStart = (ms) => { const p = parts(ms); return ms - ((Number(p.hour) % 24) * 3600 + Number(p.minute) * 60 + Number(p.second)) * 1000 - (ms % 1000); };

// ── messages (facts only: no advice, no tips) ──
const EMOJI = { entered: '✅', tp1: '🎯', tp2: '🏆', breakeven: '⚖️', sl: '🛑', invalidated: '⚪', ambiguous: '⚠️', tapped: '📍' };
const ck = (s) => (Array.isArray(s.checklist) ? s.checklist.filter(x => x.ok).length : 0);
const zoneLine = (s, fmt) => { const z = s.zone || {}; return `POI: ${z.poi || 'zone'} ${z.type === 'supply' ? '(premium)' : '(discount)'} ${Number.isFinite(z.lo) ? `${fmt(z.lo)} - ${fmt(z.hi)}` : ''}`.trim(); };
function levels(s, fmt) { return [`Entry: ${fmt(s.entry)}`, `Stop-Loss: ${fmt(s.sl)}`, `Take-Profit 1: ${fmt(s.tp)}`, `Take-Profit 2: ${s.tp2 ? fmt(s.tp2) : '—'}`, `Reward:Risk: 1:${Number.isFinite(s.rr) ? s.rr.toFixed(2) : '—'}`]; }
function headsUp(s, r) {
  const fmt = fmtFor(s.entry), tapped = s.state === 'tapped';
  return { title: `🧠 SAGE · ${s.name || s.pair} · HEADS-UP`, lines: [
    `Pair: ${s.name || s.pair}`, `Bias: ${s.dir} (${s.trend})`,
    tapped ? 'Price is inside the POI now.' : `Price is ${r.dist.toFixed(1)} ATR from the POI.`,
    zoneLine(s, fmt), ...levels(s, fmt), `Checklist: ${ck(s)}/10`,
    'The entry can trigger on the next M15 close (about 15 minutes). This is NOT the entry yet.',
  ] };
}
function entryAlert(s) {
  const fmt = fmtFor(s.entry);
  return { title: `🧠 SAGE · ${s.name || s.pair} · ENTRY`, lines: [`Signal: ${s.dir}`, zoneLine(s, fmt), ...levels(s, fmt), `Checklist: ${ck(s)}/10`, `Reason: ${factsOf(s, null, fmt)}`] };
}
function updateAlert(e, s) {
  const fmt = fmtFor(s.entry), n = s.name || s.pair;
  const text = {
    tapped: `Price tapped the ${s.zone && s.zone.poi || 'POI'}. Waiting for an M15 close ${s.dir === 'BUY' ? 'up' : 'down'}.`,
    tp1: `${s.dir} hit Take-Profit 1 at ${fmt(s.tp)}. Half closed, stop moved to breakeven (${fmt(s.entry)}). Running to TP2 ${fmt(s.tp2)}.`,
    tp2: `${s.dir} hit Take-Profit 2 at ${fmt(s.tp2)}. Trade completed.`,
    breakeven: `${s.dir} stopped at breakeven (${fmt(s.entry)}) after TP1. Partial win.`,
    sl: `${s.dir} hit its Stop-Loss at ${fmt(s.sl)}.`,
    invalidated: `${s.dir} setup invalidated: ${e.why || 'the idea no longer holds'}.`,
    ambiguous: `${s.dir}: TP and SL were both reached inside one candle, so the order is unknown. Frozen for your manual review.`,
  }[e.kind];
  return { title: `🧠 SAGE · ${n} · ${e.kind.toUpperCase()}`, lines: [`${EMOJI[e.kind] || ''} ${text}`] };
}
async function proposalAlert(ins, s) {
  const broker = require('./broker');
  if (!broker.on()) return null;
  const r = await broker.propose(ins, s);
  const fmt = fmtFor(s.entry);
  if (!r.ok) return { title: `🧠 SAGE · ${s.name} · ORDER`, lines: [`No order proposed: ${r.why}.`] };
  return { title: `🧠 SAGE · ${s.name} · APPROVAL NEEDED`, lines: [
    `${s.dir} ${s.name} · lots ${r.lots.toFixed(2)} (half at TP1, half at TP2)${r.capped ? ' · capped by SAGE_MAX_LOT' : ''}`, `Entry ${fmt(s.entry)} · SL ${fmt(s.sl)} · TP1 ${fmt(s.tp)} · TP2 ${fmt(s.tp2)}`,
    `Risk ≈ $${r.riskUsd.toFixed(2)} of $${Math.round(r.balance)}`, `Nothing is sent unless you answer: "Sage, approve ${r.id}"  or  "Sage, reject ${r.id}".`, `Expires in ${process.env.SAGE_APPROVAL_MIN || 10} min.`,
  ] };
}
function summaryLines(date = new Date()) {
  const from = dayStart(date.getTime());
  const sm = store.summary(from);
  const line = (s) => `${s.name || s.pair} ${s.dir} ${s.outcome === 'tp' ? '✅ won' : s.outcome === 'partial' ? '✅ partial' : s.outcome === 'sl' ? '❌ lost' : s.outcome === 'ambiguous' ? '⚠️ review' : '⚪ invalidated'}`;
  return [
    `Setups seen: ${sm.seen}`, `Entered: ${sm.entered}`, `Won: ${sm.won.length}`, `Lost: ${sm.lost.length}`, `Invalidated: ${sm.invalidated.length}`, `Still open: ${sm.stillOpen.length}`,
    ...[...sm.won, ...sm.lost, ...sm.invalidated].slice(0, 12).map(line),
  ];
}

// ── sending ──
async function flush() {
  const jid = ownerJid(), sock = getSock && getSock();
  if (!jid || !sock) return;
  while (outbox.length) {
    const m = outbox[0];
    try { await say(sock, null, jid, m.title, m.lines, m.image || undefined); outbox.shift(); }
    catch (e) { console.log('[SAGE] alert could not be sent, will retry:', e && e.message); return; }
  }
}
const notify = (m) => { outbox.push(m); if (outbox.length > 40) outbox.shift(); };
async function withChart(ins, setup, price, m) {                                  // attach the annotated chart (the SAGE picture is the fallback)
  try { const cand = await feed.getCandles(ins); if (cand && cand['15']) m.image = await visual.render(ins, cand['15'], setup, price, { tz: tv.TZ }); } catch { /* no chart: the SAGE picture goes instead */ }
  return m;
}

// ── one check of all pairs ──
async function tick() {
  if (running) return;
  running = true;
  try {
    for (const key of WATCH) {
      const ins = tv.INSTRUMENTS.find(i => i.key === key);
      if (!ins) continue;
      try {
        const r = await tracker.step(ins);
        if (!r.ok) continue;
        for (const e of r.events) {
          const st = e.setup;
          if (e.kind === 'new') continue;
          if (e.kind === 'entered') {
            notify(await withChart(ins, st, r.price, entryAlert(st)));
            const pa = await proposalAlert(ins, st).catch(err => ({ title: '🧠 SAGE · ORDER', lines: [`No order proposed: ${err.message}`] }));
            if (pa) notify(pa);
          } else {
            notify(await withChart(ins, st, r.price, updateAlert(e, st)));
            if (e.kind === 'tp1') require('./broker').moveToBreakeven(key).catch(() => {});
          }
        }
        const s = store.get(key);
        if (s && ['pending', 'tapped'].includes(s.state) && !s.headsUpSent && r.dist != null && r.dist <= tracker.HEADSUP_ATR) {   // ≥15 min before the entry can trigger
          notify(await withChart(ins, s, r.price, headsUp(s, r))); s.headsUpSent = true; store.set(key, s);
        }
      } catch (e) { console.log(`[SAGE] watch ${key} failed:`, e && e.message); }
      await new Promise(res => setTimeout(res, 1500));
    }
    await flush();
  } finally { running = false; }
}

async function dailySummary() {
  const now = Date.now(), p = parts(now), day = dayKey(now);
  if (Number(p.hour) !== SUMMARY_HOUR) return;
  let last = ''; try { last = fs.readFileSync(STAMP, 'utf8').trim(); } catch { /* never sent */ }
  if (last === day) return;
  try { fs.mkdirSync(path.dirname(STAMP), { recursive: true }); fs.writeFileSync(STAMP, day); } catch { /* ignore */ }
  notify({ title: '🧠 SAGE · DAILY SUMMARY', lines: summaryLines(new Date(now)) });
  await flush();
}

// the next quarter hour (+20 s, so the candle that just closed is already on TradingView)
const untilNext = () => { const q = 15 * 60000, now = Date.now(); return q - (now % q) + 20000; };

// getSockFn() → the main bot's live socket (or null while it reconnects)
function start(getSockFn) {
  try { require('./extras').start(getSockFn); } catch (e) { console.log('[SAGE] price alerts did not start:', e.message); }
  if (started || String(process.env.SAGE_ENABLED || 'true').toLowerCase() === 'false') return;
  started = true; getSock = getSockFn;
  const loop = () => { timers.push(setTimeout(async () => { await tick().catch(e => console.log('[SAGE] tick failed:', e && e.message)); loop(); }, untilNext())); };
  timers.push(setTimeout(() => tick().catch(() => {}), 60000));              // first look one minute after start
  loop();
  if (String(process.env.SAGE_DAILY_SUMMARY || 'false').toLowerCase() === 'true') timers.push(setInterval(() => dailySummary().catch(e => console.log('[SAGE] summary failed:', e && e.message)), 60000));
  timers.forEach(t => t.unref && t.unref());
  console.log(`[SAGE] watching ${WATCH.join(', ')} every 15 minutes · heads-up, entry and trade updates only`);
}

module.exports = { start, tick, summaryLines, dayStart };
