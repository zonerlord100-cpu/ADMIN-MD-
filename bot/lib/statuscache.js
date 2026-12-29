// lib/statuscache.js — keeps the WhatsApp statuses (stories) that reach this account, so Jarvis can download one later.
// Honest limit: it can only return a status that WhatsApp actually delivered to this account (the person's privacy
// settings must let this account see it) and that arrived while the bot was running. Statuses expire after 24 hours.
'use strict';
const identity = require('./identity');
const DAY = 24 * 3600 * 1000;
const byPerson = new Map();                       // canonical person → [{ id, t, msg }]  (oldest first)
const canon = (j) => { try { return identity.canon(j) || j; } catch { return j; } };

function remember(m) {
  try {
    if (!m || !m.key || m.key.remoteJid !== 'status@broadcast' || m.key.fromMe || !m.message) return;
    const who = canon(m.key.participant || m.participant || '');
    if (!who) return;
    const arr = byPerson.get(who) || [];
    if (arr.some((x) => x.id === m.key.id)) return;
    arr.push({ id: m.key.id, t: Number(m.messageTimestamp) * 1000 || Date.now(), msg: m });
    const keep = arr.filter((x) => Date.now() - x.t < DAY).slice(-40);
    byPerson.set(who, keep);
    if (byPerson.size > 500) byPerson.delete(byPerson.keys().next().value);
  } catch { /* never block a message */ }
}

const all = () => { const out = []; for (const arr of byPerson.values()) for (const x of arr) if (Date.now() - x.t < DAY) out.push(x); return out.sort((p, q) => p.t - q.t); };
const forPerson = (jid) => (byPerson.get(canon(jid)) || []).filter((x) => Date.now() - x.t < DAY).sort((a, b) => a.t - b.t);

async function fetchMedia(sock, entry) {
  const mod = await import('@whiskeysockets/baileys');
  const dl = mod.downloadMediaMessage || (mod.default && mod.default.downloadMediaMessage);
  const m = entry.msg.message;
  const inner = m.imageMessage || m.videoMessage || m.audioMessage;
  const type = m.imageMessage ? 'image' : m.videoMessage ? 'video' : m.audioMessage ? 'audio' : null;
  if (!type) return { type: 'text', text: m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) || '' };
  const buffer = await dl(entry.msg, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
  return { type, buffer, caption: inner.caption || '', mimetype: inner.mimetype };
}

module.exports = { remember, forPerson, fetchMedia, all };
