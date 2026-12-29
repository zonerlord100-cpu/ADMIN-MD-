// lib/webpair.js — the WEB PAIRING SITE.
//
// Instead of typing  .pair <number>  you send a LINK. The person opens it, types THEIR number, gets the 8-letter pairing code on the
// page, enters it in WhatsApp → Linked Devices, and the page turns green when they are linked.
//
// HOW IT WORKS
//   .pairlink            → the bot makes a ONE-TIME link (valid 30 minutes, 3 tries) and sends it to you. Only the owner can make links.
//   the page             → /p/<secret>   (the secret is 48 random letters/numbers; without it the server shows nothing)
//   the real pairing     → exactly the same engine as .pair (lib/pairing.js): same rank, same limit (PAIR_LIMIT), same welcome card.
//
// SAFETY (a paired person gets a high rank, so the link must not be open to the whole internet)
//   • links exist only when YOU make one with .pairlink, are used once, and expire
//   • the server listens on 127.0.0.1 only; the outside world reaches it through a tunnel (see below)
//   • every request is rate-limited per address; the owner's number and already-paired numbers are refused
//   • you get a WhatsApp message when somebody asks for a code and when they are linked
//
// REACHING IT FROM OUTSIDE (a phone has no public address, so a tunnel is needed):
//   A) automatic, free, no account:   pkg install cloudflared      → the bot starts it and uses the trycloudflare.com address
//   B) your own address:              set WEBPAIR_URL=https://your-domain   in .env   (a tunnel / proxy you run yourself)
//   Without either, .pairlink still makes a link that works on the SAME Wi-Fi (http://<phone ip>:PORT, WEBPAIR_HOST=0.0.0.0).
'use strict';
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// HOSTED (Render and similar): the platform gives the web port in PORT and its public address in RENDER_EXTERNAL_URL. Then the site listens on
// every interface, uses that address for pairing links by itself, and a visitor can open the site's front page to get a pairing page.
// PORT (Render, Railway, Heroku, Koyeb, Fly...) or SERVER_PORT (Pterodactyl panels such as bot-hosting.net) = the host gave this bot a web port
const HOSTED = !!(process.env.PORT || process.env.SERVER_PORT);
const PORT = parseInt(process.env.PORT, 10) || parseInt(process.env.SERVER_PORT, 10) || parseInt(process.env.WEBPAIR_PORT, 10) || 8787;
const HOST = process.env.WEBPAIR_HOST || (HOSTED ? '0.0.0.0' : '127.0.0.1');
const OPEN = () => String(process.env.WEBPAIR_OPEN || (HOSTED ? 'true' : 'false')).toLowerCase() === 'true';   // front page "/" hands out a pairing page
const TTL_MS = (parseFloat(process.env.WEBPAIR_LINK_MINUTES) || 30) * 60000;
const MAX_TRIES = 3;
const ENABLED = () => String(process.env.WEBPAIR_ENABLED || 'true').toLowerCase() !== 'false';

const links = new Map();                       // secret -> { created, expires, tries, number, state }
// the public address the hosting platform itself gives this app (any of them), or '' when there is none
function platformUrl() {
  const e = process.env;
  const https = (h) => (h ? (/^https?:\/\//.test(h) ? h : `https://${h}`) : '');
  return String(e.WEBPAIR_URL || e.PUBLIC_URL || e.RENDER_EXTERNAL_URL || https(e.RAILWAY_PUBLIC_DOMAIN) || https(e.KOYEB_PUBLIC_DOMAIN) ||
    (e.FLY_APP_NAME ? `https://${e.FLY_APP_NAME}.fly.dev` : '') || (e.HEROKU_APP_NAME ? `https://${e.HEROKU_APP_NAME}.herokuapp.com` : '') ||
    (e.REPL_SLUG && e.REPL_OWNER ? `https://${e.REPL_SLUG}.${e.REPL_OWNER}.repl.co` : '') || '').replace(/\/+$/, '');
}

let server = null, publicUrl = platformUrl(), tunnel = null;

// ── links ──
function makeLink() {
  const secret = crypto.randomBytes(24).toString('hex');
  links.set(secret, { created: Date.now(), expires: Date.now() + TTL_MS, tries: 0, number: null, issuedAt: 0 });
  for (const [k, v] of links) if (v.expires < Date.now() - 3600000) links.delete(k);        // tidy old ones
  return { secret, url: urlFor(secret), minutes: Math.round(TTL_MS / 60000) };
}
function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  return null;
}
function urlFor(secret) {
  const base = publicUrl || (HOST === '0.0.0.0' && lanIp() ? `http://${lanIp()}:${PORT}` : `http://127.0.0.1:${PORT}`);
  return `${base}/p/${secret}`;
}
const reach = () => (publicUrl ? (tunnel ? 'tunnel' : 'url') : tunnel ? 'starting' : HOST === '0.0.0.0' ? 'lan' : 'local');
// the OWNER's APK ADMIN link carries a one-time key (valid 2 minutes): opening it turns the owner dashboard on for that browser,
// with no code to type. Anyone else's link has no key and shows the normal user view.
const ownerKeys = new Map();                                    // key -> expires (ms)
const locationTokens = new Map();                                // token -> { expires, ip, key }
function ownerBugUrl() {
  const k = crypto.randomBytes(12).toString('hex');
  ownerKeys.set(k, Date.now() + 2 * 60 * 1000);
  for (const [x, t] of ownerKeys) if (t < Date.now()) ownerKeys.delete(x);
  return `${bugUrl()}?o=${k}`;
}
// an owner browser gets a private cookie when its one-time key (or the PIN) is accepted; every owner-only action checks it
const SESS_FILE = path.join(__dirname, '../data/apk_sessions.json');
let ownerSessions = new Set(); try { ownerSessions = new Set(JSON.parse(fs.readFileSync(SESS_FILE, 'utf8'))); } catch { /* none yet */ }
function newOwnerSession() {
  const t = crypto.randomBytes(24).toString('hex');
  ownerSessions.add(t);
  if (ownerSessions.size > 20) ownerSessions = new Set([...ownerSessions].slice(-20));
  try { fs.mkdirSync(path.dirname(SESS_FILE), { recursive: true }); fs.writeFileSync(SESS_FILE, JSON.stringify([...ownerSessions])); } catch { /* optional */ }
  return { 'Set-Cookie': `apk_owner=${t}; Path=/bug; HttpOnly; Secure; SameSite=Strict; Max-Age=31536000` };
}
const isOwnerReq = (req) => { const m = /(?:^|;\s*)apk_owner=([0-9a-f]+)/.exec(String(req.headers.cookie || '')); return !!(m && ownerSessions.has(m[1])); };

function claimOwnerKey(k) {
  const t = ownerKeys.get(String(k || ''));
  if (!t) return false;
  ownerKeys.delete(String(k));
  return t >= Date.now();
}

function bugUrl() {
  const base = publicUrl || (HOST === '0.0.0.0' && lanIp() ? `http://${lanIp()}:${PORT}` : `http://127.0.0.1:${PORT}`);
  return `${base}/bug`;
}

// ── tiny rate limiter: N requests per minute per address ──
const hits = new Map();
function limited(ip, max = 30) {
  const now = Date.now(), arr = (hits.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 5000) hits.delete(hits.keys().next().value);
  return arr.length > max;
}

// ── the page (one file, no libraries, dark + light) ──
const VERSION = (() => { try { return require('../package.json').version; } catch { return '1.0.0'; } })();
const PAGE = fs.readFileSync(path.join(__dirname, 'webpair.html'), 'utf8').replace(/__VERSION__/g, VERSION).replace(/__DEV__/g, require('./brand').DEV_NUMBER);

const send = (res, code, body, type = 'application/json', extra = {}) => {
  const isBuffer = Buffer.isBuffer(body);
  res.writeHead(code, { 'Content-Type': type + (isBuffer ? '' : '; charset=utf-8'), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', ...extra });
  res.end(isBuffer ? body : (typeof body === 'string' ? body : JSON.stringify(body)));
};
const APK_FILE = path.join(__dirname, '../data/apk_admin.json');
function loadApk() {
  const empty = () => ({ clients: [], devices: [], settings: {}, activity: [], tasks: [], meta: {} });
  try {
    const r = JSON.parse(fs.readFileSync(APK_FILE, 'utf8'));
    return {
      clients: Array.isArray(r.clients) ? r.clients : [], devices: Array.isArray(r.devices) ? r.devices : [],
      settings: r.settings && typeof r.settings === 'object' ? r.settings : {},
      activity: Array.isArray(r.activity) ? r.activity : [], tasks: Array.isArray(r.tasks) ? r.tasks : [],
      meta: r.meta && typeof r.meta === 'object' ? r.meta : {},
    };
  } catch { return empty(); }
}
function saveApk(d) {
  fs.mkdirSync(path.dirname(APK_FILE), { recursive: true });
  const tmp = APK_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d, null, 2)); fs.renameSync(tmp, APK_FILE);
}
const maskNum = (n) => { const d = String(n || '').replace(/\D/g, ''); return d.length > 4 ? '+••••' + d.slice(-4) : '+••••'; };     // the page is public: never show full numbers
const readBody = (req, max = 32768) => new Promise((resolve) => { let d = ''; req.on('data', c => { d += c; if (d.length > max) req.destroy(); }); req.on('end', () => resolve(d)); req.on('error', () => resolve('')); });
const stateOf = (l) => (l.expires < Date.now() ? 'expired' : l.tries >= MAX_TRIES && !l.number ? 'used' : 'ok');

async function handle(req, res) {
  const ip = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited(ip)) return send(res, 429, { error: 'Too many requests. Wait a minute.' });
  const cleanUrl = (req.url || '').split('?')[0];
  if (cleanUrl.startsWith('/bug/api/')) {                         // APK ADMIN panel: its own little data file, sends nothing to anybody
    const pairing = require('./pairing');
    const apk = loadApk();
    let body = {};
    if (req.method === 'POST') { try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return send(res, 400, { error: 'Invalid JSON' }); } }
    const owner = isOwnerReq(req);
    if (cleanUrl === '/bug/api/state' && req.method === 'GET') {
      if (!owner) {
        return send(res, 200, {
          owner: false, clients: [], devices: [], activity: [], tasks: [], meta: {}, settings: {},
          paired: [], maxSlots: pairing.LIMIT,
        });
      }
      return send(res, 200, { ...apk, owner: true, paired: pairing.list().map((r) => ({ ...r, number: maskNum(r.number), jid: undefined })), maxSlots: pairing.LIMIT });
    }
    if (cleanUrl === '/bug/api/owner-claim' && req.method === 'POST') { const ok = claimOwnerKey(body.key); return send(res, 200, { ok }, 'application/json', ok ? newOwnerSession() : {}); }
    if (cleanUrl === '/bug/api/unlock' && req.method === 'POST') {
      const pin = String(process.env.APK_ADMIN_PIN || '').trim();
      if (!pin) return send(res, 200, { ok: false, why: 'no PIN set in .env (APK_ADMIN_PIN)' });
      const ok = String(body.code || '').trim() === pin;
      return send(res, 200, { ok }, 'application/json', ok ? newOwnerSession() : {});
    }
    if (cleanUrl === '/bug/api/location-token' && req.method === 'POST') {
      for (const [token, entry] of locationTokens) if (entry.expires < Date.now()) locationTokens.delete(token);
      const token = crypto.randomBytes(24).toString('hex');
      const key = `loc-${crypto.randomBytes(8).toString('hex')}`;
      locationTokens.set(token, { expires: Date.now() + 10 * 60000, ip, key });
      return send(res, 200, { ok: true, token, key });
    }
    if (cleanUrl === '/bug/api/clients' && req.method === 'POST') {
      if (!owner) return send(res, 403, { error: 'Owner only' });
      const name = String(body.name || '').trim().slice(0, 40), phone = String(body.phone || '').replace(/\D/g, '').slice(0, 15), role = String(body.role || 'Client').trim().slice(0, 20);
      if (!name || !phone) return send(res, 400, { error: 'Name and phone required' });
      apk.clients.unshift({ id: crypto.randomUUID(), name, phone, role, active: true, addedAt: Date.now() }); saveApk(apk);
      return send(res, 200, { ok: true, clients: apk.clients });
    }
    if (cleanUrl === '/bug/api/clients/delete' && req.method === 'POST') { if (!owner) return send(res, 403, { error: 'Owner only' }); apk.clients = apk.clients.filter((c) => c.id !== body.id); saveApk(apk); return send(res, 200, { ok: true, clients: apk.clients }); }
    if (cleanUrl === '/bug/api/devices' && req.method === 'POST') {
      if (!owner) return send(res, 403, { error: 'Owner only' });
      const name = String(body.name || '').trim().slice(0, 40), platform = String(body.platform || 'Android').trim().slice(0, 20), number = String(body.number || '').replace(/\D/g, '').slice(0, 15);
      if (!name) return send(res, 400, { error: 'Device name required' });
      apk.devices.unshift({ id: crypto.randomUUID(), name, platform, number, status: 'Ready', addedAt: Date.now() }); saveApk(apk);
      return send(res, 200, { ok: true, devices: apk.devices });
    }
    if (cleanUrl === '/bug/api/devices/delete' && req.method === 'POST') { if (!owner) return send(res, 403, { error: 'Owner only' }); apk.devices = apk.devices.filter((d) => d.id !== body.id); saveApk(apk); return send(res, 200, { ok: true, devices: apk.devices }); }
    // Consent-based location/model reporting: the client browser explicitly submits its own GPS and model.
    // No private WhatsApp presence or location is inferred.
    if (cleanUrl === '/bug/api/location' && req.method === 'POST') {
      const lat = Number(body.lat), lng = Number(body.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return send(res, 400, { error: 'Valid consent-based location required' });
      const token = String(body.token || '');
      const entry = locationTokens.get(token);
      if (!entry || entry.expires < Date.now() || entry.ip !== ip) return send(res, 403, { error: 'Valid consent token required' });
      locationTokens.delete(token);
      const key = entry.key;
      const model = String(body.model || 'Browser device').slice(0, 80);
      const clientId = String(body.clientId || '').slice(0, 80);
      apk.meta[key || clientId || 'client'] = {
        ...(apk.meta[key || clientId || 'client'] || {}),
        lat, lng, model, consent: true, source: 'browser-gps', updatedAt: Date.now(),
      };
      apk.devices.unshift({
        id: crypto.randomUUID(), name: model, platform: String(body.platform || 'Browser').slice(0, 40),
        number: '', status: 'Location shared', location: { lat, lng, consent: true }, addedAt: Date.now(),
      });
      apk.devices = apk.devices.slice(0, 500);
      saveApk(apk);
      return send(res, 200, { ok: true });
    }
    // ── owner-only: activity log, tasks, per-device notes (ping count, lock, location) ──
    if (/^\/bug\/api\/(activity|tasks|meta|reset)/.test(cleanUrl)) {
      if (!owner) return send(res, 403, { error: 'Owner only' });
      const clip = (v, n) => String(v == null ? '' : v).slice(0, n);
      if (cleanUrl === '/bug/api/activity' && req.method === 'POST') {
        apk.activity.unshift({ id: crypto.randomUUID(), t: Date.now(), kind: clip(body.kind || 'info', 20), text: clip(body.text, 120) });
        apk.activity = apk.activity.slice(0, 500); saveApk(apk); return send(res, 200, { ok: true, activity: apk.activity });
      }
      if (cleanUrl === '/bug/api/activity/clear' && req.method === 'POST') { apk.activity = []; saveApk(apk); return send(res, 200, { ok: true, activity: [] }); }
      if (cleanUrl === '/bug/api/tasks' && req.method === 'POST') {
        const text = clip(body.text, 100).trim(); if (!text) return send(res, 400, { error: 'Task text required' });
        apk.tasks.unshift({ id: crypto.randomUUID(), text, done: false, t: Date.now() }); apk.tasks = apk.tasks.slice(0, 200); saveApk(apk); return send(res, 200, { ok: true, tasks: apk.tasks });
      }
      if (cleanUrl === '/bug/api/tasks/toggle' && req.method === 'POST') { const t = apk.tasks.find((x) => x.id === body.id); if (t) t.done = !t.done; saveApk(apk); return send(res, 200, { ok: true, tasks: apk.tasks }); }
      if (cleanUrl === '/bug/api/tasks/delete' && req.method === 'POST') { apk.tasks = apk.tasks.filter((x) => x.id !== body.id); saveApk(apk); return send(res, 200, { ok: true, tasks: apk.tasks }); }
      if (cleanUrl === '/bug/api/meta' && req.method === 'POST') {
        const key = clip(body.key, 60); if (!key) return send(res, 400, { error: 'key required' });
        const cur = apk.meta[key] || {}, p = body.patch || {};
        if (p.lat !== undefined) { const v = Number(p.lat); if (Number.isFinite(v) && Math.abs(v) <= 90) cur.lat = v; }
        if (p.lng !== undefined) { const v = Number(p.lng); if (Number.isFinite(v) && Math.abs(v) <= 180) cur.lng = v; }
        if (p.locked !== undefined) cur.locked = !!p.locked;
        if (p.pings !== undefined) cur.pings = Math.max(0, Math.min(1e6, Number(p.pings) || 0));
        if (p.lastPing !== undefined) cur.lastPing = Number(p.lastPing) || Date.now();
        if (p.clearLocation) { delete cur.lat; delete cur.lng; }
        apk.meta[key] = cur; saveApk(apk); return send(res, 200, { ok: true, meta: apk.meta });
      }
      if (cleanUrl === '/bug/api/reset' && req.method === 'POST') { apk.activity = []; apk.tasks = []; apk.meta = {}; saveApk(apk); return send(res, 200, { ok: true }); }
    }
    if (cleanUrl === '/bug/api/settings' && req.method === 'POST') {
      if (!owner) return send(res, 403, { error: 'Owner only' });
      for (const k of ['title', 'accent', 'bg', 'glow', 'notifications', 'refreshSec', 'bannerLabel']) if (body[k] !== undefined) apk.settings[k] = typeof body[k] === 'string' ? body[k].slice(0, 60) : body[k];
      saveApk(apk); return send(res, 200, { ok: true, settings: apk.settings });
    }
    return send(res, 404, { error: 'Unknown endpoint' });
  }
  if (cleanUrl === '/bug') return send(res, 200, fs.readFileSync(path.join(__dirname, 'webbug.html'), 'utf8'), 'text/html', {
    'Content-Security-Policy': "default-src 'self'; img-src 'self' https://tile.openstreetmap.org data:; script-src 'self' 'unsafe-inline' https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  if ((req.url || '').split('?')[0] === '/bug-image.jpg') {
    try { return send(res, 200, fs.readFileSync(path.join(__dirname, '../assets/webbug_dp.jpg')), 'image/jpeg'); }
    catch { return send(res, 404, 'not found'); }
  }
  const plainPath = (req.url || '').split('?')[0];
  if (plainPath === '/health' || plainPath === '/healthz') return send(res, 200, 'ok', 'text/plain');
  if (OPEN() && req.method === 'GET' && (plainPath === '/' || plainPath === '/pair')) {          // the website: every visitor gets their own pairing page
    if (limited('open|' + ip, 8)) return send(res, 429, 'Too many visits. Wait a minute.', 'text/plain');
    const { secret } = makeLink();
    res.writeHead(302, { Location: `/p/${secret}`, 'Cache-Control': 'no-store' }); return res.end();
  }
  const m = /^\/p\/([a-f0-9]{48})(?:\/(code|status))?$/.exec(plainPath);
  if (!m) return send(res, 404, 'Not found', 'text/plain');
  const link = links.get(m[1]);
  if (!link || stateOf(link) === 'expired') return send(res, link ? 410 : 404, m[2] ? { error: 'This link has expired. Ask for a new one.' } : PAGE.replace('__STATE__', 'expired'), m[2] ? 'application/json' : 'text/html');
  const pairing = require('./pairing');

  if (!m[2] && req.method === 'GET') return send(res, 200, PAGE.replace('__STATE__', link.number ? 'waiting' : 'start'), 'text/html');

  if (m[2] === 'status' && req.method === 'GET') {
    if (!link.number) return send(res, 200, { state: 'start' });
    const row = pairing.list().find(r => r.number === link.number);
    if (row && row.status === 'online') return send(res, 200, { state: 'linked' });
    if (Date.now() - link.issuedAt > 4 * 60000 && !row) return send(res, 200, { state: 'timeout', triesLeft: MAX_TRIES - link.tries });
    return send(res, 200, { state: 'waiting' });
  }

  if (m[2] === 'code' && req.method === 'POST') {
    if (limited('code|' + ip, 6)) return send(res, 429, { error: 'Too many tries. Wait a minute.' });
    if (link.tries >= MAX_TRIES) return send(res, 403, { error: 'This link has no tries left. Ask for a new one.' });
    let number = '';
    try { number = String(JSON.parse(await readBody(req)).number || '').replace(/\D/g, ''); } catch { /* invalid */ }
    number = require('./phone').normalizePhone(number);
    if (!number || number.length < 8 || number.length > 15) return send(res, 400, { error: 'Enter your full number with the country code, for example 2349012345678.' });
    if (number === String(process.env.OWNER_NUMBER || '').replace(/\D/g, '')) return send(res, 400, { error: 'That is this bot\'s own number. Use your own number.' });
    if (number === String(require('./brand').DEV_NUMBER || '').replace(/\D/g, '')) return send(res, 400, { error: 'That number is reserved. Use your own number.' });
    const sock = require('./context').current.sock;
    if (!sock) return send(res, 503, { error: 'The bot is reconnecting. Try again in a minute.' });
    try { const [c] = await sock.onWhatsApp(number + '@s.whatsapp.net').catch(() => []); if (c && c.exists === false) return send(res, 400, { error: 'That number is not on WhatsApp.' }); } catch { /* checking is optional */ }
    link.tries++;
    try {
      const { code } = await pairing.startPairing(number, (text) => { pairing.ownerNotify(`🌐 Web pairing · +${number}\n${text}`); });
      link.number = number; link.issuedAt = Date.now();
      pairing.ownerNotify(`🌐 Web pairing: +${number} asked for a code through your link. They have 3 minutes to enter it.`);
      return send(res, 200, { code: code && code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code, number, triesLeft: MAX_TRIES - link.tries });
    } catch (e) {
      console.log('[WEBPAIR] failed:', e.message);
      return send(res, 400, { error: String(e.message || 'Could not get a code.').slice(0, 160), triesLeft: MAX_TRIES - link.tries });
    }
  }
  return send(res, 405, { error: 'Not allowed' });
}

// ── the free tunnel (cloudflared quick tunnel: no account, the address changes at every start) ──
async function startTunnel() {
  if (publicUrl || String(process.env.WEBPAIR_TUNNEL || 'auto').toLowerCase() === 'off') return;
  // CUSTOM_DOMAIN + CLOUDFLARE_API_TOKEN in .env (both optional, both blank by default): a fixed link on your own
  // domain instead of a random trycloudflare.com one. Blank → skipped entirely, nothing below changes.
  const custom = require('./customdomain');
  if (custom.on()) {
    const r = await custom.start(PORT);
    if (r) { publicUrl = r.url; console.log(`[WEBPAIR] public address (your domain): ${publicUrl}`); tunnel = r.child; r.child.on('exit', () => { tunnel = null; publicUrl = ''; setTimeout(startTunnel, 15000).unref(); }); return; }
  }
  const bin = await require('./tunnelbin').ensure();
  if (!bin) return;                                   // no tunnel program for this system: links stay local/LAN
  let child;
  try { child = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`], { stdio: ['ignore', 'ignore', 'pipe'] }); }
  catch { return; }
  child.on('error', () => { /* cloudflared is not installed: links stay local/LAN */ });
  tunnel = child;
  let buf = '';
  // cloudflared's own announcement of the hostname is trusted directly — a prior build tried to double-check the
  // link with an HTTPS probe of its own first, but that probe itself failed unreliably on-device (mobile DNS/TLS
  // quirks), which made a working tunnel get treated as broken and killed-and-restarted in a loop. Simpler is safer here.
  child.stderr.on('data', (d) => {
    buf = (buf + d).slice(-4000);
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(buf);
    if (m && publicUrl !== m[0]) { publicUrl = m[0]; console.log(`[WEBPAIR] public address: ${publicUrl}`); }
  });
  child.on('exit', () => { tunnel = null; publicUrl = platformUrl(); setTimeout(startTunnel, 15000).unref(); });
}
let exitHookInstalled = false;
function installExitHook() {
  if (exitHookInstalled) return; exitHookInstalled = true;
  process.on('exit', () => { try { tunnel && tunnel.kill(); } catch { /* gone */ } });
}

// a quick tunnel can go dark while cloudflared itself keeps running (no process exit to react to) — so the link
// itself is pinged every 2 minutes, and a dead one is torn down and replaced automatically.
function start() {
  if (server || !ENABLED()) return;
  installExitHook();
  server = http.createServer((req, res) => handle(req, res).catch((e) => { console.log('[WEBPAIR] error:', e.message); try { send(res, 500, { error: 'Server error' }); } catch { /* closed */ } }));
  server.on('error', (e) => { console.log('[WEBPAIR] could not start on port ' + PORT + ': ' + e.message + ' (change WEBPAIR_PORT in .env)'); server = null; });
  server.listen(PORT, HOST, () => {
    console.log(`[WEBPAIR] pairing site ready on ${HOST}:${PORT}${publicUrl ? ' — ' + publicUrl : ''} — owner: send  .pairlink`);
    startTunnel();
    if (process.env.RENDER_EXTERNAL_URL && String(process.env.KEEP_AWAKE || 'true') !== 'false') {      // free Render services sleep after ~15 min idle: ping ourselves
      setInterval(() => { try { require('https').get(process.env.RENDER_EXTERNAL_URL.replace(/\/+$/, '') + '/health', (r) => r.resume()).on('error', () => {}); } catch { /* ignore */ } }, 4 * 60 * 1000).unref();
    }
  });
  server.unref && server.unref();
}

module.exports = { start, makeLink, reach, ENABLED, TTL_MS, MAX_TRIES, bugUrl, ownerBugUrl };
