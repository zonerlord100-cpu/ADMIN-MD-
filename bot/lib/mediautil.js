// lib/mediautil.js — shared helpers for downloading WhatsApp media (used by media + AI commands).
'use strict';

const downloadMediaMessage = async (...a) => {
  const mod = await import('@whiskeysockets/baileys');
  const fn  = mod.downloadMediaMessage || (mod.default && mod.default.downloadMediaMessage);
  return fn(...a);
};

const MAX_MEDIA_MB = parseInt(process.env.MAX_MEDIA_MB, 10) || 100;

// the key of the message that was QUOTED (WhatsApp needs this to re-upload expired media)
function quotedKey(msg, from, sock) {
  const ctx = msg.message?.extendedTextMessage?.contextInfo || msg.message?.imageMessage?.contextInfo || msg.message?.videoMessage?.contextInfo;
  if (!ctx?.stanzaId) return msg.key;
  const isGroup = String(from).endsWith('@g.us');
  // "mine" = sent by the WhatsApp account this connection belongs to (the owner's, or a paired person's own)
  const num = (j) => String(j || '').split(':')[0].split('@')[0];
  const me = (sock && (sock.user || (sock.authState && sock.authState.creds && sock.authState.creds.me))) || {};
  const mineIds = [num(me.id), num(me.lid)].filter(Boolean);
  if (!mineIds.length) mineIds.push(String(process.env.OWNER_NUMBER || '').replace(/[^0-9]/g, ''));
  const mine = !!ctx.participant && mineIds.includes(num(ctx.participant));
  return { remoteJid: from, id: ctx.stanzaId, fromMe: mine, ...(isGroup || ctx.participant ? { participant: ctx.participant } : {}) };
}

// peel every wrapper off a quoted message
function unwrapQuoted(q) {
  let n = 0;
  while (q && n++ < 6) {
    const w = q.viewOnceMessageV2 || q.viewOnceMessage || q.viewOnceMessageV2Extension || q.ephemeralMessage || q.documentWithCaptionMessage;
    if (!w || !w.message) break;
    q = w.message;
  }
  return q;
}

const sizeOf = (m) => {                       // fileLength may be a number, a Long, or a plain { low, high } object
  const l = m && m.fileLength;
  if (l && typeof l === 'object' && typeof l.low === 'number' && typeof l.high === 'number') return (l.high >>> 0) * 4294967296 + (l.low >>> 0);
  const n = Number(l && l.toString ? l.toString() : l); return Number.isFinite(n) ? n : 0;
};

// refuse absurdly big media BEFORE downloading it (protects phone memory and storage)
function assertSize(mediaMsg) {
  const bytes = sizeOf(mediaMsg);
  if (bytes > MAX_MEDIA_MB * 1048576) throw new Error(`That file is too big (limit ${MAX_MEDIA_MB}MB).`);
}

// Baileys needs a logger inside the 4th argument: when WhatsApp answers 404/410 ("the file expired") it logs and then asks the
// phone to re-upload the file. Without a logger that code path crashed with "Cannot read properties of undefined (reading 'info')"
// — so every expired view-once ended as "WhatsApp no longer has that file". The logger below fixes that.
const quietLogger = require('pino')({ level: 'silent' });

async function dl(sock, key, type, mediaMsg) {
  assertSize(mediaMsg);
  const message = { key, message: { [type + 'Message']: mediaMsg } };
  const ctx = { logger: quietLogger, reuploadRequest: sock.updateMediaMessage };
  try {
    return await downloadMediaMessage(message, 'buffer', {}, ctx);
  } catch (err) {
    // second chance: ask the phone to upload the file again ourselves, then download from the fresh link
    const m = String((err && err.message) || err);
    if (!/40[34]|410|expired|not found|no longer|gone|url|empty|media key/i.test(m) || typeof sock.updateMediaMessage !== 'function') throw err;
    const fresh = await sock.updateMediaMessage(message);
    return downloadMediaMessage(fresh, 'buffer', {}, ctx);
  }
}

// image / video / sticker … from the message itself or the one it quotes
async function downloadMedia(sock, msg, types = ['image', 'video', 'sticker']) {
  const quoted = unwrapQuoted(msg.message?.extendedTextMessage?.contextInfo?.quotedMessage);
  for (const t of types) {
    const key = t + 'Message';
    const mediaMsg = quoted?.[key] || msg.message?.[key];
    if (mediaMsg) {
      const buffer = await dl(sock, quotedKey(msg, msg.key.remoteJid), t, mediaMsg);
      return { buffer, type: t, mediaMsg };
    }
  }
  return null;
}

// the quoted (or own) audio / voice note / video — for speech-to-text
function findAudioSource(msg) {
  const raw = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  const q = unwrapQuoted(raw) || {};
  if (q.audioMessage) return { type: 'audio', mediaMsg: q.audioMessage };
  if (q.videoMessage) return { type: 'video', mediaMsg: q.videoMessage };
  if (q.documentMessage && /audio|video/.test(q.documentMessage.mimetype || '')) return { type: 'document', mediaMsg: q.documentMessage };
  return null;
}

module.exports = { downloadMediaMessage, quotedKey, unwrapQuoted, downloadMedia, dl, findAudioSource, assertSize, sizeOf };
