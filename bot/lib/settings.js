// lib/settings.js — owner switches that can be changed while the bot is running.
// Saved to data/settings.json (atomic write). Used by .settings, .setprefix, .presence,
// .alwaysonline, .anticall, .antiedit, .autoviewstatus, .autoreactstatus, .autorecording, .autoreact,
// .wakegate, .rolereact, .viplog, .denyalert, .triggers, .autoreply
'use strict';
const fs   = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../data/settings.json');

const DEFAULTS = {
  prefix: null,               // null = use BOT_PREFIX from .env
  draft: 'admin',             // admin | minimal | mono | cyber
  presence: 'auto',           // auto | online | offline | typing | recording
  alwaysonline: true,         // the bot shows online all the time, even when your phone is off
  anticall: false,
  antiedit: 'off',            // off | on | private
  autoviewstatus: false,
  autoreactstatus: false,
  autorecording: false,
  autoreact: false,
  // v27 switches for the features that run by themselves (defaults = how the bot always behaved)
  wakegate: null,             // null = follow REQUIRE_WAKE in .env; true/false = your choice
  rolereact: true,            // role emoji reactions to plain words from Owner / Co-Owner / VIP
  viplog: true,               // tells you every command a VIP uses
  denyalert: true,            // 🚫 reaction + warning to you when a stranger tries a command
  triggers: true,             // hidden keywords: DOMAINEXPANSION, BANKAI, ALLMIGHTYPUSH (ADMIN always works: it is the wake word)
  autoreply: true,            // the replies you set with .setreply
};

let data = null;
function load() {
  if (data) return data;
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { raw = {}; }
  data = { ...DEFAULTS, ...raw };
  return data;
}
function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, FILE);
  } catch (e) { console.log('[SETTINGS] save failed:', e.message); }
}

const get = (k) => load()[k];
function set(k, v) {
  if (!(k in DEFAULTS)) throw new Error('unknown setting ' + k);
  load()[k] = v;
  if (k === 'prefix') process.env.BOT_PREFIX = v || process.env.BOT_PREFIX_ENV || '.';
  save();
  return v;
}
const all = () => ({ ...load() });

// the prefix everyone must type. Changing it with .setprefix works at once, no restart.
if (process.env.BOT_PREFIX_ENV === undefined) process.env.BOT_PREFIX_ENV = process.env.BOT_PREFIX || '.';
const getPrefix = () => load().prefix || process.env.BOT_PREFIX_ENV || '.';

// the real on/off of a switch (wakegate with no choice yet follows .env)
const state = (k) => {
  const v = load()[k];
  if (k === 'wakegate' && (v === null || v === undefined)) return process.env.REQUIRE_WAKE === 'true';
  return !!v;
};

const onoff = (v) => (v ? '🟢 ON' : '⚫ OFF');

module.exports = { get, set, all, state, getPrefix, onoff, DEFAULTS };
