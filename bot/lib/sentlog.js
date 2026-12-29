// lib/sentlog.js — remembers the keys of messages THIS account sent, per chat, so "delete all the messages I sent to X"
// can work later. It only knows messages it saw since it started logging (WhatsApp does not hand a bot the full history),
// and WhatsApp only lets "delete for everyone" work for a limited time after sending — older ones simply fail.
'use strict';
const fs = require('fs');
const path = require('path');
const identity = require('./identity');
const FILE = path.join(__dirname, '../data/sentlog.json');
const canon = (j) => { try { return identity.canon(j) || j; } catch { return j; } };
let data = {};
try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { data = {}; }
let dirty = false;
setInterval(() => { if (!dirty) return; dirty = false; try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(data)); } catch { /* best effort */ } }, 15000).unref();

function record(m) {
  try {
    if (!m || !m.key || !m.key.fromMe || !m.key.id || !m.key.remoteJid || m.key.remoteJid === 'status@broadcast' || !m.message) return;
    if (m.message.protocolMessage || m.message.reactionMessage) return;
    const c = canon(m.key.remoteJid);
    const arr = data[c] || (data[c] = { jid: m.key.remoteJid, keys: [] });
    if (arr.keys.some((k) => k.id === m.key.id)) return;
    arr.keys.push({ id: m.key.id, t: Number(m.messageTimestamp) || Math.floor(Date.now() / 1000), p: m.key.participant || undefined });
    if (arr.keys.length > 1500) arr.keys.splice(0, arr.keys.length - 1500);
    dirty = true;
  } catch { /* never block a message */ }
}

// sinceSec: only delete messages sent at or after this unix time (omit for everything tracked — WhatsApp itself refuses
// anything past its own "delete for everyone" window, so this never reaches further back than that in practice anyway).
async function deleteAll(sock, jid, sinceSec = 0) {
  const e = data[canon(jid)];
  if (!e || !e.keys.length) return { total: 0, ok: 0, failed: 0 };
  const targets = sinceSec ? e.keys.filter((k) => k.t >= sinceSec) : e.keys;
  if (!targets.length) return { total: 0, ok: 0, failed: 0 };
  let ok = 0, failed = 0;
  for (const k of [...targets].reverse()) {
    try { await sock.sendMessage(e.jid || jid, { delete: { remoteJid: e.jid || jid, fromMe: true, id: k.id, participant: k.p } }); ok++; e.keys = e.keys.filter((x) => x.id !== k.id); }
    catch { failed++; }
    await new Promise((r) => setTimeout(r, 250));
  }
  dirty = true;
  return { total: targets.length, ok, failed };
}
function reset() { data = {}; dirty = false; try { fs.rmSync(FILE, { force: true }); } catch { /* ignore */ } }

module.exports = { reset, record, deleteAll, count: (jid) => ((data[canon(jid)] || {}).keys || []).length };
