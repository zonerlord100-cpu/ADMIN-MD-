// lib/fastping.js — the owner's .ping is answered FIRST, before any lookup, queue or role check runs.
// The "Speed" shown is the bot's own processing time: from the moment the message reached this process (a high-resolution
// clock, not Date.now()) to the moment the reply is handed to WhatsApp. Network = how long WhatsApp took to deliver it.
'use strict';
const settings = require('./settings');
const roles = require('./roles');
const { frame, TOP } = require('./style');
const pics = require('./pics');

const textOf = (m) => (m && (m.conversation || (m.extendedTextMessage && !m.extendedTextMessage.contextInfo?.quotedMessage && m.extendedTextMessage.text))) || '';

// true when this is the owner typing only "<prefix>ping" (or just "ping") — nothing else
function matches(msg, ownerJid) {
  try {
    if (!msg || !msg.message || !msg.key) return false;
    const t = String(textOf(msg.message)).trim().toLowerCase();
    if (!t || t.length > 12) return false;
    const P = settings.getPrefix();
    if (t !== P + 'ping' && t !== 'ping') return false;
    const from = msg.key.remoteJid || '';
    if (!from || from.endsWith('@broadcast') || from.endsWith('@newsletter')) return false;
    const sender = msg.key.fromMe ? ownerJid : (msg.key.participant || from);
    return !!sender && roles.isOwner(sender);
  } catch { return false; }
}

const ms = (ns) => (Number(ns) / 1e6).toFixed(2);

async function run(sock, msg, t0) {
  const from = msg.key.remoteJid;
  const speed = ms(process.hrtime.bigint() - t0);                    // measured the instant before anything is sent
  const ts = Number(msg.messageTimestamp && (msg.messageTimestamp.low ?? msg.messageTimestamp)) || 0;
  const network = ts ? Math.max(0, Date.now() - ts * 1000) : 0;
  sock.sendMessage(from, { text: 'Pong🏓' }).catch(() => {});
  const name = process.env.BOT_NAME || 'ADMIN';
  const card = `${frame(name)}\n ➤ Speed: ${speed}ms\n ➤ Network: ${network}ms\n ➤ Status: ONLINE\n ➤ Bot: ${name}\n${TOP}`;
  const img = pics.buffer('bot');
  await sock.sendMessage(from, img ? { image: img, caption: card } : { text: card });
}

module.exports = { matches, run };
