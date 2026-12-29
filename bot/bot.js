// ═════════════════════════════════════════════════════════════
//   ADMIN — bot core: WhatsApp connection, session safety, events.
//   (Commands live in /commands, routing lives in lib/router.js)
// ═════════════════════════════════════════════════════════════
'use strict';
const path = require('path');
const fs   = require('fs');
require('dotenv').config({ path: path.join(__dirname, '.env') });
require('./lib/logtail').install();            // remembers the last console lines so Ghost can read what is failing
process.env.TZ = process.env.BOT_TIMEZONE || 'Africa/Lagos';      // every time the bot shows or schedules is in this time zone (Lagos by default)

// NOTE on ownership: OWNER_NUMBER here is ONLY the WhatsApp number this particular
// copy logs in / pairs as — it must stay whatever is in THIS deployment's own .env,
// or pairing breaks. Who actually gets owner-level PERMISSIONS inside the bot is a
// completely separate, hardcoded check — see isOwner() in lib/roles.js.

// ── quiet the libsignal noise (harmless "Bad MAC / Closing session" spam) ──
const _noise = /(Closing (open )?session|Session error|Failed to decrypt|Decrypted message with closed session|Removing old closed session|Opening session|Migrating session|Bad MAC)/i;
for (const k of ['log', 'info', 'warn', 'error']) {
  const orig = console[k].bind(console);
  console[k] = (...a) => {
    if (typeof a[0] === 'string' && _noise.test(a[0])) { if (/Bad MAC/i.test(a[0])) noteBadMac(); return; }
    if (a[0] && typeof a[0].stack === 'string' && /libsignal/.test(a[0].stack) && /Bad MAC/.test(String(a[0].message))) { noteBadMac(); return; }
    orig(...a);
  };
}

// ── "Bad MAC" self-repair ──
// Bad MAC = the saved encryption session with someone is damaged, so WhatsApp shows
// "Waiting for this message…" and media (including view-once, so .vv/.wow fail) never decrypts for that chat.
// A few are normal. When they keep coming, the bot deletes ONLY the damaged chat sessions (never your login),
// restarts clean, and WhatsApp builds fresh ones on the next message from each sender.
//
// v30: faster and visible. Before: waited for 15 errors inside 3 minutes, and at most once every 6 hours —
// so a genuinely broken session could sit undetected for hours, silently breaking .vv/.wow the whole time.
// Now: 6 errors inside 2 minutes, at most once every 2 hours, and it is written to the console so this
// is never a silent mystery again. (v31: the repair is only PRINTED here in Termux — it never sends you a WhatsApp message.)
// It cannot fix a view-once that was already opened or expired — once that
// has happened on WhatsApp's side, no amount of repair on this end brings the file back; it fixes DECRYPTION
// going forward, for messages still to come.
const macHits = [];
const FRESH_FILE = path.join(__dirname, 'data', 'fresh.json');          // { at, welcomed } — written at a new pairing, so a restart cannot lose the welcome
const readFresh = () => { try { return JSON.parse(fs.readFileSync(FRESH_FILE, 'utf8')); } catch { return null; } };
const writeFresh = (o) => { try { fs.mkdirSync(path.dirname(FRESH_FILE), { recursive: true }); fs.writeFileSync(FRESH_FILE, JSON.stringify(o)); } catch { /* ignore */ } };

function noteBadMac() {
  const now = Date.now();
  const fr = readFresh();
  if (fr && now - fr.at < 10 * 60 * 1000) return;                           // a brand-new pairing always makes a few Bad MACs: no repair or restart in its first 10 minutes
  macHits.push(now);
  while (macHits.length && now - macHits[0] > 120000) macHits.shift();
  if (macHits.length < 6) return;
  macHits.length = 0;
  const stamp = path.join(__dirname, 'data', 'mac-repair.txt');
  try { if (now - Number(fs.readFileSync(stamp, 'utf8')) < 2 * 3600 * 1000) return; } catch { /* first time */ }
  try {
    fs.mkdirSync(path.dirname(stamp), { recursive: true });
    fs.writeFileSync(stamp, String(now));
    let n = 0;
    for (const f of fs.readdirSync(path.join(__dirname, 'session'))) if (/^session-.*\.json$/.test(f)) { fs.unlinkSync(path.join(__dirname, 'session', f)); n++; }
    console.log(`[REPAIR] Too many Bad MAC errors — cleared ${n} damaged chat sessions (your login is kept). Restarting clean…`);
    setTimeout(() => exitNow(1), 1500);
  } catch (e) { console.log('[REPAIR] failed:', e.message); }
}

// ── A BRAND-NEW PAIRING = A NEW LIFE ──
// When WhatsApp hands out a new pairing code, the bot forgets the old life: old chat logs, view-once files, AI memory, the old
// address book of hidden ids and the old SAGE plans. KEPT on purpose: the names you saved, your settings, roles and the .env file.
function freshStart() {
  const dir = path.join(__dirname, 'data');
  // every file that remembers the OLD number's life (names, settings, roles and .env are kept on purpose)
  for (const f of [
    'chatlog.json', 'seen.json', 'sent_messages.json', 'lidmap.json', 'mac-repair.txt', 'attacks.json', 'sage_setups.json', 'sage_summary_day.txt',
    'jarvischat.json', 'sentlog.json', 'sage_alerts.json', 'grouptimers.json', 'watch.json', 'dmoff.json',
  ]) { try { fs.rmSync(path.join(dir, f), { force: true }); } catch { /* ignore */ } }
  try { fs.rmSync(path.join(dir, 'vv'), { recursive: true, force: true }); } catch { /* ignore */ }
  // …and the copies already loaded in memory, so they can never be written back to disk
  const quiet = (fn) => { try { fn(); } catch { /* a module that is not loaded yet has nothing to forget */ } };
  quiet(() => seenIds.clear());
  quiet(() => anti.clear());
  quiet(() => require('./lib/seen').clear());
  quiet(() => require('./lib/chatlog').clearAll());
  quiet(() => require('./lib/jarvischat').stopAll());
  quiet(() => require('./lib/watch').reset());
  quiet(() => require('./lib/sentlog').reset());
  quiet(() => require('./lib/ai').forgetAll());
  quiet(() => require('./lib/sage/planstore').wipe());
  const meNum = (sock && sock.user && String(sock.user.id).split(':')[0].split('@')[0]) || ownerNumber();
  writeFresh({ at: Date.now(), welcomed: false, pairedNum: meNum });
  console.log('[PAIR] new pairing → fresh start: old chats, view-once files, AI memory, watch lists, timers and SAGE plans were cleared.');
}

require('axios').defaults.timeout = 30000;      // no web call may hang the bot forever

const pino = require('pino');
const identity  = require('./lib/identity');
const watch     = require('./lib/watch');
const roles     = require('./lib/roles');
const database  = require('./lib/database');
const deletedStore = require('./lib/deleted');
const auto     = require('./lib/auto');         // v26: status viewing, anticall, antiedit, presence …
const pairing  = require('./lib/pairing');      // v26: .pair (extra WhatsApp numbers on this bot)
const guard     = require('./lib/guard');
const shield    = require('./lib/shield');
const { useAtomicAuthState } = require('./lib/authstate');
const { setExitHandler } = require('./lib/lifecycle');
const { als, rememberSent, fontSender, current, recordOut } = require('./lib/context');
const pics = require('./lib/pics');
const viewonce = require('./lib/vvwow');
const fastPing = require('./lib/fastping');
const chatlog = require('./lib/chatlog');
const seenMsgs = require('./lib/seen');
const { getMeta, forgetMeta } = require('./lib/groupUtil');
const { restyleContent, frame, TOP } = require('./lib/style');
const { setName, getName } = require('./lib/names');
const { getGroup } = require('./lib/database');
const { onPresenceOnline } = require('./lib/autodel');
const { isAutoDelEnabled } = require('./lib/database');
const { processMessage } = require('./lib/router');

const SESSION_DIR = path.join(__dirname, 'session');
const BACKUP_DIR  = path.join(__dirname, 'session_backup');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const ownerNumber = () => (process.env.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
const loggedInNumber = () => (sock && sock.user ? String(sock.user.id).split(':')[0].split('@')[0] : '');
const ownerJid = () => { const n = ownerNumber() || loggedInNumber(); return n ? n + '@s.whatsapp.net' : null; };   // OWNER_NUMBER blank → the number this bot is logged in as
const MAX_MSG_AGE_SEC = parseInt(process.env.MAX_MSG_AGE_SEC, 10) || 60;
const msgTs = (m) => Number(m && m.messageTimestamp && (m.messageTimestamp.low ?? m.messageTimestamp)) || 0;
// true = sent AFTER this connection opened and not older than MAX_MSG_AGE_SEC: history that WhatsApp re-syncs on a start or a new pairing is never fresh
const isFreshMsg = (m, strict = false) => { const ts = msgTs(m); if (!ts) return !strict; return Date.now() / 1000 - ts <= MAX_MSG_AGE_SEC && (!connectedAt || ts >= connectedAt - (strict ? 0 : 5)); };
let connectedAt = 0;          // when the bot last came online: anything sent before that is old news and never runs

// ── Baileys is loaded with import() so both old (CommonJS) and new (ESM) versions work ──
let B = null;
async function loadBaileys() {
  if (B) return B;
  const m = await import('@whiskeysockets/baileys');
  const d = (m.default && typeof m.default === 'object') ? m.default : {};
  const pick = (n) => m[n] || d[n];
  B = {
    makeWASocket: typeof m.default === 'function' ? m.default : (d.default || pick('makeWASocket')),
    DisconnectReason: pick('DisconnectReason'),
    fetchLatestBaileysVersion: pick('fetchLatestBaileysVersion'),
    makeCacheableSignalKeyStore: pick('makeCacheableSignalKeyStore'),
    BufferJSON: pick('BufferJSON'), initAuthCreds: pick('initAuthCreds'), proto: pick('proto'),
  };
  if (!B.makeWASocket || !B.BufferJSON || !B.initAuthCreds) throw new Error('Baileys failed to load — run: npm install');
  return B;
}

// ═══ SESSION SAFETY (lib/session.js) ═══════════════════════
const { adoptOldSession, restoreFromBackup, restoreFrom, goodBackup, backupSession, archiveSession } =
  require('./lib/session')({ sessionDir: SESSION_DIR, backupDir: BACKUP_DIR, baseDir: __dirname, wasLoggedOut: () => lastLoggedOut > 0 });

// ═══ STATE ══════════════════════════════════════════════════
let sock = null;
let authFlush = async () => {};
let starting = false;
let exiting = false;
let reconnectTimer = null;
let reconnectAttempts = 0;
let replacedCount = 0, badSessionRestores = 0, lastLoggedOut = 0;
let waVersion = null;
let timers = [];                 // everything started at connection-open (cleared on close)
const clearTimers = () => { for (const t of timers) { clearInterval(t); clearTimeout(t); } timers = []; };

// per-chat queue: messages of ONE chat run in order, different chats run side by side,
// so one slow command (.play) no longer freezes every other chat
const queues = new Map();
// a handler that hangs can never freeze its chat forever: after 4 minutes the queue moves on
const withTimeout = (fn, ms) => new Promise((resolve) => {
  const t = setTimeout(() => { console.error('[ADMIN] handler timed out — queue released'); resolve(); }, ms);
  Promise.resolve().then(fn).then(() => { clearTimeout(t); resolve(); }, (e) => { clearTimeout(t); console.error('[ADMIN] Message error:', e && e.message); resolve(); });
});
// Speed: slow jobs (downloads, AI, voice, Jarvis, SAGE) run on their own, so a quick command like .ping or .menu is answered
// at once even while a .play or an AI reply is still working in the same chat. Everything else keeps its order.
const SLOW = new Set([...require('./lib/limiter').HEAVY, 'ai', 'ask', 'gpt', 'chat', 'imagine', 'translate', 'summarize', 'grammar', 'spell', 'story', 'song', 'weather', 'news', 'google', 'search']);
function isSlow(msg) {
  try {
    const m = msg.message || {};
    const t = String(m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || '').trim();
    if (m.audioMessage && !m.audioMessage.viewOnce) return true;                // a voice note may be for Jarvis: transcribing is slow
    if (!t) return false;
    const prefix = require('./lib/settings').getPrefix();
    if (t.startsWith(prefix)) return SLOW.has(t.slice(prefix.length).trim().split(/\s+/)[0].toLowerCase());
    return /\b(jarvis|javi|sage)\b/i.test(t);
  } catch { return false; }
}
function enqueue(chat, fn, slow = false) {
  if (slow) { withTimeout(fn, 240000); return; }
  enqueue_ordered(chat, fn);
}
function enqueue_ordered(chat, fn) {
  const prev = queues.get(chat) || Promise.resolve();
  const next = prev.then(() => withTimeout(fn, 240000)).catch(e => console.error('[ADMIN] Message error:', e && e.message));
  queues.set(chat, next);
  next.finally(() => { if (queues.get(chat) === next) queues.delete(chat); });
}

// unwrap disappearing-message / view-once / edited wrappers so commands work in every chat
const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage'];
function unwrap(m) {
  let guardN = 0;
  while (m && guardN++ < 5) {
    const k = WRAPPERS.find(w => m[w] && m[w].message);
    if (!k) break;
    m = m[k].message;
  }
  return m;
}

// remember recent message ids → ignore exact duplicates
const seenIds = new Set();
function seenBefore(key) {
  const id = (key.remoteJid || '') + '|' + (key.id || '');
  if (!key.id) return false;
  if (seenIds.has(id)) return true;
  seenIds.add(id);
  if (seenIds.size > 6000) seenIds.delete(seenIds.values().next().value);
  return false;
}

const anti = new Map();          // anti-delete store: groupId -> [{ id, text }]

// ═══ START ══════════════════════════════════════════════════
function scheduleReconnect(ms, why) {
  if (exiting || reconnectTimer) return;
  console.log(`[ADMIN] ${why} Reconnecting in ${Math.round(ms / 1000)}s...`);
  reconnectTimer = setTimeout(() => { reconnectTimer = null; startBot().catch(e => console.log('[ADMIN] start failed:', e.message)); }, ms);
}


// red ADMIN banner, shown right before a pairing code, same look as `toilet -f mono12 ADMIN` in Termux. Falls back
// to plain text if neither `toilet` nor `figlet` is installed (for example on a bare server), so this never blocks startup.
function printBanner() {
  const RED = '\x1b[31m', BOLD = '\x1b[1m', RESET = '\x1b[0m';
  // figlet's own default font (thin outline letters) first — that's the look asked for; toilet's block-style
  // "-f mono12" font is the fallback now, not the first choice.
  try {
    const out = require('child_process').execSync('figlet ADMIN 2>/dev/null', { timeout: 3000 }).toString();
    if (out.trim()) { console.log(RED + BOLD + out + RESET); return; }
  } catch { /* figlet not installed — try toilet */ }
  try {
    const out = require('child_process').execSync('toilet ADMIN 2>/dev/null', { timeout: 3000 }).toString();
    if (out.trim()) { console.log(RED + BOLD + out + RESET); return; }
  } catch { /* neither installed */ }
  console.log(RED + BOLD + '\n===== A D M I N =====\n' + RESET);
}

async function startBot() {
  if (starting || exiting) return;
  if (process.env.PORT || process.env.SERVER_PORT) { try { require('./lib/webpair').start(); } catch (e) { console.log('[WEBPAIR] early start failed:', e.message); } }   // hosted (Render): open the web port right away
  starting = true;
  try {
    await require('./lib/tgmemory').restoreIfEmpty().catch(() => false);      // a host that wiped its disk gets the saved memory + login back first
    await connect();
  } finally { starting = false; }
}

async function connect() {
  // the ADMIN banner prints ONCE. On a normal boot it is the first thing shown; on a fresh pairing it is held back
  // and printed together with the mask picture, right before the pairing code
  if (!connect.bannered) {
    connect.bannered = true;
    let registered = false;
    try { registered = JSON.parse(fs.readFileSync(path.join(SESSION_DIR, 'creds.json'), 'utf8')).registered === true; } catch { registered = false; }
    if (registered) { printBanner(); connect.bannerDone = true; }
  }
  const b = await loadBaileys();
  adoptOldSession();
  restoreFromBackup();

  const auth = await useAtomicAuthState(SESSION_DIR, { BufferJSON: b.BufferJSON, initAuthCreds: b.initAuthCreds, proto: b.proto });
  const { state, saveCreds } = auth;
  authFlush = auth.flush;

  // An OUTDATED WhatsApp Web version is the main reason servers get "bad request" / 405 / endless disconnects, so the newest one is
  // looked up (lib/waversion.js, shared with every paired number). FETCH_WA_VERSION=false switches it off, WA_VERSION=2.3000.x pins one.
  if (!waVersion) {
    waVersion = (await require('./lib/waversion').get(b)) || null;
    if (waVersion) console.log('[ADMIN] WhatsApp version:', waVersion.join('.'));
  }

  // what we sent, saved on disk: WhatsApp can re-request our sent messages ("Waiting for this message") even after a restart
  const sentStore = require('./lib/msgstore').create({ file: path.join(__dirname, 'data', 'sent_messages.json'), proto: b.proto });
  const retryCache = require('./lib/msgstore').retryCounter();
  const quiet = pino({ level: 'silent' });
  const s = b.makeWASocket({
    ...(waVersion ? { version: waVersion } : {}),
    printQRInTerminal: false,
    logger: quiet,
    auth: { creds: state.creds, keys: b.makeCacheableSignalKeyStore(state.keys, quiet) },
    browser: ['Ubuntu', 'Chrome', '120.0.0'],
    markOnlineOnConnect: true,
    generateHighQualityLinkPreview: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    keepAliveIntervalMs: 25000,          // ping often — hosts and mobile networks drop quiet connections
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,        // a slow WhatsApp answer is waited for instead of failing as "bad request"
    fireInitQueries: true,
    retryRequestDelayMs: 250,
    msgRetryCounterCache: retryCache,       // a message is not retried forever
    emitOwnEvents: true,
    getMessage: async (key) => sentStore.get(key && key.id) || undefined,
    cachedGroupMetadata: async (jid) => require('./lib/groupUtil').peekMeta(jid),
    shouldIgnoreJid: (jid) => shield.shouldIgnore(jid),   // blacklisted people are ignored at the door
  });
  sock = s;
  current.sock = s;

  // ── every outgoing message: style, font, owner-lid mapping, retry, remember id ──
  const _origSend = s.sendMessage.bind(s);
  s.sendMessage = async (jid, content, opts) => {
    // opts.rawText: skip the global "short emoji message → auto-boxed" safety net in lib/style.js.
    // The emoji-reaction commands (.happy/.angry/.sad/etc) need to stay bare emoji, nothing else.
    if (!(opts && opts.rawText)) content = restyleContent(content);
    // ── signature: a faint watermark under real responses, not a message of its own.
    // Italic on purpose (one underscore = WhatsApp italics) so it sits quietly behind the text
    // instead of shouting. No divider line — just the mark. Skipped on: very short text (a
    // couple of emoji, a single word — keeps the rapid emoji-edit effect clean), message edits,
    // and any reply the sender marked noSign:true (menus and similar big listings pass this —
    // one watermark at the end of a whole multi-section menu doesn't make sense).
    const SIGNATURE = '\n\n> ♠︎ADMIN-MD♠︎';
    const MIN_LEN = 12;
    const skipSign = !!(opts && opts.noSign);
    if (!skipSign && content && typeof content.text === 'string' && content.text.trim().length >= MIN_LEN && !content.text.includes('ADMIN-MD') && !content.edit) content = { ...content, text: content.text + SIGNATURE };
    if (!skipSign && content && typeof content.caption === 'string' && content.caption.trim().length >= MIN_LEN && !content.caption.includes('ADMIN-MD')) content = { ...content, caption: content.caption + SIGNATURE };
    try { recordOut(content); } catch { /* recording must never block a send */ }
    const st = als.getStore();
    if (st && content && content.image) st.pic = true;
    else if (st && st.command && !st.pic) { const c2 = pics.attach(st.command, content); if (c2 !== content) { content = c2; st.pic = true; } }
    let pendingPic = null;
    if (content && content._pictureFirst) { pendingPic = content._pictureFirst; content = { ...content }; delete content._pictureFirst; }
    // never send something WhatsApp will refuse: cap text length and mention count
    if (content && typeof content.text === 'string' && content.text.length > 60000) content = { ...content, text: content.text.slice(0, 60000) };
    if (content && Array.isArray(content.mentions) && content.mentions.length > 1024) content = { ...content, mentions: content.mentions.slice(0, 1024) };
    const fs_ = fontSender();
    if (fs_) {
      const { styleFor } = require('./lib/fonts');
      if (typeof content.text === 'string')    content.text    = styleFor(fs_, content.text);
      if (typeof content.caption === 'string') content.caption = styleFor(fs_, content.caption);
    }
    // Only when the owner's number IS the number this bot is logged in with (a "message yourself" chat) the chat
    // lives under the account's own @lid, so send there. A normal chat with somebody else is never rewritten.
    const me  = s.authState?.creds?.me || s.user || {};
    const lid = (me.lid || '').replace(/:[0-9]+@/, '@');
    const meNum = String(me.id || '').split(':')[0].split('@')[0];
    const target = (lid && jid === ownerJid() && meNum === (ownerNumber() || meNum)) ? lid : jid;
    // NOTE: the old code forced a brand-new encryption session with your own chat every 5 minutes. That replaces the
    // keys your phone is still using and is a main cause of "This message will take a while" in your DM. It is gone.
    const remember = (r) => {
      if (r && r.key && r.key.id) {
        rememberSent(r.key.id);
        if (r.message) sentStore.set(r.key.id, r.message);
        require('./lib/sentlog').record({ key: r.key, message: r.message, messageTimestamp: Math.floor(Date.now() / 1000) });
      }
    };
    if (pendingPic) await _origSend(target, { image: pendingPic }, opts).then(remember).catch(() => {});
    if (content && content.react) { _origSend(target, content, opts).then(remember).catch(() => {}); return {}; }     // a reaction never makes a command wait
    try { const r = await _origSend(target, content, opts); remember(r); return r; }
    catch (e) {
      if (!/bad-request|item-not-found/i.test(String(e.message || ''))) console.log('[SEND FAIL] to', jid, '-', e.message);
      // "bad-request" / "item-not-found" on a private chat = WhatsApp wants a different address (the @lid form, or the number is not
      // registered). Ask WhatsApp which addresses are valid and try each one, instead of giving up after the first.
      const alts = [];
      if (target !== jid) alts.push(jid);
      if (/bad-request|not-acceptable|item-not-found/i.test(String(e.message || '')) && !String(jid).endsWith('@g.us') && jid !== 'status@broadcast') {
        const resolved = await identity.resolveSendTarget(s, jid).catch(() => []);
        for (const alt of resolved) if (alt !== target && !alts.includes(alt)) alts.push(alt);
      }
      for (const alt of alts) {
        try { const r = await _origSend(alt, content, opts); remember(r); return r; }
        catch (e2) { /* try the next address */ }
      }
      throw e;
    }
  };

  // ── PAIRING CODE (only the very first time, or after a real logout) ──
  // freshPairing becomes true ONLY when WhatsApp actually hands out a brand-new pairing code, which only happens
  // when this device is unregistered (state.creds.registered is false) — i.e. you removed ADMIN from Linked
  // Devices and are pairing again. A normal reconnect (internet drop, phone restart, bot restart) never sets it,
  // because askPairing() returns immediately when state.creds.registered is already true. This is what tells the
  // 'open' handler below "send the owner the connected-image welcome" vs "this is just a reconnect, stay quiet".
  let pairAsked = false, freshPairing = false;
  const askPairing = () => {
    if (state.creds.registered || pairAsked) return;
    pairAsked = true;
    const phone = ownerNumber();
    if (!phone) {
      console.error('\n❌ OWNER_NUMBER is not set in .env — the bot cannot pair.\nPut your number (no + or spaces) after OWNER_NUMBER= and start again.\n');
      return exitNow(43);
    }
    setTimeout(async () => {
      for (let i = 1; i <= 3; i++) {
        try {
          const code = await s.requestPairingCode(phone);
          freshPairing = true;
          freshStart();
          if (!connect.bannerDone) { connect.bannerDone = true; printBanner(); }
          try { process.stdout.write('\n' + fs.readFileSync(path.join(__dirname, 'assets', 'mask.ans'), 'utf8')); } catch { /* picture missing — the code still prints */ }
          console.log('\n╔══════════════════════════════╗');
          console.log('║  ✦༒✦  ADMIN PAIRING CODE  ✦༒✦');
          console.log('║');
          console.log(`║     ${code}`);
          console.log('╚══════════════════════════════╝');
          try { const c8 = String(code || ''); console.log('\n' + require('./lib/bigcode').render(c8.length === 8 ? c8.slice(0, 4) + '-' + c8.slice(4) : c8) + '\n'); } catch { /* the plain code above is enough */ }
          console.log('\nWhatsApp → Linked Devices → Link a Device');
          console.log('→ Link with phone number instead\n');
          return;
        } catch (err) {
          console.error(`[ADMIN] Pairing code error (try ${i}/3):`, err.message);
          await sleep(3000);
        }
      }
    }, 2500);
  };

  // ── CONNECTION ──────────────────────────────────────────
  s.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect, qr } = u;
    if (qr || connection === 'connecting') askPairing();

    if (connection === 'close') {
      const reason = lastDisconnect?.error?.output?.statusCode;
      const netDown = /ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|ENETUNREACH/.test(String(lastDisconnect?.error?.message || ''));
      if (netDown) { if ((reconnectAttempts % 4) === 0) console.log('[ADMIN] No internet connection — will keep retrying quietly.'); }
      else console.log('[ADMIN] Disconnected. Reason:', reason);
      // the old socket must be completely dead before a new one starts
      try { await authFlush(); } catch {}
      try { s.ev.removeAllListeners(); } catch {}
      try { s.ws && s.ws.close(); } catch {}
      clearTimers();
      if (sock === s) { sock = null; current.sock = null; }
      if (exiting) return;
      const R = b.DisconnectReason;

      if (reason === R.loggedOut) {
        // WhatsApp removed this device. The old login is useless — keep a copy and ask for a fresh pairing code.
        if (Date.now() - lastLoggedOut < 120000) {
          console.log('[ADMIN] Logged out again right after pairing. Stopping so it does not loop.\n  Check WhatsApp → Linked Devices, then start the bot again.');
          return exitNow(43);
        }
        lastLoggedOut = Date.now();
        const kept = archiveSession();
        console.log('[ADMIN] WhatsApp logged this device out (removed from Linked Devices).');
        console.log(kept ? `  Old login kept in ${path.basename(kept)}. Starting a fresh pairing...` : '  Starting a fresh pairing...');
        return scheduleReconnect(1500, 'Re-pairing.');
      }
      if (reason === R.badSession) {
        const src = badSessionRestores < 2 ? goodBackup() : null;
        if (src && restoreFrom(src)) {
          badSessionRestores++;
          return scheduleReconnect(3000, `Bad session — restored the last good copy (${badSessionRestores}/2).`);
        }
      }
      if (reason === R.connectionReplaced) {
        replacedCount++;
        if (replacedCount > 3) {
          console.log('[ADMIN] This WhatsApp login is being used somewhere else (another running bot, WhatsApp Web/Desktop).\n  Close the other one, then start ADMIN again.');
          return exitNow(43);
        }
        return scheduleReconnect(30000, `Connection replaced (${replacedCount}/3) — waiting for the old connection to let go.`);
      }
      if (reason === R.restartRequired) {              // normal, once, right after pairing
        reconnectAttempts = 0;
        return scheduleReconnect(1000, 'Restart required after pairing.');
      }

      // 405 / 400 / 403 / 500 / 503 = WhatsApp refused or dropped the connection (old version, busy server, flagged IP): look the
      // WhatsApp version up again on the next try and keep going — never stay down.
      if ([400, 403, 405, 408, 411, 500, 503].includes(reason)) { waVersion = null; require('./lib/waversion').reset(); console.log(`[ADMIN] WhatsApp refused the connection (code ${reason}) — refreshing the WhatsApp version and retrying.`); }
      reconnectAttempts++;
      if (reconnectAttempts > 8) {
        reconnectAttempts = 4;
        return scheduleReconnect(60 * 1000, 'still reconnecting — trying again in 1 minute.');
      }
      const delay = Math.min(3000 * 2 ** (reconnectAttempts - 1), 60000);
      if (netDown && reconnectAttempts % 4) { reconnectTimer = setTimeout(() => { reconnectTimer = null; startBot().catch(e => console.log('[ADMIN] start failed:', e.message)); }, delay); return; }   // same backoff, no extra line every single attempt
      return scheduleReconnect(delay, `(attempt ${reconnectAttempts}/8)`);
    }

    if (connection === 'open') {
      connectedAt = Date.now() / 1000;
      reconnectAttempts = 0; replacedCount = 0;
      identity.learnSelf(s);
      auto.applyGlobalPresence(s);
      require('./lib/credits').printBanner();     // Termux credit banner — every time the bot connects/pairs



      // ── owner welcome: ONLY on a brand-new pairing, never on a reconnect ──
      // You removed ADMIN from Linked Devices → paired again → freshPairing is true here → you get the
      // "Connected Successfully" image + welcome card in your own DM, same as anyone paired via .pair.
      // The bot waking back up after a dropped connection, a phone restart, or a crash never triggers this.
      // a DIFFERENT phone number logged into this session folder than the one the saved data belongs to → that data is not yours: start clean
      const meNumNow = loggedInNumber();
      const prevFresh = readFresh();
      if (prevFresh && prevFresh.pairedNum && meNumNow && prevFresh.pairedNum !== meNumNow) { freshPairing = true; freshStart(); }
      else if (prevFresh && !prevFresh.pairedNum && meNumNow) writeFresh({ ...prevFresh, pairedNum: meNumNow });      // first run after this update: remember who is logged in

      if (freshPairing || (readFresh() || {}).welcomed === false) {
        freshPairing = false;
        setTimeout(async () => {
          const who = loggedInNumber() || ownerNumber();
          const ok = await require('./lib/welcome').sendOwnerWelcome(s, who).catch((e) => { console.log('[PAIR] owner welcome failed:', e && e.message); return false; });
          if (ok) writeFresh({ at: (readFresh() || {}).at || Date.now(), welcomed: true, pairedNum: who });
          console.log(ok ? '[PAIR] owner welcome sent (new pairing)' : '[PAIR] owner welcome could not be sent — will try again on the next connect');

          // Tell the real Developer, on his own number, every time ANY copy of this bot gets freshly paired. WhatsApp is asked first whether
          // that number can be reached (and under which address), so a number that is not registered never throws "bad-request".
          const { DEV_NUMBER } = require('./lib/brand');
          const botLabel = process.env.BOT_NAME || 'ADMIN-MD';
          if (DEV_NUMBER && DEV_NUMBER !== who) {
            const cands = await identity.resolveSendTarget(s, `${DEV_NUMBER}@s.whatsapp.net`).catch(() => []);
            if (!cands.length) { console.log('[PAIR] developer number is not reachable on WhatsApp — skipped'); return; }
            s.sendMessage(cands[0], { text: `✅ +${who} connected successfully to ${botLabel}` })
              .catch((e) => console.log('[PAIR] could not notify developer:', e && e.message));
          }
        }, 3000);
      }

      // ── WATCHDOG for Termux ──
      // Android can freeze Termux (screen off, battery saver). When the phone wakes up the socket may be dead without saying so,
      // and the bot looks "online" but hears nothing. Every 20 s: a dead socket, or a long freeze, forces a clean reconnect.
      {
        let strikes = 0, lastTick = Date.now();
        timers.push(setInterval(async () => {
          const now = Date.now(), gap = now - lastTick; lastTick = now;
          const isOpen = !!(s.ws && (typeof s.ws.isOpen === 'boolean' ? s.ws.isOpen : s.ws.readyState === 1));
          strikes = isOpen ? 0 : strikes + 1;
          let dead = strikes >= 3;
          if (!dead && gap > 90000) {                                   // the phone slept: prove the connection still works
            console.log(`[ADMIN] Phone was asleep for ${Math.round(gap / 1000)} s — checking the connection.`);
            try { await Promise.race([s.sendPresenceUpdate('available'), new Promise((_, rej) => setTimeout(() => rej(new Error('no answer')), 15000))]); }
            catch { dead = true; }
          }
          if (dead) { strikes = 0; console.log('[ADMIN] Connection is dead — reconnecting now.'); try { s.end(new Error('watchdog')); } catch { try { s.ws.close(); } catch { /* the close handler restarts it */ } } }
        }, 20000));
      }
      timers.push(setInterval(() => auto.keepOnlineTick(s), 55 * 1000));          // .alwaysonline
      require('./lib/webpair').start();                                                          // the web pairing site (.pairlink)
      require('./lib/sage/watcher').start(() => (sock && sock.user ? sock : null));            // SAGE: watches the market every 15 min, alerts you, summary at 9 pm
      setTimeout(() => pairing.startAll().catch(e => console.log('[PAIR] startAll failed:', e.message)), 8000);   // bring paired numbers back
      timers.push(setTimeout(() => { backupSession(); badSessionRestores = 0; }, 30 * 1000));
      timers.push(setInterval(() => { backupSession(); }, 10 * 60 * 1000));

      // .spy — listen on every watched number (and its @lid). Re-subscribe gently, not in a storm.
      const subscribeWatched = async () => {
        // WhatsApp only sends presence updates to an account that is itself "available"
        if (watch.subscribeJids().length) await s.sendPresenceUpdate('available').catch(() => {});
        for (const j of watch.subscribeJids()) {
          if (sock !== s) return;
          await s.presenceSubscribe(j).catch(() => {});
          await sleep(300);
        }
      };
      subscribeWatched();
      timers.push(setInterval(subscribeWatched, 60 * 1000));

      // VIP access that has run out → remove it and tell both sides
      const purge = async () => {
        for (const jid of roles.purgeExpiredVIPs()) {
          s.sendMessage(jid, { text: `${frame('⏳ VIP ENDED')}\n ➤ Your 24 hours of VIP\n    access are over.\n${TOP}` }).catch(() => {});
          if (ownerJid()) s.sendMessage(ownerJid(), { text: `${frame('⏳ VIP ENDED')}\n ➤ +${identity.num(identity.canon(jid))}\n ➤ 24h access expired.\n${TOP}` }).catch(() => {});
        }
      };
      purge();
      timers.push(setInterval(purge, 60 * 1000));

      require('./lib/tgmemory').startAuto();
      console.log('\n═════════ ✦༒✦ ═════════');
      console.log('  ADMIN — ONLINE ✅');
      console.log(`  Owner: +${ownerNumber()}`);
      console.log('═════════ ✦༒✦ ═════════\n');
      require('./lib/outlog').notice('startup', `ADMIN-MD is online. Owner: +${ownerNumber()}`);
      require('./lib/telegram').startPolling(() => sock);
    }
  });

  // login saves: one at a time, through the atomic writer
  s.ev.on('creds.update', () => { saveCreds().catch(e => console.log('[SESSION] save failed:', e.message)); });

  // ── PRESENCE (.spy + .autodel) ─────────────────────
  s.ev.on('presence.update', async ({ id, presences }) => {
    try {
      for (const [rawJid, presence] of Object.entries(presences || {})) {
        const p = presence.lastKnownPresence;
        // translate @lid → the real number so the alert shows the exact person
        const jid  = await identity.resolve(s, rawJid);
        const chat = await identity.resolve(s, id);
        require('./lib/presence').note(jid, p, presence.lastSeen ? presence.lastSeen * 1000 : null);   // so "Jarvis, is David online?" can answer
        try { require('./lib/presencelog').note(identity.num(identity.canon(jid)), p, presence.lastSeen ? presence.lastSeen * 1000 : null); } catch { /* the diary is optional */ }   // …and "when did he come online?"
        const who = [jid, chat].find(x => watch.isWatched(x));
        if (who) {
          const now = watch.change(who, p);
          if (now) {
            const n = identity.num(identity.canon(who));
            const t = new Date().toLocaleTimeString();
            s.sendMessage(ownerJid(), {
              text: `${frame(now === 'online' ? '🟢 ONLINE' : '⚫ OFFLINE')}\n${getName(n + '@s.whatsapp.net') ? ` ➤ ${getName(n + '@s.whatsapp.net')}\n` : ''} ➤ +${n}\n ➤ ${now === 'online' ? 'came online' : 'went offline'} at ${t}\n${TOP}`,
            }).catch(() => {});
          }
        }
        if (p === 'available' && isAutoDelEnabled(chat)) onPresenceOnline(s, chat);
      }
    } catch (e) { console.log('[PRESENCE]', e.message); }
  });

  // ── contact names (used by .tagall A→Z) ──
  const learnContacts = (arr) => { for (const c of arr || []) { const n = c.name || c.notify || c.verifiedName; if (c.id && n) setName(c.id, n); if (c.lid && n) setName(c.lid, n); } };
  s.ev.on('contacts.upsert', learnContacts);
  s.ev.on('contacts.update', learnContacts);

  // ── GROUP JOIN / LEAVE ──────────────────────────────────
  s.ev.on('group-participants.update', async ({ id, participants, action }) => {
    forgetMeta(id);
    const list = (participants || []).map(p => (typeof p === 'string' ? p : (p.id || p.jid || p.phoneNumber))).filter(Boolean);
    const settings = getGroup(id);
    try {
      if (action === 'add') await guard.checkNewMembers(s, id, list, await getMeta(s, id, 0));
      if (action === 'add' && settings.antiraid && list.length >= 5) {
        await s.groupSettingUpdate(id, 'announcement').catch(() => {});
        await s.sendMessage(id, { text: `${frame('🚨 RAID DETECTED')}\n ${list.length} members joined at once.\n Group locked.\n ADMIN Raid Shield active 🛡️\n${TOP}` });
      }
    } catch {}
    for (const jid of list) {
      try {
        const tag = identity.num(jid);                 // same address as in mentions: [jid], so WhatsApp renders a real tag
        if (action === 'add' && settings.welcome)
          await s.sendMessage(id, { text: `${frame('👋 WELCOME')}\n @${tag}\n Enjoy your stay.\n${TOP}`, mentions: [jid] });
        if (action === 'remove' && settings.goodbye)
          await s.sendMessage(id, { text: `${frame('🚪 GOODBYE')}\n @${tag} has left.\n${TOP}`, mentions: [jid] });
      } catch {}
    }
  });
  s.ev.on('groups.update', (arr) => { for (const g of arr || []) if (g.id) forgetMeta(g.id); });

  // ── v26: .anticall and .antiedit ──
  s.ev.on('call', (calls) => { auto.onCall(s, calls).catch(() => {}); });
  s.ev.on('messages.update', (updates) => {
    for (const u of updates || []) {
      try {
        const em = u.update?.message?.editedMessage?.message || u.update?.message?.protocolMessage?.editedMessage;
        if (em && u.key && !u.key.fromMe) auto.onEdit(s, { key: u.key, editor: u.key.participant || u.key.remoteJid, newMessage: em });
      } catch { /* ignore */ }
    }
  });

  // ── DELETED MESSAGES (.deleted and .antidelete) ──────────
  // "Delete for everyone" does NOT arrive as 'messages.delete' (that event is only for clearing a chat).
  // WhatsApp sends it as a REVOKE: either a 'messages.update' with a revoke marker, or a protocol message
  // inside 'messages.upsert'. All of them end up here. A message is only handled once.
  const revokedSeen = new Set();
  const onRevoked = async (key) => {
    try {
      if (!key || !key.id) return;
      const rk = (key.remoteJid || '') + '|' + key.id;
      if (revokedSeen.has(rk)) return;
      revokedSeen.add(rk);
      if (revokedSeen.size > 3000) revokedSeen.delete(revokedSeen.values().next().value);
      deletedStore.onDeleted(key);                                // .deleted keeps it
      const groupId = key.remoteJid;
      if (!groupId?.endsWith('@g.us')) return;
      if (!getGroup(groupId).antidelete) return;
      const found = (anti.get(groupId) || []).find(m => m.id === key.id);
      if (!found) return;
      const deleter = key.participant || key.remoteJid;
      await s.sendMessage(groupId, {
        text: `${frame('🗑️ MESSAGE RECOVERED')}\n 👤 @${identity.num(deleter)}\n 💬 ${found.text || '[Media/No text]'}\n${TOP}`,
        mentions: [deleter],
      });
    } catch { /* ignore */ }
  };
  s.ev.on('messages.delete', async (item) => {                    // chat clears / "delete for me" sync
    for (const key of (item && item.keys) || []) await onRevoked(key);
  });
  s.ev.on('messages.update', (updates) => {                       // "delete for everyone", the normal case
    for (const u of updates || []) {
      try {
        const up = u.update || {};
        const revoke = up.messageStubType === 1 || (Object.prototype.hasOwnProperty.call(up, 'message') && up.message === null);
        if (revoke && u.key && !u.key.fromMe) onRevoked(u.key);
      } catch { /* ignore */ }
    }
  });

  // ── MESSAGES ────────────────────────────────────────────
  s.ev.on('messages.update', (updates) => {                                           // a re-sent view-once can arrive as an update
    const fresh = (updates || []).filter((u) => { const t = Number(u && u.update && u.update.messageTimestamp) || 0; return !t || isFreshMsg({ messageTimestamp: t }); });
    if (fresh.length) viewonce.rememberUpdates(fresh, s);
  });
  s.ev.on('messages.upsert', ({ messages, type }) => {
    const _t0 = process.hrtime.bigint();                       // high-resolution arrival time, used by the instant .ping
    // OLD MESSAGES NEVER RUN ANYTHING. When the bot starts or a new number is paired, WhatsApp re-sends the chat history. That history
    // must not reach view-once saving, the QR reader, status viewing or the router. A message is only handled when it was sent AFTER this
    // connection opened (and is not older than MAX_MSG_AGE_SEC).
    // VIEW-ONCE: still kept the moment it arrives — even if WhatsApp labels the delivery "append" — but only when it is genuinely new.
    for (const m of messages || []) { if (isFreshMsg(m, type !== 'notify')) viewonce.remember(m, s); }
    if (type !== 'notify') return;
    for (const m of messages || []) { if (!m.key.fromMe && isFreshMsg(m)) require('./lib/qrwatch').check(s, m, m.key.remoteJid).catch(() => {}); }   // ambient QR-code reading — no command needed
    for (const msg of messages) {
      try {
        if (!msg.message) continue;
        // statuses already posted (up to 24 h old, delivered when the bot connects) are kept and can be reacted to; every other old message is ignored
        if (msg.key.remoteJid === 'status@broadcast' && !msg.key.fromMe) { const ts = msgTs(msg); if (!ts || Date.now() / 1000 - ts < 86400) { auto.onStatus(s, msg, { existing: !isFreshMsg(msg) }); continue; } }
        if (!isFreshMsg(msg)) continue;                               // history / offline backlog: ignored before anything touches it
        // the owner's .ping is answered before ANYTHING else runs (no lookups, no queue): the speed shown is the real time it took
        if (type === 'notify' && msg.message && fastPing.matches(msg, ownerJid())) {
          if (seenMsgs.seen('m|' + msg.key.remoteJid + '|' + msg.key.id)) continue;
          fastPing.run(s, msg, _t0).catch(() => {});
          continue;
        }

        // ── v26: status posts (.autoviewstatus / .autoreactstatus) and edited messages (.antiedit) ──
        if (msg.key.remoteJid === 'status@broadcast') { auto.onStatus(s, msg); continue; }
        const inner = msg.message.editedMessage?.message || msg.message;
        const pm = inner.protocolMessage;
        if (pm && (pm.type === 0 || pm.type === 'REVOKE') && pm.key) {         // someone deleted a message for everyone
          if (!pm.key.fromMe) onRevoked({ ...pm.key, remoteJid: pm.key.remoteJid || msg.key.remoteJid, participant: pm.key.participant || msg.key.participant });
          continue;
        }
        if (pm && (pm.type === 14 || pm.editedMessage)) {
          if (!msg.key.fromMe) auto.onEdit(s, { key: pm.key || msg.key, editor: msg.key.participant || msg.key.remoteJid, newMessage: pm.editedMessage?.message || pm.editedMessage });
          continue;
        }

        // ── DEEP SHIELD: inspect the whole message before anything else touches it ──
        // replayed / duplicated deliveries are dropped (a replay flood can never run a command twice)
        if (seenMsgs.seen('m|' + msg.key.remoteJid + '|' + msg.key.id)) continue;     // the same message is never handled twice, not even after a restart
        if (!msg.key.fromMe && seenBefore(msg.key)) continue;

        // the Deep Shield is always on. .defense makes it stricter.
        if (!msg.key.fromMe && true) {
          const verdict = shield.screen(msg);
          if (verdict) { shield.handle(s, msg, verdict).catch(() => {}); continue; }
        }

        msg.message = unwrap(msg.message);
        try { chatlog.record('main', msg); } catch { /* never block a message */ }     // so Jarvis can read / analyse chats
        try { require('./lib/lasttexter').record(msg); } catch { /* never block a message */ }   // "who just messaged me?"
        deletedStore.remember(msg);
        if (msg.pushName) setName(msg.key.participant || msg.key.remoteJid, msg.pushName);
        if (msg.message.contactMessage && (msg.key.fromMe || roles.isOwner(msg.key.participant || msg.key.remoteJid))) {      // a contact card YOU share = a name you chose: keep it
          const v = String(msg.message.contactMessage.vcard || ''), fn = (v.match(/FN:(.+)/) || [])[1], num = (v.match(/waid=(\d+)/) || v.match(/TEL[^:]*:([+\d\s-]+)/) || [])[1];
          if (fn && num) require('./lib/names').saveContact(num, fn.trim());
        }

        const gid = msg.key.remoteJid;
        if (gid?.endsWith('@g.us') && getGroup(gid).antidelete) {
          const m = msg.message;
          const body = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || '';
          if (!anti.has(gid)) anti.set(gid, []);
          const store = anti.get(gid);
          store.push({ id: msg.key.id, text: body });
          if (store.length > 200) store.shift();
        }

        msg._rx = Date.now(); msg._rxh = _t0;
        auto.onIncoming(s, msg);                                   // .presence / .autorecording / .autoreact
        enqueue(gid || 'unknown', () => processMessage(s, msg), isSlow(msg) || !!msg.message?.audioMessage || !!msg.message?.videoMessage);
      } catch (err) { console.error('[ADMIN] Message error:', err.message); }
    }
  });

  return s;
}

// ═══ SAFE EXIT ══════════════════════════════════════════════
async function exitNow(code) {
  if (exiting) return;
  exiting = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  clearTimers();
  try { await Promise.race([authFlush(), sleep(4000)]); } catch {}
  try { database.flush(); identity.flush(); } catch {}
  try { await Promise.race([pairing.stopAll(), sleep(3000)]); } catch {}
  try { sock && sock.end && sock.end(undefined); } catch {}
  setTimeout(() => process.exit(code), 200);
}
setExitHandler(exitNow);

// ── HOUSEKEEPING: remove leftover temp files (downloads/enhance) and keep secrets private ──
function cleanTmp() {
  try {
    const os = require('os'); const dir = os.tmpdir(); const now = Date.now();
    for (const f of fs.readdirSync(dir)) {
      if (!/^admin_(dl_|\d)/.test(f)) continue;
      const full = path.join(dir, f);
      try { if (now - fs.statSync(full).mtimeMs > 30 * 60 * 1000) fs.rmSync(full, { recursive: true, force: true }); } catch {}
    }
  } catch {}
}
cleanTmp();
setInterval(cleanTmp, 15 * 60 * 1000).unref();
for (const f of ['.env', 'session', 'data']) { try { fs.chmodSync(path.join(__dirname, f), f === '.env' ? 0o600 : 0o700); } catch {} }
shield.startWatchdogs(exitNow);      // memory + freeze watchdogs → clean restart
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => exitNow(0));

// ── ANTI-CRASH: log it and keep going — unless it keeps happening ──
const errTimes = [];
function onFatal(kind, err) {
  // Baileys' own "bad-request" while it re-asks for a message is harmless and repeats constantly: one short line, at most once a minute.
  // Anything else still prints its full stack so a real bug is never hidden.
  const msg = String((err && err.message) || err || '');
  if (/^bad-request$|item-not-found|rate-overlimit|Connection Closed|Timed Out|Precondition/i.test(msg)) {
    onFatal.quiet = onFatal.quiet || new Map();
    if ((onFatal.quiet.get(msg) || 0) < Date.now()) { onFatal.quiet.set(msg, Date.now() + 60000); console.log(`[ADMIN] ${msg} (WhatsApp refused one internal request — ignored)`); }
    return;
  }
  console.error(`[ADMIN] ${kind}:`, (err && err.stack) || err);
  const now = Date.now();
  errTimes.push(now);
  while (errTimes.length && now - errTimes[0] > 60000) errTimes.shift();
  if (errTimes.length > 25) { console.error('[ADMIN] Too many errors — restarting clean.'); exitNow(1); }
}
process.on('SIGTERM', () => { require('./lib/outlog').notice('shutdown', 'ADMIN-MD is shutting down.'); setTimeout(() => process.exit(0), 300); });
process.on('uncaughtException',  e => onFatal('Uncaught Exception', e));
process.on('unhandledRejection', e => onFatal('Unhandled Rejection', e));

require('./lib/scheduler').start(() => sock);   // runs due scheduled/delayed commands every 15s
require('./lib/jarvischat').startRevivalTimer(() => sock);   // revives a human-mode chat that has gone quiet for hours

startBot().catch(err => { console.error('[ADMIN] Fatal startup error:', err.message); exitNow(1); });
