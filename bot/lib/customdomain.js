// lib/customdomain.js — an OPTIONAL fixed, custom-named link for .pairlink / APK ADMIN, using a domain you already own.
//
// Does NOTHING unless both CUSTOM_DOMAIN and CLOUDFLARE_API_TOKEN are set in .env. Left blank (the default), the bot
// keeps using the free random *.trycloudflare.com link exactly as before — nothing here changes that behavior.
//
// When both are set, this creates (once) a named Cloudflare Tunnel pointed at this bot and a DNS record for your
// domain, then runs that tunnel instead of the random one. The link then becomes exactly https://<CUSTOM_DOMAIN>,
// forever — it doesn't change on restart. Needs an API token from dash.cloudflare.com → My Profile → API Tokens →
// Create Token, with "Cloudflare Tunnel: Edit" and "DNS: Edit" permissions, for the domain's own Cloudflare account.
'use strict';
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { spawn } = require('child_process');

const FILE = path.join(__dirname, '../data/customdomain.json');
const API = 'https://api.cloudflare.com/client/v4';
const TUNNEL_NAME = 'admin-md-pairlink';

const domain = () => String(process.env.CUSTOM_DOMAIN || '').trim().toLowerCase();
const token = () => String(process.env.CLOUDFLARE_API_TOKEN || '').trim();
const on = () => !!domain() && !!token();
const auth = () => ({ headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' } });

function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } }
function save(d) { try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(d)); } catch { /* best effort */ } }

function rootOf(host) {                          // "pairlink.myapp.com" → the registrable domain Cloudflare's zone list uses ("myapp.com")
  const parts = host.split('.');
  return parts.length <= 2 ? host : parts.slice(-2).join('.');
}

async function accountId() {
  const r = await axios.get(`${API}/accounts`, auth());
  const acc = r.data.result && r.data.result[0];
  if (!acc) throw new Error('this token has no account access — check its permissions');
  return acc.id;
}
async function zoneId(root) {
  const r = await axios.get(`${API}/zones?name=${encodeURIComponent(root)}`, auth());
  const z = r.data.result && r.data.result[0];
  if (!z) throw new Error(`"${root}" is not a domain on this Cloudflare account — add it there first`);
  return z.id;
}
async function ensureTunnel(acct, port) {
  const cached = load();
  if (cached.tunnelId && cached.runToken && cached.port === port) return cached;
  const list = await axios.get(`${API}/accounts/${acct}/cfd_tunnel?is_deleted=false&name=${encodeURIComponent(TUNNEL_NAME)}`, auth());
  let tun = list.data.result && list.data.result[0];
  if (!tun) {
    const secret = require('crypto').randomBytes(32).toString('base64');
    const created = await axios.post(`${API}/accounts/${acct}/cfd_tunnel`, { name: TUNNEL_NAME, config_src: 'cloudflare', tunnel_secret: secret }, auth());
    tun = created.data.result;
  }
  await axios.put(`${API}/accounts/${acct}/cfd_tunnel/${tun.id}/configurations`, {
    config: { ingress: [{ hostname: domain(), service: `http://127.0.0.1:${port}` }, { service: 'http_status:404' }] },
  }, auth());
  const tok = await axios.get(`${API}/accounts/${acct}/cfd_tunnel/${tun.id}/token`, auth());
  const data = { tunnelId: tun.id, runToken: tok.data.result, port, domain: domain() };
  save(data);
  return data;
}
async function ensureDns(zone, tunnelId) {
  const name = domain();
  const existing = await axios.get(`${API}/zones/${zone}/dns_records?type=CNAME&name=${encodeURIComponent(name)}`, auth());
  const rec = existing.data.result && existing.data.result[0];
  const body = { type: 'CNAME', name, content: `${tunnelId}.cfargotunnel.com`, proxied: true, ttl: 1 };
  if (rec) { if (rec.content !== body.content) await axios.put(`${API}/zones/${zone}/dns_records/${rec.id}`, body, auth()); }
  else await axios.post(`${API}/zones/${zone}/dns_records`, body, auth());
}

// → a running cloudflared process on your fixed domain, or null (and logs why) if anything about the setup is wrong
async function start(port) {
  if (!on()) return null;
  try {
    const acct = await accountId();
    const zone = await zoneId(rootOf(domain()));
    const tun = await ensureTunnel(acct, port);
    await ensureDns(zone, tun.tunnelId);
    const child = spawn(await require('./tunnelbin').ensure() || 'cloudflared', ['tunnel', 'run', '--token', tun.runToken], { stdio: ['ignore', 'ignore', 'pipe'] });
    child.on('error', (e) => console.log('[CUSTOM DOMAIN] cloudflared is not installed:', e.message));
    let said = false;
    child.stderr.on('data', () => { if (!said) { said = true; console.log(`[CUSTOM DOMAIN] live: https://${domain()}`); } });
    process.on('exit', () => { try { child.kill(); } catch { /* gone */ } });
    return { child, url: `https://${domain()}` };
  } catch (e) {
    console.log('[CUSTOM DOMAIN] could not set up your custom link, falling back to the free random one:', e.response ? JSON.stringify(e.response.data).slice(0, 200) : e.message);
    return null;
  }
}

module.exports = { on, start, url: () => (on() ? `https://${domain()}` : null) };
