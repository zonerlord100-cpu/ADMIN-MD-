// lib/lasttexter.js — remembers who texted the Boss most recently, so "who just messaged me?" and
// "reply the person that just texted me with ..." can be answered without asking for a number.
// Private chats AND groups (in a group the real sender is kept). The Boss's own messages are never counted.
'use strict';
const identity = require('./identity');
const recent = [];                                   // newest last: { chat, sender, name, group, at }

function record(msg) {
  try {
    if (!msg || !msg.key || msg.key.fromMe || !msg.message) return;
    const chat = msg.key.remoteJid || '';
    if (!chat || chat === 'status@broadcast' || chat.endsWith('@broadcast') || chat.endsWith('@newsletter')) return;
    if (msg.message.protocolMessage || msg.message.reactionMessage) return;     // edits / deletes / reactions are not "texting"
    const group = chat.endsWith('@g.us');
    const sender = identity.canon(group ? (msg.key.participant || '') : chat);
    if (!sender) return;
    try { if (require('./roles').isOwner(sender)) return; } catch { /* roles not ready — keep going */ }
    const i = recent.findIndex((r) => r.sender === sender && r.chat === chat);
    if (i >= 0) recent.splice(i, 1);
    recent.push({ chat, sender, name: msg.pushName || '', group, at: Date.now() });
    if (recent.length > 30) recent.shift();
  } catch { /* never block a message */ }
}

// withinMs = 0 means "no limit" (the last person who texted, however long ago)
function last(withinMs = 0) {
  const r = recent[recent.length - 1];
  return r && (!withinMs || Date.now() - r.at <= withinMs) ? r : null;
}
module.exports = { record, last };
