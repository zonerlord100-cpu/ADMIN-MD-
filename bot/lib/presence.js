// lib/presence.js — "is this number online right now?" WITHOUT needing .spy.
//
// WhatsApp tells a connected account whether someone is online only after the account SUBSCRIBES to that person. So checking is:
// subscribe → wait a few seconds for WhatsApp's answer → report. Everything WhatsApp tells us is also remembered here (the bot's
// presence handler calls note()), so a recent answer can be given at once.
// Honest limit: a person whose privacy hides "last seen & online" never sends anything — then the answer is "cannot see".
'use strict';
const identity = require('./identity');

const last = new Map();          // number -> { state, at, lastSeen }
const waiters = new Map();       // number -> [fn]
const FRESH_MS = 90 * 1000;      // an answer newer than this is "right now"
const numOf = (jid) => { try { return identity.num(identity.canon(jid)); } catch { return String(jid || '').split('@')[0].split(':')[0]; } };

// state: 'available' | 'unavailable' | 'composing' | 'recording' | 'paused'
function note(jid, state, lastSeen) {
  const n = numOf(jid);
  if (!n || !state) return;
  const e = { state, at: Date.now(), lastSeen: lastSeen || (last.get(n) && last.get(n).lastSeen) || null };
  last.set(n, e);
  if (last.size > 2000) last.delete(last.keys().next().value);
  for (const fn of waiters.get(n) || []) fn(e);
  waiters.delete(n);
}

// → { status: 'online' | 'offline' | 'unknown', lastSeen?: ms, ageMs }
async function check(sock, number, waitMs = 8000) {
  const n = String(number).replace(/\D/g, '');
  const pn = n + '@s.whatsapp.net';
  const known = last.get(n);
  if (known && Date.now() - known.at < FRESH_MS) return verdict(known);
  let lids = [];
  try { lids = identity.lidsFor(n); } catch { /* none known */ }
  const got = new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), waitMs);
    const fn = (e) => { clearTimeout(t); resolve(e); };
    waiters.set(n, [...(waiters.get(n) || []), fn]);
  });
  try { await sock.sendPresenceUpdate('available'); } catch { /* WhatsApp only answers an account that is itself available */ }
  for (const j of [pn, ...lids]) { try { await sock.presenceSubscribe(j); } catch { /* try the next address */ } }
  const e = await got;
  if (e) return verdict(e);
  waiters.delete(n);
  return known ? { ...verdict(known), stale: true } : { status: 'unknown' };
}
function verdict(e) {
  const online = e.state === 'available' || e.state === 'composing' || e.state === 'recording';
  return { status: online ? 'online' : 'offline', lastSeen: e.lastSeen || null, ageMs: Date.now() - e.at };
}

module.exports = { note, check };
