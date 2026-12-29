// lib/waversion.js — the current WhatsApp Web version, looked up once and shared by the main login AND every paired number.
// WhatsApp refuses old versions ("bad request", 405, no pairing code), so every socket must send the newest one.
'use strict';
let cached = null, at = 0, pending = null;
const FRESH_MS = 6 * 3600 * 1000;

async function lookup(b) {
  const sources = [
    async () => (b.fetchLatestWaWebVersion ? (await b.fetchLatestWaWebVersion({})).version : null),
    async () => (b.fetchLatestBaileysVersion ? (await b.fetchLatestBaileysVersion()).version : null),
  ];
  for (const src of sources) {
    try {
      const v = await Promise.race([src(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))]);
      if (Array.isArray(v) && v.length === 3) return v;
    } catch { /* next source */ }
  }
  return null;
}

// returns [x, y, z] or undefined (undefined = let the library use its own default)
async function get(b) {
  if (process.env.FETCH_WA_VERSION === 'false') return undefined;
  if (process.env.WA_VERSION) { const v = process.env.WA_VERSION.split(/[.,]/).map(Number); if (v.length === 3 && v.every(Number.isFinite)) return v; }
  if (cached && Date.now() - at < FRESH_MS) return cached;
  if (!pending) pending = lookup(b).then((v) => { if (v) { cached = v; at = Date.now(); } pending = null; return v; });
  return (await pending) || cached || undefined;
}
const reset = () => { cached = null; };

module.exports = { get, reset };
