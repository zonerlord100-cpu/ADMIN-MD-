// lib/dmpublic.js — a per-number "public mode" override: ".dmon <number>" makes the bot respond to THAT number's DM
// like anyone, even while the bot is in private mode overall. ".dmoff <number>" undoes it. Saved to data so it
// survives restarts. (Muting one person instead is .mute / .unmute — see lib/dmoff.js.)
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '../data/dmpublic.json');
const num = (jid) => String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
let cache = null;
function load() { if (cache) return cache; try { cache = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { cache = []; } return cache; }
function save(l) { cache = l; try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(l)); } catch { /* best effort */ } }
function isDmPublic(jid) { const n = num(jid); return !!n && load().includes(n); }
function addDmPublic(jid) { const n = num(jid); const l = load(); if (!l.includes(n)) { l.push(n); save(l); return true; } return false; }
function removeDmPublic(jid) { const n = num(jid); const l = load(); if (l.includes(n)) { save(l.filter((x) => x !== n)); return true; } return false; }
function reset() { cache = []; try { fs.rmSync(FILE, { force: true }); } catch { /* ignore */ } }
module.exports = { isDmPublic, addDmPublic, removeDmPublic, reset };
