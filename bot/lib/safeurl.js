// lib/safeurl.js — every web request the bot makes for a link a USER typed goes through here.
//   • only http / https on normal ports
//   • refuses localhost, private networks, link-local, cloud-metadata addresses (SSRF)
//   • follows redirects by hand and checks EVERY hop
//   • hard size cap while streaming, hard time limit
// Nobody can use the bot to scan or read the phone's own network.
'use strict';
const dns   = require('dns').promises;
const net   = require('net');
const axios = require('axios');

const UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const OK_PORTS = new Set(['', '80', '443', '8080', '8443']);

function isPrivateIp(ip) {
  ip = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);                    // IPv4-mapped IPv6
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||                           // carrier-grade NAT
      (a === 169 && b === 254) ||                                     // link-local + cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIPv6(ip)) {
    return ip === '::' || ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd') ||
      ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb') || ip.startsWith('ff');
  }
  return true;                                                        // not an IP at all → refuse
}

// first http(s) link inside any text
function extractUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"'`]+/i);
  return m ? m[0].replace(/[)\].,;!?]+$/, '') : null;
}

// throws a readable Error unless the URL is a normal public web address
async function assertPublicUrl(input) {
  let u;
  try { u = new URL(String(input)); } catch { throw new Error('That is not a valid link.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http/https links are allowed.');
  if (u.username || u.password) throw new Error('Links with a login inside are not allowed.');
  if (!OK_PORTS.has(u.port)) throw new Error('That link uses a blocked port.');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))
    throw new Error('That address is not allowed.');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('That address is not allowed.');
    return u;
  }
  let addrs;
  try { addrs = await dns.lookup(host, { all: true }); } catch { throw new Error('Could not find that website.'); }
  if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) throw new Error('That address is not allowed.');
  return u;
}

// GET with manual redirects, size cap and time cap → { buffer, contentType, finalUrl }
async function safeGet(url, { maxBytes = 60 * 1048576, timeout = 45000, headers = {}, maxRedirects = 5, asText = false } = {}) {
  let cur = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const u = await assertPublicUrl(cur);
    const res = await axios.get(u.href, {
      responseType: 'stream', timeout, maxRedirects: 0, validateStatus: () => true,
      headers: { 'User-Agent': UA, Accept: '*/*', ...headers },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      res.data.destroy();
      cur = new URL(res.headers.location, u).href;
      continue;
    }
    if (res.status >= 400) { res.data.destroy(); throw new Error(`The website answered ${res.status}.`); }
    const declared = parseInt(res.headers['content-length'], 10);
    if (declared && declared > maxBytes) { res.data.destroy(); throw new Error(`That file is too big (limit ${Math.round(maxBytes / 1048576)}MB).`); }
    const chunks = []; let size = 0;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { res.data.destroy(); reject(new Error('The download took too long.')); }, timeout * 2);
      res.data.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { res.data.destroy(); clearTimeout(timer); reject(new Error(`That file is too big (limit ${Math.round(maxBytes / 1048576)}MB).`)); return; }
        chunks.push(c);
      });
      res.data.on('end', () => { clearTimeout(timer); resolve(); });
      res.data.on('error', (e) => { clearTimeout(timer); reject(e); });
    });
    const buffer = Buffer.concat(chunks);
    return { buffer, text: asText ? buffer.toString('utf8') : undefined, contentType: String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase(), finalUrl: u.href };
  }
  throw new Error('Too many redirects.');
}

module.exports = { isPrivateIp, extractUrl, assertPublicUrl, safeGet, UA };
