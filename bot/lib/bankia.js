// lib/bankia.js — BANKAI Defense System v17
'use strict';

const pics = require('./pics');
const { setBankia, setDefense } = require('./database');

const CRASH_PATTERNS = [
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/,
  /(.)\1{500,}/,
  /[\uFFF0-\uFFFF]{10,}/,
  /\u200B{20,}/,
  /[\u202A-\u202E]{5,}/,
];

const FLOOD_TRACKER = new Map();
const FLOOD_LIMIT   = 8;
const FLOOD_WINDOW  = 5000;

// periodic cleanup of stale sub-limit flood entries to prevent memory leak
setInterval(() => {
  const now = Date.now();
  for (const [jid, tracker] of FLOOD_TRACKER.entries()) {
    if (now - tracker.firstTime > FLOOD_WINDOW) FLOOD_TRACKER.delete(jid);
  }
}, 30000).unref();

function isCrashAttempt(text) {
  if (!text) return false;
  if (text.length > 50000) return true;
  return CRASH_PATTERNS.some(p => p.test(text));
}

function isFloodAttack(jid) {
  jid = require('./identity').canon(jid);
  const now = Date.now();
  if (!FLOOD_TRACKER.has(jid)) {
    FLOOD_TRACKER.set(jid, { count: 1, firstTime: now });
    return false;
  }
  const tracker = FLOOD_TRACKER.get(jid);
  if (now - tracker.firstTime > FLOOD_WINDOW) {
    FLOOD_TRACKER.set(jid, { count: 1, firstTime: now });
    return false;
  }
  tracker.count++;
  if (tracker.count >= FLOOD_LIMIT) {
    FLOOD_TRACKER.delete(jid);
    return true;
  }
  return false;
}

function getAttackLog() { return require('./shield').getLog(); }

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

const S = '═════════ ✦༒✦ ═════════';

async function activateBankia(sock, from, msgKey = null) {
  setBankia(true);
  setDefense(true);

  if (msgKey) {
    await sock.sendMessage(from, { react: { text: '⚔️', key: msgKey } });
  }
  await sleep(1000);

  const opening = `${S}\n\n*BANKAI — ACTIVATED*\n\n_Threat detected..._\n_Shields engaging..._\n\n${S}`;
  const king = pics.buffer('bankai.jpg');
  if (king) await sock.sendMessage(from, { image: king, caption: opening });
  else await sock.sendMessage(from, { text: opening });
  await sleep(2000);

  await sock.sendMessage(from, {
    text:
`${S}

*🛡️ DEFENSE MODULES ONLINE:*

✅ Crash message filter
✅ Flood attack blocker
✅ Bug exploit detector
✅ Malformed message shield
✅ Zero-width spam filter
✅ Unicode attack filter
✅ Auto-ban on attack
✅ Auto-delete threats
✅ Owner DM alert
✅ Attack logging

${S}`,
  });
  await sleep(2000);

  await sock.sendMessage(from, {
    text:
`${S}

  No crash gets through.
  No bug survives.
  No attacker goes unpunished.

  This bot is sealed.
  This domain is fortified.

${S}

ADMIN`,
  });
}

// verify bot is actually a group admin before attempting removal;
// also guard against trying to remove from DMs (jid must end with @g.us)
// v24: all reactions now live in lib/shield.js (ban, block, rate-limited alerts)
async function handleThreat(sock, msg, jid, from, ownerJid, threatType) {
  return require('./shield').handle(sock, msg, threatType);
}

module.exports = { isCrashAttempt, isFloodAttack, getAttackLog, activateBankia, handleThreat };
