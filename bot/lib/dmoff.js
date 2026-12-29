// lib/dmoff.js — people the bot must stay silent for in private chats
// (.dmoff / .dmon). Saved to data/dmoff.json so it survives restarts.
'use strict';
const fs   = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../data/dmoff.json');

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return []; }
}
function save(list) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(list, null, 2));
}
const clean = (jid) => String(jid || '').replace(/:[0-9]+@/, '@');
const num   = (jid) => clean(jid).split('@')[0];

function isDmOff(jid)  { const n = num(jid); return !!n && load().includes(n); }
function addDmOff(jid) { const n = num(jid); const l = load(); if (!l.includes(n)) { l.push(n); save(l); return true; } return false; }
function removeDmOff(jid) { const n = num(jid); const l = load(); if (l.includes(n)) { save(l.filter(x => x !== n)); return true; } return false; }

module.exports = { isDmOff, addDmOff, removeDmOff };
