// lib/outlog.js — the ONE place every module's administrative output goes through. It decides whether a given line
// belongs on Telegram (private, owner-only), WhatsApp (the actual reply to the person who asked), or the server's own
// log file (persistent, for later debugging) — so Jarvis/Sage/Ghost/Oracle never need their own Telegram-calling code.
'use strict';
const fs = require('fs');
const path = require('path');

const LOG_FILE = path.join(__dirname, '../data/server.log');
const MAX_LOG_BYTES = 5 * 1024 * 1024;

function toServerLog(line) {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > MAX_LOG_BYTES) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`);
  } catch { /* disk logging is best-effort */ }
}

// command(): one line per command run anywhere on the bot. Always goes to the server log; goes to Telegram instead
// of flooding WhatsApp whenever Telegram is linked, so WhatsApp only ever sees the bot's actual reply to the person.
function command({ who, command: cmd, from, isGroup, groupName, reply }) {
  const line = `.${cmd} | +${String(who || '').split('@')[0].split(':')[0]} | ${isGroup ? `group "${groupName || from}"` : 'DM'}${reply ? ` | reply: ${reply.slice(0, 200)}` : ''}`;
  toServerLog(`CMD ${line}`);
  const tg = require('./telegram');
  if (tg.on()) tg.logCommand({ command: cmd, senderJid: who, from, isGroup, groupName, reply }).catch(() => {});
}

// notice(): startup/shutdown/error/status lines that used to print straight to the Termux screen. Still printed
// there (so a developer watching the console sees them), but ALSO mirrored to Telegram when it's linked, so routine
// administration no longer requires anyone to be looking at Termux at all.
function notice(kind, text) {
  toServerLog(`${kind.toUpperCase()} ${text}`);
  const tg = require('./telegram');
  if (tg.on()) tg.notice(kind, text).catch(() => {});
}

// error(): same as notice(), but always kept even if Telegram is off, and tagged so it's easy to grep the server log.
function error(where, err) {
  const msg = (err && err.message) || String(err);
  toServerLog(`ERROR [${where}] ${msg}`);
  const tg = require('./telegram');
  if (tg.on()) tg.notice('error', `[${where}] ${msg}`).catch(() => {});
}

module.exports = { command, notice, error };
