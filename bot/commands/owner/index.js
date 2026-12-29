// commands/owner/index.js
'use strict';

const {
  isOwner, isCoOwner,
  addCoOwner, removeCoOwner, addVIP, removeVIP,
  removeBlacklist, getCoOwners, getVIPList,
  formatTimeLeft, VIP_HOURS,
} = require('../../lib/roles');
const identity = require('../../lib/identity');
const { resolveTarget, tagText, ctxOf } = require('../../lib/target');
const { exitBot } = require('../../lib/lifecycle');
const {
  setBotMode, getBotMode, setAutoReply, deleteAutoReply,
} = require('../../lib/database');
const os = require('os');
const { version: BOT_VERSION } = require('../../package.json');
const { frame, TOP } = require('../../lib/style');
const { quotedKey } = require('../../lib/mediautil');
const { addDmOff, removeDmOff } = require('../../lib/dmoff');
const { recent: recentDeleted, recentFrom: deletedFrom } = require('../../lib/deleted');
const { getName } = require('../../lib/names');

const downloadMediaMessage = async (...a) => {
  const mod = await import('@whiskeysockets/baileys');
  const fn  = mod.downloadMediaMessage || (mod.default && mod.default.downloadMediaMessage);
  return fn(...a);
};

// ── .spam settings (change these two numbers if you want) ────
const SPAM_DELAY_MS = 50;   // pause between messages (milliseconds)
const SPAM_MAX      = 100;  // most messages one .spam can send

const S = '═════════ ✦༒✦ ═════════';

// Who did the command mean? reply / @mention / number (any style) / the DM you are in.
// In a private chat with no number, the command means "this person" — but never yourself.
async function getTarget(sock, msg, from, args, meta, dmFallback = false, numberFirst = false) {
  const t = await resolveTarget(sock, msg, args, { groupMetadata: meta, dmFallback, from, numberFirst });
  if (t && t.source === 'dm' && isOwner(t.jid)) return null;
  return t;
}
const showNum = (t) => (t.number ? '+' + t.number : '(number hidden by WhatsApp)');

// Asks WhatsApp itself to block / unblock, and reports the TRUTH.
// WhatsApp now identifies people by a hidden "@lid" address. A block request that only carries the phone number is
// answered with "bad-request", so we send the request the way WhatsApp Web does: the @lid as the address AND the
// phone number next to it. If that is refused we try the plain ways too, then check the real block list.
const NET = '@s.whatsapp.net';
async function waBlock(sock, t, action) {
  const strip = identity.stripDevice;
  let pn = null, lid = null;
  for (const j of [t.jid, t.mention, t.lid]) {
    if (!j) continue;
    if (identity.isPn(j) && !pn) pn = strip(j);
    if (identity.isLid(j) && !lid) lid = strip(j);
  }
  if (!pn && lid) { const c = identity.canon(lid); if (identity.isPn(c)) pn = c; }          // a lid we already know the number of
  if (!lid && pn) lid = await identity.lookupLid(sock, pn).catch(() => null);
  if (!pn && !lid) pn = t.jid;

  const iq = (attrs) => sock.query({ tag: 'iq', attrs: { xmlns: 'blocklist', to: NET, type: 'set' }, content: [{ tag: 'item', attrs }] });
  const tries = [];                                                                         // [label, function]
  if (lid) tries.push([`lid+number ${lid}`, () => iq({ action, jid: lid, ...(action === 'block' && pn ? { pn_jid: pn } : {}) })]);
  if (lid) tries.push([`lid ${lid}`, () => sock.updateBlockStatus(lid, action)]);
  if (pn)  tries.push([`number ${pn}`, () => sock.updateBlockStatus(pn, action)]);
  if (pn)  tries.push([`number (raw) ${pn}`, () => iq({ action, jid: pn })]);

  const num = (j) => String(j || '').split('@')[0].split(':')[0];
  const showsInList = async () => {                                                        // true / false, or null when the list cannot be read
    try {
      const list = await sock.fetchBlocklist();
      if (!Array.isArray(list)) return null;
      return list.some(j => (pn && (num(j) === num(pn) || identity.canon(j) === pn)) || (lid && num(j) === num(lid)));
    } catch { return null; }
  };

  let last = null, acceptedUnchecked = null;
  for (const [label, fn] of tries) {
    try {
      await fn();
      const listed = await showsInList();
      if (listed === null) { acceptedUnchecked = acceptedUnchecked || label; break; }       // cannot check the list: WhatsApp said OK, trust it
      if (listed === (action === 'block')) return { ok: true, via: label };                 // the block list agrees
      console.log(`[${action.toUpperCase()}] WhatsApp said OK for ${label} but the block list did not change — trying the next way`);
      acceptedUnchecked = acceptedUnchecked || label;
    } catch (e) { last = e; console.log(`[${action.toUpperCase()}] WhatsApp refused ${label}: ${e && e.message}`); }
  }
  if (acceptedUnchecked && !last) return { ok: true, via: acceptedUnchecked };
  if (acceptedUnchecked) return { ok: true, via: acceptedUnchecked, unsure: true };
  const base = String((last && last.message) || last || 'unknown error').slice(0, 80);
  const hint = !pn ? ' — no real phone number for this contact, only a lid; WhatsApp needs the real number for this' : '';
  return { ok: false, error: base + hint };
}

async function handleOwnerCommand(sock, msg, from, senderJid, command, args, body, meta) {
  if (!isOwner(senderJid) && !isCoOwner(senderJid)) {
    return await sock.sendMessage(from, { text: `❌ *Access Denied*\nOwner/Co-Owner only.` });
  }

  switch (command) {
    // ── .join <invite link> — the bot joins that group ──
    case 'join': {
      if (!isOwner(senderJid) && !isCoOwner(senderJid)) return;
      const q = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      const where = `${args.join(' ')} ${q?.conversation || q?.extendedTextMessage?.text || ''}`;
      const code = (where.match(/chat\.whatsapp\.com\/([A-Za-z0-9]{10,})/) || [])[1];
      if (!code) return await sock.sendMessage(from, { text: `${frame('🔗 JOIN')}\n ➤ .join <group invite link>\n ➤ or reply to a message\n    that has the link\n${TOP}` });
      try {
        await sock.groupAcceptInvite(code);
        await sock.sendMessage(from, { text: `${frame('✅ JOINED')}\n ➤ I am in the group now.\n${TOP}` });
      } catch (e) {
        await sock.sendMessage(from, { text: `❌ Could not join: ${String((e && e.message) || e).slice(0, 60)}` });
      }
      break;
    }

    // ── .pin / .unpin / .del — act on the message you replied to ──
    //   .pin  (7 days)    .pin 24h    .pin 7d    .pin 30d        .unpin        .del
    case 'pin': case 'unpin': case 'del': {
      if (!isOwner(senderJid) && !isCoOwner(senderJid)) return;
      const ctx = ctxOf(msg);                                         // the reply information, whatever kind of message carries it
      if (!ctx?.stanzaId) {
        return await sock.sendMessage(from, { text: `${frame(command === 'del' ? '🗑️ DELETE' : '📌 PIN')}\n ➤ Reply to a message with\n    .${command}\n${command === 'pin' ? ' ➤ .pin 24h · 7d · 30d\n' : ''}${TOP}` });
      }
      const base = quotedKey(msg, from, sock);                        // fromMe is worked out from the account this bot is connected to
      // WhatsApp is picky about how the key is written. A message of OUR OWN account has no "participant";
      // someone else's message in a group keeps it. The other spellings are only tried when WhatsApp refuses the first.
      const { participant, ...noPart } = base;
      const keys = [base.fromMe ? noPart : base];
      for (const k of [base, noPart, { ...noPart, fromMe: !base.fromMe }, { ...base, fromMe: !base.fromMe }]) {
        if (!keys.some(x => x.fromMe === k.fromMe && x.participant === k.participant)) keys.push(k);
      }
      const d = String(args[0] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const secs = /^(24h|24hours?|1d|1day)$/.test(d) ? 86400 : /^(30d|30days?|1m|1month)$/.test(d) ? 2592000 : /^(7d|7days?|1w|1week)$/.test(d) ? 604800 : 604800;
      const label = secs === 86400 ? '24 hours' : secs === 2592000 ? '30 days' : '7 days';
      let done = false, lastErr = null;
      for (const key of command === 'del' ? [base.fromMe ? noPart : base] : keys) {
        try {
          if (command === 'del') await sock.sendMessage(from, { delete: key });
          else await sock.sendMessage(from, { pin: key, type: command === 'pin' ? 1 : 2, time: secs });
          done = true; break;
        } catch (e) { lastErr = e; console.log(`[${command.toUpperCase()}] WhatsApp refused (${key.fromMe ? 'own' : 'other'} message): ${e && e.message}`); }
      }
      if (!done) return await sock.sendMessage(from, { text: `❌ Could not ${command} it: ${String((lastErr && lastErr.message) || lastErr || 'WhatsApp refused').slice(0, 60)}` });
      await sock.sendMessage(from, { text: `${frame(command === 'del' ? '🗑️ DELETED' : command === 'pin' ? '📌 PINNED' : '📌 UNPINNED')}\n ➤ ${command === 'pin' ? `Pinned for ${label}.` : 'Done.'}\n${TOP}` });
      break;
    }

    case 'stats': {
      const mem = process.memoryUsage();
      await sock.sendMessage(from, {
        text:
`${S}
*📊 BOT STATS*
${S}

🧠 RAM:      ${Math.round(mem.rss / 1024 / 1024)}MB
💻 Platform: ${os.platform()}
⚡ Node:     ${process.version}
📡 Mode:     ${getBotMode()}
Status:      ONLINE

${S}`,
      });
      break;
    }

    case 'botinfo': {
      const { TOTAL: COMMAND_COUNT } = require('../menu');
      await sock.sendMessage(from, {
        text:
`${S}
ADMIN-MD
${S}

*Name:*     ${process.env.BOT_NAME || 'ADMIN-MD'}
*Version:*  v${BOT_VERSION}
*Developer:* ADMIN
*Prefix:*   ${process.env.BOT_PREFIX || '.'}
*Mode:*     ${getBotMode()}
*Commands:* ${COMMAND_COUNT} active

${S}`,
      });
      break;
    }

    case 'broadcast': {
      if (!isOwner(senderJid)) return await sock.sendMessage(from, { text: '❌ Owner only.' });
      const bcMsg = args.join(' ');
      if (!bcMsg) return await sock.sendMessage(from, { text: '❌ Format: .broadcast <message>' });
      const chats = await sock.groupFetchAllParticipating().catch(() => ({}));
      let count   = 0;
      for (const id of Object.keys(chats)) {
        try { await sock.sendMessage(id, { text: bcMsg }); count++; } catch {}
        await new Promise(r => setTimeout(r, 500)); // anti-spam delay
      }
      await sock.sendMessage(from, { text: `✅ Broadcast sent to ${count} group(s).` });
      break;
    }

    case 'addco': {
      if (!isOwner(senderJid)) return await sock.sendMessage(from, { text: '❌ Owner only.' });
      const t = await getTarget(sock, msg, from, args, meta, true);
      if (!t) return await sock.sendMessage(from, { text: `${frame('👑 ADD CO-OWNER')}\n ➤ Group: reply to them, @tag them,\n    or .addco 0906xxxxxxx\n ➤ DM: .addco inside their chat\n    or .addco <number>\n${TOP}` });
      if (isOwner(t.jid)) return await sock.sendMessage(from, { text: '⚠️ That is the Owner already.' });
      const added = addCoOwner(t.jid);
      await sock.sendMessage(from, {
        text: added ? `${frame('👑 CO-OWNER ADDED')}\n ➤ ${tagText(t)}\n ➤ ${showNum(t)}\n ➤ Full access, group + DM\n${TOP}` : `⚠️ ${tagText(t)} is already Co-Owner.`,
        mentions: [t.mention],
      });
      if (added) await sock.sendMessage(t.mention, { text: `${frame('ADMIN')}\nYou are now a *Co-Owner*.\nYou can use every command,\nin groups and in DM.\n${TOP}` }).catch(() => {});
      break;
    }

    case 'removeco': {
      if (!isOwner(senderJid)) return await sock.sendMessage(from, { text: '❌ Owner only.' });
      const t = await getTarget(sock, msg, from, args, meta, true);
      if (!t) return await sock.sendMessage(from, { text: '❌ Reply to them, @tag them, or .removeco <number>' });
      const had = removeCoOwner(t.jid);
      await sock.sendMessage(from, { text: had ? `✅ ${tagText(t)} is no longer Co-Owner.` : `⚠️ ${tagText(t)} was not a Co-Owner.`, mentions: [t.mention] });
      break;
    }

    case 'listco': {
      const cos = getCoOwners();
      if (!cos.length) return await sock.sendMessage(from, { text: `${frame('👑 CO-OWNERS')}\n ➤ None set.\n${TOP}` });
      await sock.sendMessage(from, {
        text: `${frame('👑 CO-OWNERS · ' + cos.length)}\n${cos.map((x, i) => ` ${i + 1}. +${identity.num(identity.canon(x))}`).join('\n')}\n${TOP}`,
      });
      break;
    }

    // .addvip — VIP access for 24 hours, in groups AND in DM. Run it again to renew.
    case 'addvip': {
      const t = await getTarget(sock, msg, from, args, meta, true);
      if (!t) return await sock.sendMessage(from, { text: `${frame('🌟 ADD VIP')}\n ➤ Group: reply to them, @tag them,\n    or .addvip 0906xxxxxxx\n ➤ DM: .addvip inside their chat\n    or .addvip <number>\n ➤ Lasts ${VIP_HOURS} hours.\n${TOP}` });
      if (isOwner(t.jid) || isCoOwner(t.jid)) return await sock.sendMessage(from, { text: `⚠️ ${tagText(t)} already has full access.`, mentions: [t.mention] });
      const r = addVIP(t.jid);
      await sock.sendMessage(from, {
        text: `${frame(r.renewed ? '🌟 VIP RENEWED' : '🌟 VIP ADDED')}\n ➤ ${tagText(t)}\n ➤ ${showNum(t)}\n ➤ Access: ${VIP_HOURS} hours\n ➤ Ends: ${new Date(r.expiresAt).toLocaleString()}\n${TOP}`,
        mentions: [t.mention],
      });
      if (!r.renewed) await sock.sendMessage(t.mention, { text: `${frame('ADMIN')}\nYou have *VIP* access\nfor the next ${VIP_HOURS} hours.\n${TOP}` }).catch(() => {});
      break;
    }

    case 'removevip': {
      const t = await getTarget(sock, msg, from, args, meta, true);
      if (!t) return await sock.sendMessage(from, { text: '❌ Reply to them, @tag them, or .removevip <number>' });
      const had = removeVIP(t.jid);
      await sock.sendMessage(from, { text: had ? `✅ VIP removed from ${tagText(t)}.` : `⚠️ ${tagText(t)} was not a VIP.`, mentions: [t.mention] });
      break;
    }

    case 'listvip': {
      const vips = getVIPList();
      if (!vips.length) return await sock.sendMessage(from, { text: `${frame('🌟 VIP LIST')}\n ➤ No active VIPs.\n${TOP}` });
      await sock.sendMessage(from, {
        text: `${frame('🌟 VIP LIST · ' + vips.length)}\n${vips.map((v, i) => ` ${i + 1}. +${identity.num(identity.canon(v.jid))}\n    ⏳ ${formatTimeLeft(v.left)} left`).join('\n')}\n${TOP}`,
      });
      break;
    }

    // ── .block / .unblock — the bot ignores them AND WhatsApp itself blocks / unblocks them ──
    // reply to them, @tag them, type a number, or use it inside their private chat.
    case 'block': case 'unblock': {
      const doBlock = command === 'block';
      const t = await getTarget(sock, msg, from, args, meta, true, true);          // a typed number wins over a reply / @tag
      if (!t) return await sock.sendMessage(from, { text: `❌ Who? Reply to them, @tag them, send .${command} <number>, or use it inside their private chat.` });
      if (doBlock) {
        const { DEV_NUMBER } = require('../../lib/brand');
        const targetDigits = String(t.jid || '').split('@')[0].replace(/[^0-9]/g, '');
        if (isOwner(t.jid) || targetDigits === DEV_NUMBER) return await sock.sendMessage(from, { text: '❌ Cannot block the owner/developer — not even when someone else is running this bot.' });
      }
      if (t.source === 'number') {                                   // a typed number must really be on WhatsApp
        const [chk] = await sock.onWhatsApp(t.jid).catch(() => []);
        if (chk && chk.exists === false) return await sock.sendMessage(from, { text: `❌ +${t.number} is not on WhatsApp.` });
        if (chk && chk.jid && identity.isPn(chk.jid)) t.jid = identity.stripDevice(chk.jid);           // WhatsApp's own spelling of that number
        if (chk && chk.lid) { identity.learn(identity.stripDevice(chk.lid), t.jid); if (!t.mention || !identity.isLid(t.mention)) t.lid = identity.stripDevice(chk.lid); }
      }
      // .block / .unblock act on WhatsApp ITSELF (the real WhatsApp block list). They do NOT change who may use the bot.
      const r = await waBlock(sock, t, doBlock ? 'block' : 'unblock');
      if (!doBlock) removeBlacklist(t.jid);                              // also free someone the bot's shield had put on its ignore list
      const who = tagText(t);
      const text = r.ok
        ? `${doBlock ? '🚫' : '✅'} ${who} ${doBlock ? 'blocked' : 'unblocked'} on WhatsApp.`
        : `❌ WhatsApp did not accept the ${command} for ${who}: ${r.error}`;
      await sock.sendMessage(from, { text, mentions: [t.mention] });
      break;
    }

    case 'public': {
      setBotMode('public');
      await sock.sendMessage(from, { text: `${S}\n🌐 *MODE: PUBLIC*\n${S}\n\nAnyone can interact with the bot.\n\n${S}` });
      break;
    }

    case 'private': {
      setBotMode('private');
      await sock.sendMessage(from, { text: `${S}\n🔒 *MODE: PRIVATE*\n${S}\n\nBot is invisible to unauthorized users.\n\n${S}` });
      break;
    }

    case 'setreply': {
      const trigger  = args[0];
      const response = args.slice(1).join(' ');
      if (!trigger || !response)
        return await sock.sendMessage(from, { text: '❌ Format: .setreply <trigger> <response>' });
      setAutoReply(trigger, response);
      await sock.sendMessage(from, { text: `✅ Auto-reply set:\n*"${trigger}"* → "${response}"` });
      break;
    }

    case 'delreply': {
      const trigger = args[0];
      if (!trigger) return await sock.sendMessage(from, { text: '❌ Format: .delreply <trigger>' });
      deleteAutoReply(trigger);
      await sock.sendMessage(from, { text: `✅ Auto-reply deleted: "${trigger}"` });
      break;
    }

    // ── .dmoff / .dmon — silence the bot for ONE person in DM ──
    // ── .dmon / .dmoff <number> — makes the bot public to THIS number's DM specifically, even while the bot is
    //    overall in private mode. (To silence one person instead, use .mute / .unmute.)
    case 'dmon':
    case 'dmoff': {
      if (!isOwner(senderJid)) return await sock.sendMessage(from, { text: '❌ Owner only.' });
      const dmpublic = require('../../lib/dmpublic');
      const t = await getTarget(sock, msg, from, args, meta, true);
      const targets = [];
      if (t) {
        targets.push(t.jid, t.mention);
        if (t.source === 'dm' && msg.key.remoteJidAlt) targets.push(msg.key.remoteJidAlt);
      }
      if (!targets.length)
        return await sock.sendMessage(from, { text: `${frame('DM CONTROL')}\n ➤ Use inside their DM:\n    .dmon  /  .dmoff\n ➤ Or: .dmon 0906xxxxxxx\n ➤ .dmon makes the bot PUBLIC\n    for just that number's DM.\n${TOP}` });
      const on = command === 'dmon';
      for (const j of targets) on ? dmpublic.addDmPublic(j) : dmpublic.removeDmPublic(j);
      const who = identity.num(identity.canon(targets[0]));
      await sock.sendMessage(from, {
        text: on
          ? `${frame('🌐 DM PUBLIC ON')}\n ➤ +${who}\n ➤ The bot now replies to this\n    number's DM like anyone,\n    even if overall mode is private.\n ➤ Undo: .dmoff\n${TOP}`
          : `${frame('🔒 DM PUBLIC OFF')}\n ➤ +${who}\n ➤ Back to normal rules\n    for this person.\n${TOP}`,
      });
      break;
    }

    // ── .mute / .unmute <number> — silence the bot for ONE person's DM (what .dmoff used to do) ──
    case 'mute':
    case 'unmute': {
      if (!isOwner(senderJid)) return await sock.sendMessage(from, { text: '❌ Owner only.' });
      const t = await getTarget(sock, msg, from, args, meta, true);
      const targets = [];
      if (t) {
        targets.push(t.jid, t.mention);
        if (t.source === 'dm' && msg.key.remoteJidAlt) targets.push(msg.key.remoteJidAlt);
      }
      if (!targets.length)
        return await sock.sendMessage(from, { text: `${frame('MUTE')}\n ➤ Use inside their DM:\n    .mute  /  .unmute\n ➤ Or: .mute 0906xxxxxxx\n${TOP}` });
      const off = command === 'mute';
      for (const j of targets) off ? addDmOff(j) : removeDmOff(j);
      const who = identity.num(identity.canon(targets[0]));
      await sock.sendMessage(from, {
        text: off
          ? `${frame('🔇 MUTED')}\n ➤ +${who}\n ➤ ADMIN is now silent\n    for this person.\n ➤ Undo: .unmute\n${TOP}`
          : `${frame('🔊 UNMUTED')}\n ➤ +${who}\n ➤ ADMIN replies to this\n    person again.\n${TOP}`,
      });
      break;
    }

    // ── .spam <message> <times> — fast repeat (owner only) ──
    case 'spam': {
      if (!isOwner(senderJid)) return await sock.sendMessage(from, { text: '❌ Owner only.' });
      const parts = [...args];
      let times = 1;
      if (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1])) times = parseInt(parts.pop(), 10);
      const text = parts.join(' ');
      if (!text)
        return await sock.sendMessage(from, { text: `${frame('SPAM')}\n ➤ .spam <message> <times>\n ➤ Example: .spam hello 20\n ➤ Max: ${SPAM_MAX} per command\n${TOP}` });
      const count = Math.max(1, Math.min(times, SPAM_MAX));
      for (let i = 0; i < count; i++) {
        try { await sock.sendMessage(from, { text }); } catch { break; }
        if (i < count - 1) await new Promise(r => setTimeout(r, SPAM_DELAY_MS));
      }
      if (times > SPAM_MAX)
        await sock.sendMessage(from, { text: `⚠️ Capped at ${SPAM_MAX} (you asked for ${times}).` });
      break;
    }

    // ── .deleted · .deleted 5 · .deleted <number> · (reply to / @tag someone) .deleted ──
    // Sends the deleted messages to YOUR DM only. With a number (or a reply / @tag) it sends the last ones THAT person deleted.
    case 'deleted': {
      if (!isOwner(senderJid)) return;
      const ownerJid = (process.env.OWNER_NUMBER || '').replace(/[^0-9]/g, '') + '@s.whatsapp.net';
      try { await sock.sendMessage(from, { text: '\u200e', edit: msg.key }); } catch {}
      const target = await require('../../lib/target').resolveTarget(sock, msg, args, {}).catch(() => null);
      const who = target && target.number;
      const count = parseInt(args.find(a => /^\d{1,2}$/.test(a)), 10);
      const n = Math.max(1, Math.min(count || (who ? 5 : 10), 30));
      const list = who ? deletedFrom(who, n) : recentDeleted(n);
      if (!list.length)
        return await sock.sendMessage(ownerJid, { text: `${frame('🗑️ DELETED')}\n ➤ ${who ? `Nothing deleted by +${who} yet.` : 'Nothing deleted yet.'}\n ➤ I only remember messages\n    received since the bot started.\n${TOP}` });
      for (const e of list.reverse()) {                 // oldest first
        const isG = (e.chat || '').endsWith('@g.us');
        let chatName = 'Private chat';
        if (isG) { try { chatName = (await sock.groupMetadata(e.chat)).subject; } catch { chatName = 'Group'; } }
        const who = (e.sender || '').split('@')[0].split(':')[0];
        const nm  = getName(e.sender);
        const info =
`${frame('🗑️ DELETED MESSAGE')}
 ➤ From: ${nm ? nm + ' · ' : ''}+${who}
 ➤ Chat: ${chatName}
 ➤ Type: ${e.type}
 ➤ Sent: ${new Date(e.time).toLocaleTimeString()}
${TOP}${e.text ? '\n' + e.text : ''}`;
        const mtype = { image: 'image', video: 'video', 'voice/audio': 'audio', sticker: 'sticker' }[e.type];
        if (mtype) {
          try {
            const buffer = await downloadMediaMessage(e.msg, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
            if (mtype === 'sticker') { await sock.sendMessage(ownerJid, { text: info }); await sock.sendMessage(ownerJid, { sticker: buffer }); }
            else if (mtype === 'audio') { await sock.sendMessage(ownerJid, { text: info }); await sock.sendMessage(ownerJid, { audio: buffer, mimetype: 'audio/mpeg', ptt: false }); }
            else await sock.sendMessage(ownerJid, { [mtype]: buffer, caption: info });
            continue;
          } catch {}
          await sock.sendMessage(ownerJid, { text: info + '\n(media could not be recovered)' });
          continue;
        }
        await sock.sendMessage(ownerJid, { text: info });
      }
      break;
    }

    case 'wake': {
      const { wakeUp } = require('../../lib/wake');
      wakeUp(senderJid);
      await sock.sendMessage(from, { text: `${S}\n👁️ *ADMIN — LISTENING*\n${S}\n\n_Bot is now awake. 5 min timeout._\n\n${S}` });
      break;
    }

    case 'restart': {
      if (!isOwner(senderJid)) return await sock.sendMessage(from, { text: '❌ Owner only.' });
      await sock.sendMessage(from, { text: `${S}\n🔄 *RESTARTING...*\n${S}` });
      setTimeout(() => exitBot(42), 1200);     // the launcher starts a fresh copy; your login is saved first
      break;
    }

    case 'shutdown': {
      if (!isOwner(senderJid)) return await sock.sendMessage(from, { text: '❌ Owner only.' });
      await sock.sendMessage(from, { text: `${S}\n🛑 *SHUTTING DOWN*\n${S}\n\n_ADMIN going offline._\n\n${S}` });
      setTimeout(() => exitBot(0), 1500);
      break;
    }

    default: break;
  }
}

module.exports = { handleOwnerCommand, waBlock };
