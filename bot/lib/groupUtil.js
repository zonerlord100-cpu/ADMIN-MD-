// lib/groupUtil.js — group helpers that understand both phone-number and @lid members.
'use strict';
const identity = require('./identity');
const { canon } = identity;

const idsOf = (p) => [p.id, p.lid, p.phoneNumber, p.jid, p.pn].filter(x => typeof x === 'string');
const isAdminP = (p) => !!p && (p.admin === 'admin' || p.admin === 'superadmin');

function botIds(sock) {
  const me = sock.user || sock.authState?.creds?.me || {};
  return [me.id, me.lid].filter(Boolean).map(canon);
}

function findParticipant(meta, jid) {
  if (!meta || !Array.isArray(meta.participants) || !jid) return null;
  const c = canon(jid);
  return meta.participants.find(p => idsOf(p).some(x => canon(x) === c)) || null;
}

function botIsAdmin(sock, meta) {
  if (!meta || !Array.isArray(meta.participants)) return false;
  const mine = botIds(sock);
  const p = meta.participants.find(q => idsOf(q).some(x => mine.includes(canon(x))));
  return isAdminP(p);
}

const isGroupAdmin   = (meta, jid) => isAdminP(findParticipant(meta, jid));
// the id WhatsApp itself uses for this member in this group (needed for kick/promote)
const participantId  = (meta, jid) => findParticipant(meta, jid)?.id || jid;

// ── cached group metadata (fewer WhatsApp requests = fewer disconnects) ──
const metaCache = new Map();   // groupJid -> { t, d }
// Speed: a group's info (members, admins) almost never changes, so it is answered from memory at once and refreshed quietly in
// the background when it is older than maxAge. The bot only WAITS for WhatsApp the very first time it sees a group.
const refreshing = new Set();
async function fetchMeta(sock, jid) {
  const d = await sock.groupMetadata(jid);
  identity.learnFromGroup(d);
  metaCache.set(jid, { t: Date.now(), d });
  return d;
}
async function getMeta(sock, jid, maxAge = 30000) {
  const hit = metaCache.get(jid);
  if (hit && Date.now() - hit.t < maxAge) return hit.d;
  if (hit) {                                                            // stale but known → answer now, refresh behind the scenes
    if (!refreshing.has(jid)) { refreshing.add(jid); fetchMeta(sock, jid).catch(() => {}).finally(() => refreshing.delete(jid)); }
    return hit.d;
  }
  try { return await fetchMeta(sock, jid); } catch { return null; }
}
const peekMeta = (jid) => metaCache.get(jid)?.d;
const forgetMeta = (jid) => metaCache.delete(jid);

module.exports = { botIsAdmin, isGroupAdmin, findParticipant, participantId, botIds, getMeta, peekMeta, forgetMeta };
