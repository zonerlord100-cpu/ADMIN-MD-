// lib/session.js — keeps your WhatsApp login safe: restore after damage, rolling backup, clean logout handling.
// (Split out of bot.js in v27 so it can be tested on its own.)
'use strict';
const fs   = require('fs');
const path = require('path');

module.exports = function createSessionGuard({ sessionDir: SESSION_DIR, backupDir: BACKUP_DIR, baseDir, wasLoggedOut = () => false }) {
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const sessionHasLogin = (dir) => !!(readJson(path.join(dir, 'creds.json')) || readJson(path.join(dir, 'creds.json.bak')));
// a login that was really paired. (A start that never got paired also writes a creds.json —
// that one must never be backed up or restored.)
const isPaired = (dir) => { const c = readJson(path.join(dir, 'creds.json')) || readJson(path.join(dir, 'creds.json.bak')); return !!(c && c.registered); };
const BACKUP_OLD = BACKUP_DIR + '.old';
const goodBackup = () => [BACKUP_DIR, BACKUP_OLD].find(isPaired) || null;

// You used to be asked to pair again whenever the bot was started from another
// folder (the old code used "./session" relative to wherever you typed the
// command). The session now always lives next to bot.js. If an old one is
// found in the folder you started from, it is moved in automatically.
function adoptOldSession() {
  if (wasLoggedOut()) return;                       // we were just logged out — never bring an old login back
  if (sessionHasLogin(SESSION_DIR)) return;
  const candidates = [path.join(process.cwd(), 'session'), path.join(baseDir, '..', 'session'), path.join(process.env.HOME || '', 'session')];
  for (const c of candidates) {
    if (path.resolve(c) !== path.resolve(SESSION_DIR) && isPaired(c)) {
      try {
        fs.rmSync(SESSION_DIR, { recursive: true, force: true });
        fs.cpSync(c, SESSION_DIR, { recursive: true });
        console.log(`[SESSION] Found your old login in ${c} — using it. No re-pairing needed ✅`);
        return;
      } catch (e) { console.log('[SESSION] could not copy old session:', e.message); }
    }
  }
}
function restoreFrom(src) {
  try { fs.rmSync(SESSION_DIR, { recursive: true, force: true }); fs.cpSync(src, SESSION_DIR, { recursive: true }); return true; }
  catch { return false; }
}
// Repairs a DAMAGED session folder only. If there is no session folder at all you removed it on purpose
// (to pair again) — bringing the old login back from the backup would undo that and WhatsApp would just log it out again.
function restoreFromBackup() {
  if (!fs.existsSync(SESSION_DIR) || sessionHasLogin(SESSION_DIR)) return false;
  const src = goodBackup();
  if (src && restoreFrom(src)) { console.log('[SESSION] Login was damaged — restored the last good backup ✅'); return true; }
  return false;
}
let backingUp = false;
async function backupSession() {
  if (backingUp) return;
  const c = readJson(path.join(SESSION_DIR, 'creds.json'));
  if (!c || !c.registered) return;                 // never back up a damaged or never-paired login
  backingUp = true;
  const tmp = BACKUP_DIR + '.tmp';
  const rm = (p) => fs.promises.rm(p, { recursive: true, force: true });
  try {
    for (let attempt = 1; ; attempt++) {           // a key file can vanish mid-copy — try once more
      try {
        await rm(tmp);
        await fs.promises.cp(SESSION_DIR, tmp, { recursive: true, filter: (src) => !src.endsWith('.tmp') });
        break;
      } catch (e) { if (attempt >= 2) throw e; }
    }
    if (!isPaired(tmp)) throw new Error('the copy was incomplete');
    await rm(BACKUP_OLD);
    if (fs.existsSync(BACKUP_DIR)) await fs.promises.rename(BACKUP_DIR, BACKUP_OLD);   // old good copy stays until the new one is in place
    await fs.promises.rename(tmp, BACKUP_DIR);
    await rm(BACKUP_OLD);
  } catch (e) { console.log('[SESSION] backup failed:', e.message); }
  finally { backingUp = false; }
}
// only used when WhatsApp itself says "logged out" — the old login is KEPT (renamed), never deleted
function archiveSession() {
  let dest = null;
  try {
    dest = path.join(baseDir, `session_loggedout_${Date.now()}`);
    fs.renameSync(SESSION_DIR, dest);
  } catch { dest = null; }
  // the backup holds the SAME dead login. If it stays, restoreFromBackup() brings the dead login
  // straight back, WhatsApp logs it out again, and you never get a fresh pairing code.
  for (const b of [BACKUP_DIR, BACKUP_OLD]) {
    try { if (fs.existsSync(b)) fs.renameSync(b, path.join(baseDir, `session_backup_loggedout_${Date.now()}_${path.basename(b)}`)); } catch {}
  }
  return dest;
}


  return { sessionHasLogin, isPaired, goodBackup, adoptOldSession, restoreFrom, restoreFromBackup, backupSession, archiveSession };
};
