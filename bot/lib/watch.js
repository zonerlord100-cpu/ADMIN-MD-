// lib/watch.js — .spy: alerts the owner when a number goes online / offline.
// Saved to data/watch.json as plain phone numbers (2349063307323).
// WhatsApp only sends presence for people whose privacy settings let you see "online".
'use strict';
const fs   = require('fs');
const path = require('path');
const identity = require('./identity');

const FILE = path.join(__dirname, '../data/watch.json');
const state = new Map();            // number -> 'online' | 'offline'
let list = null;

// the EXACT phone number behind any jid (@lid is translated to the real number when known)
const numOf = (jid) => identity.num(identity.canon(jid));

function load() {
  if (list) return list;
  try { list = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { list = []; }
  if (!Array.isArray(list)) list = [];
  list = [...new Set(list.map(x => String(x).replace(/\D/g, '')).filter(Boolean))];
  return list;
}
function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list));
    fs.renameSync(tmp, FILE);
  } catch (e) { console.log('[WATCH] save failed:', e.message); }
}

function isWatched(jid) { const n = numOf(jid); return !!n && load().includes(n); }
function addWatch(jidOrNumber) {
  const n = numOf(String(jidOrNumber).includes('@') ? jidOrNumber : jidOrNumber + '@s.whatsapp.net');
  const l = load();
  if (n && !l.includes(n)) { l.push(n); save(); return true; }
  return false;
}
function removeWatch(jidOrNumber) {
  const n = numOf(String(jidOrNumber).includes('@') ? jidOrNumber : jidOrNumber + '@s.whatsapp.net');
  list = load().filter(x => x !== n); save(); state.delete(n);
}
function listWatch() { return [...load()]; }
function stateOf(n) { return state.get(String(n)) || 'unknown'; }

// every address we must listen on for this number (phone number + its @lid if known)
function subscribeJids() {
  const out = [];
  for (const n of load()) {
    out.push(n + '@s.whatsapp.net');
    for (const l of identity.lidsFor(n)) out.push(l);
  }
  return out;
}

function presenceToState(p) {
  if (p === 'available' || p === 'composing' || p === 'recording') return 'online';   // typing = online
  if (p === 'unavailable') return 'offline';
  return null;                                                                          // 'paused' says nothing
}

// returns 'online' | 'offline' only when something worth telling the owner happened
function change(jid, presence) {
  if (!isWatched(jid)) return null;
  const n = numOf(jid);
  const now = presenceToState(presence);
  if (!now) return null;
  const before = state.get(n);
  if (before === now) return null;
  state.set(n, now);
  if (!before && now === 'offline') return null;   // first sighting while offline is not news
  return now;
}

// a brand-new pairing forgets the old number's watch list (memory AND file, so it can never be written back)
function reset() { list = []; state.clear(); try { fs.rmSync(FILE, { force: true }); } catch { /* ignore */ } }

module.exports = { reset, isWatched, addWatch, removeWatch, listWatch, change, stateOf, subscribeJids, numOf };
