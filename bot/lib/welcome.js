// lib/welcome.js — the login cards sent the moment a number is PAIRED, always together with the "Connected Successfully" picture
// (assets/connected.jpg).
//   • OWNER LOGIN CARD  — the owner's own fresh pairing (sent to the owner's DM)
//   • PAIRED NUMBER LOGIN CARD — a number the owner linked with .pair. It is sent by the PAIRED number's OWN connection into
//     the paired number's own DM (so it does NOT arrive from the owner's chat). Only if that fails does the main bot send it
//     to their DM as a backup, so the welcome is never lost.
'use strict';
const pics = require('./pics');
const { DEV_NAME, DEV_NUMBER } = require('./brand');
const isRealDeveloper = (num) => String(num).replace(/\D/g, '') === String(DEV_NUMBER).replace(/\D/g, '');

// WhatsApp uses a proportional font, so a long line of box characters wraps on a narrow phone and breaks the design
// (that is what the 24-character lines did). Every line below is SHORT enough to fit on any phone screen.
const LINE = '━━━━━━━━━━━━━━━━';
const TOP  = '╭━━━━━━━━━━━━━━━╮';
const BOT  = '╰━━━━━━━━━━━━━━━╯';

const ownerNumber = () => String(process.env.OWNER_NUMBER || '').replace(/\D/g, '');
const botName = () => process.env.BOT_NAME || 'ADMIN-MD';

function ownerCard({ number } = {}) {
  const num = String(number || ownerNumber()).replace(/\D/g, '');
  const bot = botName();
  const developer = isRealDeveloper(num);
  const status = developer ? 'DEVELOPER (OWNER)' : 'USER';
  // exactly the layout the owner chose (lines are 24 characters, text centred with spaces)
  return [
    `╭━━━━━━━━━━━━━━━╮`,
    `👑  ADMIN ACCESS  👑`,
    `╰━━━━━━━━━━━━━━━╯`,
    ``,
    `✦ NAME: ${bot}`,
    `✦ NUMBER: +${num}`,
    `✦ STATUS: ${status}`,
    ``,
    `━━━━━━━━━━━━━━━━━━`,
    developer ? `🏆                 OWNER` : `✅            CONNECTED`,
    `━━━━━━━━━━━━━━━━━━`,
    ``,
    `Your access has been successfully`,
    `recognized. Welcome to the family!`,
    ``,
    `👨‍💻 DEVELOPER SUPPORT`,
    `+${DEV_NUMBER}`,
    ``,
    `Need assistance? Contact Jarvis for help.`,
    `━━━━━━━━━━━━━━━━━━`,
    `        ⚡ POWERED BY ${DEV_NAME}-MD ⚡`,
    `━━━━━━━━━━━━━━━━━━`,
  ].join('\n');
}

function pairedCard({ name, number } = {}) {
  const num = String(number || '').replace(/\D/g, '');
  const bot = botName();
  const who = String(name || '').trim() || `+${num}`;
  return [
    TOP,
    `   ⚡ ${bot} BOT ⚡`,
    '   🔐 LOGIN SUCCESSFUL',
    BOT,
    '',
    `👤 NAME: ${who}`,
    `📱 NUMBER: +${num}`,
    '🟢 PAIRED SUCCESSFULLY',
    '💎 AUTHORIZED MEMBER',
    '',
    LINE,
    '🎉 WELCOME TO THE',
    `${bot} FAMILY!`,
    '',
    'Your WhatsApp account is',
    `now paired with ${bot} BOT.`,
    '',
    'You are now connected and',
    "ready to use the bot.",
    LINE,
    '',
    `👑 BOT DEVELOPER: ${DEV_NAME}`,
    `📩 SUPPORT: +${DEV_NUMBER}`,
    '',
    '⚡ THANK YOU FOR CHOOSING',
    `${bot} BOT ⚡`,
    LINE,
  ].join('\n');
}

const picture = () => pics.buffer('connected.jpg') || pics.buffer('welcome.jpg');
const withPicture = (caption) => { const img = picture(); return img ? { image: img, caption } : { text: caption }; };

// → true when a welcome was sent. Used when the owner links a number with .pair.
// ownSock = the paired number's OWN connection, ownJid = their own number. mainSock = the owner's bot (backup only).
async function sendWelcome({ number, name, mainSock, ownSock, ownJid }) {
  const num = String(number).replace(/\D/g, '');
  const jid = `${num}@s.whatsapp.net`;
  let shown = name;
  if (!shown && ownSock && ownSock.user && ownSock.user.name) shown = ownSock.user.name;
  if (!shown) { try { shown = require('./names').getName(jid); } catch { /* the number is used */ } }
  const content = withPicture(pairedCard({ name: shown, number: num }));
  const attempts = [];
  if (ownSock) attempts.push(['their own connection → their own DM', () => ownSock.sendMessage(ownJid || jid, content)]);
  if (mainSock) attempts.push(['backup: main bot → their DM', () => mainSock.sendMessage(jid, content)]);
  for (const [label, fn] of attempts) {
    try { await fn(); return true; }
    catch (e) { console.log(`[PAIR] welcome via ${label} failed:`, e && e.message); }
  }
  return false;
}

// → true when it was sent. Used only on a brand-new pairing of the MAIN bot number (never on a plain reconnect — see bot.js).
async function sendOwnerWelcome(sock, number) {
  const num = String(number || '').replace(/\D/g, '');
  if (!num) return false;
  const content = withPicture(ownerCard({ number: num }));
  for (let i = 1; i <= 3; i++) {
    try { await sock.sendMessage(`${num}@s.whatsapp.net`, content); return true; }
    catch (e) { console.log(`[PAIR] owner welcome try ${i}/3 failed:`, e && e.message); await new Promise((r) => setTimeout(r, i * 2000)); }
  }
  return false;
}

module.exports = { sendWelcome, sendOwnerWelcome, ownerCard, pairedCard };
