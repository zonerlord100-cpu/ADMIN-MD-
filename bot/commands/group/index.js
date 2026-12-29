// commands/group/index.js v17
'use strict';

const { isOwner, isCoOwner }      = require('../../lib/roles');
const { getGroup, setGroup, addWarning, clearWarnings, getGroupActivity } = require('../../lib/database');

const S = '═════════ ✦༒✦ ═════════';

const identity = require('../../lib/identity');
const { resolveTarget, tagText } = require('../../lib/target');
const { botIsAdmin } = require('../../lib/groupUtil');
const { takeNumber } = require('../../lib/phone');

const canonId = (jid) => identity.canon(jid);

const GROUP_SWITCHES = {
  antilink: ['🔗', 'Anti-link'], antispam: ['🚫', 'Anti-spam'], antiflood: ['🌊', 'Anti-flood'], antitoxic: ['☣️', 'Anti-toxic'],
  antiraid: ['🛡️', 'Anti-raid'], antibot: ['🤖', 'Anti-bot'], antifake: ['👤', 'Anti-fake'], antiswear: ['🤬', 'Anti-swear'],
  autohype: ['🔥', 'Auto-hype'], welcome: ['👋', 'Welcome messages'], goodbye: ['🚪', 'Goodbye messages'],
  ghostrandom: ['👻', 'Ghost random replies'],
};

async function handleGroupCommand(sock, msg, from, senderJid, command, args, isGroup, groupMetadata) {
  const isAdmin = isOwner(senderJid) || isCoOwner(senderJid);

  if (!isGroup && !['antidelete'].includes(command)) {
    return await sock.sendMessage(from, { text: `❌ This command only works in groups.` });
  }

  const settings     = isGroup ? getGroup(from) : {};
  const participants = groupMetadata?.participants || [];
  const isBotAdmin   = botIsAdmin(sock, groupMetadata);
  const getT = () => resolveTarget(sock, msg, args, { groupMetadata, from });

  // WhatsApp answers "could not do it" with a status code (403 privacy, 409 already in…), not with an error
  const failCode = (res) => { const r = Array.isArray(res) ? res[0] : null; const st = r && r.status != null ? String(r.status) : '200'; return /^2/.test(st) ? null : st; };

  // per-group switches: `.antilink on` / `.antilink off` set it, plain `.antilink` flips it
  if (GROUP_SWITCHES[command]) {
    if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
    const [emoji, label] = GROUP_SWITCHES[command];
    const a0   = (args[0] || '').toLowerCase();
    const next = a0 === 'on' ? true : a0 === 'off' ? false : !settings[command];
    setGroup(from, { [command]: next });
    return await sock.sendMessage(from, { text: `${emoji} ${label}: ${next ? 'ON ✅' : 'OFF ❌'}` });
  }

  switch (command) {

    // ── .sendtoall — DM every group member individually. Owner (whoever deployed this copy)
    // or the real developer only — never group admins, never anyone else. ──
    case 'sendtoall': {
      const { DEV_NUMBER } = require('../../lib/brand');
      const senderDigits = String(senderJid || '').split('@')[0].replace(/[^0-9]/g, '');
      if (!isOwner(senderJid) && senderDigits !== DEV_NUMBER) {
        return await sock.sendMessage(from, { text: '❌ Owner only.' });
      }
      const text = args.join(' ').trim();
      const ctx = msg.message?.extendedTextMessage?.contextInfo;
      const quoted = ctx?.quotedMessage;
      if (!text && !quoted) return await sock.sendMessage(from, { text: '📨 Reply to something with *.sendtoall*, or type *.sendtoall <message>*.' });
      const botIdsNow = require('../../lib/groupUtil').botIds(sock);
      const identity = require('../../lib/identity');
      const targets = participants.filter((p) => !botIdsNow.includes(identity.canon(p.id)));
      let sent = 0, failed = 0;
      let forwardContent = null;
      if (quoted) {
        try {
          const mod = await import('@whiskeysockets/baileys');
          const gen = mod.generateForwardMessageContent || (mod.default && mod.default.generateForwardMessageContent);
          forwardContent = await gen({ key: { ...msg.key, id: ctx.stanzaId, participant: ctx.participant }, message: quoted }, false);
        } catch (e) { console.log('[SENDTOALL] could not prepare the forward, falling back to text:', e.message); }
      }
      for (const p of targets) {
        try {
          if (forwardContent) await sock.sendMessage(p.id, forwardContent);
          else await sock.sendMessage(p.id, { text });
          sent++;
        } catch (e) { failed++; }
        await new Promise((r) => setTimeout(r, 300));
      }
      await sock.sendMessage(from, { text: `📨 Sent to ${sent} member(s)${failed ? `, ${failed} failed` : ''}.` });
      break;
    }

    // ── .tagall — everyone, A → Z, in groups of 10 (one message per group of 10) ──
    case 'tagall': {
      if (!isAdmin) return;
      const customMsg = args.join(' ').trim();
      const { getName } = require('../../lib/names');
      const { frame, TOP } = require('../../lib/style');
      const botIdsNow = require('../../lib/groupUtil').botIds(sock);
      const list = participants
        .filter(p => !botIdsNow.includes(canonId(p.id)))                // do not tag the bot itself
        .map(p => {
          const nm = (p.name || p.notify || getName(p.id) || getName(p.lid) || getName(p.phoneNumber) || '').trim();
          return { id: p.id, nm, key: nm.toLowerCase(), num: p.id.split('@')[0].split(':')[0] };
        })
        .sort((a, b) => {
          if (a.key && !b.key) return -1;                               // people with a known name first, A → Z
          if (!a.key && b.key) return 1;
          return (a.key || a.num).localeCompare(b.key || b.num, undefined, { sensitivity: 'base', numeric: true });
        });
      if (!list.length) return await sock.sendMessage(from, { text: '❌ No members found.' });
      const PER = 10;
      const total = Math.ceil(list.length / PER);
      for (let g = 0; g < total; g++) {
        const chunk = list.slice(g * PER, g * PER + PER);
        const lines = chunk.map(p => ` ➤ @${p.num}`).join('\n');
        const head = frame(`📣 GROUP ${g + 1}/${total} · ${list.length} members`);
        await sock.sendMessage(from, {
          text: `${head}${g === 0 && customMsg ? `\n ${customMsg}\n${TOP}` : ''}\n${lines}\n${TOP}`,
          mentions: chunk.map(p => p.id),
        });
        if (g < total - 1) await new Promise(r => setTimeout(r, 900));   // small gap — never burst-send
      }
      break;
    }

    case 'hidetag': {
      if (!isAdmin) return;
      const hidden = args.join(' ') || '\u200e';              // an invisible character when no text was given
      const mentions = participants.map(p => p.id);
      // the same way .angry works: when you typed it yourself, YOUR command message is edited into the hidden tag —
      // no second message is sent. (WhatsApp only lets an account edit its own messages; when someone else runs the
      // command, or the edit is refused, the bot sends the hidden tag as a fresh message instead.)
      if (msg.key && msg.key.fromMe) {
        try { await sock.sendMessage(from, { text: hidden, mentions, edit: msg.key }, { rawText: true }); break; } catch { /* fall through to a fresh message */ }
      }
      await sock.sendMessage(from, { text: hidden, mentions }, { rawText: true });
      break;
    }

    case 'kick': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      if (!isBotAdmin) return await sock.sendMessage(from, { text: '❌ Make ADMIN a group admin first.' });
      const T = await getT(); const target = T && T.participantId;
      if (!target) return await sock.sendMessage(from, { text: '❌ Reply to user\'s message OR .kick <number>' });
      if (T && isOwner(T.jid)) return await sock.sendMessage(from, { text: '❌ Cannot kick the owner.' });
      try {
        const bad = failCode(await sock.groupParticipantsUpdate(from, [target], 'remove'));
        if (bad) return await sock.sendMessage(from, { text: `❌ Could not remove them (code ${bad}). They may be the group creator, or already gone.` });
        await sock.sendMessage(from, { text: `👢 ${tagText(T)} has been removed.`, mentions: [T.mention] });
      } catch {
        await sock.sendMessage(from, { text: '❌ Failed to kick. Make sure ADMIN is admin.' });
      }
      break;
    }

    case 'add': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      if (!isBotAdmin) return await sock.sendMessage(from, { text: '❌ Make ADMIN a group admin first.' });
      const { number: num } = takeNumber(args);
      if (!num) return await sock.sendMessage(from, { text: '❌ Format: .add <number>  (0906… or 234906…)' });
      const targetJid = num + '@s.whatsapp.net';
      try {
        const bad = failCode(await sock.groupParticipantsUpdate(from, [targetJid], 'add'));
        const why = { 403: 'Their privacy settings do not allow being added — send them the group link instead.', 408: 'They left this group recently — try again later.',
                      409: 'They are already in this group.', 401: 'That number has blocked this account.', 400: 'That is not a WhatsApp number.' }[bad];
        if (bad) return await sock.sendMessage(from, { text: `❌ Could not add +${num}. ${why || `WhatsApp refused (code ${bad}).`}` });
        await sock.sendMessage(from, { text: `✅ Added +${num} to the group.` });
      } catch {
        await sock.sendMessage(from, { text: `❌ Could not add +${num}. They may have privacy settings on.` });
      }
      break;
    }

    case 'promote': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      if (!isBotAdmin) return await sock.sendMessage(from, { text: '❌ Make ADMIN a group admin first.' });
      const T = await getT(); const target = T && T.participantId;
      if (!target) return await sock.sendMessage(from, { text: '❌ Reply to user\'s message OR .promote <number>' });
      try {
        const bad = failCode(await sock.groupParticipantsUpdate(from, [target], 'promote'));
        if (bad) return await sock.sendMessage(from, { text: `❌ Could not promote (code ${bad}). They may already be an admin.` });
        await sock.sendMessage(from, { text: `⬆️ ${tagText(T)} promoted to admin.`, mentions: [T.mention] });
      } catch {
        await sock.sendMessage(from, { text: '❌ Failed to promote.' });
      }
      break;
    }

    case 'demote': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      if (!isBotAdmin) return await sock.sendMessage(from, { text: '❌ Make ADMIN a group admin first.' });
      const T = await getT(); const target = T && T.participantId;
      if (!target) return await sock.sendMessage(from, { text: '❌ Reply to user\'s message OR .demote <number>' });
      try {
        const bad = failCode(await sock.groupParticipantsUpdate(from, [target], 'demote'));
        if (bad) return await sock.sendMessage(from, { text: `❌ Could not demote (code ${bad}). They may not be an admin, or they are the group creator.` });
        await sock.sendMessage(from, { text: `⬇️ ${tagText(T)} demoted.`, mentions: [T.mention] });
      } catch {
        await sock.sendMessage(from, { text: '❌ Failed to demote.' });
      }
      break;
    }

    case 'mute': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      if (!isBotAdmin) return await sock.sendMessage(from, { text: '❌ Make ADMIN a group admin first.' });
      await sock.groupSettingUpdate(from, 'announcement');
      setGroup(from, { muted: true });
      await sock.sendMessage(from, { text: `${S}\n🔇 *GROUP MUTED*\n${S}\n\nOnly admins can send messages.\n\n${S}` });
      break;
    }

    case 'unmute': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      if (!isBotAdmin) return await sock.sendMessage(from, { text: '❌ Make ADMIN a group admin first.' });
      await sock.groupSettingUpdate(from, 'not_announcement');
      setGroup(from, { muted: false });
      await sock.sendMessage(from, { text: `${S}\n🔊 *GROUP UNMUTED*\n${S}\n\nEveryone can send messages.\n\n${S}` });
      break;
    }

    case 'warn': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      const T = await getT(); const target = T && T.participantId;
      if (!target) return await sock.sendMessage(from, { text: '❌ Reply to user\'s message OR .warn <number>' });
      const reason = T.rest.join(' ') || 'No reason given.';
      const count  = addWarning(T.jid);
      await sock.sendMessage(from, {
        text: `${S}\n⚠️ *WARNING ${count}/3*\n${S}\n\n${tagText(T)}\n\nReason: ${reason}\n\n${count >= 3 ? '_3 warnings reached — consider kicking._' : ''}\n\n${S}`,
        mentions: [T.mention],
      });
      break;
    }

    case 'unwarn': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      const T = await getT(); const target = T && T.participantId;
      if (!target) return await sock.sendMessage(from, { text: '❌ Reply to user\'s message.' });
      clearWarnings(T.jid);
      await sock.sendMessage(from, { text: `✅ Warnings cleared for ${tagText(T)}.`, mentions: [T.mention] });
      break;
    }

    case 'ban': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      if (!isBotAdmin) return await sock.sendMessage(from, { text: '❌ Make ADMIN a group admin first.' });
      const T = await getT(); const target = T && T.participantId;
      if (!target) return await sock.sendMessage(from, { text: '❌ Reply to user\'s message OR .ban <number>' });
      if (T && isOwner(T.jid)) return await sock.sendMessage(from, { text: '❌ Cannot ban the owner.' });
      const { addBlacklist } = require('../../lib/roles');
      addBlacklist(T.jid);
      try {
        await sock.groupParticipantsUpdate(from, [target], 'remove');
      } catch {}
      await sock.sendMessage(from, {
        text: `${S}\n🚫 *BANNED*\n${S}\n\n${tagText(T)} has been removed and blacklisted.\n\n${S}`,
        mentions: [T.mention],
      });
      break;
    }

    // ghostlist/mostactive/graveyard/crown/groupreport now use per-group
    // activity (getGroupActivity) so they reflect activity in THIS group only,
    // not across all groups the bot is in.
    case 'ghostlist': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      const activity = getGroupActivity(from);
      const ghosts   = participants.filter(p => !activity[canonId(p.id)] || activity[canonId(p.id)] < 2);
      if (!ghosts.length) return await sock.sendMessage(from, { text: `${S}\n👻 No ghosts found.\n${S}` });
      await sock.sendMessage(from, {
        text: `${S}\n👻 *GHOST LIST (${ghosts.length})*\n${S}\n\n${ghosts.map(p => `@${p.id.split('@')[0]}`).join('\n')}\n\n${S}`,
        mentions: ghosts.map(p => p.id),
      });
      break;
    }

    case 'mostactive': {
      const activity = getGroupActivity(from);
      const sorted   = participants
        .map(p => ({ jid: p.id, count: activity[canonId(p.id)] || 0 }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 10);
      await sock.sendMessage(from, {
        text: `${S}\n🏆 *MOST ACTIVE*\n${S}\n\n${sorted.map((p, i) => `${i + 1}. @${p.jid.split('@')[0]} — ${p.count} msgs`).join('\n')}\n\n${S}`,
        mentions: sorted.map(p => p.jid),
      });
      break;
    }

    case 'graveyard': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      const activity = getGroupActivity(from);
      const dead     = participants.filter(p => !activity[canonId(p.id)]);
      await sock.sendMessage(from, {
        text: `${S}\n⚰️ *GRAVEYARD — Never Sent*\n${S}\n\n${dead.map(p => `@${p.id.split('@')[0]}`).join('\n') || 'None found.'}\n\n${S}`,
        mentions: dead.map(p => p.id),
      });
      break;
    }

    case 'crown': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      const activity = getGroupActivity(from);
      const sorted2  = [...participants].sort((a, b) => (activity[canonId(b.id)] || 0) - (activity[canonId(a.id)] || 0));
      const top      = sorted2[0];
      if (!top) return await sock.sendMessage(from, { text: '❌ No activity data.' });
      await sock.sendMessage(from, {
        text: `${S}\n👑 *CROWN*\n${S}\n\nMost active: @${top.id.split('@')[0]}\n\n_Long live the king._\n\n${S}`,
        mentions: [top.id],
      });
      break;
    }

    case 'antidelete': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      if (!isGroup)  return await sock.sendMessage(from, { text: '❌ Groups only.' });
      const a0 = (args[0] || '').toLowerCase();
      const on = a0 === 'on' ? true : a0 === 'off' ? false : !settings.antidelete;
      setGroup(from, { antidelete: on });
      await sock.sendMessage(from, {
        text: `${S}\n🗑️ *ANTI-DELETE: ${on ? 'ON ✅' : 'OFF ❌'}*\n${S}\n\n${on ? 'Deleted messages will be recovered and reposted.' : 'Anti-delete disabled.'}\n\n${S}`,
      });
      break;
    }

    case 'protection': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      const s = getGroup(from);
      await sock.sendMessage(from, {
        text:
`${S}
🛡️ *PROTECTION STATUS*
${S}

Anti-link:    ${s.antilink   ? 'ON ✅' : 'OFF ❌'}
Anti-spam:    ${s.antispam   ? 'ON ✅' : 'OFF ❌'}
Anti-flood:   ${s.antiflood  ? 'ON ✅' : 'OFF ❌'}
Anti-toxic:   ${s.antitoxic  ? 'ON ✅' : 'OFF ❌'}
Anti-raid:    ${s.antiraid   ? 'ON ✅' : 'OFF ❌'}
Anti-delete:  ${s.antidelete ? 'ON ✅' : 'OFF ❌'}
Anti-bot:     ${s.antibot    ? 'ON ✅' : 'OFF ❌'}
Anti-fake:    ${s.antifake   ? 'ON ✅' : 'OFF ❌'}
Anti-swear:   ${s.antiswear  ? 'ON ✅' : 'OFF ❌'}
Auto-hype:    ${s.autohype   ? 'ON ✅' : 'OFF ❌'}
Welcome:      ${s.welcome    ? 'ON ✅' : 'OFF ❌'}
Goodbye:      ${s.goodbye    ? 'ON ✅' : 'OFF ❌'}

${S}`,
      });
      break;
    }

    case 'grouplock': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      if (!isBotAdmin) return await sock.sendMessage(from, { text: '❌ Make ADMIN a group admin first.' });
      await sock.groupSettingUpdate(from, 'locked');
      await sock.sendMessage(from, { text: `${S}\n🔏 *GROUP INFO LOCKED*\n${S}\n\nOnly admins can edit group info.\n\n${S}` });
      break;
    }

    case 'groupreport': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      const activity = getGroupActivity(from);
      const total    = participants.length;
      const active   = participants.filter(p => (activity[canonId(p.id)] || 0) > 0).length;
      const ghosts   = total - active;
      await sock.sendMessage(from, {
        text:
`${S}
📊 *GROUP REPORT*
${S}

👥 Total Members: ${total}
✅ Active:        ${active}
👻 Inactive:      ${ghosts}
📈 Activity Rate: ${total > 0 ? Math.round((active / total) * 100) : 0}%

${S}`,
      });
      break;
    }

    default: break;
  }
}

module.exports = { handleGroupCommand };
