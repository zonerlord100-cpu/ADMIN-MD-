// lib/presencelog.js — a diary of when people came ONLINE and went OFFLINE.
//
// WhatsApp never gives anyone a history: it only pushes "online / offline" live, to an account that is subscribed to that person.
// So the bot writes down every presence change it hears (people it watches with .spy, and anyone Jarvis was asked about) and can then
// answer "when did he come online / go offline / how long was he on" from REAL recorded times — and honestly says "I was not
// watching yet" for anything before the first record. Saved to data/presence_log.json.
'use strict';
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../data/presence_log.json');
const MAX_PER_NUMBER = 400;
const MAX_NUMBERS = 300;
let db = null;            // number → { since: firstRecordMs, events: [[ms, 'on'|'off', lastSeenMs|0], …] }
let dirty = false;

function load() {
  if (db) return db;
  try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { db = {}; }
  if (!db || typeof db !== 'object') db = {};
  return db;
}
function save() {
  if (!dirty) return;
  dirty = false;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, FILE);
  } catch (e) { console.log('[PRESENCELOG] save failed:', e.message); }
}
setInterval(save, 20000).unref();
process.on('exit', save);

const digits = (n) => String(n || '').replace(/\D/g, '');

// state: the raw WhatsApp presence ('available' | 'composing' | 'recording' | 'unavailable' | 'paused')
function note(number, state, lastSeenMs) {
  const n = digits(number);
  if (!n) return;
  const on = state === 'available' || state === 'composing' || state === 'recording';
  const off = state === 'unavailable';
  if (!on && !off) return;
  const d = load();
  const rec = d[n] || (d[n] = { since: Date.now(), events: [] });
  const last = rec.events[rec.events.length - 1];
  const kind = on ? 'on' : 'off';
  if (last && last[1] === kind) {                    // nothing changed; only keep the newest "last seen" of an offline record
    if (kind === 'off' && lastSeenMs) { last[2] = lastSeenMs; dirty = true; }
    return;
  }
  rec.events.push([Date.now(), kind, lastSeenMs || 0]);
  if (rec.events.length > MAX_PER_NUMBER) rec.events.splice(0, rec.events.length - MAX_PER_NUMBER);
  dirty = true;
  const keys = Object.keys(d);
  if (keys.length > MAX_NUMBERS) { keys.sort((a, b) => (d[a].events.at(-1)?.[0] || 0) - (d[b].events.at(-1)?.[0] || 0)); delete d[keys[0]]; }
}

const dayStart = (tz, ms = Date.now()) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));   // YYYY-MM-DD
  const [y, m, dd] = parts.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, dd);
  const shown = new Date(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(guess)));
  return guess - (shown.getTime() - guess);
};

// → everything worth saying about one number
function summary(number, tz = 'Africa/Lagos') {
  const n = digits(number);
  const rec = load()[n];
  if (!rec || !rec.events.length) return { number: n, known: false, since: rec ? rec.since : null };
  const ev = rec.events;
  const fmt = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(ms));
  const lastOn = [...ev].reverse().find((e) => e[1] === 'on');
  const lastOff = [...ev].reverse().find((e) => e[1] === 'off');
  const today0 = dayStart(tz);
  const todays = ev.filter((e) => e[0] >= today0);
  const sessions = [];
  let open = null;
  for (const e of ev) {
    if (e[1] === 'on' && open === null) open = e[0];
    else if (e[1] === 'off' && open !== null) { sessions.push([open, e[0]]); open = null; }
  }
  const todaySessions = sessions.filter((s) => s[1] >= today0).map((s) => [Math.max(s[0], today0), s[1]]);
  const onlineMs = todaySessions.reduce((t, s) => t + (s[1] - s[0]), 0) + (open !== null ? Date.now() - Math.max(open, today0) : 0);
  return {
    number: n, known: true, since: rec.since,
    nowOnline: ev[ev.length - 1][1] === 'on',
    // the time they REALLY went offline is the "last seen" WhatsApp reports; only when their privacy hides it do we fall back to the
    // moment this bot first noticed them offline (flagged by lastOffExact=false), never the time the question was asked
    lastOn: lastOn ? lastOn[0] : null, lastOff: lastOff ? (lastOff[2] || lastOff[0]) : null,
    lastOffExact: !!(lastOff && lastOff[2]),
    lastSeen: lastOff && lastOff[2] ? lastOff[2] : null,
    firstToday: (todays.find((e) => e[1] === 'on') || [])[0] || null,
    sessionsToday: todaySessions.length + (open !== null ? 1 : 0),
    onlineMsToday: onlineMs,
    recent: ev.slice(-8).map((e) => `${e[1] === 'on' ? '🟢 online ' : '⚫ offline'} ${fmt(e[0])}`),
    fmt,
  };
}

module.exports = { note, summary, save };
