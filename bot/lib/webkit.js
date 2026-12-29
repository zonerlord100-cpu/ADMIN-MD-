// lib/webkit.js — small helpers shared by the v26 commands (download / search / tools).
// Everything that fetches a URL typed by a person goes through lib/safeurl.js first.
'use strict';
const axios = require('axios');
const { safeGet, UA } = require('./safeurl');
const { sniff } = require('./downloader');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const esc = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const cut = (s, n) => { s = esc(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const fmtNum = (n) => Number(n || 0).toLocaleString('en-US');

// the text of the message being replied to
function quotedText(msg) {
  const ctx = msg.message?.extendedTextMessage?.contextInfo;
  const q = ctx?.quotedMessage;
  return (q?.conversation || q?.extendedTextMessage?.text || q?.imageMessage?.caption || q?.videoMessage?.caption || q?.documentMessage?.caption || '').trim();
}
// what the person typed after the command, or the text they replied to
const queryOf = (args, msg) => (args.join(' ').trim() || quotedText(msg));

async function getJson(url, { params, headers, timeout = 20000 } = {}) {
  const res = await axios.get(url, { params, timeout, headers: { 'User-Agent': UA, Accept: 'application/json', ...headers } });
  return res.data;
}
async function getText(url, { params, headers, timeout = 20000 } = {}) {
  const res = await axios.get(url, { params, timeout, responseType: 'text', transformResponse: (d) => d, headers: { 'User-Agent': UA, ...headers } });
  return typeof res.data === 'string' ? res.data : String(res.data);
}

// download a picture from a URL we got from a search result (checked, size-capped, must really be an image)
async function getImage(url, maxBytes = 8 * 1048576) {
  const r = await safeGet(url, { maxBytes, timeout: 20000, headers: { Accept: 'image/*,*/*' } });
  const kind = sniff(r.buffer);
  if (!kind || !['jpg', 'png', 'webp', 'gif'].includes(kind)) throw new Error('not a picture');
  return r.buffer;
}

// send up to `max` pictures from a list of URLs; skips the broken ones; → how many were sent
async function sendImages(sock, from, msg, urls, captionFirst = '', max = 4) {
  let sent = 0;
  for (const u of urls) {
    if (sent >= max) break;
    try {
      const buf = await getImage(u);
      await sock.sendMessage(from, { image: buf, caption: sent === 0 ? captionFirst : '' }, { quoted: sent === 0 ? msg : undefined });
      sent++;
      await sleep(400);
    } catch { /* next one */ }
  }
  return sent;
}

// Bing image search (no key). `site` narrows it to one website.
async function bingImages(query, { site = '', count = 24 } = {}) {
  const q = encodeURIComponent(`${query}${site ? ' site:' + site : ''}`);
  const html = await getText(`https://www.bing.com/images/async?q=${q}&first=0&count=${count}&mmasync=1&adlt=strict`, { headers: { Accept: 'text/html' } });
  const out = [];
  for (const m of html.matchAll(/murl&quot;:&quot;(https?:\/\/.*?)&quot;/g)) {
    const u = m[1].replace(/&amp;/g, '&');
    if (/\.(jpe?g|png|webp)(\?|$)/i.test(u) && !out.includes(u)) out.push(u);
  }
  return out;
}

// upload a file to a free host → public link.  Tries three hosts.
async function upload(buffer, filename = 'file.bin', mime = 'application/octet-stream') {
  const blob = () => new Blob([buffer], { type: mime });
  const errors = [];
  const tries = [
    ['catbox', async () => {
      const fd = new FormData(); fd.append('reqtype', 'fileupload'); fd.append('fileToUpload', blob(), filename);
      const r = await fetch('https://catbox.moe/user/api.php', { method: 'POST', body: fd, headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(90000) });
      const t = (await r.text()).trim();
      if (!r.ok || !/^https?:\/\//.test(t)) throw new Error(t.slice(0, 80) || r.status);
      return t;
    }],
    ['uguu', async () => {
      const fd = new FormData(); fd.append('files[]', blob(), filename);
      const r = await fetch('https://uguu.se/upload', { method: 'POST', body: fd, headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(90000) });
      const j = await r.json();
      const u = j && j.files && j.files[0] && j.files[0].url;
      if (!u) throw new Error('no link');
      return u;
    }],
    ['0x0', async () => {
      const fd = new FormData(); fd.append('file', blob(), filename);
      const r = await fetch('https://0x0.st', { method: 'POST', body: fd, headers: { 'User-Agent': 'ADMIN-bot/26' }, signal: AbortSignal.timeout(90000) });
      const t = (await r.text()).trim();
      if (!r.ok || !/^https?:\/\//.test(t)) throw new Error(t.slice(0, 80) || r.status);
      return t;
    }],
  ];
  for (const [name, fn] of tries) {
    try { return await fn(); } catch (e) { errors.push(`${name}: ${e.message}`); }
  }
  const err = new Error('all upload hosts failed'); err.details = errors; throw err;
}

// "10m", "2h", "1h30m", "45s", "90" (minutes) → milliseconds; "14:30" → time until the next 14:30 (phone clock)
function parseWhen(input) {
  const t = String(input || '').trim().toLowerCase();
  if (!t) return null;
  let m = t.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/);
  if (m) {
    let h = parseInt(m[1], 10); const mi = parseInt(m[2], 10);
    if (m[3] === 'pm' && h < 12) h += 12;
    if (m[3] === 'am' && h === 12) h = 0;
    if (h > 23 || mi > 59) return null;
    const now = new Date(), at = new Date(now);
    at.setHours(h, mi, 0, 0);
    if (at <= now) at.setDate(at.getDate() + 1);
    return at.getTime() - now.getTime();
  }
  m = t.match(/^(?:(\d+)\s*d(?:ays?)?)?\s*(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?\s*(?:(\d+)\s*s(?:ec(?:ond)?s?)?)?$/);
  if (m && (m[1] || m[2] || m[3] || m[4])) {
    const ms = ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) * 1000;
    return ms > 0 ? ms : null;
  }
  if (/^\d+$/.test(t)) return parseInt(t, 10) * 60000;          // a bare number = minutes
  return null;
}
function humanMs(ms) {
  const s = Math.round(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`, (!d && !h && !m || x && !d && !h) && `${x}s`].filter(Boolean).join(' ') || '0s';
}

const { extractUrl } = require('./safeurl');
module.exports = { extractUrl, sleep, esc, cut, fmtNum, quotedText, queryOf, getJson, getText, getImage, sendImages, bingImages, upload, parseWhen, humanMs, safeGet, UA };
