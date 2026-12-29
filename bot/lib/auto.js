// lib/auto.js — the automatic behaviours the owner switches with commands (see lib/settings.js):
//   .autoviewstatus  .autoreactstatus  .anticall  .antiedit  .presence  .alwaysonline  .autorecording  .autoreact
// Every function is wrapped so that a failure here can never take the bot down.
'use strict';
const settings = require('./settings');
const deleted  = require('./deleted');
const identity = require('./identity');
const { frame, TOP } = require('./style');

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const STATUS_EMOJI = ['💚', '🔥', '😍', '👏', '💯', '😂', '🙌', '❤️'];
const CHAT_EMOJI   = ['👍', '❤️', '😂', '🔥', '😮', '🙏', '💯', '✨'];
const meJid = (sock) => String((sock.user && sock.user.id) || '').split(':')[0].split('@')[0] + '@s.whatsapp.net';
const ownerJid = () => { const n = (process.env.OWNER_NUMBER || '').replace(/\D/g, ''); return n ? n + '@s.whatsapp.net' : null; };

// ── status posts ──
const fs = require('fs'), path = require('path');
const REACTED_FILE = path.join(__dirname, '../data/status_reacted.json');
let reacted = new Set(); try { reacted = new Set(JSON.parse(fs.readFileSync(REACTED_FILE, 'utf8'))); } catch { /* first run */ }
const saveReacted = () => { try { if (reacted.size > 3000) reacted = new Set([...reacted].slice(-2000)); fs.mkdirSync(path.dirname(REACTED_FILE), { recursive: true }); fs.writeFileSync(REACTED_FILE, JSON.stringify([...reacted])); } catch { /* optional */ } };
let lastStatusReact = 0, statusBacklog = 0;

// one reaction per status, ever (remembered across restarts), never faster than one per ~2.5 s so WhatsApp stays happy
function queueStatusReact(sock, msg) {
  if (!msg || !msg.key || !msg.key.participant || reacted.has(msg.key.id)) return false;
  reacted.add(msg.key.id);
  statusBacklog++;
  const wait = Math.max(0, lastStatusReact + 2500 - Date.now()) + Math.floor(Math.random() * 1500);
  lastStatusReact = Date.now() + wait;
  setTimeout(() => {
    sock.sendMessage('status@broadcast', { react: { key: msg.key, text: pick(STATUS_EMOJI) } }, { statusJidList: [msg.key.participant, meJid(sock)] })
      .catch(() => { reacted.delete(msg.key.id); }).finally(() => { statusBacklog = Math.max(0, statusBacklog - 1); saveReacted(); });
  }, wait);
  return true;
}

function onStatus(sock, msg, opts = {}) {
  try {
    if (msg.key.fromMe) return;
    try { require('./statuscache').remember(msg); } catch { /* never block status handling over this */ }
    if (settings.get('autoviewstatus')) sock.readMessages([msg.key]).catch(() => {});
    if (settings.get('autoreactstatus')) queueStatusReact(sock, msg);
  } catch { /* never break the bot */ }
}

// ".autoreactstatus on" → react to EVERY status that already exists (the last 24 h this account has been given), once each
function reactAllExisting(sock) {
  let n = 0;
  try {
    for (const x of require('./statuscache').all()) {
      if (settings.get('autoviewstatus')) sock.readMessages([x.msg.key]).catch(() => {});
      if (queueStatusReact(sock, x.msg)) n++;
    }
  } catch { /* nothing cached yet */ }
  return n;
}

// ── incoming chat messages: presence + auto react ──
const lastReactIn = new Map();
function onIncoming(sock, msg) {
  try {
    if (msg.key.fromMe) return;
    const from = msg.key.remoteJid;
    if (!from || from === 'status@broadcast') return;
    const mode = settings.get('presence');
    if (settings.get('autorecording') || mode === 'recording') sock.sendPresenceUpdate('recording', from).catch(() => {});
    else if (mode === 'typing') sock.sendPresenceUpdate('composing', from).catch(() => {});
    else if (mode === 'online') sock.sendPresenceUpdate('available', from).catch(() => {});
    else if (mode === 'offline') sock.sendPresenceUpdate('unavailable').catch(() => {});

    if (settings.get('autoreact') && !msg.message?.protocolMessage && !msg.message?.reactionMessage) {
      const last = lastReactIn.get(from) || 0;
      if (Date.now() - last < 3000) return;                                  // one reaction per chat every 3 s at most
      lastReactIn.set(from, Date.now());
      if (lastReactIn.size > 500) lastReactIn.delete(lastReactIn.keys().next().value);
      sock.sendMessage(from, { react: { text: pick(CHAT_EMOJI), key: msg.key } }).catch(() => {});
    }
  } catch { /* ignore */ }
}

// run once after every (re)connect and whenever .presence / .alwaysonline changes
function applyGlobalPresence(sock) {
  try {
    const mode = settings.get('presence');
    if (mode === 'offline' && !settings.get('alwaysonline')) sock.sendPresenceUpdate('unavailable').catch(() => {});
    else if (mode === 'online' || settings.get('alwaysonline')) sock.sendPresenceUpdate('available').catch(() => {});
  } catch { /* ignore */ }
}
function keepOnlineTick(sock) {
  if (settings.get('alwaysonline')) sock.sendPresenceUpdate('available').catch(() => {});
}

// ── calls ──
const calledRecently = new Map();
// a short memory of who called recently, so "the person that just called me" resolves to a real number instead of
// making Jarvis ask for digits he could have looked up himself.
const recentCalls = [];
function noteCall(jid) { recentCalls.push({ jid, at: Date.now() }); if (recentCalls.length > 20) recentCalls.shift(); }
function lastCaller(withinMs = 20 * 60000) {
  const c = recentCalls[recentCalls.length - 1];
  return c && Date.now() - c.at <= withinMs ? c.jid : null;
}

async function onCall(sock, calls) {
  if (!settings.get('anticall')) return;
  for (const c of calls || []) {
    try {
      if (c.status !== 'offer') continue;
      noteCall(c.from);
      await sock.rejectCall(c.id, c.from);
      const last = calledRecently.get(c.from) || 0;
      if (Date.now() - last > 60000) {                                       // one explanation per minute per caller
        calledRecently.set(c.from, Date.now());
        const voiced = await require('./jarvismedia').voiceAfterCall(sock, c.from, require('./roles').isOwner(c.from)).catch(() => false);
        if (!voiced) await sock.sendMessage(c.from, { text: `${frame('📵 NO CALLS')}\n ➤ This is a bot — calls are\n    not answered.\n ➤ Please send a message instead.\n${TOP}` });
      }
    } catch (e) { console.log('[ANTICALL] failed:', e.message); }
  }
}

// ── edited messages ──
const seenEdits = new Map();
async function onEdit(sock, { key, editor, newMessage }) {
  try {
    const mode = settings.get('antiedit');
    if (mode === 'off' || !key || !key.id || !newMessage) return;
    const after = deleted.textOf(newMessage);
    const sig = key.id + '|' + after;
    if (seenEdits.has(sig)) return;                                          // the same edit can arrive two ways
    seenEdits.set(sig, 1);
    if (seenEdits.size > 300) seenEdits.delete(seenEdits.keys().next().value);

    const before = deleted.peek(key.id);
    const beforeText = before ? before.text : '';                            // copy it first — updateText changes the stored entry
    if (!before || !beforeText || beforeText === after) { if (before) deleted.updateText(key.id, after); return; }
    deleted.updateText(key.id, after);
    const real = await identity.resolve(sock, editor || key.participant || key.remoteJid).catch(() => editor);
    const chat = key.remoteJid;
    const text = `${frame('✏️ MESSAGE EDITED')}\n 👤 @${identity.num(real)}\n 📝 Before: ${beforeText.slice(0, 600)}\n ✅ After: ${String(after).slice(0, 600)}\n${TOP}`;
    const target = mode === 'private' ? ownerJid() : chat;
    if (!target) return;
    await sock.sendMessage(target, { text, mentions: [real].filter(Boolean) });
  } catch (e) { console.log('[ANTIEDIT] failed:', e.message); }
}

module.exports = { lastCaller, onStatus, reactAllExisting, onIncoming, onCall, onEdit, applyGlobalPresence, keepOnlineTick };
