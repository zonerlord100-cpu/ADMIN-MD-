// lib/shield.js — ADMIN Deep Shield v2
//
// Runs on EVERY incoming message BEFORE anything else touches it (before it is
// stored, unwrapped, logged or routed). Instead of only reading the text, it
// walks the WHOLE message object and refuses anything abnormal:
//   • huge / deeply nested / oversized structures        • mass mentions
//   • vcard / contact bombs                              • bad location data
//   • oversized interactive / button / list / order /
//     product / template payloads                        • poll bombs
//   • invisible-character floods, bidi tricks, zalgo,
//     control characters, repeat floods, giant tokens    • message rate floods
// Attackers are logged (data/attacks.json), blacklisted, removed from the group
// (or blocked in DM). Owner alerts are rate-limited so the shield can never be
// turned into a spam machine. Two watchdogs restart the bot cleanly if memory
// balloons or the event loop freezes.
'use strict';
const fs   = require('fs');
const path = require('path');
const identity = require('./identity');
const roles    = require('./roles');
const database = (() => { try { return require('./database'); } catch { return null; } })();

const LOG_PATH = path.join(__dirname, '../data/attacks.json');

// ── limits (generous for real chats, tiny compared with attack payloads) ──
const L = {
  nodes: 4000, depth: 16, array: 1000, field: 25000, total: 100000,
  buffer: 400 * 1024, mentions: 200,
  vcard: 5000, vcardLines: 250, contacts: 30, contactsTotal: 40000,
  pollOptions: 12, geoText: 500,
};
// interactive / commerce style messages normal people never send: much stricter
const STRICT_L = { nodes: 250, depth: 10, array: 100, field: 2500, total: 8000, buffer: 100 * 1024, mentions: 50 };
const STRICT = new Set([
  'interactiveMessage', 'buttonsMessage', 'listMessage', 'templateMessage',
  'orderMessage', 'productMessage', 'paymentInviteMessage', 'invoiceMessage',
  'requestPaymentMessage', 'sendPaymentMessage', 'groupInviteMessage',
  'liveLocationMessage', 'locationMessage', 'eventMessage',
]);
const WRAP = new Set([
  'ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension',
  'documentWithCaptionMessage', 'editedMessage', 'deviceSentMessage', 'groupMentionedMessage',
]);
const IGNORE_KEYS = new Set(['messageContextInfo', 'senderKeyDistributionMessage', 'protocolMessage', 'reactionMessage']);

// severe = banned at once.  soft = dropped, banned on the 3rd strike in 10 minutes.
const SOFT = new Set(['BAD_MEDIA_META', 'RATE_FLOOD', 'FLOOD_ATTACK', 'MALFORMED', 'MASS_MENTION', 'INVISIBLE_FLOOD', 'BIDI_ABUSE', 'ZALGO']);

// ── 1. walk the whole message safely (bounded, no recursion) ──
function scan(root, lim) {
  const strings = [];
  let nodes = 0, chars = 0;
  const stack = [[root, 0, '']];
  while (stack.length) {
    const [v, d, k] = stack.pop();
    if (++nodes > lim.nodes) return { reason: 'OVERSIZED_STRUCTURE' };
    if (d > lim.depth) return { reason: 'DEEP_NESTING' };
    if (v === null || v === undefined) continue;
    const t = typeof v;
    if (t === 'string') {
      if (v.length > lim.field) return { reason: 'HUGE_FIELD' };
      chars += v.length;
      if (chars > lim.total) return { reason: 'HUGE_PAYLOAD' };
      strings.push(v);
      continue;
    }
    if (t !== 'object') continue;
    if (Buffer.isBuffer(v) || v instanceof Uint8Array) {
      if (v.byteLength > lim.buffer) return { reason: 'HUGE_BUFFER' };
      continue;
    }
    if (Array.isArray(v)) {
      if (v.length > lim.array) return { reason: 'HUGE_ARRAY' };
      if (k === 'mentionedJid' && v.length > lim.mentions) return { reason: 'MASS_MENTION' };
      for (let i = 0; i < v.length; i++) stack.push([v[i], d + 1, k]);
      continue;
    }
    const keys = Object.keys(v);
    if (keys.length > 200) return { reason: 'HUGE_OBJECT' };
    for (const key of keys) stack.push([v[key], d + 1, key]);
  }
  return { strings, nodes, chars };
}

// ── 2. text tricks ──
const CTRL  = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
const INVIS = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u3164\uFFA0\uFFF0-\uFFFF]/g;
const BIDI  = /[\u202A-\u202E\u2066-\u2069]/g;
const ZALGO_RUN = /[\u0300-\u036F\u0483-\u0489]{15,}/;
const COMB  = /[\u0300-\u036F\u0483-\u0489\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF]/g;

function textFlag(s) {
  if (CTRL.test(s)) return 'CONTROL_CHARS';
  const n = s.length;
  if (n < 20) return null;
  const inv = (s.match(INVIS) || []).length;
  if (inv > 120 || (n >= 60 && inv / n > 0.4)) return 'INVISIBLE_FLOOD';
  if ((s.match(BIDI) || []).length > 12) return 'BIDI_ABUSE';
  if (ZALGO_RUN.test(s) || (n > 100 && (s.match(COMB) || []).length > 400)) return 'ZALGO';
  if (n >= 300 && /(.)\1{299,}/s.test(s)) return 'REPEAT_FLOOD';
  if (n >= 4000 && /\S{4000,}/.test(s)) return 'LONG_TOKEN';
  return null;
}

// ── 3. message-type specific checks ──
function typedParts(m, depth = 0, out = []) {
  if (!m || typeof m !== 'object' || depth > 5) return out;
  for (const k of Object.keys(m)) {
    const v = m[k];
    if (v && typeof v === 'object' && v.message && WRAP.has(k)) typedParts(v.message, depth + 1, out);
    else out.push([k, v]);
  }
  return out;
}

const badVcard = (vc) => {
  vc = String(vc || '');
  return vc.length > L.vcard || (vc.match(/BEGIN:VCARD/gi) || []).length > 1 || vc.split(/\r?\n/).length > L.vcardLines;
};

// media messages: impossible sizes / durations / dimensions are never real
const MEDIA = new Set(['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage', 'ptvMessage']);
const asNum = (x) => { if (x === undefined || x === null) return 0; const n = Number(typeof x === 'object' && x.toString ? x.toString() : x); return Number.isFinite(n) ? n : NaN; };
function badMedia(v) {
  const size = asNum(v.fileLength), secs = asNum(v.seconds), w = asNum(v.width), h = asNum(v.height);
  if ([size, secs, w, h].some(Number.isNaN)) return true;
  if (size < 0 || size > 2.2e9 || secs < 0 || secs > 43200 || w < 0 || w > 20000 || h < 0 || h > 20000) return true;
  const th = v.jpegThumbnail;
  if (th && (th.byteLength || th.length || 0) > 100 * 1024) return true;
  for (const f of ['mimetype', 'caption', 'fileName', 'title']) if (typeof v[f] === 'string' && v[f].length > 3000) return true;
  return false;
}
// ad-reply / link-preview blocks are a classic place to hide oversized junk
function badContext(c) {
  const ad = c.externalAdReply;
  if (ad) {
    for (const f of ['title', 'body', 'sourceUrl', 'mediaUrl', 'thumbnailUrl']) if (typeof ad[f] === 'string' && ad[f].length > 2000) return true;
    const t = ad.thumbnail; if (t && (t.byteLength || t.length || 0) > 150 * 1024) return true;
  }
  if (typeof c.stanzaId === 'string' && c.stanzaId.length > 200) return true;
  return false;
}

function checkParts(parts) {
  for (const [k, v] of parts) {
    if (!v || typeof v !== 'object') continue;

    if (STRICT.has(k)) {
      const r = scan(v, STRICT_L);
      if (r.reason) return 'BUG_PAYLOAD:' + k;
      for (const s of r.strings) { const f = textFlag(s); if (f) return 'BUG_PAYLOAD:' + k; }
    }
    if (MEDIA.has(k) && badMedia(v)) return 'BAD_MEDIA_META';
    if (v.contextInfo && badContext(v.contextInfo)) return 'BUG_PAYLOAD:contextInfo';
    if (k === 'contactMessage' && badVcard(v.vcard)) return 'VCARD_BOMB';
    if (k === 'contactsArrayMessage') {
      const c = Array.isArray(v.contacts) ? v.contacts : [];
      if (c.length > L.contacts) return 'VCARD_BOMB';
      let total = 0;
      for (const x of c) {
        const vc = String((x && x.vcard) || '');
        total += vc.length;
        if (badVcard(vc)) return 'VCARD_BOMB';
      }
      if (total > L.contactsTotal) return 'VCARD_BOMB';
    }
    if (k === 'locationMessage' || k === 'liveLocationMessage') {
      const lat = v.degreesLatitude, lon = v.degreesLongitude;
      if (lat !== undefined && lat !== null) { const n = Number(lat); if (!Number.isFinite(n) || Math.abs(n) > 90) return 'BAD_LOCATION'; }
      if (lon !== undefined && lon !== null) { const n = Number(lon); if (!Number.isFinite(n) || Math.abs(n) > 180) return 'BAD_LOCATION'; }
      for (const f of ['name', 'address', 'caption']) if (typeof v[f] === 'string' && v[f].length > L.geoText) return 'BAD_LOCATION';
    }
    if (k.startsWith('pollCreationMessage') && Array.isArray(v.options) && v.options.length > L.pollOptions) return 'POLL_BOMB';
  }
  return null;
}

// ── 4. rate limit (per sender, 10 s window) ──
const hits = new Map();
function rateHit(key) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter(t => now - t < 10000);
  arr.push(now);
  hits.set(key, arr);
  if (hits.size > 3000) hits.delete(hits.keys().next().value);
  const strict = !!(database && (database.isDefenseActive() || database.isBankiaActive()));
  return arr.length > (strict ? 15 : 25);
}

const trusted = (...jids) => jids.some(j => j && (roles.isOwner(j) || roles.isCoOwner(j)));
const senderRaw = (msg) => {
  const jid = msg.key.remoteJid || '';
  return (jid.endsWith('@g.us') || jid.endsWith('@broadcast')) ? (msg.key.participant || '') : jid;
};

// screen(msg) → null when the message is fine, otherwise a reason string
function screen(msg) {
  try {
    const m = msg && msg.message;
    if (!m || msg.key.fromMe) return null;
    const raw = senderRaw(msg);
    if (trusted(raw, msg.key.participantAlt, msg.key.remoteJidAlt)) return null;

    const r = scan(m, L);
    if (r.reason) return r.reason;
    const parts = typedParts(m);
    const bad = checkParts(parts);
    if (bad) return bad;
    for (const s of r.strings) { const f = textFlag(s); if (f) return f; }

    if (parts.some(([k]) => !IGNORE_KEYS.has(k)) && rateHit(identity.canon(raw))) return 'RATE_FLOOD';
    return null;
  } catch { return 'MALFORMED'; }
}

// ── 5. attack log (saved to disk, survives restarts) ──
let LOG = null;
function loadLog() {
  if (LOG) return LOG;
  try { LOG = JSON.parse(fs.readFileSync(LOG_PATH, 'utf8')); if (!Array.isArray(LOG)) LOG = []; } catch { LOG = []; }
  return LOG;
}
function log(jid, type, groupId) {
  const entry = { jid, type, groupId: groupId || null, time: new Date().toISOString() };
  const arr = loadLog();
  arr.push(entry);
  while (arr.length > 300) arr.shift();
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    const tmp = LOG_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(arr));
    fs.renameSync(tmp, LOG_PATH);
  } catch { /* logging must never break the shield */ }
  return entry;
}
const getLog = () => loadLog();

// ── 6. reaction ──
const strikes = new Map();       // who -> { n, first, last }
const alertAt = new Map();       // who -> last alert time
let globalAlerts = [];
const noticeAt = new Map();      // who -> last group notice

function mayAlert(who) {
  const now = Date.now();
  if (now - (alertAt.get(who) || 0) < 60000) return false;
  globalAlerts = globalAlerts.filter(t => now - t < 60000);
  if (globalAlerts.length >= 4) return false;
  alertAt.set(who, now);
  globalAlerts.push(now);
  if (alertAt.size > 500) alertAt.delete(alertAt.keys().next().value);
  return true;
}

async function dropMessage(sock, msg, chat) {
  if (!chat.endsWith('@g.us')) return;           // only group admins can delete others' messages
  try { await sock.sendMessage(chat, { delete: msg.key }); } catch { /* bot is not admin */ }
}

async function handle(sock, msg, reason) {
  try {
    const chat = msg.key.remoteJid || '';
    const isGroup = chat.endsWith('@g.us');
    const raw = senderRaw(msg);
    if (!raw) return;
    const who = identity.canon(raw);
    const now = Date.now();
    const gu = require('./groupUtil');

    if (gu.botIds(sock).includes(who)) return;                                 // never act on ourselves
    if (trusted(raw, msg.key.participantAlt, msg.key.remoteJidAlt)) return;    // never act on owner / co-owner

    if (SOFT.has(reason)) {
      const st = strikes.get(who) || { n: 0, first: now, last: 0 };
      if (now - st.last < 10000) return;                // same burst — already counted
      if (now - st.first > 600000) { st.n = 0; st.first = now; }
      st.n++; st.last = now;
      strikes.set(who, st);
      if (strikes.size > 1000) strikes.delete(strikes.keys().next().value);
      log(who, reason, isGroup ? chat : null);
      if (st.n < 3) { await dropMessage(sock, msg, chat); return; }
      strikes.delete(who);
      reason = reason + ' (3 strikes)';
    } else {
      log(who, reason, isGroup ? chat : null);
    }

    // ── ban: blacklist (both the @lid and the phone number), delete, remove / block ──
    let real = raw;
    try { real = await identity.resolve(sock, raw, msg.key.participantAlt, msg.key.remoteJidAlt); } catch {}
    for (const j of new Set([who, identity.canon(real)])) { try { roles.addBlacklist(j); } catch {} }

    await dropMessage(sock, msg, chat);
    if (isGroup) {
      try {
        const meta = await gu.getMeta(sock, chat, 0);
        if (gu.botIsAdmin(sock, meta)) await sock.groupParticipantsUpdate(chat, [gu.participantId(meta, raw)], 'remove');
      } catch {}
    } else {
      try { await sock.updateBlockStatus(chat, 'block'); } catch {}
    }

    // ── tell the owner (rate-limited) ──
    const ownerNum = (process.env.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
    if (ownerNum && mayAlert(who)) {
      const place = isGroup ? `group ${chat}` : 'private chat';
      await sock.sendMessage(ownerNum + '@s.whatsapp.net', {
        text: `🚨 *ADMIN SHIELD*\n\n👤 +${identity.num(identity.canon(real))}\n🔴 ${reason}\n📍 ${place}\n🕐 ${new Date().toLocaleTimeString()}\n\n✅ Blocked, blacklisted${isGroup ? ', removed from group' : ''}.\n_Use .unblacklist to undo._`,
      }).catch(() => {});
    }
    // one short notice per attacker per 10 min in the group — never one per message
    if (isGroup && now - (noticeAt.get(who) || 0) > 600000) {
      noticeAt.set(who, now);
      if (noticeAt.size > 500) noticeAt.delete(noticeAt.keys().next().value);
      await sock.sendMessage(chat, { text: '🛡️ *ADMIN SHIELD* — attack payload blocked and attacker banned.' }).catch(() => {});
    }
  } catch (e) { console.log('[SHIELD] handler error:', e && e.message); }
}

// Baileys asks this before it processes a chat: blacklisted people are ignored at the door
function shouldIgnore(jid) {
  try { return typeof jid === 'string' && !jid.endsWith('@g.us') && roles.isBlacklisted(jid); } catch { return false; }
}

// ── 7. watchdogs: restart cleanly if memory balloons or the process freezes ──
function startWatchdogs(exitFn) {
  const maxMb = parseInt(process.env.MAX_RSS_MB, 10) || 800;
  let last = Date.now(), lagStrikes = 0;
  const t = setInterval(() => {
    const now = Date.now();
    const lag = now - last - 5000;
    last = now;
    lagStrikes = lag > 10000 ? lagStrikes + 1 : 0;
    const rss = process.memoryUsage().rss / 1048576;
    if (rss > maxMb) {
      console.error(`[SHIELD] memory ${Math.round(rss)}MB is over ${maxMb}MB — restarting clean.`);
      log('system', `MEMORY_SPIKE ${Math.round(rss)}MB`, null);
      exitFn(42);
    } else if (lagStrikes >= 3) {
      console.error('[SHIELD] process was frozen for too long — restarting clean.');
      log('system', 'EVENT_LOOP_FREEZE', null);
      exitFn(42);
    }
  }, 5000);
  if (t.unref) t.unref();
}

module.exports = { screen, handle, shouldIgnore, startWatchdogs, log, getLog, SOFT };
