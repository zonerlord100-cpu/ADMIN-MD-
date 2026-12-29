// lib/router.js — decides what every incoming message means and who may run it.
'use strict';
const identity = require('./identity');
const { isOwner, isCoOwner, isPaired, isVIP, isAuthorized, isBlacklisted, normaliseJid } = require('./roles');
const settings = require('./settings');
const { getGroup, getAutoReply, trackActivity, isDefenseActive, isBankiaActive, isAutoDelEnabled, getBotMode } = require('./database');
const { isCrashAttempt, isFloodAttack, handleThreat } = require('./bankia');
const { isAwake, resetTimer } = require('./wake');
const { trackMessage, onReply } = require('./autodel');
const { handleADMIN, handleDOMAINEXPANSION, handleBANKAI, handleALLMIGHTYPUSH, handleSUKUNA, handleHOLLOWPURPLE, handleSilentReact } = require('./triggers');
const { frame, TOP } = require('./style');
const { isDmOff } = require('./dmoff');
const { takeNumber } = require('./phone');
const { als, wasSentByBot } = require('./context');
const { getMeta } = require('./groupUtil');
const guard = require('./guard');
const limiter = require('./limiter');
const plugins = require('./plugins');
const pics = require('./pics');
const jarvis = require('./jarvis');
const sage = require('./sage');

const { menuCommand, allMenuCommand, groupMenuCommand, MENU_COMMANDS } = require('../commands/menu');
const { handleOwnerCommand }                     = require('../commands/owner/index');
const { handleGroupCommand }                     = require('../commands/group/index');
const { handleAICommand, checkMarriageResponse } = require('../commands/ai/index');
const { handleGameCommand, hasActiveGame }       = require('../commands/games/index');
const { handleToolCommand }                      = require('../commands/tools/index');
const { handleStealthCommand }                   = require('../commands/stealth/index');
const { handleProtectionCommand }                = require('../commands/protection/index');
const { handleMediaCommand }                     = require('../commands/media/index');
const { handleMainCommand }                      = require('../commands/main/index');
const { handleDownloadCommand }                  = require('../commands/download/index');
const { handleSearchCommand }                    = require('../commands/search/index');
const { handleUtilityCommand }                   = require('../commands/utility/index');
const { handleGroupxCommand }                    = require('../commands/groupx/index');
const { handleOwnerxCommand, OWNERX }            = require('../commands/ownerx/index');
const { handleFunCommand }                       = require('../commands/fun/index');

const SPAM_CMD_DELAY_MS = 50, SPAM_CMD_MAX = 100;
// every command name the menu knows, minus one-word replies that people say in normal conversation
const NO_PREFIX_NEVER = new Set(['stop', 'cancel', 'start', 'end', 'join', 'leave', 'on', 'off', 'yes', 'no', 'ok', 'okay', 'hi', 'hello', 'hey', 'ai', 'help', 'test', 'done', 'next', 'back', 'bet', 'play', 'say', 'game', 'new', 'reset', 'restart', 'mute', 'unmute', 'kick', 'ban', 'add', 'block']);
let _noPrefix = null;
function noPrefixSet() {
  if (_noPrefix) return _noPrefix;
  try {
    const m = require('../commands/menu');
    const names = new Set([...m.BLOCKS.flatMap((b) => b.cmds), ...Object.keys(m.MENU_COMMANDS), 'menu', 'allmenu', 'owner', 'ping']);
    _noPrefix = new Set([...names].filter((n) => /^[a-z][a-z0-9]{1,19}$/.test(n) && !NO_PREFIX_NEVER.has(n)));
  } catch { _noPrefix = new Set(); }
  return _noPrefix;
}


// things a PAIRED person may not do (they change the whole bot, other people's roles, or use YOUR connection)
const PAIRED_BLOCKED = new Set([
  'restart', 'shutdown', 'broadcast', 'addco', 'removeco', 'listco', 'addvip', 'removevip', 'listvip', 'block', 'unblock',
  'public', 'private', 'wake', 'dmoff', 'dmon', 'mute', 'unmute', 'spam', 'setreply', 'delreply', 'commandlog', 'deleted',
  'stats', 'botinfo', 'defense', 'attacklog', 'schedule', 'reminder', 'autodel', 'spy',
  'pair', 'pairlink', 'weblink', 'listpair', 'unpair', 'settings', 'setprefix', 'draft', 'presence', 'alwaysonline', 'anticall', 'antiedit', 'autoviewstatus',
  'autoreactstatus', 'autorecording', 'autoreact', 'listban', 'cid', 'setmenuimg', 'delmenuimg',
  'wakegate', 'rolereact', 'viplog', 'denyalert', 'triggers', 'autoreply', 'aitest', 'telegramid',
]);

// owner-only abilities: nobody but the owner number (lib/brand.js) can trigger these, on any deployment
const HARD_OWNER = new Set([...PAIRED_BLOCKED, 'eval', 'exec', 'sudo', 'setowner', 'ghost', 'oracle', 'gojo', 'send', 'spam', 'sethook', 'update', 'getsession', 'resetsession', 'telegramid', 'tgmemory', 'jarvis']);
const ownerNum = () => (process.env.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
const getOwnerJid = () => (ownerNum() ? ownerNum() + '@s.whatsapp.net' : null);

const commandLog = [];
function logCommand(sender, command, chat) {
  const e = { sender, command, chat, time: new Date().toLocaleString() };
  commandLog.unshift(e);
  if (commandLog.length > 100) commandLog.pop();
  return e;
}

const warnedAt = new Map();   // sender -> last time the owner was told about an unauthorized command

const textOf = (m) => (
  m?.conversation || m?.extendedTextMessage?.text || m?.imageMessage?.caption ||
  m?.videoMessage?.caption || m?.documentMessage?.caption || ''
).trim();

// opts.as = run this message as that person (used by .send <number> .command and by Jarvis)
// opts.viaJarvis = Jarvis already checked that this person may run this command
async function processMessage(sock, msg, opts = {}) {
  if (!msg.message) return;
  const PREFIX = settings.getPrefix();
  const session = als.getStore()?.session || null;       // set when this message came from a PAIRED number's own connection
  const from = msg.key.remoteJid;
  if (!from || from === 'status@broadcast' || from.endsWith('@broadcast') || from.endsWith('@newsletter')) return;
  if (msg.key.fromMe && wasSentByBot(msg.key.id)) return;        // never answer our own messages
  try { if (msg.key.fromMe && !from.endsWith('@g.us')) require('./jarvischat').onOwnerMessage(msg, from); } catch { /* ignore */ }   // the owner typed in a chat Jarvis was handling → Jarvis stops

  const isGroup = from.endsWith('@g.us');
  const OWNER_JID = session ? session.jid : getOwnerJid();     // on a paired connection, "my chat" is the paired person's own chat

  const rawSender = opts.as || (msg.key.fromMe ? OWNER_JID
    : (isGroup ? normaliseJid(msg.key.participant || from) : from));
  if (!rawSender) return;

  // one identity per person: real number whenever WhatsApp lets us know it
  const senderJid = (opts.as || msg.key.fromMe) ? rawSender
    : await identity.resolve(sock, rawSender, msg.key.participantAlt, msg.key.remoteJidAlt);

  // fromMe with no session = this is the bot's OWN account messaging itself (the normal way to
  // command a self-bot: "Message Yourself"). That is always allowed — no owner check needed,
  // it can only ever be the account this bot is logged into. fromMe WITH a session means a
  // PAIRED number's own separate connection; that one is only let through if isPaired() confirms
  // the pairing is still valid. (isOwner() must NOT gate this — isOwner() is now the fixed
  // Developer check, and the deploying account is usually not the Developer.)
  if (msg.key.fromMe && session && !isPaired(senderJid)) return;

  let body = textOf(msg.message);
  // ── NO-PREFIX COMMANDS (owner only): when the WHOLE message is exactly a command name — "menu", "slap", "owner" —
  //    it runs as if it had the prefix. Sentences ("menu please") are never touched, and common one-word replies
  //    ("stop", "yes", "ok", "cancel"...) are never treated as commands.
  if (body && !body.startsWith(PREFIX) && isOwner(senderJid)) {
    const w = body.trim().toLowerCase();
    if (/^[a-z][a-z0-9]{1,19}$/.test(w) && noPrefixSet().has(w)) body = PREFIX + w;
  }
  const bodyUpper = body.toUpperCase();

  if (isBlacklisted(senderJid)) return;
  if (!isGroup && !msg.key.fromMe && !isOwner(senderJid) && [senderJid, from, msg.key.remoteJidAlt].some(j => j && isDmOff(j))) return;

  // ── .mute: this chat is muted — the bot says nothing in it until .unmute (the owner can still use .mute .unmute .wow .save here) ──
  if (!isGroup && [from, msg.key.remoteJidAlt].some(j => j && isDmOff(j))) {
    const name = body.startsWith(PREFIX) ? body.slice(PREFIX.length).trim().split(/\s+/)[0].toLowerCase() : '';
    if (!isOwner(senderJid) || !['mute', 'unmute', 'wow', 'save'].includes(name)) return;
  }

  // ── DEFENSE / BANKAI ──  (the crash filter is ALWAYS on; the flood counter is extra-strict in defense mode)
  if (!isOwner(senderJid) && !isCoOwner(senderJid) && isCrashAttempt(body)) { await handleThreat(sock, msg, senderJid, from, OWNER_JID || from, 'CRASH_ATTEMPT').catch(() => {}); return; }
  if (isDefenseActive() || isBankiaActive()) {
    if (!isOwner(senderJid) && !isCoOwner(senderJid) && isFloodAttack(senderJid)) {
      await handleThreat(sock, msg, senderJid, from, OWNER_JID || from, 'FLOOD_ATTACK').catch(() => {}); return;
    }
  }

  // ── AUTO-DELETE: they replied, so cancel the deletion ──
  if (!isGroup && !msg.key.fromMe && [from, msg.key.remoteJidAlt, senderJid].some(j => j && isAutoDelEnabled(j))) {
    if (!isOwner(senderJid) && !isCoOwner(senderJid)) onReply(from);
  }

  trackActivity(senderJid, isGroup ? from : null);

  // ── GROUP PROTECTION (.antilink .antiswear .antispam …) ──
  let meta = null;
  if (isGroup && guard.isActive(from)) {
    meta = await getMeta(sock, from);
    if (await guard.checkMessage(sock, msg, from, senderJid, body, meta).catch(() => false)) return;
  }

  if (isGroup && body && getGroup(from).autohype && Math.random() < 0.08) {
    const e = ['🔥', '🚀', '💯', '⚡', '🎉', '⭐'][Math.floor(Math.random() * 6)];
    sock.sendMessage(from, { react: { text: e, key: msg.key } }).catch(() => {});
  }

  // Ghost jumping in unprompted — only in a group that turned .ghostrandom on, and rarely.
  if (isGroup && body && getGroup(from).ghostrandom && !body.startsWith(PREFIX) && Math.random() < 0.04) {
    require('./ghost').randomChime(sock, from, body).catch(() => {});
  }

  // ── AUTO REPLY ──
  const autoReplies = getAutoReply();
  const rk = body.toLowerCase();
  if (settings.state('autoreply') && Object.prototype.hasOwnProperty.call(autoReplies, rk) && typeof autoReplies[rk] === 'string') {
    await sock.sendMessage(from, { text: autoReplies[rk] }).catch(() => {});
    return;
  }

  // ── TRIGGERS (no prefix) ──
  const trig = (bodyUpper === 'ADMIN' || settings.state('triggers'))
    ? { ADMIN: handleADMIN, DOMAINEXPANSION: handleDOMAINEXPANSION, ALLMIGHTYPUSH: handleALLMIGHTYPUSH, BANKAI: handleBANKAI,
        'I FORBID YOU': handleSUKUNA, 'HOLLOW PURPLE': handleHOLLOWPURPLE }[bodyUpper] : null;
  if (trig) { await trig(sock, msg, from, senderJid).catch(e => console.log('[TRIGGER FAIL]', bodyUpper, '-', e.message)); return; }

  // ── .marry accept / decline (continuation of a running command) ──
  const lower = body.toLowerCase();
  if (lower === 'accept' || lower === 'decline') {
    if (await checkMarriageResponse(sock, msg, from, senderJid, body).catch(() => false)) return;
  }

  // Jarvis is chatting with this person on the owner's behalf: he answers them (text, voice note or picture)
  if (!isGroup && !msg.key.fromMe && !isOwner(senderJid) && !body.startsWith(PREFIX) && require('./jarvischat').active(from)) {
    if (require('./jarvischat').onIncoming(sock, msg, from, body)) return;
  }

  // a VOICE NOTE that says "Jarvis" / "Sage" is heard and answered (Jarvis answers in voice)
  if (!body.startsWith(PREFIX) && msg.message && msg.message.audioMessage) {
    if (await require('./jarvismedia').onVoice(sock, msg, from, senderJid, { jarvis, sage }).catch(e => { console.log('[VOICE] failed:', e.message); return false; })) return;
  }

  // SAGE (the trading brain): "Sage, analyze Gold" — owner / co-owner / VIP / paired always; everyone else only when the bot is PUBLIC
  if (!body.startsWith(PREFIX) && sage.matches(msg, senderJid)) {
    if (await sage.handle(sock, msg, from, senderJid).catch(e => { console.log('[SAGE] failed:', e.message); return true; })) return;
  }

  // Jarvis: any message with his name in it (owner / co-owner / VIP always; everyone else only when the bot is PUBLIC)
  if (!body.startsWith(PREFIX) && jarvis.matches(msg, senderJid)) {
    if (await jarvis.handle(sock, msg, from, senderJid).catch(e => { console.log('[JARVIS] failed:', e.message); return true; })) return;
  }

  // APK ADMIN — plain keyword (not a "." command). Sends a link to a harmless prank page; nothing it does is real.
  // Matches "apk admin", "apkadmin" or "apk-admin" loosely (phone autocorrect/spacing shouldn't break this).
  if (!body.startsWith(PREFIX) && /^apk[\s_-]*admin[!.?]?$/i.test(body.trim())) {
    try {
      const webpair = require('./webpair');
      const pics = require('./pics');
      const dp = pics.buffer('webbug_dp.jpg');
      const ownerNow = isOwner(senderJid);
      const caption = ownerNow ? `📲 *APK ADMIN*\n\n${webpair.ownerBugUrl()}` : `📲 *APK ADMIN*\n\n${webpair.bugUrl()}\n\n_Just for fun._`;
      await sock.sendMessage(from, dp ? { image: dp, caption } : { text: caption });
    } catch (e) {
      console.log('[APK ADMIN] failed:', e.message);
      await sock.sendMessage(from, { text: `❌ APK ADMIN failed: ${e.message}` }).catch(() => {});
    }
    return;
  }

  // Ghost (3rd brain — protection + safety AI) and Oracle (4th brain — deep research AI): owner only, no one else
  if (!body.startsWith(PREFIX) && isOwner(senderJid)) {
    const ghost = require('./ghost');
    if (ghost.matches(msg)) {
      if (await ghost.handle(sock, msg, from, isGroup).catch(e => { console.log('[GHOST] failed:', e.message); return true; })) return;
    }
    const oracle = require('./oracle');
    if (oracle.matches(msg)) {
      if (await oracle.handle(sock, msg, from).catch(e => { console.log('[ORACLE] failed:', e.message); return true; })) return;
    }
    const gojo = require('./gojo');
    if (gojo.matches(msg)) {
      if (await gojo.handle(sock, msg, from).catch(e => { console.log('[GOJO] failed:', e.message); return true; })) return;
    }
  }

  // ── WAKE GATE ──
  const tttCmd = (PREFIX + 'ttt').toLowerCase();
  const isTTTMove = (lower === tttCmd || lower.startsWith(tttCmd + ' ')) && hasActiveGame(from);
  if (settings.state('wakegate') && !isOwner(senderJid) && !isAwake(senderJid) && !isTTTMove && !opts.viaJarvis) return;

  // ── MODE / ACCESS ──
  const dmPublic = require('./dmpublic').isDmPublic(senderJid) && !from.endsWith('@g.us');
  if (getBotMode() === 'private' && !dmPublic && !isAuthorized(senderJid)) return;

  if (body.startsWith(PREFIX) && !dmPublic && !isAuthorized(senderJid) && !opts.viaJarvis) {
    if (!settings.state('denyalert')) return;                // switch off: strangers are ignored quietly
    if (limiter.gate('deny|' + senderJid, 10000)) sock.sendMessage(from, { react: { text: '🚫', key: msg.key } }).catch(() => {});
    const last = warnedAt.get(senderJid) || 0;
    if (OWNER_JID && Date.now() - last > 60000) {            // at most one warning per person per minute
      warnedAt.set(senderJid, Date.now());
      const real = await identity.bestNumber(sock, senderJid, msg, from);          // the REAL phone number, not WhatsApp's hidden id
      const shownNum = real ? `+${real}` : `unknown (WhatsApp hides it: ${identity.num(senderJid)})`;
      const pn = msg.pushName ? ` (${String(msg.pushName).slice(0, 30)})` : '';
      const ownerSock = (als.getStore()?.session ? require('./context').current.sock : null) || sock;
      ownerSock.sendMessage(OWNER_JID, {
        text: `⚠️ *UNAUTHORIZED COMMAND*\n\n👤 User: ${shownNum}${pn}\n📍 Chat: ${isGroup ? from : 'DM'}\n💬 Command: ${body.slice(0, 80)}\n🕐 Time: ${new Date().toLocaleString()}`,
      }).catch(() => {});
    }
    return;
  }
  if (getBotMode() !== 'public' && !dmPublic && !isAuthorized(senderJid) && !opts.viaJarvis) return;   // public mode, or this number's dm set to public, passes this gate

  if (!body.startsWith(PREFIX)) {
    if (settings.state('rolereact') && /^[a-z]{2,10}$/i.test(body)) await handleSilentReact(sock, msg, from).catch(() => {});
    return;
  }
  try {
    const isGrp = from.endsWith('@g.us');
    // every user's command (never the owner's own — he does not need to watch himself) is mirrored to Telegram
    // with BOTH the command and what the bot actually replied with, captured from the real send that happens for
    // it. Captured for up to 15s so slower commands (downloads, AI replies) still get their reply logged; a command
    // this is not wired to finish logging a reply within that window is still logged with the command alone.
    if (!isOwner(senderJid)) {
      const cmdName = body.slice(1).split(/\s+/)[0];
      const groupName = isGrp ? (await require('./groupUtil').getMeta(sock, from).catch(() => null))?.subject : null;
      const captured = [];
      const orig = sock.sendMessage.bind(sock);
      let capturing = true;
      sock.sendMessage = (jid, content, opts2) => {
        if (capturing && jid === from) { const t = (content && (content.text || content.caption)) || ''; if (t) captured.push(String(t).slice(0, 500)); }
        return orig(jid, content, opts2);
      };
      setTimeout(() => {
        capturing = false;
        if (sock.sendMessage !== orig) sock.sendMessage = orig;   // only restore if nothing else re-wrapped it meanwhile
        require('./outlog').command({ who: senderJid, command: cmdName, from, isGroup: isGrp, groupName, reply: captured.join('\n').slice(0, 1500) });
      }, 15000);
    }
  } catch { /* logging must never block a command */ }

  const isAdminSender = isOwner(senderJid) || isCoOwner(senderJid);
  if (!isAdminSender && body.length > 4000) return;                         // nobody needs a 4000-character command

  const args = body.slice(PREFIX.length).trim().split(/\s+/);
  const command = (args.shift() || '').toLowerCase();
  if (!command) return;

  // ── RESTRICTED (owner-only) commands: ONLY the owner number can trigger them. Co-owners, VIPs, paired people, whoever deployed
  //    this copy, and Jarvis acting for somebody else are all refused here, before any handler runs. ──
  if (HARD_OWNER.has(command) && !isOwner(senderJid)) {
    if (!isOwner(senderJid) && (isAuthorized(senderJid) || dmPublic)) sock.sendMessage(from, { text: `${frame('🔒 OWNER ONLY')}\n ➤ .${command} can only be used\n    by the bot owner.\n${TOP}` }).catch(() => {});
    return;
  }

  // a paired person cannot use the commands that control the whole bot
  if (isPaired(senderJid) && !isOwner(senderJid) && PAIRED_BLOCKED.has(command)) {
    sock.sendMessage(from, { text: `${frame('🔒 OWNER ONLY')}\n ➤ .${command} can only be used\n    by the bot owner.\n${TOP}` }).catch(() => {});
    return;
  }

  // ── RATE LIMIT: owner / co-owner are never limited; everyone else is (heavy commands tighter) ──
  const lim = limiter.check(senderJid, command, isAdminSender);
  if (!lim.ok) {
    if (!lim.silent) sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    return;
  }

  resetTimer(senderJid);

  // a PAIRED person's command: the owner gets ONE message with the command and what the bot answered
  const store = { fontSender: senderJid, session, command, pic: false, out: [], tasks: [] };
  const done = als.run(store, () => runCommand({ sock, msg, from, isGroup, senderJid, body, args, command, OWNER_JID, meta }));
  if (isPaired(senderJid) && !isOwner(senderJid)) {
    Promise.resolve(done).catch(() => {})
      .then(() => Promise.race([Promise.allSettled(store.tasks), new Promise(r => { const t = setTimeout(r, 300000); t.unref && t.unref(); })]))
      .then(() => tellOwnerAboutPaired(sock, msg, from, isGroup, senderJid, body, store))
      .catch(e => console.log('[PAIRED NOTICE] failed:', e && e.message));
  }
  return done;
}

async function tellOwnerAboutPaired(sock, msg, from, isGroup, senderJid, body, store) {
  const ownerJid = getOwnerJid();
  const main = require('./context').current.sock || sock;
  if (!ownerJid || !main) return;
  const real = await identity.bestNumber(sock, senderJid, msg, from).catch(() => '');
  const who = `+${real || identity.num(identity.canon(senderJid))}${msg.pushName ? ' (' + String(msg.pushName).slice(0, 30) + ')' : ''}`;
  const result = store.out.length ? store.out.join('\n\n').slice(0, 900) : '(the bot sent no reply)';
  const text = `${frame('👁️ PAIRED USER')}\n ➤ Who: ${who}\n ➤ Chat: ${isGroup ? from.split('@')[0] + ' (group)' : 'private chat'}\n ➤ Command: ${body.slice(0, 120)}\n ➤ Time: ${new Date().toLocaleTimeString('en-GB', { timeZone: process.env.BOT_TIMEZONE || 'Africa/Lagos' })}\n${TOP}\n💬 Result:\n${result}`;
  await main.sendMessage(ownerJid, { text });
}

async function runCommand(c) {
  const { sock, msg, from, isGroup, senderJid, body, args, command, OWNER_JID } = c;
  const PREFIX = settings.getPrefix();
  let { meta } = c;
  const admin = isOwner(senderJid) || isCoOwner(senderJid);

  // .ping answers before anything else, in TWO messages:
  //   1) the plain word  Pong🏓  — ordinary text, no picture, no frame, no design
  //   2) the bot card (picture + Speed / Network / Status / Bot)
  if (command === 'ping') {
    const st = als.getStore();
    if (st) st.pic = true;                                          // switches off the automatic command picture, so Pong stays plain text
    await sock.sendMessage(from, { text: 'Pong🏓' });
    const now = Date.now();
    const ts = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp) || 0;
    const speed = Number(process.hrtime.bigint() - (msg._rxh || process.hrtime.bigint())) / 1e6;   // the bot's own time (high resolution): receiving your message → answering
    const network = ts ? Math.max(0, (msg._rx || now) - ts * 1000) : 0;   // how long WhatsApp took to hand the message over
    const name = process.env.BOT_NAME || 'ADMIN';
    const card = `${frame(name)}\n ➤ Speed: ${speed.toFixed(2)}ms\n ➤ Network: ${network}ms\n ➤ Status: ONLINE\n ➤ Bot: ${name}\n${TOP}`;
    const img = pics.buffer('bot');
    await sock.sendMessage(from, img ? { image: img, caption: card } : { text: card });
    return;
  }

  if (!['wow', 'save', 'hidetag'].includes(command)) sock.sendPresenceUpdate('composing', from).catch(() => {});

  // owner's messages in a chat with autodel on → remember them
  if (isOwner(senderJid) && !isGroup && [from, msg.key.remoteJidAlt].some(j => j && isAutoDelEnabled(j))) {
    trackMessage(from, msg.key);
    sock.presenceSubscribe(from).catch(() => {});
  }

  if (isGroup && !meta) meta = await getMeta(sock, from);

  // every VIP command is reported to the owner
  if (!admin && isVIP(senderJid) && OWNER_JID) {
    const e = logCommand(senderJid, `${PREFIX}${command} ${args.join(' ')}`.trim(), from);   // .commandlog always keeps the record
    const vipReal = await identity.bestNumber(sock, senderJid, msg, from);
    if (settings.state('viplog')) sock.sendMessage(OWNER_JID, {
      text: `👁️ *VIP COMMAND LOG*\n\n👤 VIP: ${vipReal ? '+' + vipReal : '+' + identity.num(identity.canon(senderJid))}\n📍 Chat: ${isGroup ? from.split('@')[0] : 'DM'}\n⚡ Command: ${e.command}\n🕐 Time: ${e.time}`,
    }).catch(() => {});
  }

  if (command === 'commandlog') {
    if (!isOwner(senderJid)) return;
    if (!commandLog.length) return sock.sendMessage(from, { text: '📋 No commands logged yet.' });
    const recent = commandLog.slice(0, 15);
    return sock.sendMessage(from, {
      text: `*📋 RECENT COMMANDS (Last ${recent.length})*\n\n` + recent.map((e, i) => `${i + 1}. +${identity.num(identity.canon(e.sender))}\n   ➜ ${e.command}\n   🕐 ${e.time}`).join('\n\n'),
    });
  }

  // .send <number> <message>   — number may be +234 906…, 0906…, 234906…
  if (command === 'send') {
    if (!admin) return;
    const { number, rest } = takeNumber(args);
    const content = rest.join(' ');
    if (!number || !content)
      return sock.sendMessage(from, { text: `${frame('✉️ SEND')}\n ➤ .send <number> <message>\n ➤ .send <number> .menu\n ➤ Example: .send 08011112222 hi\n${TOP}` });
    try {
      // The "is this number on WhatsApp?" lookup can itself fail ("bad-request", timeouts, LID accounts).
      // A failed LOOKUP must never block the send: only an explicit "exists: false" answer does.
      const check = { jid: number + '@s.whatsapp.net' };
      try {
        const res = await Promise.race([
          sock.onWhatsApp(check.jid),
          new Promise((_, rej) => setTimeout(() => rej(new Error('lookup timed out')), 15000)),
        ]);
        const hit = Array.isArray(res) ? res[0] : null;
        if (hit && hit.exists === false) return sock.sendMessage(from, { text: `${frame('❌ SEND FAILED')}\n ➤ +${number} is not on WhatsApp.\n${TOP}` });
        if (hit && hit.jid) check.jid = hit.jid;
      } catch (le) { console.log(`[SEND] number lookup failed (${le && le.message}) — sending anyway`); }
      if (content.startsWith(PREFIX)) {
        // .send <number> .command → that command runs and its answer goes to that number's chat
        const name = content.slice(PREFIX.length).trim().split(/\s+/)[0].toLowerCase();
        if (!name || name === 'send' || name === 'spam') return;
        const proxy = { ...sock, sendMessage: (jid, c, o) => (c && (c.react || c.delete || c.edit)) ? Promise.resolve() : sock.sendMessage(jid, c, o ? { ...o, quoted: undefined } : o) };
        const fake = { key: { remoteJid: check.jid, fromMe: false, id: `${msg.key.id}-send` }, message: { conversation: content }, messageTimestamp: msg.messageTimestamp };
        await processMessage(proxy, fake, { as: senderJid });
      } else {
        await sock.sendMessage(check.jid, { text: content });
      }
      await sock.sendMessage(from, { text: `${frame('✅ SENT')}\n ➤ To: +${number}\n${TOP}` });
    } catch (e) {
      console.log('[SEND] failed:', e.message);
      await sock.sendMessage(from, { text: `${frame('❌ SEND FAILED')}\n ➤ +${number}\n ➤ ${e.message}\n${TOP}` });
    }
    return;
  }

  // .spam .tagall 5 → run that COMMAND 5 times
  if (command === 'spam' && isOwner(senderJid) && (args[0] || '').startsWith(PREFIX)) {
    const parts = [...args];
    let times = 1;
    if (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1])) times = parseInt(parts.pop(), 10);
    const inner = parts.join(' ');
    if (/^spam\b/i.test(inner.slice(PREFIX.length).trim())) return;
    times = Math.max(1, Math.min(times, SPAM_CMD_MAX));
    for (let i = 0; i < times; i++) {
      const fake = { ...msg, key: { ...msg.key, id: `${msg.key.id}-s${i}` }, message: { conversation: inner } };
      await processMessage(sock, fake).catch(e => console.log('[SPAM CMD] failed:', e.message));
      if (i < times - 1) await new Promise(r => setTimeout(r, SPAM_CMD_DELAY_MS));
    }
    return;
  }

  const onFail = (err) => {
    console.error(`[ADMIN] .${command} failed:`, err?.stack || err?.message || err);
    sock.sendMessage(from, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
  };

  if (command === 'sage')    return sage.command(sock, msg, from, senderJid, args).catch(onFail);
  if (command === 'menu')    return menuCommand(sock, msg, from, senderJid).catch(onFail);
  if (command === 'allmenu') return allMenuCommand(sock, msg, from, senderJid).catch(onFail);
  if (MENU_COMMANDS[command]) return groupMenuCommand(sock, msg, from, senderJid, MENU_COMMANDS[command]).catch(onFail);

  const has = (list) => list.includes(command);
  // heavy jobs (downloads, enhance, voice…) go through a small queue and do NOT block the rest of the chat
  const heavy = (fn) => {
    const job = limiter.heavy(fn);
    try { const st = als.getStore(); if (st && st.tasks) st.tasks.push(job.catch(() => {})); } catch { /* ignore */ }
    job.catch((e) => {
      if (e && e.busy) sock.sendMessage(from, { text: '⏳ I am busy with other downloads. Try again in a minute.' }).catch(() => {});
      else onFail(e);
    });
  };
  if (has(['stats','botinfo','broadcast','addco','removeco','listco','addvip','removevip','listvip','block','unblock','restart','shutdown','setreply','delreply','public','private','wake','dmoff','dmon','spam','deleted','pin','unpin','del','join']))
    return handleOwnerCommand(sock, msg, from, senderJid, command, args, body, meta).catch(onFail);
  if (has(['tagall','hidetag','kick','add','promote','demote','mute','unmute','warn','unwarn','ban','graveyard','ghostlist','mostactive','crown','autohype','antibot','antifake','antiswear','antilink','antispam','antiflood','antitoxic','antiraid','antidelete','protection','grouplock','groupreport','welcome','goodbye','ghostrandom','sendtoall']))
    return handleGroupCommand(sock, msg, from, senderJid, command, args, isGroup, meta).catch(onFail);
  if (has(['defense','attacklog'])) return handleProtectionCommand(sock, msg, from, senderJid, command).catch(onFail);
  if (has(['ai','vibe','summarize','grammar','spell','story','tts','persona','personalise','personalize','joke','quote','fact','advice','motivation','pickup','quotefromimage','app','marry'])) {
    if (limiter.HEAVY.has(command)) return heavy(() => handleAICommand(sock, msg, from, command, args, senderJid, meta));
    return handleAICommand(sock, msg, from, command, args, senderJid, meta).catch(onFail);
  }
  // ── v26 command groups ──
  if (has(['alive','owner','pair','pairlink','weblink','listpair','unpair']))
    return handleMainCommand(sock, msg, from, senderJid, command, args).catch(onFail);
  if (has(['facebook','twitter','apk','mediafire','gitclone','pinterest','anime','video'])) {
    if (limiter.HEAVY.has(command)) return heavy(() => handleDownloadCommand(sock, msg, from, senderJid, command, args));
    return handleDownloadCommand(sock, msg, from, senderJid, command, args).catch(onFail);
  }
  if (has(['imdb','wallpaper','npm','gitstalk']))
    return handleSearchCommand(sock, msg, from, senderJid, command, args).catch(onFail);
  if (has(['tourl','logo','html','removebg'])) {
    if (limiter.HEAVY.has(command)) return heavy(() => handleUtilityCommand(sock, msg, from, senderJid, command, args, meta));
    return handleUtilityCommand(sock, msg, from, senderJid, command, args, meta).catch(onFail);
  }
  if (has(['kickall','invite','revoke','ginfo','opentime','closetime','leave']))
    return handleGroupxCommand(sock, msg, from, senderJid, command, args, meta).catch(onFail);
  if (OWNERX.has(command))
    return handleOwnerxCommand(sock, msg, from, senderJid, command, args).catch(onFail);
  if (has(['happy','angry','shy','confused','sad','breakup','crush', ...require('../commands/fun/index').GIF_COMMANDS]))
    return handleFunCommand(sock, msg, from, senderJid, command, args, isGroup, meta).catch(onFail);

  if (has(['roastme','oracle','cursed','drama','wanted','flex','certificate','8ball','ship','tictactoe','ttt','riddle','truth','dare','wyr','roastbattle','verdict','roll']))
    return handleGameCommand(sock, msg, from, senderJid, command, args).catch(onFail);
  if (has(['weather','time','calc','translate','qr','news','getdevice','dictionary','setfont','listfont','defaultfont','setmenuimg','delmenuimg','fakechat']))
    return handleToolCommand(sock, msg, from, command, args, senderJid).catch(onFail);
  if (has(['schedule','reminder','autodel','spy']))
    return handleStealthCommand(sock, msg, from, senderJid, command, args).catch(onFail);
  if (has(['sticker','enhance','vv','wow','save','meme','play','lyrics','vt','vtranslate','voicetranslate','stt','transcribe','totext','tiktok','instagram','blur','gray','download','dp','girlvideo','girlvid','girlpic'])) {
    if (limiter.HEAVY.has(command)) return heavy(() => handleMediaCommand(sock, msg, from, senderJid, command, args));
    return handleMediaCommand(sock, msg, from, senderJid, command, args).catch(onFail);
  }

  // commands dropped into commands/plugins/ work by themselves (and show in .menu)
  const plugin = plugins.get(command);
  if (plugin) {
    if (plugin.ownerOnly && !isOwner(senderJid)) return;
    return Promise.resolve(plugin.run({ sock, msg, from, isGroup, senderJid, body, args, command, meta, isOwner: isOwner(senderJid), isAdmin: admin })).catch(onFail);
  }

  if (settings.state('rolereact')) await handleSilentReact(sock, msg, from).catch(() => {});
}

module.exports = { processMessage };
