// lib/pairing.js — .pair: link another person's WhatsApp number to THIS bot (your Termux).
//
//   .pair 2349012345678   → the bot makes an 8-letter pairing code for that number
//   that person: WhatsApp → Linked Devices → Link a Device → "Link with phone number" → types the code
//   → their WhatsApp now runs ADMIN too (a second login, living in ./paired_sessions/<number>)
//   → they get the rank PAIRED: above co-owner, below you.
//
// Each paired number is a full extra WhatsApp connection, so it uses phone memory (about 60–100 MB each).
// The limit is PAIR_LIMIT in .env (default 3).
// What a paired person can NOT do: restart/shut down the bot, change roles, broadcast, change settings,
// pair other people (see PAIRED_BLOCKED in lib/router.js). ONLY the owner can .pair — see commands/main/index.js.
'use strict';
const pics = require('./pics');
const seenMsgs = require('./seen');
const fs   = require('fs');
const path = require('path');
const pino = require('pino');
const roles = require('./roles');
const identity = require('./identity');
const { useAtomicAuthState } = require('./authstate');
const { als, rememberSent, fontSender, recordOut } = require('./context');
const { restyleContent } = require('./style');

const DIR = path.join(__dirname, '../paired_sessions');
const LIMIT = parseInt(process.env.PAIR_LIMIT, 10) > 0 ? parseInt(process.env.PAIR_LIMIT, 10) : 3;
const LINK_WAIT_MS = 3 * 60 * 1000;           // how long the person has to type the code
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const MAX_MSG_AGE_SEC = parseInt(process.env.MAX_MSG_AGE_SEC, 10) || 120;

let B = null;
async function loadBaileys() {
  if (B) return B;
  const m = await import('@whiskeysockets/baileys');
  const d = (m.default && typeof m.default === 'object') ? m.default : {};
  const pick = (n) => m[n] || d[n];
  B = {
    makeWASocket: typeof m.default === 'function' ? m.default : (d.default || pick('makeWASocket')),
    DisconnectReason: pick('DisconnectReason'),
    makeCacheableSignalKeyStore: pick('makeCacheableSignalKeyStore'),
    BufferJSON: pick('BufferJSON'), initAuthCreds: pick('initAuthCreds'), proto: pick('proto'),
  };
  if (!B.makeWASocket || !B.BufferJSON || !B.initAuthCreds) throw new Error('Baileys failed to load — run: npm install');
  return B;
}

const sessions = new Map();      // number -> { number, jid, sock, status, stopped, timers, attempts }
const dirOf = (number) => path.join(DIR, String(number).replace(/\D/g, ''));
const hasLogin = (dir) => { try { return fs.existsSync(path.join(dir, 'creds.json')) || fs.existsSync(path.join(dir, 'creds.json.bak')); } catch { return false; } };

const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage'];
function unwrap(m) {
  let n = 0;
  while (m && n++ < 5) { const k = WRAPPERS.find(w => m[w] && m[w].message); if (!k) break; m = m[k].message; }
  return m;
}

// per-chat queue, same idea as the main bot (one slow command never freezes another chat)
const queues = new Map();
function enqueue(key, fn) {
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.then(() => { let t; return Promise.race([Promise.resolve().then(fn), new Promise(r => { t = setTimeout(r, 240000); })]).finally(() => clearTimeout(t)); }).catch(e => console.error('[PAIR] message error:', e && e.message));
  queues.set(key, next);
  next.finally(() => { if (queues.get(key) === next) queues.delete(key); });
}

function wrapSend(s, number, proto) {
  const sentStore = require('./msgstore').create({ file: path.join(__dirname, '../paired_sessions', String(number).replace(/\D/g, ''), 'sent_messages.json'), proto, max: 300 });
  const _send = s.sendMessage.bind(s);
  s.sendMessage = async (jid, content, opts) => {
    content = restyleContent(content);
    try { recordOut(content); } catch { /* recording must never block a send */ }
    const st = als.getStore();
    if (st && content && content.image) st.pic = true;
    else if (st && st.command && !st.pic) { const c2 = pics.attach(st.command, content); if (c2 !== content) { content = c2; st.pic = true; } }
    if (content && content._pictureFirst) { const pic = content._pictureFirst; content = { ...content }; delete content._pictureFirst; await _send(jid, { image: pic }, opts).catch(() => {}); }
    if (content && typeof content.text === 'string' && content.text.length > 60000) content = { ...content, text: content.text.slice(0, 60000) };
    if (content && Array.isArray(content.mentions) && content.mentions.length > 1024) content = { ...content, mentions: content.mentions.slice(0, 1024) };
    const who = fontSender();
    if (who) {
      const { styleFor } = require('./fonts');
      if (typeof content.text === 'string') content.text = styleFor(who, content.text);
      if (typeof content.caption === 'string') content.caption = styleFor(who, content.caption);
    }
    const r = await _send(jid, content, opts);
    if (r && r.key && r.key.id) {
      rememberSent(r.key.id);
      if (r.message) sentStore.set(r.key.id, r.message);
    }
    return r;
  };
  return sentStore;
}

async function connect(sess, { firstTime, onCode, notify }) {
  if (firstTime) { sess.welcomePending = true; sess.welcomed = false; }     // a fresh .pair → the next successful link gets the welcome picture (even if WhatsApp restarts the connection first)
  const b = await loadBaileys();
  const dir = dirOf(sess.number);
  const { state, saveCreds, flush } = await useAtomicAuthState(dir, { BufferJSON: b.BufferJSON, initAuthCreds: b.initAuthCreds, proto: b.proto });
  const quiet = pino({ level: 'silent' });
  const version = await require('./waversion').get(b);     // the same up-to-date WhatsApp version as the main login
  const s = b.makeWASocket({
    printQRInTerminal: false, logger: quiet, ...(version ? { version } : {}),
    auth: { creds: state.creds, keys: b.makeCacheableSignalKeyStore(state.keys, quiet) },
    browser: ['Ubuntu', 'Chrome', '120.0.0'],
    markOnlineOnConnect: false, generateHighQualityLinkPreview: false,
    syncFullHistory: false, shouldSyncHistoryMessage: () => false,
    keepAliveIntervalMs: 25000, connectTimeoutMs: 60000, retryRequestDelayMs: 500, msgRetryCounterCache: require('./msgstore').retryCounter(),
    getMessage: async (key) => sentStoreRef.get(key && key.id) || undefined,
    shouldIgnoreJid: (jid) => require('./shield').shouldIgnore(jid),
  });
  const sentStoreRef = wrapSend(s, sess.number, b.proto);
  sess.sock = s; sess.flush = flush;

  let codeAsked = false;
  const askCode = () => {
    if (state.creds.registered || codeAsked || !firstTime) return;
    codeAsked = true;
    setTimeout(async () => {
      for (let i = 1; i <= 3; i++) {
        try { const code = await s.requestPairingCode(sess.number); onCode && onCode(null, code); return; }
        catch (err) { console.error(`[PAIR] code error for +${sess.number} (try ${i}/3):`, err.message); await sleep(3000); }
      }
      onCode && onCode(new Error('WhatsApp did not give a code'));
    }, 2500);
  };

  s.ev.on('creds.update', () => { saveCreds().catch(e => console.log('[PAIR] save failed:', e.message)); });

  s.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect, qr } = u;
    if (qr || connection === 'connecting') askCode();

    if (connection === 'open') {
      sess.openedAt = Date.now() / 1000;
      sess.status = 'online'; sess.attempts = 0;
      identity.learnSelf(s);
      sess.jid = String((s.user && s.user.id) || sess.number).split(':')[0].split('@')[0] + '@s.whatsapp.net';
      if (sess.linkTimer) { clearTimeout(sess.linkTimer); sess.linkTimer = null; }
      const isNew = roles.addPaired(sess.number + '@s.whatsapp.net');
      if (isNew) {
        console.log(`[PAIR] +${sess.number} linked ✅`);
        notify && notify(`✅ +${sess.number} is now PAIRED.\n➤ Rank: above co-owner\n➤ Remove: .unpair ${sess.number}`, 'connected');
      }
      // Welcome: the "Connected Successfully" picture + card goes to the paired number's DM EVERY time a number is linked
      // (a brand-new link, or the same number being paired again) — but only once per link, not on every reconnect.
      if ((isNew || firstTime || sess.welcomePending) && !sess.welcomed) {
        sess.welcomed = true; sess.welcomePending = false;
        const trySend = (n) => setTimeout(() => {
          require('./welcome').sendWelcome({ number: sess.number, mainSock: require('./context').current.sock, ownSock: s, ownJid: sess.jid })
            .then((ok) => { if (!ok && n < 3) trySend(n + 1); else if (!ok) { sess.welcomed = false; } })
            .catch((e) => { console.log('[PAIR] welcome failed:', e && e.message); if (n < 3) trySend(n + 1); });
        }, n === 1 ? 2500 : 6000);
        trySend(1);
      }
      return;
    }

    if (connection === 'close') {
      const reason = lastDisconnect?.error?.output?.statusCode;
      try { await flush(); } catch {}
      try { s.ev.removeAllListeners(); } catch {}
      try { s.ws && s.ws.close(); } catch {}
      if (sess.sock === s) sess.sock = null;
      if (sess.stopped) return;
      const R = b.DisconnectReason;
      console.log(`[PAIR] +${sess.number} disconnected (${reason})`);

      if (reason === R.loggedOut) {                      // the person removed ADMIN from Linked Devices
        notify && notify(`ℹ️ +${sess.number} removed ADMIN from their Linked Devices. Pairing ended.`);
        return forget(sess.number);
      }
      sess.status = 'connecting';
      if (reason === R.restartRequired) return setTimeout(() => reconnect(sess, { notify }), 800);   // normal, once, right after linking
      sess.attempts = (sess.attempts || 0) + 1;
      if (sess.attempts > 12) { sess.status = 'closed'; console.log(`[PAIR] +${sess.number} gave up reconnecting`); return; }
      setTimeout(() => reconnect(sess, { notify }), Math.min(3000 * 2 ** (sess.attempts - 1), 60000));
    }
  });

  // history that WhatsApp re-syncs when this number connects must never reach view-once saving or the router
  const tsOf = (m) => Number(m && m.messageTimestamp && (m.messageTimestamp.low ?? m.messageTimestamp)) || 0;
  const isFresh = (m, strict = false) => { const ts = tsOf(m); if (!ts) return !strict; return Date.now() / 1000 - ts <= MAX_MSG_AGE_SEC && (!sess.openedAt || ts >= sess.openedAt - (strict ? 0 : 5)); };
  s.ev.on('messages.update', (u) => { try { const f = (u || []).filter((x) => { const t = Number(x && x.update && x.update.messageTimestamp) || 0; return !t || isFresh({ messageTimestamp: t }); }); if (f.length) require('./vvwow').rememberUpdates(f, s); } catch { /* ignore */ } });
  s.ev.on('messages.upsert', ({ messages, type }) => {
    for (const m of messages || []) { try { if (isFresh(m, type !== 'notify')) require('./vvwow').remember(m, s); } catch { /* never block a message */ } }   // view-once first (so .vv works on this person's own connection too) — but only genuinely new ones
    if (type !== 'notify') return;
    const { processMessage } = require('./router');
    for (const msg of messages) {
      try {
        if (!msg.message) continue;
        if (!isFresh(msg)) continue;                                 // old / offline backlog: ignored before anything touches it
        if (seenMsgs.seen(sess.number + '|' + msg.key.remoteJid + '|' + msg.key.id)) continue;
        if (!msg.key.fromMe) {
          const shield = require('./shield');
          const verdict = shield.screen(msg);
          if (verdict) { shield.handle(s, msg, verdict).catch(() => {}); continue; }
        }
        msg.message = unwrap(msg.message);
        try { require('./chatlog').record(sess.number, msg); } catch { /* never block a message */ }
        enqueue(sess.number + '|' + (msg.key.remoteJid || ''), () => als.run({ session: { number: sess.number, jid: sess.jid || (sess.number + '@s.whatsapp.net') } }, () => processMessage(s, msg)));
      } catch (err) { console.error('[PAIR] message error:', err.message); }
    }
  });
  return s;
}

function reconnect(sess, ctx) {
  if (sess.stopped || sess.sock) return;
  connect(sess, { firstTime: false, ...ctx }).catch(e => {
    console.log(`[PAIR] reconnect failed for +${sess.number}:`, e.message);
    setTimeout(() => reconnect(sess, ctx), 15000);
  });
}

function forget(number) {
  const sess = sessions.get(number);
  if (sess) { sess.stopped = true; if (sess.linkTimer) clearTimeout(sess.linkTimer); sessions.delete(number); }
  try { roles.removePaired(number + '@s.whatsapp.net'); } catch {}
  try { fs.rmSync(dirOf(number), { recursive: true, force: true }); } catch {}
}

// ── public API ──────────────────────────────────────────────
const list = () => {
  const nums = new Set([...roles.getPaired().map(j => String(j).split('@')[0]), ...sessions.keys()]);
  return [...nums].map(n => ({ number: n, status: sessions.get(n)?.status || 'offline', linked: roles.isPaired(n + '@s.whatsapp.net') }));
};
const count = () => list().length;

// → { code }   (rejects with a readable Error). `notify(text)` is called later: when linked / when it ran out of time.
async function startPairing(number, notify) {
  number = String(number).replace(/\D/g, '');
  if (sessions.has(number) || roles.isPaired(number + '@s.whatsapp.net')) throw new Error('That number is already paired.');
  if (count() >= LIMIT) throw new Error(`Pair limit reached (${LIMIT}). Remove one with .unpair, or raise PAIR_LIMIT in .env.`);
  fs.rmSync(dirOf(number), { recursive: true, force: true });                       // always a clean start
  const sess = { number, jid: number + '@s.whatsapp.net', sock: null, status: 'pairing', stopped: false, attempts: 0 };
  sessions.set(number, sess);
  sess.linkTimer = setTimeout(() => {
    if (sess.status === 'online') return;
    console.log(`[PAIR] +${number} did not link in time`);
    stop(number, { logout: false }); forget(number);
    notify && notify(`⌛ +${number} did not enter the code in time. Pairing cancelled. Try .pair again.`);
  }, LINK_WAIT_MS);
  sess.linkTimer.unref && sess.linkTimer.unref();
  try {
    return await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('WhatsApp took too long to give a code.')), 45000);
      connect(sess, { firstTime: true, notify, onCode: (err, code) => { clearTimeout(t); err ? reject(err) : resolve({ code }); } })
        .catch((e) => { clearTimeout(t); reject(e); });
    });
  } catch (e) { stop(number, { logout: false }); forget(number); throw e; }
}

function stop(number, { logout = false } = {}) {
  const sess = sessions.get(number);
  if (!sess) return false;
  sess.stopped = true;
  if (sess.linkTimer) clearTimeout(sess.linkTimer);
  const s = sess.sock;
  if (s) {
    if (logout) { try { s.logout().catch(() => {}); } catch {} }
    try { s.ev.removeAllListeners(); } catch {}
    try { s.end && s.end(undefined); } catch {}
    try { s.ws && s.ws.close(); } catch {}
  }
  sess.sock = null; sess.status = 'closed';
  return true;
}

// .unpair — log the person's device out, delete the login, remove the rank
// → false (was not paired) | { loggedOut } (loggedOut = their WhatsApp was told to remove ADMIN)
async function unpair(number) {
  number = String(number).replace(/\D/g, '');
  const known = sessions.has(number) || roles.isPaired(number + '@s.whatsapp.net') || hasLogin(dirOf(number));
  if (!known) return false;
  const sess = sessions.get(number);
  let loggedOut = false;
  if (sess && sess.sock) { try { await sess.sock.logout(); loggedOut = true; } catch { /* maybe already gone */ } }
  stop(number, { logout: false });
  forget(number);
  return { loggedOut };
}

// tell the owner (in their own chat) using the main bot's live connection
function ownerNotify(text) {
  try {
    const sock = require('./context').current.sock;
    const n = (process.env.OWNER_NUMBER || '').replace(/\D/g, '');
    if (sock && n) sock.sendMessage(n + '@s.whatsapp.net', { text }).catch(() => {});
  } catch { /* ignore */ }
}

// at bot start: bring every paired number back online (one at a time, gently)
let started = false;
async function startAll() {
  if (started) return;
  started = true;
  const nums = roles.getPaired().map(j => String(j).split('@')[0]).filter(n => hasLogin(dirOf(n))).slice(0, LIMIT);
  for (const number of nums) {
    if (sessions.has(number)) continue;
    const sess = { number, jid: number + '@s.whatsapp.net', sock: null, status: 'connecting', stopped: false, attempts: 0 };
    sessions.set(number, sess);
    try { await connect(sess, { firstTime: false, notify: ownerNotify }); }
    catch (e) { console.log(`[PAIR] +${number} could not start:`, e.message); }
    await sleep(2500);
  }
}
async function stopAll() { for (const n of [...sessions.keys()]) { const s = sessions.get(n); try { await Promise.race([s.flush ? s.flush() : null, sleep(2000)]); } catch {} stop(n); } }

module.exports = { startPairing, unpair, list, count, startAll, stopAll, ownerNotify, LIMIT };
