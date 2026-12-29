// lib/context.js — small shared state.
//  • als      : remembers WHICH person's command is running (for .setfont) even when
//               two chats are being served at the same time
//  • sentIds  : ids of messages this bot sent, so it never answers its own echoes
'use strict';
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const sentIds = new Map();             // id -> time
function rememberSent(id) {
  if (!id) return;
  sentIds.set(id, Date.now());
  if (sentIds.size > 2000) sentIds.delete(sentIds.keys().next().value);
}
const wasSentByBot = (id) => sentIds.has(id);
const fontSender = () => als.getStore()?.fontSender || null;

// what the bot answered while ONE command ran — used to tell the owner what a paired person did and what they got
function recordOut(content) {
  const st = als.getStore();
  if (!st || !Array.isArray(st.out) || !content || typeof content !== 'object') return;
  if (content.react || content.delete || content.edit) return;
  const text = typeof content.text === 'string' ? content.text : typeof content.caption === 'string' ? content.caption : '';
  const kind = content.image ? '🖼️ picture' : content.video ? '🎬 video' : content.audio ? '🎵 audio' : content.sticker ? '🏷️ sticker' : content.document ? '📄 file' : content.contacts ? '👤 contact' : '';
  const line = [kind, text.replace(/[◤◣◥◢━]+/g, '').replace(/\n{2,}/g, '\n').trim()].filter(Boolean).join(' — ');
  if (line && st.out.length < 12) st.out.push(line);
}

// the CURRENT live socket — timers (.schedule, .reminder, .autodel…) must use this,
// not the socket they were created with, because that one is gone after a reconnect
const current = { sock: null };

module.exports = { als, rememberSent, wasSentByBot, fontSender, current, recordOut };
