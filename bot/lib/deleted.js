// lib/deleted.js — keeps recent messages so .deleted can show what people deleted.
// Everything is in memory only (cleared on restart).
'use strict';

const MAX_MSGS = 600;
const MAX_LOG  = 200;
const store = new Map();            // message id -> { msg, text, chat, sender, time }
const log   = [];                   // deleted entries, newest last

const textOf = (m) =>
  m?.conversation || m?.extendedTextMessage?.text ||
  m?.imageMessage?.caption || m?.videoMessage?.caption || m?.documentMessage?.caption || '';

function typeOf(m) {
  if (!m) return 'message';
  if (m.imageMessage) return 'image';
  if (m.videoMessage) return 'video';
  if (m.audioMessage) return 'voice/audio';
  if (m.stickerMessage) return 'sticker';
  if (m.documentMessage) return 'document';
  return 'text';
}

function remember(msg) {
  if (!msg?.key?.id || !msg.message || msg.key.fromMe) return;
  if (msg.message.protocolMessage) return;
  store.set(msg.key.id, {
    msg,
    text:   textOf(msg.message),
    type:   typeOf(msg.message),
    chat:   msg.key.remoteJid,
    sender: msg.key.participant || msg.key.remoteJid,
    time:   Date.now(),
  });
  if (store.size > MAX_MSGS) store.delete(store.keys().next().value);
}

function onDeleted(key) {
  const e = key && store.get(key.id);
  if (!e) return null;
  if (log.some(x => x.msg && x.msg.key && x.msg.key.id === key.id)) return e;     // already logged (WhatsApp can tell us twice)
  log.push({ ...e, deletedAt: Date.now() });
  if (log.length > MAX_LOG) log.shift();
  return e;
}

const recent = (n = 10) => log.slice(-n).reverse();
// the newest deleted messages sent by ONE phone number (found under its hidden @lid address too)
function recentFrom(number, n = 5) {
  const identity = require('./identity');
  const want = String(number).replace(/\D/g, '');
  const same = (jid) => { try { return identity.num(identity.canon(jid)) === want; } catch { return String(jid || '').split('@')[0].split(':')[0] === want; } };
  return log.filter(e => same(e.sender)).slice(-n).reverse();
}
const peek = (id) => store.get(id) || null;                                  // what the message said before (used by .antiedit)
function updateText(id, text) { const e = store.get(id); if (e) e.text = text; }

module.exports = { remember, onDeleted, recent, recentFrom, peek, updateText, textOf };
