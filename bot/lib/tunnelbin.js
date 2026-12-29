// lib/tunnelbin.js — finds the free tunnel program (cloudflared), or downloads it by itself on first use.
// This is what lets the pairing site and the APK ADMIN panel get a public link on a host that gives no domain (a free panel, a VPS, a phone).
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const axios = require('axios');

const BIN_DIR = path.join(__dirname, '..', 'data', 'bin');
const LOCAL = path.join(BIN_DIR, 'cloudflared');
let pending = null;

const onPath = () => { try { return spawnSync('cloudflared', ['--version'], { stdio: 'ignore' }).status === 0; } catch { return false; } };
const runs = (p) => { try { return spawnSync(p, ['--version'], { stdio: 'ignore' }).status === 0; } catch { return false; } };

function assetName() {
  if (process.platform !== 'linux') return null;                       // other systems: install cloudflared yourself
  const a = os.arch();
  return a === 'x64' ? 'cloudflared-linux-amd64' : a === 'arm64' ? 'cloudflared-linux-arm64' : a === 'arm' ? 'cloudflared-linux-arm' : a === 'ia32' ? 'cloudflared-linux-386' : null;
}

// resolves to the command to run ('cloudflared' or a full path), or null when it cannot be had
function ensure() {
  if (pending) return pending;
  pending = (async () => {
    if (onPath()) return 'cloudflared';
    const configured = String(process.env.CLOUDFLARED_PATH || '').trim();
    if (configured && runs(configured)) return configured;
    if (fs.existsSync(LOCAL) && runs(LOCAL)) return LOCAL;
    console.log('[WEBPAIR] no trusted cloudflared binary found; set CLOUDFLARED_PATH or PUBLIC_URL.');
    return null;
  })();
  pending.then((v) => { if (!v) setTimeout(() => { pending = null; }, 10 * 60000).unref(); });   // try again later if it failed
  return pending;
}

module.exports = { ensure };
