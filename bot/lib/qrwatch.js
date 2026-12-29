// lib/qrwatch.js — reading a QR code is a BOT ABILITY, not a "." command.
// Any image that comes in (DM or group) gets quietly checked for a QR code. If one is found,
// the bot replies with what it says. If there's no QR code in the image, it says nothing at all.
// Needs the "jsqr" package: npm install jsqr
'use strict';

let jsQR = null;
try { jsQR = require('jsqr'); } catch { /* not installed yet — check() just no-ops below */ }

const downloadMediaMessage = async (...a) => {
  const mod = await import('@whiskeysockets/baileys');
  const fn = mod.downloadMediaMessage || (mod.default && mod.default.downloadMediaMessage);
  return fn(...a);
};

async function check(sock, msg, from) {
  if (!jsQR) return false;                              // package not installed — stay silent, not broken
  const img = msg.message?.imageMessage;
  if (!img) return false;
  try {
    const buffer = await downloadMediaMessage({ key: msg.key, message: { imageMessage: img } }, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
    const sharp = require('sharp');
    const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const code = jsQR(new Uint8ClampedArray(data), info.width, info.height);
    if (!code || !code.data) return false;               // no QR code in this image — say nothing
    await sock.sendMessage(from, { text: `📷 *QR code says:*\n${code.data}` }, { quoted: msg });
    return true;
  } catch (e) {
    return false;                                         // never breaks the rest of the message pipeline
  }
}

module.exports = { check };
