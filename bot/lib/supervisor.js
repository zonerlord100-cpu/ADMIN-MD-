// lib/supervisor.js — keeps ADMIN alive.
//   • starts the real bot (ADMIN_CHILD=1) as a child process
//   • bot crashed?            → starts it again after a few seconds
//   • .restart (exit code 42) → starts a fresh copy in 1 second
//   • .shutdown / Ctrl+C      → stops for good
//   • refuses to start a second copy (two copies = WhatsApp disconnect loop)
'use strict';
const { spawn } = require('child_process');
const fs   = require('fs');
const path = require('path');

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// true / false when we can tell, null when /proc is not readable (Android sometimes)
function looksLikeAdmin(pid) {
  try { return /ADMIN/i.test(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')); } catch { return null; }
}

function run(entry) {
  const dir  = path.dirname(entry);
  const LOCK = path.join(dir, '.admin.lock');

  // ── single-instance lock (a recycled PID no longer fools it) ──
  try {
    const old = parseInt(fs.readFileSync(LOCK, 'utf8'), 10);
    if (old && old !== process.pid && pidAlive(old) && looksLikeAdmin(old) !== false) {
      console.error(`\n❌ ADMIN is already running (PID ${old}).`);
      console.error('   Two copies fight over one WhatsApp login (disconnect loop).');
      console.error(`   Stop the other one first:  kill ${old}\n`);
      process.exit(1);
    }
  } catch { /* no lock file — fine */ }
  try { fs.writeFileSync(LOCK, String(process.pid)); } catch {}
  const release = () => { try { if (fs.readFileSync(LOCK, 'utf8') === String(process.pid)) fs.unlinkSync(LOCK); } catch {} };
  process.on('exit', release);

  // keep Android from putting Termux (and the WhatsApp connection) to sleep
  try { spawn('termux-wake-lock', [], { stdio: 'ignore' }).on('error', () => {}).unref(); } catch {}

  let child = null, stopping = false;
  const crashes = [];

  function start() {
    child = spawn(process.execPath, [entry], {
      cwd: dir, stdio: 'inherit', env: { ...process.env, ADMIN_CHILD: '1' },
    });
    child.on('error', (e) => console.error('[ADMIN] could not start:', e.message));
    child.on('exit', (code, signal) => {
      child = null;
      if (stopping || code === 0) { console.log('[ADMIN] Stopped.'); return process.exit(0); }
      if (code === 43) { console.log('[ADMIN] Stopped — it needs you (see the message above).'); return process.exit(1); }
      if (code === 42) { console.log('[ADMIN] Restarting...'); return setTimeout(start, 1000); }
      const now = Date.now();
      crashes.push(now);
      while (crashes.length && now - crashes[0] > 60000) crashes.shift();
      const delay = crashes.length >= 5 ? 60000 : 3000;       // crash loop → slow down
      console.log(`[ADMIN] Bot stopped unexpectedly (code ${code ?? signal}). Starting again in ${delay / 1000}s...`);
      setTimeout(start, delay);
    });
  }

  const stop = (sig) => {
    if (stopping) return;
    stopping = true;
    if (!child) return process.exit(0);
    try { child.kill('SIGTERM'); } catch {}
    setTimeout(() => { try { child && child.kill('SIGKILL'); } catch {} process.exit(0); }, 8000).unref();
  };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => stop(s));

  start();
}

module.exports = { run };
