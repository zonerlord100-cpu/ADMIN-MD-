// lib/database.js v23
// Everything lives in memory and is written to data/db.json a moment after a
// change (atomic write: temp file → rename). The old version re-read and
// re-wrote the whole file on EVERY message, which slowed the bot down and
// could corrupt the file if Termux was closed mid-write.
'use strict';
const fs   = require('fs');
const path = require('path');
const identity = require('./identity');

const DB_PATH = path.join(__dirname, '../data/db.json');
const canon = (jid) => identity.canon(jid);

const defaultDB = () => ({
  groups:        {},
  warnings:      {},
  activity:      {},      // global activity: jid -> count (used for DM/profile XP)
  groupActivity: {},      // per-group activity: groupId -> { jid -> count }
  autoReply:     {},
  profiles:      {},
  autodelChats:   [],
  dominateChats:  [],
  bankiaActive:   false,
  defenseActive:  false,
  botMode:        null,
});

let db = null;
let dirty = false;
let timer = null;

function readFromDisk() {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  for (const file of [DB_PATH, DB_PATH + '.bak']) {
    if (!fs.existsSync(file)) continue;
    try { return { ...defaultDB(), ...JSON.parse(fs.readFileSync(file, 'utf8')) }; }
    catch {
      try { fs.copyFileSync(file, file + '.corrupt'); } catch {}   // keep the broken copy, never lose it
    }
  }
  return defaultDB();
}

function loadDB() {
  if (!db) db = readFromDisk();
  return db;
}

function flush() {
  if (!db || !dirty) return;
  dirty = false;
  try {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    const tmp = DB_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    try { if (fs.existsSync(DB_PATH)) fs.copyFileSync(DB_PATH, DB_PATH + '.bak'); } catch {}
    fs.renameSync(tmp, DB_PATH);
  } catch (e) { dirty = true; console.log('[DB] save failed:', e.message); }
}

function saveDB(d) {
  if (d && d !== db) db = d;
  dirty = true;
  if (timer) return;
  timer = setTimeout(() => { timer = null; flush(); }, 1500);
  if (timer.unref) timer.unref();
}
process.on('exit', flush);

// ── GROUP ────────────────────────────────────────────────────
const GROUP_DEFAULTS = () => ({
  antilink: false, antispam: false, antiflood: false,
  antitoxic: false, antiraid: false, antidelete: false,
  antibot: false, antifake: false, antiswear: false,
  autohype: false, welcome: false, goodbye: false, ghostrandom: false,
  muted: false, locked: false, frozen: false,
});

function getGroup(groupId) {
  const d = loadDB();
  if (!d.groups[groupId]) { d.groups[groupId] = GROUP_DEFAULTS(); saveDB(d); }
  return d.groups[groupId];
}
function setGroup(groupId, data) {
  const d = loadDB();
  d.groups[groupId] = { ...getGroup(groupId), ...data };
  saveDB(d);
}

function addWarning(jid) {
  const d = loadDB(), k = canon(jid);
  d.warnings[k] = (d.warnings[k] || 0) + 1;
  saveDB(d);
  return d.warnings[k];
}
function clearWarnings(jid) { const d = loadDB(); d.warnings[canon(jid)] = 0; saveDB(d); }

// ── ACTIVITY ─────────────────────────────────────────────────
function trackActivity(jid, groupId) {
  const d = loadDB(), k = canon(jid);
  d.activity[k] = (d.activity[k] || 0) + 1;
  if (groupId) {
    if (!d.groupActivity[groupId]) d.groupActivity[groupId] = {};
    d.groupActivity[groupId][k] = (d.groupActivity[groupId][k] || 0) + 1;
  }
  saveDB(d);
}
function getGroupActivity(groupId) { return loadDB().groupActivity[groupId] || {}; }

// ── AUTO REPLY ───────────────────────────────────────────────
function setAutoReply(trigger, response) { const d = loadDB(); d.autoReply[trigger.toLowerCase()] = response; saveDB(d); }
function deleteAutoReply(trigger) { const d = loadDB(); delete d.autoReply[trigger.toLowerCase()]; saveDB(d); }
function getAutoReply() { return loadDB().autoReply; }

// ── BANKAI / DEFENSE ─────────────────────────────────────────
function setBankia(val)    { const d = loadDB(); d.bankiaActive  = !!val; saveDB(d); }
function isBankiaActive()  { return !!loadDB().bankiaActive; }
// v24: the shield is ON by default. Only an explicit `.defense` (off) turns it off.
function setDefense(val)   { const d = loadDB(); d.defenseMode = val ? 'on' : 'off'; d.defenseActive = !!val; saveDB(d); }
function isDefenseActive() { return loadDB().defenseMode !== 'off'; }

// ── AUTO-DELETE ──────────────────────────────────────────────
function enableAutoDel(chatId) {
  const d = loadDB(), c = canon(chatId);
  if (!d.autodelChats.some(x => canon(x) === c)) { d.autodelChats.push(c); saveDB(d); }
}
function disableAutoDel(chatId) {
  const d = loadDB(), c = canon(chatId);
  d.autodelChats = d.autodelChats.filter(x => canon(x) !== c);
  saveDB(d);
}
function isAutoDelEnabled(chatId) {
  const c = canon(chatId);
  return (loadDB().autodelChats || []).some(x => canon(x) === c);
}

// ── BOT MODE ──────────────────────────────────────
function setBotMode(mode) { const d = loadDB(); d.botMode = mode; saveDB(d); }
function getBotMode()     { return loadDB().botMode || process.env.MODE || 'private'; }

module.exports = { loadDB, saveDB, flush, getGroup, setGroup, addWarning, clearWarnings, trackActivity, getGroupActivity, setAutoReply, deleteAutoReply, getAutoReply, setBankia, isBankiaActive, setDefense, isDefenseActive, enableAutoDel, disableAutoDel, isAutoDelEnabled, setBotMode, getBotMode };
