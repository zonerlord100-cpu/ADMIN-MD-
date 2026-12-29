// lib/roles.js — Owner / Co-Owner / VIP / Blacklist
//
//  • Everyone is compared through identity.canon(), so a person is the same
//    person whether WhatsApp shows them by phone number or by "@lid".
//  • VIP access is TEMPORARY: it ends VIP_HOURS (default 24) after .addvip.
//    Running .addvip again on a current VIP renews the 24 hours.
//  • Data lives in memory and is saved to data/roles.json (atomic write, with a .bak fallback).
'use strict';

const fs   = require('fs');
const path = require('path');
const identity = require('./identity');

const ROLES_PATH = path.join(__dirname, '../data/roles.json');
const VIP_HOURS  = parseFloat(process.env.VIP_HOURS) > 0 ? parseFloat(process.env.VIP_HOURS) : 24;
const VIP_MS     = VIP_HOURS * 60 * 60 * 1000;

const normaliseJid = identity.stripDevice;
const canon        = identity.canon;

let data = null;
function load() {
  if (data) return data;
  let raw = {};
  for (const file of [ROLES_PATH, ROLES_PATH + '.bak']) {          // a damaged file falls back to the last good copy instead of wiping every role
    if (!fs.existsSync(file)) continue;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; break; }
    catch { try { fs.copyFileSync(file, file + '.corrupt'); } catch {} raw = {}; }
  }
  data = {
    coOwners:  Array.isArray(raw.coOwners)  ? raw.coOwners  : [],
    vip:       Array.isArray(raw.vip)       ? raw.vip       : [],
    vipExpiry: raw.vipExpiry && typeof raw.vipExpiry === 'object' ? raw.vipExpiry : {},
    blacklist: Array.isArray(raw.blacklist) ? raw.blacklist : [],
    paired:    Array.isArray(raw.paired)    ? raw.paired    : [],     // numbers linked with .pair (rank above co-owner)
  };
  // VIPs saved by older versions had no end date → they get one 24h period from now
  let migrated = false;
  for (const v of data.vip) if (!data.vipExpiry[v]) { data.vipExpiry[v] = Date.now() + VIP_MS; migrated = true; }
  if (migrated) save();
  return data;
}

function save() {
  try {
    fs.mkdirSync(path.dirname(ROLES_PATH), { recursive: true });
    const tmp = ROLES_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    try { if (fs.existsSync(ROLES_PATH)) fs.copyFileSync(ROLES_PATH, ROLES_PATH + '.bak'); } catch {}
    fs.renameSync(tmp, ROLES_PATH);
  } catch (e) { console.log('[ROLES] save failed:', e.message); }
}

const findIn = (list, jid) => { const c = canon(jid); return list.find(x => canon(x) === c); };

// ── checks ───────────────────────────────────────────────────
// isOwner() is back to checking THIS deployment's own number (process.env.OWNER_NUMBER) —
// whoever pairs the bot gets full normal owner-level use of their own copy (.wow, triggers,
// everything). That is deliberate: ownership for PERMISSION and ownership for CREDIT are two
// different things now. Credit (who the bot says is Developer/Owner in .menu, .owner, the
// Termux banner, welcome messages) is separately fixed to brand.DEV_NUMBER everywhere it's
// displayed, and nothing here changes that. This file only decides who the bot obeys.
function isOwner(jid) {
  // OWNER-ONLY MEANS OWNER-ONLY: the owner is the number hardcoded in lib/brand.js (ADMIN) — never OWNER_NUMBER from .env,
  // never the account that happens to be logged in, never whoever deployed this copy. Nobody else can pass this check.
  const ownerNum = String(require('./brand').DEV_NUMBER || '').replace(/[^0-9]/g, '');
  if (!ownerNum || !jid) return false;
  return canon(jid) === ownerNum + '@s.whatsapp.net';
}
// Paired people (.pair) rank ABOVE co-owner, below the owner. They pass every co-owner check.
function isPaired(jid)      { return !!findIn(load().paired, jid); }
function isCoOwner(jid)     { return !!findIn(load().coOwners, jid) || isPaired(jid); }
function isBlacklisted(jid) { return !!findIn(load().blacklist, jid); }
function vipEntry(jid) {
  const d = load();
  const e = findIn(d.vip, jid);
  if (!e) return null;
  return (d.vipExpiry[e] || 0) > Date.now() ? e : null;     // ended VIPs do not count
}
function isVIP(jid)         { return !!vipEntry(jid); }
function isAuthorized(jid)  { return isOwner(jid) || isCoOwner(jid) || isVIP(jid); }   // (isCoOwner already includes paired)

// ── Co-Owner ─────────────────────────────────────────────────
function addCoOwner(jid) {
  const d = load();
  if (findIn(d.coOwners, jid)) return false;
  d.coOwners.push(canon(jid));
  save();
  return true;
}
function removeCoOwner(jid) {
  const d = load();
  const had = !!findIn(d.coOwners, jid);
  d.coOwners = d.coOwners.filter(x => canon(x) !== canon(jid));
  save();
  return had;
}

// ── VIP (24 hours) ───────────────────────────────────────────
// returns { renewed: boolean, expiresAt: ms }
function addVIP(jid) {
  const d = load();
  const existing = findIn(d.vip, jid);
  const renewed  = !!existing && (d.vipExpiry[existing] || 0) > Date.now();
  const key = existing || canon(jid);
  if (!existing) d.vip.push(key);
  d.vipExpiry[key] = Date.now() + VIP_MS;
  save();
  return { renewed, expiresAt: d.vipExpiry[key] };
}
function removeVIP(jid) {
  const d = load();
  const e = findIn(d.vip, jid);
  if (!e) return false;
  d.vip = d.vip.filter(x => x !== e);
  delete d.vipExpiry[e];
  save();
  return true;
}
// Removes every VIP whose time is up. Returns them so the bot can say goodbye.
function purgeExpiredVIPs() {
  const d = load();
  const gone = d.vip.filter(v => (d.vipExpiry[v] || 0) <= Date.now());
  if (!gone.length) return [];
  d.vip = d.vip.filter(v => !gone.includes(v));
  for (const g of gone) delete d.vipExpiry[g];
  save();
  return gone;
}
function formatTimeLeft(ms) {
  if (ms <= 0) return 'ended';
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60);
  return h > 0 ? `${h}h ${m % 60}m` : `${Math.max(1, m)}m`;
}

// ── Blacklist ────────────────────────────────────────────────
function addBlacklist(jid) {
  const d = load();
  if (!findIn(d.blacklist, jid)) { d.blacklist.push(canon(jid)); save(); }
}
function removeBlacklist(jid) {
  const d = load();
  d.blacklist = d.blacklist.filter(x => canon(x) !== canon(jid));
  save();
}

// ── Paired (above co-owner) ──────────────────────────────────
function addPaired(jid) {
  const d = load();
  if (findIn(d.paired, jid)) return false;
  d.paired.push(canon(jid));
  save();
  return true;
}
function removePaired(jid) {
  const d = load();
  const had = !!findIn(d.paired, jid);
  d.paired = d.paired.filter(x => canon(x) !== canon(jid));
  save();
  return had;
}
function getPaired() { return [...load().paired]; }

function getCoOwners() { return [...load().coOwners]; }
// [{ jid, expiresAt, left }]  — only VIPs whose time has not run out
function getVIPList() {
  const d = load();
  return d.vip
    .filter(v => (d.vipExpiry[v] || 0) > Date.now())
    .map(v => ({ jid: v, expiresAt: d.vipExpiry[v], left: d.vipExpiry[v] - Date.now() }));
}

module.exports = { isOwner, isCoOwner, isPaired, isVIP, isBlacklisted, isAuthorized, addPaired, removePaired, getPaired, getBlacklist: () => [...load().blacklist], addCoOwner, removeCoOwner, addVIP, removeVIP, purgeExpiredVIPs, formatTimeLeft, addBlacklist, removeBlacklist, getCoOwners, getVIPList, normaliseJid, VIP_HOURS };
