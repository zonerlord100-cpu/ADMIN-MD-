// lib/tools.js — helpers that call ffmpeg / yt-dlp (install once in Termux:
//   pkg install ffmpeg      pkg install yt-dlp   (or: pip install yt-dlp))
'use strict';
const { execFile } = require('child_process');
const fs   = require('fs');
const os   = require('os');
const path = require('path');

function run(cmd, args, timeoutMs = 120000) {
  // ffmpeg: no questions on stdin, no banner, only real errors on stderr (keeps its output small)
  if (cmd === 'ffmpeg') args = ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args];
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = (stderr || '').toString().slice(-300);
        err.missing = err.code === 'ENOENT';
        return reject(err);
      }
      resolve((stdout || '').toString());
    });
  });
}

function tmpFile(ext) {
  return path.join(os.tmpdir(), `admin_${Date.now()}_${Math.floor(Math.random() * 1e6)}.${ext}`);
}
function rm(...files) { for (const f of files) { try { fs.unlinkSync(f); } catch {} } }

module.exports = { run, tmpFile, rm };
