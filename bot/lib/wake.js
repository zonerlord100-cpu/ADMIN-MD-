// lib/wake.js — ADMIN Wake Word System
'use strict';

const WAKE_TIMEOUT = parseInt(process.env.WAKE_TIMEOUT) || 300000; // 5 min default

const wakeState = new Map(); // jid -> { active, timer }

function isAwake(jid) {
  return wakeState.get(jid)?.active === true;
}

function wakeUp(jid) {
  const existing = wakeState.get(jid);
  if (existing?.timer) clearTimeout(existing.timer);

  const timer = setTimeout(() => sleepBot(jid), WAKE_TIMEOUT);
  wakeState.set(jid, { active: true, timer });
}

function resetTimer(jid) {
  if (!isAwake(jid)) return;
  wakeUp(jid);
}

function sleepBot(jid) {
  const existing = wakeState.get(jid);
  if (existing?.timer) clearTimeout(existing.timer);
  wakeState.set(jid, { active: false, timer: null });
}

module.exports = { isAwake, wakeUp, resetTimer, sleepBot };
