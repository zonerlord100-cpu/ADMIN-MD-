// lib/keypool.js — automatic key rotation for ANY AI company (Jarvis and SAGE both use it).
//
// Every company can have MANY keys. Put them in .env in any of these styles (all are added together):
//     OPENAI_API_KEY=key1
//     OPENAI_API_KEY=key1,key2,key3             (commas, spaces or new lines between keys)
//     OPENAI_API_KEYS=key1,key2
//     OPENAI_API_KEY_2=key2   OPENAI_API_KEY_3=key3   …  (up to _50)
// The bot keeps using the key that works. The moment WhatsApp's AI company says a key is out of credit,
// rate-limited or refused, that key is put to REST for a while and the NEXT key is used straight away,
// inside the same request — nobody sees an error. A resting key is tried again later, so topping one up
// works by itself. Only when EVERY key of a company is resting does the bot move on to the next company.
'use strict';

const clean = (s) => String(s || '').trim().replace(/^["']+|["']+$/g, '');
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// every key for a company, e.g. loadEnvKeys(['OPENAI'])  →  reads OPENAI_API_KEY, OPENAI_API_KEYS, OPENAI_API_KEY_2 …
function loadEnvKeys(bases, env = process.env, extra = []) {
  const out = [];
  // a template line that was never filled in (your_groq_key_here …) is not a key
  const placeholder = (k) => /^(your[_-]|<|paste|changeme|xxx+$)|_here$|^none$/i.test(k);
  const add = (v) => { for (const k of String(v || '').split(/[\s,;]+/).map(clean)) if (k && !placeholder(k) && !out.includes(k)) out.push(k); };
  const re = new RegExp('^(?:' + bases.map(esc).join('|') + ')_API_KEYS?(?:_(\\d+))?$', 'i');
  const names = Object.keys(env).filter(n => re.test(n));
  names.sort((a, b) => {
    const na = parseInt((a.match(/_(\d+)$/) || [])[1] || '0', 10), nb = parseInt((b.match(/_(\d+)$/) || [])[1] || '0', 10);
    return na - nb || a.localeCompare(b);
  });
  for (const n of names) add(env[n]);
  for (const n of extra) add(env[n]);
  return out;
}

// the HTTP status inside any kind of error (axios, fetch text "HTTP 402 …", or our own .status)
function statusOf(e) {
  if (!e) return 0;
  if (e.status) return Number(e.status) || 0;
  if (e.response && e.response.status) return Number(e.response.status) || 0;
  const m = String(e.message || '').match(/(?:HTTP\s*|status code\s*)(400|401|402|403|429)\b/i);
  return m ? Number(m[1]) : 0;
}
const bodyText = (e) => {
  try { return String((e.response && JSON.stringify(e.response.data)) || e.message || '').toLowerCase(); } catch { return ''; }
};
const CREDIT_WORDS = /credit|balance|quota|insufficient|pollen|billing|exceeded|payment|out of funds|spend limit|usage limit|plan limit/;

// should this error make us switch to another key? → seconds to rest this key, or 0 = not a key problem
function restSeconds(e) {
  const st = statusOf(e);
  if (!st) return 0;
  const noCredit = CREDIT_WORDS.test(bodyText(e));
  if (st === 402) return 2 * 60 * 60;          // out of credit: it will not refill by itself — try again in 2 h, not every 30 min
  if (st === 401) return 6 * 60 * 60;          // a refused key stays refused until it is replaced — try again in 6 h
  if (st === 403) return noCredit ? 2 * 60 * 60 : 30 * 60;
  if (st === 429) return noCredit ? 30 * 60 : 45;
  if (st === 400 && noCredit) return 30 * 60;           // Claude says "credit balance is too low" with a 400
  return 0;
}

const mask = (k) => (k ? `…${String(k).slice(-4)}` : '(none)');

function createPool(label, initialKeys = [], { emptyRunsKeyless = false } = {}) {
  let KEYS = [...initialKeys];
  const rest = new Map();            // key -> { until, why }
  let cursor = 0;                    // the key that worked last is tried first next time
  const usable = (k) => { const r = rest.get(k); if (!r) return true; if (r.until <= Date.now()) { rest.delete(k); return true; } return false; };
  const idx = (k) => KEYS.indexOf(k) + 1;

  // withKey(fn) — fn(key) makes ONE request with that key.
  async function withKey(fn) {
    if (!KEYS.length) {
      if (emptyRunsKeyless) return fn('');            // e.g. Pollinations has a free keyless mode
      const e = new Error(`No ${label} key is set`); e.noKeys = true; throw e;
    }
    let last = null;
    for (let i = 0; i < KEYS.length; i++) {
      const at = (cursor + i) % KEYS.length;
      const k = KEYS[at];
      if (!usable(k)) continue;
      try {
        const r = await fn(k);
        cursor = at;                                   // this key works → keep using it
        return r;
      } catch (e) {
        const secs = restSeconds(e);
        if (!secs) throw e;                            // not a key problem (bad prompt, network, wrong model…) → caller decides
        last = e;
        rest.set(k, { until: Date.now() + secs * 1000, why: `HTTP ${statusOf(e)}` });
        const nextLeft = KEYS.some(x => x !== k && usable(x));
        console.log(`[${label}] key #${idx(k)} (${mask(k)}) refused: HTTP ${statusOf(e)} — resting ${secs >= 120 ? Math.round(secs / 60) + ' min' : secs + ' s'}${nextLeft ? ' → switching to the next key' : ' → no more keys left'}`);
      }
    }
    const err = last || new Error(`All ${KEYS.length} ${label} key(s) are resting (out of credit or rate-limited). They are tried again automatically later.`);
    err.keysExhausted = true;
    if (!err.status) err.status = statusOf(err) || 429;
    throw err;
  }

  const status = () => KEYS.map((k, i) => {
    const ok = usable(k), r = rest.get(k);
    return { n: i + 1, key: mask(k), state: ok ? 'ready' : 'resting', minutes: ok ? 0 : Math.max(1, Math.ceil((r.until - Date.now()) / 60000)), why: r && r.why };
  });
  const count = () => KEYS.length;
  const readyCount = () => KEYS.filter(usable).length;
  const reset = () => { rest.clear(); cursor = 0; };
  const reload = (keys) => { KEYS = [...keys]; rest.clear(); cursor = 0; };
  return { withKey, status, count, readyCount, reset, reload, label };
}

module.exports = { createPool, loadEnvKeys, restSeconds, statusOf, mask };
