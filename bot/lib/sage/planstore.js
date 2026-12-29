// lib/sage/planstore.js — SAGE's notebook of SETUPS.
//
// ONE open setup per pair (shared by every chat and by the 15-minute watcher), saved to data/sage_setups.json so a restart does not forget it.
// A setup is only replaced when it has ENDED: "tp" (TP2), "partial" (TP1 then breakeven), "sl", "invalidated" or "ambiguous" (TP and SL in one candle — needs a manual look).
// Every ended setup is kept in the history — that is what the 9 pm daily summary is built from.
//   state: pending → tapped → active → tp1-hit → ended   (the engine's own states, see lib/sage/smc.js)
// lib/sage/tracker.js decides WHEN a setup changes; this file only stores what it is told to store.
'use strict';
const fs = require('fs');
const path = require('path');

const FILE = process.env.SAGE_SETUPS_FILE || path.join(__dirname, '../../data/sage_setups.json');
const MAX_HISTORY = 500;
let open = {}, history = [];
let dirty = false, timer = null;

try {
  const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  open = raw.open || {}; history = Array.isArray(raw.history) ? raw.history : [];
  for (const k of Object.keys(open)) if (!open[k] || !open[k].zone || !/^smc-v4/.test(String(open[k].engine || ''))) delete open[k];     // a plan saved by an older strategy is dropped, SAGE makes a new one
  const n = Object.keys(open).length;
} catch { /* first run, or a fresh start */ }

function save() {
  timer = null;
  if (!dirty) return;
  dirty = false;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ open, history }));
    fs.renameSync(tmp, FILE);
  } catch (e) { console.log('[SAGE] could not save setups:', e.message); }
}
function later() { dirty = true; if (!timer) { timer = setTimeout(save, 3000); if (timer.unref) timer.unref(); } }
process.on('exit', save);

const get = (pair) => open[pair] || null;
function set(pair, setup) { open[pair] = setup; later(); return setup; }
const all = () => Object.entries(open).map(([pair, s]) => ({ pair, ...s }));

// move an open setup to the history with its result
function close(pair, outcome, price, t) {
  const s = open[pair];
  if (!s) return null;
  delete open[pair];
  const done = { ...s, pair, state: 'ended', outcome, closedAt: t || Date.now(), closePrice: price };
  history.push(done);
  if (history.length > MAX_HISTORY) history.shift();
  later();
  return done;
}

// what happened between two moments (ms) — for the daily summary
function summary(fromMs, toMs = Date.now()) {
  const created = [...history, ...all()].filter(s => s.createdAt >= fromMs && s.createdAt < toMs);
  const ended = history.filter(s => s.closedAt >= fromMs && s.closedAt < toMs);
  const entered = [...history, ...all()].filter(s => s.enteredAtMs && s.enteredAtMs >= fromMs && s.enteredAtMs < toMs);
  return {
    seen: created.length,
    entered: entered.length,
    won: ended.filter(s => s.outcome === 'tp' || s.outcome === 'partial'),
    lost: ended.filter(s => s.outcome === 'sl'),
    invalidated: ended.filter(s => s.outcome === 'invalidated'),
    review: ended.filter(s => s.outcome === 'ambiguous'),
    stillOpen: all(),
  };
}

// zones this pair already had a setup on (ended or open): never traded again, SAGE waits for a completely new zone
const usedZones = (pair) => [...history.filter(h => h.pair === pair), ...(open[pair] ? [open[pair]] : [])].map(h => h.zoneId).filter(Boolean);
// how many setups of this pair were ENTERED since a moment (the daily limit)
const enteredSince = (pair, fromMs) => [...history.filter(h => h.pair === pair), ...(open[pair] ? [open[pair]] : [])].filter(h => h.enteredAtMs && h.enteredAtMs >= fromMs).length;

// a fresh start (after a new pairing): forget everything
function wipe() { open = {}; history = []; dirty = true; save(); }

module.exports = { get, set, all, close, summary, usedZones, enteredSince, wipe, flush: save };
