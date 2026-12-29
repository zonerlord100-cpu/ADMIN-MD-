// lib/jarvisSettings.js — Jarvis's own on/off switches, set by the owner in plain language
// ("Jarvis turn off voice replies", "Jarvis enable auto chat") and read everywhere Jarvis decides how to behave.
'use strict';
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../data/jarvis_settings.json');
const DEFAULTS = {
  voice_wake: true,     // react to "Jarvis…" spoken in a voice note
  voice_replies: true,  // reply with a voice note when they sent one (otherwise always text)
  auto_chat: true,      // "Jarvis, chat with X" is allowed to run
  spy: true,            // the presence/online-offline tracking actions
  downloads: true,      // .download / .tiktok / .instagram / .girlvideo / .girlpic
  image_gen: true,      // AI image generation
  scheduling: true,     // scheduled / delayed commands
  song_id: true,        // background-song identification from a link
};
const LABELS = {
  voice_wake: 'voice-note wake word', voice_replies: 'voice-note replies', auto_chat: 'auto chat mode',
  spy: 'presence tracking (.spy)', downloads: 'media downloads', image_gen: 'image generation',
  scheduling: 'scheduled commands', song_id: 'song identification',
};
let s = null;
function load() {
  if (s) return s;
  try { s = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { s = { ...DEFAULTS }; }
  return s;
}
function save() { try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(load())); } catch { /* best effort */ } }
const is = (key) => load()[key] !== false;
function set(key, on) { if (!(key in DEFAULTS)) return false; load()[key] = !!on; save(); return true; }
function list() { load(); return Object.keys(DEFAULTS).map((k) => `${s[k] !== false ? '🟢' : '⚫'} ${LABELS[k]} (${k})`); }
function findKey(text) {                        // "voice replies" / "voice-note replies" / "auto chat" → voice_replies / auto_chat
  const t = String(text || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
  for (const k of Object.keys(DEFAULTS)) { const words = k.replace(/_/g, ' '); if (t.includes(words) || t.includes(LABELS[k].toLowerCase().split(' (')[0])) return k; }
  return null;
}
module.exports = { is, set, list, findKey, DEFAULTS, LABELS };
