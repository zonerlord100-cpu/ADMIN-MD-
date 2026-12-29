// lib/vvwow.js — view-once capture, revealing (.vv) and saving (.wow).
//
// THE ONE JOB THIS FILE HAS: the instant a view-once photo/video/voice note arrives, download and decrypt it right
// then, while its key is still valid, and keep that copy for 3 days. Everything else (.vv, .wow) just reads from
// that store — neither command ever asks WhatsApp for a view-once again after the fact, because WhatsApp refuses
// that (the sender's phone deletes the original once opened, usually within seconds). If a view-once was never
// caught on arrival — the bot was offline, or it's older than 3 days — both commands say so plainly. No pretending.
'use strict';
const fs = require('fs');
const path = require('path');
const quietLogger = require('pino')({ level: 'silent' });

const DIR = path.join(__dirname, '../data/vv');
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
fs.mkdirSync(DIR, { recursive: true });

// in-memory index, backed by one file per saved item on disk (so a restart does not lose the last 3 days)
// id → { file, mime, kind, from, at }           kind: 'image' | 'video' | 'audio'
const byId = new Map();
// number → [{ id, at }, …] newest last — for ".wow <number>": the last view-once THAT number sent
const byNumber = new Map();

function indexFile(id, meta) {
  byId.set(id, meta);
  const list = byNumber.get(meta.from) || [];
  list.push({ id, at: meta.at });
  byNumber.set(meta.from, list);
}
function loadFromDisk() {
  let files;
  try { files = fs.readdirSync(DIR); } catch { return; }
  for (const name of files) {
    if (!name.endsWith('.meta.json')) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
      if (Date.now() - meta.at > MAX_AGE_MS) { cleanup(meta.id); continue; }
      indexFile(meta.id, meta);
    } catch { /* a corrupt entry is just skipped, never fatal */ }
  }
}
function cleanup(id) {
  const m = byId.get(id);
  if (m) { try { fs.rmSync(m.file, { force: true }); fs.rmSync(m.file + '.meta.json'.replace('.meta.json', ''), { force: true }); } catch { /* best effort */ } }
  try { fs.rmSync(path.join(DIR, id), { force: true }); fs.rmSync(path.join(DIR, id + '.meta.json'), { force: true }); } catch { /* best effort */ }
  byId.delete(id);
  for (const [num, list] of byNumber) byNumber.set(num, list.filter((x) => x.id !== id));
}
function prune() { for (const [id, m] of byId) if (Date.now() - m.at > MAX_AGE_MS) cleanup(id); }
setInterval(prune, 60 * 60 * 1000).unref();
loadFromDisk();

const EXT = { image: 'jpg', video: 'mp4', audio: 'ogg' };
async function save(id, buffer, mime, kind, fromNumber) {
  const file = path.join(DIR, `${id}.${EXT[kind] || 'bin'}`);
  fs.writeFileSync(file, buffer);
  const meta = { id, file, mime, kind, from: fromNumber, at: Date.now() };
  fs.writeFileSync(path.join(DIR, `${id}.meta.json`), JSON.stringify(meta));
  indexFile(id, meta);
}

// the real view-once media inside a (possibly wrapped) message, or null.
// IMPORTANT: whether a message is view-once is carried by the WRAPPER type (viewOnceMessage / viewOnceMessageV2 /
// viewOnceMessageV2Extension) that WhatsApp puts AROUND the real imageMessage/videoMessage/audioMessage — Baileys'
// own normalizeMessageContent() strips that wrapper off entirely, so checking for it AFTER normalizing can never
// see it again. The wrapper must be checked on the message as it actually arrived, before anything unwraps it.
// A newer WhatsApp client can also set a `viewOnce` flag directly on the inner media message itself, with no
// wrapper at all — both forms are real and both are checked here.
// what happened to each message the moment it arrived — so .vv can tell you the REAL reason instead of a guess
const reasons = new Map();
const why = (id, r) => { reasons.set(id, r); if (reasons.size > 600) reasons.delete(reasons.keys().next().value); };
const NO_MEDIA = "WhatsApp delivered that view-once to this bot without the photo itself (it keeps view-once media on your phone and does not always pass it to linked devices like this bot)";

async function findViewOnce(sock, message, key, report) {
  if (!message) return null;
  let mod;
  try { mod = await import('@whiskeysockets/baileys'); } catch (e) { report && report('the Baileys library could not be loaded here'); return null; }
  let wasWrapped = false;
  let msg = message;
  for (let i = 0; i < 4 && msg; i++) {
    if (msg.viewOnceMessage || msg.viewOnceMessageV2 || msg.viewOnceMessageV2Extension) wasWrapped = true;
    const next = msg.ephemeralMessage || msg.viewOnceMessage || msg.viewOnceMessageV2 || msg.viewOnceMessageV2Extension || msg.documentWithCaptionMessage;
    if (!next) break;
    msg = next.message;
  }
  if (!msg) { if (wasWrapped) report && report(NO_MEDIA); return null; }
  const types = [['imageMessage', 'image'], ['videoMessage', 'video'], ['audioMessage', 'audio']];
  if (wasWrapped && !types.some(([f]) => msg[f])) { report && report(NO_MEDIA); return null; }
  for (const [field, kind] of types) {
    const media = msg[field];
    if (!media) continue;
    if (!wasWrapped && media.viewOnce !== true) continue;    // neither form of view-once applies to this one
    // the first download can fail while WhatsApp is still finishing the upload: try up to 3 times, 1.5 s apart
    let lastErr = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const buffer = await mod.downloadMediaMessage({ key, message: { [field]: media } }, 'buffer', {}, { logger: quietLogger, reuploadRequest: sock.updateMediaMessage });
        if (buffer && buffer.length) return { buffer, mime: media.mimetype || '', kind };
        lastErr = 'the download came back empty';
      } catch (e) { lastErr = (e && e.message) || 'unknown error'; }
      await new Promise((r) => setTimeout(r, 1500));
    }
    report && report(`the bot saw it but WhatsApp would not let it download the file (${lastErr})`);
    return null;
  }
  return null;
}

// called for every incoming message — the ONLY moment a view-once can actually be captured
async function remember(msg, sock) {
  if (!msg || !msg.message || byId.has(msg.key.id)) return;
  const v = await findViewOnce(sock, msg.message, msg.key, (r) => why(msg.key.id, r)).catch(() => null);
  if (!v) {
    // a "waiting for this message" stub: ask WhatsApp to send the real content again
    if (msg.message.placeholderMessage && sock && sock.requestPlaceholderResend) { why(msg.key.id, 'it arrived as a "waiting for this message" placeholder'); sock.requestPlaceholderResend(msg.key).catch(() => {}); }
    return;
  }
  const fromNumber = String(msg.key.participant || msg.key.remoteJid || '').split('@')[0].split(':')[0];
  try { await save(msg.key.id, v.buffer, v.mime, v.kind, fromNumber); } catch { /* disk write failed */ }
}

// a resend WhatsApp delivers as an "update" rather than a fresh message — same capture, same rules
async function rememberUpdates(updates, sock) {
  for (const u of updates || []) {
    const msg = u && u.update && u.update.message;
    if (msg) await remember({ key: u.key, message: msg }, sock).catch(() => {});
  }
}

function quotedKey(msg) {
  const ctx = msg.message?.extendedTextMessage?.contextInfo;
  if (!ctx || !ctx.stanzaId) return null;
  return { id: ctx.stanzaId, remoteJid: msg.key.remoteJid, participant: ctx.participant || msg.key.remoteJid, fromMe: false };
}

// the message body WhatsApp expects: the media goes DIRECTLY under image / video / audio (a Buffer), not inside another object
function content(m, buf, caption) {
  if (m.kind === 'image') return caption ? { image: buf, caption } : { image: buf };
  if (m.kind === 'video') return caption ? { video: buf, mimetype: m.mime || 'video/mp4', caption } : { video: buf, mimetype: m.mime || 'video/mp4' };
  return { audio: buf, mimetype: m.mime || 'audio/ogg; codecs=opus', ptt: true };
}


// SECOND WAY IN: when the view-once was not saved on arrival, WhatsApp often still hands the media details (key + link) to the reply
// itself. Read them from the replied-to message and download it right now. Works for view-once (any wrapper) and for plain media.
const TYPES = [['imageMessage', 'image'], ['videoMessage', 'video'], ['audioMessage', 'audio']];
async function fromQuoted(sock, msg) {
  const ctx = msg.message && msg.message.extendedTextMessage && msg.message.extendedTextMessage.contextInfo;
  let q = ctx && ctx.quotedMessage;
  if (!q) return null;
  for (let i = 0; i < 5 && q; i++) {
    const n = q.ephemeralMessage || q.viewOnceMessage || q.viewOnceMessageV2 || q.viewOnceMessageV2Extension || q.documentWithCaptionMessage;
    if (!n || !n.message) break;
    q = n.message;
  }
  if (!q) return null;
  let mod; try { mod = await import('@whiskeysockets/baileys'); } catch { return null; }
  const jid = msg.key.remoteJid;
  const keys = [];
  const part = ctx.participant || (String(jid).endsWith('@g.us') ? undefined : jid);
  keys.push({ remoteJid: jid, id: ctx.stanzaId, fromMe: false, ...(part ? { participant: part } : {}) });
  keys.push({ remoteJid: jid, id: ctx.stanzaId, fromMe: true });
  for (const [field, kind] of TYPES) {
    const media = q[field];
    if (!media) continue;
    for (const key of keys) {
      try {
        const buffer = await mod.downloadMediaMessage({ key, message: { [field]: media } }, 'buffer', {}, { logger: quietLogger, reuploadRequest: sock.updateMediaMessage });
        if (buffer && buffer.length) return { buffer, mime: media.mimetype || '', kind };
      } catch { /* try the next key form */ }
    }
  }
  return null;
}

// .vv — reply to a view-once with .vv: sends it back, as a NORMAL message, if it was caught on arrival
async function vv(sock, msg, from) {
  const qk = quotedKey(msg);
  if (!qk) return sock.sendMessage(from, { text: 'Reply to a view-once photo, video or voice note with .vv' }, { quoted: msg });
  let m = byId.get(qk.id);
  if (!m) {
    // ask WhatsApp to deliver it again, and give it a few seconds
    try { if (sock.requestPlaceholderResend) await sock.requestPlaceholderResend({ remoteJid: qk.remoteJid, id: qk.id, fromMe: false, participant: qk.participant }); } catch { /* not supported or refused */ }
    for (let i = 0; i < 12 && !byId.get(qk.id); i++) await new Promise((r) => setTimeout(r, 500));
    m = byId.get(qk.id);
  }
  if (!m) {
    const live = await fromQuoted(sock, msg).catch(() => null);
    if (live) return sock.sendMessage(from, content(live, live.buffer));
    const r = reasons.get(qk.id);
    return sock.sendMessage(from, { text: r ? `I can't open that one: ${r}.` : "I can't open that one: the bot never saw it arrive, and WhatsApp no longer gives out the file (it was sent while the bot was offline, or it was already opened and wiped)." }, { quoted: msg });
  }
  if (!fs.existsSync(m.file)) { return sock.sendMessage(from, { text: 'I had this one indexed but the saved file is missing — it may have been cleaned up. Nothing I can send.' }, { quoted: msg }); }
  const buf = fs.readFileSync(m.file);
  const send = content(m, buf);
  await sock.sendMessage(from, send);
}

// .wow — reply to a view-once to save it to the owner's own chat now; or ".wow <number>" typed in the owner's own
// chat to pull the most recent one that number sent
async function wow(sock, msg, from, senderJid, args) {
  const ownJid = (sock.user && sock.user.id ? sock.user.id : senderJid).split(':')[0] + '@s.whatsapp.net';
  const qk = quotedKey(msg);
  if (qk) {
    const m = byId.get(qk.id);
    if (!m) {
      const live = await fromQuoted(sock, msg).catch(() => null);
      if (live) return sock.sendMessage(ownJid, content(live, live.buffer, 'Saved'));
      return sock.sendMessage(from, { text: "I didn't catch that one when it arrived and WhatsApp no longer gives out the file — nothing to save." }, { quoted: msg });
    }
    return sendSaved(sock, ownJid, m, `Saved from +${m.from}`);
  }
  const number = String((args || [])[0] || '').replace(/\D/g, '');
  if (!number) return sock.sendMessage(from, { text: 'Reply to a view-once with .wow, or type ".wow <number>" in your own chat to get the last one that number sent.' }, { quoted: msg });
  const list = byNumber.get(number) || [];
  if (!list.length) return sock.sendMessage(from, { text: `I have nothing saved from +${number} in the last 3 days.` }, { quoted: msg });
  const m = byId.get(list[list.length - 1].id);
  if (!m) return sock.sendMessage(from, { text: `I have nothing saved from +${number} in the last 3 days.` }, { quoted: msg });
  return sendSaved(sock, ownJid, m, `Last view-once from +${number}`);
}
async function sendSaved(sock, toJid, m, caption) {
  const buf = fs.readFileSync(m.file);
  const send = content(m, buf, caption);
  return sock.sendMessage(toJid, send);
}

module.exports = { remember, rememberUpdates, vv, wow, _store: { byId, byNumber } };
