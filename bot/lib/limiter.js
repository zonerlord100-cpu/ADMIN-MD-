// lib/limiter.js — keeps the bot from being used (or overloaded) as a weapon.
//   • per-sender command rate limit      (owner / co-owner are never limited)
//   • heavy commands (download, enhance, voice…) have their own, tighter limit
//   • people who keep hammering get ignored for a few minutes
//   • heavy jobs run through a small queue so the phone is never overloaded
'use strict';

const num = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : d; };
const CMD_MAX    = num(process.env.CMD_RATE, 6);          // commands per 10 s per person
const HEAVY_MAX  = num(process.env.HEAVY_RATE, 4);        // heavy commands per 60 s per person
const HEAVY_JOBS = num(process.env.HEAVY_JOBS, 2);        // heavy jobs running at once
const HEAVY_WAIT = num(process.env.HEAVY_QUEUE, 8);       // heavy jobs allowed to wait in line

const HEAVY = new Set(['download', 'play', 'enhance', 'sticker', 'tts', 'tiktok', 'instagram', 'lyrics', 'vt', 'vtranslate', 'voicetranslate', 'stt', 'transcribe', 'totext', 'blur', 'gray', 'fakechat', 'dp',
  'facebook', 'twitter', 'apk', 'mediafire', 'gitclone', 'video', 'removebg', 'tourl', 'logo', 'girlvideo', 'girlpic']);

const hits = new Map();       // who -> [timestamps]
const heavyHits = new Map();  // who -> [timestamps]
const strikes = new Map();    // who -> { n, first }
const ignoredUntil = new Map();
const noticeAt = new Map();

function prune(map) { if (map.size > 3000) map.delete(map.keys().next().value); }

// → { ok: true } or { ok: false, silent: bool, reason }
function check(who, command, exempt = false) {
  if (exempt) return { ok: true };
  const now = Date.now();
  if ((ignoredUntil.get(who) || 0) > now) return { ok: false, silent: true, reason: 'ignored' };

  const arr = (hits.get(who) || []).filter(t => now - t < 10000);
  arr.push(now); hits.set(who, arr); prune(hits);
  let bad = arr.length > CMD_MAX;

  if (!bad && HEAVY.has(command)) {
    const h = (heavyHits.get(who) || []).filter(t => now - t < 60000);
    h.push(now); heavyHits.set(who, h); prune(heavyHits);
    if (h.length > HEAVY_MAX) { bad = true; }
  }
  if (!bad) return { ok: true };

  const st = strikes.get(who) || { n: 0, first: now };
  if (now - st.first > 300000) { st.n = 0; st.first = now; }
  st.n++; strikes.set(who, st); prune(strikes);
  if (st.n >= 6) { ignoredUntil.set(who, now + 5 * 60000); strikes.delete(who); prune(ignoredUntil); return { ok: false, silent: true, reason: 'ignored' }; }

  const last = noticeAt.get(who) || 0;
  const tell = now - last > 30000;
  if (tell) { noticeAt.set(who, now); prune(noticeAt); }
  return { ok: false, silent: !tell, reason: 'slow down' };
}

// ── heavy-job queue ──
let running = 0;
const waiting = [];
function heavy(job) {
  return new Promise((resolve, reject) => {
    const start = () => {
      running++;
      Promise.resolve().then(job).then(resolve, reject).finally(() => {
        running--;
        const next = waiting.shift();
        if (next) next();
      });
    };
    if (running < HEAVY_JOBS) return start();
    if (waiting.length >= HEAVY_WAIT) { const e = new Error('busy'); e.busy = true; return reject(e); }
    waiting.push(start);
  });
}

// per-person throttle for tiny things like the 🚫 reaction (stops the bot being an amplifier)
const gates = new Map();
function gate(key, ms) {
  const now = Date.now();
  if (now - (gates.get(key) || 0) < ms) return false;
  gates.set(key, now); prune(gates);
  return true;
}

module.exports = { check, heavy, gate, HEAVY, stats: () => ({ running, waiting: waiting.length }) };
