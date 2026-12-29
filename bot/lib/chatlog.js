// lib/chatlog.js — the last messages of every chat, kept so Jarvis can read, summarise and analyse a chat.
//   • Text (and captions) only. Pictures / videos are noted as [photo] / [video]; their files are never saved.
//   • Kept on THIS phone in data/chatlog.json — never sent anywhere except to your own AI key when you ask Jarvis.
//   • Each WhatsApp connection (yours, and every paired number) has its own separate log.
//   • Switch it off with CHATLOG=false in .env.
'use strict';
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../data/chatlog.json');
const ON = String(process.env.CHATLOG || 'true').toLowerCase() !== 'false';
const PER_CHAT = 300, MAX_CHATS = 80;

let store = {};                       // "<connection>|<chat>" -> [{ t, who, name, me, text }]
try { store = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { store = {}; }
let dirty = false, timer = null;
function flush() {
  if (!dirty) return;
  dirty = false;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store));
    fs.renameSync(tmp, FILE);
  } catch (e) { console.log('[CHATLOG] save failed:', e.message); }
}
function later() { if (timer) return; timer = setTimeout(() => { timer = null; flush(); }, 20000); timer.unref && timer.unref(); }
process.on('exit', flush);

const num = (j) => String(j || '').split('@')[0].split(':')[0];
const canonChat = (jid) => { try { return require('./identity').canon(jid); } catch { return jid; } };

function textOf(m) {
  if (!m) return '';
  const t = m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) || '';
  if (t) return String(t);
  if (m.imageMessage) return '[photo] ' + (m.imageMessage.caption || '');
  if (m.videoMessage) return '[video] ' + (m.videoMessage.caption || '');
  if (m.audioMessage) return m.audioMessage.ptt ? '[voice note]' : '[audio]';
  if (m.stickerMessage) return '[sticker]';
  if (m.documentMessage) return '[file] ' + (m.documentMessage.fileName || '');
  if (m.contactMessage) return '[contact]';
  if (m.locationMessage) return '[location]';
  return '';
}

// connection = 'main' or a paired number
function record(connection, msg) {
  if (!ON || !msg || !msg.message || !msg.key) return;
  const chat = msg.key.remoteJid;
  if (!chat || chat === 'status@broadcast' || chat.endsWith('@broadcast') || chat.endsWith('@newsletter')) return;
  const text = textOf(msg.message).trim();
  if (!text) return;
  const k = `${connection || 'main'}|${canonChat(chat)}`;
  const list = store[k] || (store[k] = []);
  list.push({ t: (Number(msg.messageTimestamp && (msg.messageTimestamp.low ?? msg.messageTimestamp)) || Math.floor(Date.now() / 1000)), who: num(msg.key.participant || (msg.key.fromMe ? 'me' : chat)), name: msg.pushName || '', me: !!msg.key.fromMe, text: text.slice(0, 600) });
  if (list.length > PER_CHAT) list.splice(0, list.length - PER_CHAT);
  const keys = Object.keys(store);
  if (keys.length > MAX_CHATS) {                 // forget the chat that was quiet the longest
    let old = keys[0], oldT = Infinity;
    for (const x of keys) { const l = store[x]; const t = l.length ? l[l.length - 1].t : 0; if (t < oldT) { oldT = t; old = x; } }
    delete store[old];
  }
  dirty = true; later();
}

// the newest n messages of a chat, oldest first
function get(connection, chat, n = 120) {
  const list = store[`${connection || 'main'}|${canonChat(chat)}`] || store[`${connection || 'main'}|${chat}`] || [];
  return list.slice(-Math.max(1, Math.min(n, PER_CHAT)));
}

// a readable transcript:  [14:05] Ade: hello
function transcript(list, tz = process.env.BOT_TIMEZONE || 'Africa/Lagos', myName = 'Boss') {
  return list.map(e => {
    let time = '';
    try { time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(new Date(e.t * 1000)); } catch { /* ignore */ }
    const who = e.me ? myName : (e.name || '+' + e.who);
    return `[${time}] ${who}: ${e.text}`;
  }).join('\n');
}

function clearAll() { store = {}; dirty = true; flush(); }
module.exports = { record, get, transcript, flush, clearAll, enabled: ON };
