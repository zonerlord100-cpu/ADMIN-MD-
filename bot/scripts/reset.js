// scripts/reset.js — a CLEAN start for the login: `npm run reset`
// Use it when WhatsApp shows "Waiting for this message", Bad MAC keeps coming back, or the bot loops on "logged out".
// It deletes ONLY the saved login and encryption sessions (session, session_backup, session_loggedout_*) plus the files that
// belong to the old login. Your .env, saved names, settings and roles are kept. Then you pair once with a new code.
// Stop the bot first (Ctrl+C), and remove the old ADMIN device in WhatsApp → Linked Devices.
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

try {
  const pid = parseInt(fs.readFileSync(path.join(root, '.admin.lock'), 'utf8'), 10);
  if (pid) { try { process.kill(pid, 0); console.log(`\n❌ The bot is still running (PID ${pid}). Press Ctrl+C in its Termux window (or run: kill ${pid}), then run this again.\n`); process.exit(1); } catch (e) { if (e.code === 'EPERM') process.exit(1); } }
} catch { /* no lock: not running */ }

const gone = [];
const rm = (p) => { try { if (fs.existsSync(p)) { fs.rmSync(p, { recursive: true, force: true }); gone.push(path.relative(root, p) || p); } } catch { /* ignore */ } };
for (const f of fs.readdirSync(root)) if (/^session(_backup(\.old|\.tmp)?|_loggedout_\d+)?$/.test(f)) rm(path.join(root, f));
for (const f of ['lidmap.json', 'sent_messages.json', 'mac-repair.txt', 'fresh.json', 'chatlog.json']) rm(path.join(root, 'data', f));
rm(path.join(root, 'data', 'vv'));
// an old login lying in your home folder is copied back in by the bot at every start (that is the "logged out" loop)
const home = process.env.HOME || '';
if (home && path.resolve(home) !== path.resolve(root)) for (const f of ['session', 'session_backup']) rm(path.join(home, f));

console.log(gone.length ? `\n✅ Cleared: ${gone.join(', ')}` : '\nNothing to clear.');
console.log('Now remove the old ADMIN device in WhatsApp → Linked Devices, then run:  npm start   and pair with the new code.\n');
