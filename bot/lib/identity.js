// lib/identity.js — ONE place that decides "who is this person?".
//
// WhatsApp now hides some people behind an internal "@lid" address instead of
// their real phone number. Every role check (owner / co-owner / VIP), .spy,
// warnings, activity and so on must agree that "12345@lid" and "2349…@s.whatsapp.net"
// are the SAME person. This file learns that link from every place Baileys
// gives it (message alt-fields, group member lists, Baileys' own lid table,
// onWhatsApp lookups) and saves it to data/lidmap.json so it survives restarts.
'use strict';

const fs   = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../data/lidmap.json');

const num   = (jid) => String(jid || '').split('@')[0].split(':')[0];
const isLid = (jid) => typeof jid === 'string' && jid.endsWith('@lid');
const isPn  = (jid) => typeof jid === 'string' && jid.endsWith('@s.whatsapp.net');
const stripDevice = (jid) => (typeof jid === 'string' ? jid.replace(/:[0-9]+@/, '@') : jid);

// ── persistent lid → phone-number table ─────────────────────
let map = {};
try { map = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { map = {}; }
let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; flush(); }, 2000);
  if (saveTimer.unref) saveTimer.unref();
}
function flush() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(map));
    fs.renameSync(tmp, FILE);
  } catch (e) { console.log('[IDENTITY] could not save lidmap:', e.message); }
}
process.on('exit', () => { if (saveTimer) flush(); });

// learn(lidJid, pnJid) — remember that these two are the same person
function learn(a, b) {
  let lid = [a, b].find(isLid);
  let pn  = [a, b].find(isPn);
  if (!lid || !pn) return false;
  const l = num(lid), p = num(pn);
  if (!l || !p || map[l] === p) return false;
  map[l] = p;
  scheduleSave();
  return true;
}

// lid number(s) we know for a phone number
function lidsFor(pnJidOrNumber) {
  const p = num(pnJidOrNumber);
  return Object.keys(map).filter(l => map[l] === p).map(l => l + '@lid');
}

// canon(jid) — the one true form: no device suffix, @lid replaced by the real
// number when we know it. Compare people ONLY through this.
function canon(jid) {
  const j = stripDevice(jid);
  if (isLid(j)) { const p = map[num(j)]; if (p) return p + '@s.whatsapp.net'; }
  return j;
}
const same = (a, b) => !!a && !!b && canon(a) === canon(b);

// ── asking Baileys ──────────────────────────────────────────
async function fromBaileysStore(sock, lid) {
  const attempts = [
    () => sock.signalRepository?.lidMapping?.getPNForLID?.(lid),
    () => sock.signalRepository?.lidMapping?.getPNForLID?.(num(lid) + '@lid'),
    () => sock.signalRepository?.lidMapping?.getPnJidFromLid?.(lid),
    () => sock.lidToJidMapping?.get?.(lid),
    () => sock.getPnForLid?.(lid),
  ];
  for (const attempt of attempts) {
    try {
      const r = await attempt();
      if (isPn(r)) return stripDevice(r);
      if (typeof r === 'string' && /^\d{7,15}(:\d+)?$/.test(r)) return r.split(':')[0] + '@s.whatsapp.net';
      if (typeof r === 'string' && /^\d{7,15}(:\d+)?@/.test(r) && r.includes('@s.whatsapp.net')) return stripDevice(r);
    } catch { /* this Baileys version has no such API — try the next */ }
  }
  return null;
}

// phone number → its @lid (so .spy can listen on both addresses)
async function lookupLid(sock, pnJid) {
  const known = lidsFor(pnJid)[0];
  if (known) return known;
  const attempts = [
    async () => sock.signalRepository?.lidMapping?.getLIDForPN?.(pnJid),
    async () => { const r = await sock.onWhatsApp?.(pnJid); return r && r[0] && r[0].lid; },
  ];
  for (const attempt of attempts) {
    try {
      const r = await attempt();
      if (typeof r === 'string' && r.includes('@lid')) { const l = stripDevice(r); learn(l, pnJid); return l; }
    } catch { /* ignore */ }
  }
  return null;
}

const failCache = new Map();   // lid -> time of last failed lookup (retry after 60s, not forever)

// resolve(sock, jid, ...altCandidates) — real phone-number jid if at all possible
async function resolve(sock, jid, ...alts) {
  const j = stripDevice(jid);
  if (!isLid(j)) return j;
  for (const a of alts) if (isPn(a)) { learn(j, a); return stripDevice(a); }
  const c = canon(j);
  if (c !== j) return c;
  const t = failCache.get(j);
  if (t && Date.now() - t < 60000) return j;
  const pn = sock ? await fromBaileysStore(sock, j) : null;
  if (pn) { learn(j, pn); failCache.delete(j); return pn; }
  failCache.set(j, Date.now());
  return j;
}

// Group member lists show both addresses of every member — learn them all.
function learnFromGroup(meta) {
  if (!meta || !Array.isArray(meta.participants)) return;
  for (const p of meta.participants) {
    const ids = [p.id, p.lid, p.phoneNumber, p.jid, p.pn].filter(x => typeof x === 'string');
    const lid = ids.find(isLid), pn = ids.find(isPn);
    if (lid && pn) learn(lid, pn);
  }
}

// Seed the bot account's own lid ↔ number
function learnSelf(sock) {
  try {
    const me = sock.authState?.creds?.me || sock.user || {};
    if (me.lid && me.id) learn(stripDevice(me.lid), stripDevice(me.id));
  } catch { /* ignore */ }
}

// bestNumber(sock, jid, msg, chat) — the REAL phone number of a person as digits ('' if WhatsApp hides it).
// Tries: the saved lid table, WhatsApp's own table, the alt fields of the message, and the group member list.
async function bestNumber(sock, jid, msg, chat) {
  try {
    const k = (msg && msg.key) || {};
    let j = await resolve(sock, jid, k.participantAlt, k.remoteJidAlt, k.senderPn, k.participantPn);
    if (isPn(j)) return num(j);
    if (chat && String(chat).endsWith('@g.us') && sock && typeof sock.groupMetadata === 'function') {
      const meta = await sock.groupMetadata(chat).catch(() => null);
      learnFromGroup(meta);
      const c = canon(j);
      if (isPn(c)) return num(c);
    }
    if (sock && typeof sock.onWhatsApp === 'function' && isPn(jid)) return num(jid);
  } catch { /* fall through */ }
  const c = canon(jid);
  return isPn(c) ? num(c) : '';
}

// The Boss's own JID: OWNER_NUMBER if set, otherwise the number this bot is logged in as. Uses the @lid form when that is what WhatsApp
// gave this account (a raw @s.whatsapp.net send to the own LID account fails with "bad-request").
// Every address worth trying for a send, best first. onWhatsApp() tells us if the number exists at all ([] = not on WhatsApp) and which
// @lid WhatsApp routes it through. A raw phone JID alone is what produced "bad-request".
async function resolveSendTarget(sock, jid) {
  if (!sock || !jid) return [];
  const clean = stripDevice(jid);
  const cands = [];
  const push = (x) => { if (x && !cands.includes(x)) cands.push(x); };
  if (isPn(clean)) {
    try {
      const res = await sock.onWhatsApp(clean);
      const r = Array.isArray(res) ? res[0] : null;
      if (r && r.exists === false) return [];
      if (r && r.lid) { const l = stripDevice(r.lid); learn(l, clean); push(l); }
      if (r && r.jid) push(stripDevice(r.jid));
    } catch { /* fall through to the other lookups */ }
    const lid = await lookupLid(sock, clean).catch(() => null);
    if (lid) push(lid);
    push(clean);
  } else if (isLid(clean)) {
    push(clean);
    const pn = await resolve(sock, clean).catch(() => null);
    if (pn && isPn(pn)) push(pn);
  } else {
    push(clean);
  }
  return cands;
}

module.exports = {
  bestNumber, resolve, canon, same, learn, learnFromGroup, learnSelf, lookupLid, lidsFor,
  isLid, isPn, num, stripDevice, flush, resolveSendTarget,
};
