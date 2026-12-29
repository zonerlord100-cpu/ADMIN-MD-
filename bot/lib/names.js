// lib/names.js — remembers display names (pushName / contact names) of people the bot has seen,
// so .tagall can sort A→Z — and so JARVIS can find "David" when you say "Jarvis, tell David …".
// WhatsApp never gives a bot your phone's contact list, so the bot builds its own: every name it sees while it runs is kept.
//   data/names.json    → names WhatsApp showed (pushName / contacts it was told about). Updated whenever they change it.
//   data/contacts.json → names YOU saved on purpose ("Jarvis, save David as 0906…" or a shared contact card). Never overwritten, never wiped.
// Both SURVIVE restarts.
'use strict';
const fs   = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../data/names.json');
const SAVED_FILE = path.join(__dirname, '../data/contacts.json');
const saved = new Map();            // number -> name you chose
const MAX = 20000;
const names = new Map();
const key = (jid) => String(jid || '').split('@')[0].split(':')[0];
let loaded = false, timer = null;

function load() {
  if (loaded) return; loaded = true;
  try { const o = JSON.parse(fs.readFileSync(FILE, 'utf8')); for (const [k, v] of Object.entries(o || {})) if (typeof v === 'string') names.set(k, v); } catch { /* first run */ }
  try { const o = JSON.parse(fs.readFileSync(SAVED_FILE, 'utf8')); for (const [k, v] of Object.entries(o || {})) if (typeof v === 'string') saved.set(k, v); } catch { /* none saved yet */ }
}
function save() {
  timer = null;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(names)));
    fs.renameSync(tmp, FILE);
  } catch { /* never break the bot over a name list */ }
}
function setName(jid, name) {
  load();
  const k = key(jid), v = String(name || '').trim().slice(0, 60);
  if (!k || !v || /[\u0000-\u001F]/.test(v) || names.get(k) === v) return;
  names.set(k, v);
  if (names.size > MAX) names.delete(names.keys().next().value);
  if (!timer) { timer = setTimeout(save, 15000); if (timer.unref) timer.unref(); }
}
function getName(jid) {
  load();
  const mine = saved.get(key(jid)); if (mine) return mine;
  const direct = names.get(key(jid));
  if (direct) return direct;
  try { const c = require('./identity').canon(jid); return names.get(key(c)) || null; } catch { return null; }   // same person under the other address
}

// ── the names YOU saved ──
function saveContact(number, name) {
  load();
  const k = String(number || '').replace(/\D/g, ''), v = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!k || !v) return false;
  saved.set(k, v);
  try {
    fs.mkdirSync(path.dirname(SAVED_FILE), { recursive: true });
    const tmp = SAVED_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(saved)));
    fs.renameSync(tmp, SAVED_FILE);
  } catch { /* the name still works until the next restart */ }
  return true;
}

// ── find people by name ──
// A name matches when every word you typed is a whole word of it ("david" finds "David", "David Okon", "Big David"); a name you saved
// yourself wins over what WhatsApp showed. → [{ number, name }], one row per real phone number.
const norm = (x) => String(x || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function realNumber(k) {
  try {
    const identity = require('./identity');
    const viaLid = identity.canon(k + '@lid');
    if (viaLid && !viaLid.endsWith('@lid')) return identity.num(viaLid);       // it was a hidden id: this is the real number
  } catch { /* identity not ready */ }
  return /^\d{7,13}$/.test(k) ? k : '';                                         // 14+ digits that cannot be resolved are hidden ids: not a number we can message
}
function findByName(query) {
  load();
  const words = norm(query).split(' ').filter(Boolean);
  if (!words.length || words.join('').length < 2) return [];
  const hit = (name) => { const have = norm(name).split(' '); return words.every(w => have.includes(w)); };
  const out = new Map();
  for (const [k, v] of saved) if (hit(v)) out.set(k, { number: k, name: v, exact: norm(v) === words.join(' ') });
  for (const [k, v] of names) {
    if (!hit(v)) continue;
    const number = realNumber(k);
    if (!number || out.has(number)) continue;
    out.set(number, { number, name: saved.get(number) || v, exact: norm(v) === words.join(' ') });
  }
  const all = [...out.values()];
  const exact = all.filter(x => x.exact);
  return (exact.length ? exact : all).map(({ number, name }) => ({ number, name }));
}
module.exports = { setName, getName, saveContact, findByName, flush: save };
