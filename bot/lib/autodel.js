// lib/autodel.js — Auto-delete: if they come online and don't reply in time,
// your last message(s) to them are deleted.
'use strict';
const identity = require('./identity');
const { current } = require('./context');

const AUTODEL_TIMEOUT = parseInt(process.env.AUTODEL_TIMEOUT) || 600000; // 10 min

// keyed by the person (canonical id) — NOT by the raw chat id, because the same
// person can show up as a phone number one time and an @lid the next.
const trackedMessages = new Map(); // canonChat -> { chat, list: [{ msgKey, timer }] }
const k = (chatId) => identity.canon(chatId);

function trackMessage(chatId, msgKey) {
  const key = k(chatId);
  if (!trackedMessages.has(key)) trackedMessages.set(key, { chat: chatId, list: [] });
  const t = trackedMessages.get(key);
  t.chat = chatId;
  t.list.push({ msgKey, timer: null });
  if (t.list.length > 50) t.list.shift();
}

function onPresenceOnline(sock, chatId) {
  const key = k(chatId);
  const t = trackedMessages.get(key);
  if (!t || !t.list.length) return;
  for (const tracked of t.list) {
    if (tracked.timer) continue; // already scheduled
    tracked.timer = setTimeout(async () => {
      try { if (tracked.msgKey) await (current.sock || sock).sendMessage(t.chat, { delete: tracked.msgKey }); } catch {}
      const cur = trackedMessages.get(key);
      if (cur) {
        const i = cur.list.indexOf(tracked);
        if (i !== -1) cur.list.splice(i, 1);
        if (!cur.list.length) trackedMessages.delete(key);
      }
    }, AUTODEL_TIMEOUT);
  }
}

function onReply(chatId) {
  const key = k(chatId);
  const t = trackedMessages.get(key);
  if (!t) return;
  for (const tracked of t.list) if (tracked.timer) clearTimeout(tracked.timer);
  trackedMessages.delete(key);
}

module.exports = { trackMessage, onPresenceOnline, onReply };
