// commands/stealth/index.js
'use strict';
const { getName } = require('../../lib/names');
const nameOf = (n) => { const x = getName(n + '@s.whatsapp.net'); return x ? x + ' · ' : ''; };   // the name you saved them as

const { isOwner, isCoOwner } = require('../../lib/roles');
const { enableAutoDel, disableAutoDel, isAutoDelEnabled } = require('../../lib/database');

const { frame, TOP } = require('../../lib/style');
const watch = require('../../lib/watch');
const identity = require('../../lib/identity');
const { resolveTarget } = require('../../lib/target');
const { findNumber } = require('../../lib/phone');
const { current } = require('../../lib/context');
const S = '═════════ ✦༒✦ ═════════';

// ".autodel 0906… on" / ".autodel on" → { chat, sub, num }
function parseTarget(from, args) {
  const sub = (args.find(a => ['on', 'off'].includes(a.toLowerCase())) || '').toLowerCase();
  const num = findNumber(args, ['on', 'off']);
  return { chat: num ? `${num}@s.whatsapp.net` : from, sub, num };
}

async function handleStealthCommand(sock, msg, from, senderJid, command, args) {
  const isAdmin = isOwner(senderJid) || isCoOwner(senderJid);

  switch (command) {

    // ── .autodel [number] [on|off] — works for another chat when you give a number ──
    case 'autodel': {
      if (!isAdmin) return;
      const { chat, sub, num } = parseTarget(from, args);
      const label = num ? `+${num}` : 'this chat';
      if (sub === 'on') {
        enableAutoDel(chat);
        await sock.presenceSubscribe(chat).catch(() => {});
        await sock.sendMessage(from, { text:
`${frame('⏱️ AUTO-DELETE · ON')}
 ➤ Chat: ${label}
 ➤ If they come online and
    don't reply in 10 min,
    your last message is deleted.
 ➤ Turn off: .autodel${num ? ' ' + num : ''} off
${TOP}` });
      } else if (sub === 'off') {
        disableAutoDel(chat);
        await sock.sendMessage(from, { text: `${frame('⏱️ AUTO-DELETE · OFF')}\n ➤ Chat: ${label}\n${TOP}` });
      } else {
        await sock.sendMessage(from, { text:
`${frame('⏱️ AUTO-DELETE')}
 ➤ ${label}: ${isAutoDelEnabled(chat) ? 'ON ✅' : 'OFF ❌'}
 ➤ .autodel on  /  .autodel off
 ➤ .autodel 2349xxxxxxxxx on
${TOP}` });
      }
      break;
    }

    // ── .spy — tells YOU when a number comes online / goes offline ──
    //   .spy 0906… / +234 906… / 234906…   start watching that exact number
    //   .spy (reply to / @tag someone)     watch that person's real number
    //   .spy off <number>                  stop      (inside their DM the number is optional)
    //   .spy list                          who you are watching
    case 'spy': {
      if (!isOwner(senderJid)) return;
      const sub = (args.find(a => ['on', 'off', 'list'].includes(a.toLowerCase())) || '').toLowerCase();
      if (sub === 'list') {
        const l = watch.listWatch();
        return await sock.sendMessage(from, { text: `${frame('👁️ SPY · LIST')}\n${l.length ? l.map(n => ` ➤ ${nameOf(n)}+${n}  (${watch.stateOf(n)})`).join('\n') : ' ➤ Nobody yet'}\n${TOP}` });
      }
      const words = args.filter(a => !['on', 'off', 'list'].includes(a.toLowerCase()));
      let meta = null;
      if (from.endsWith('@g.us')) meta = await require('../../lib/groupUtil').getMeta(sock, from);
      const t = await resolveTarget(sock, msg, words, { groupMetadata: meta, dmFallback: true, from });
      if (!t || (t.source === 'dm' && isOwner(t.jid)) || !t.number)
        return await sock.sendMessage(from, { text: `${frame('👁️ SPY')}\n ➤ .spy 0906xxxxxxx\n ➤ .spy +234 906 xxx xxxx\n ➤ .spy off 0906xxxxxxx\n ➤ .spy list\n${t && !t.number ? ' ➤ WhatsApp hides that person\'s\n    number — type it instead.\n' : ''}${TOP}` });

      if (sub === 'off') {
        watch.removeWatch(t.number);
        return await sock.sendMessage(from, { text: `${frame('👁️ SPY · OFF')}\n ➤ Stopped watching ${nameOf(t.number)}+${t.number}\n${TOP}` });
      }

      // check the number really is on WhatsApp and use WhatsApp's own exact address for it
      let exact = t.number, found = true;
      try {
        const [chk] = await sock.onWhatsApp(t.number + '@s.whatsapp.net');
        if (!chk || !chk.exists) found = false;
        else if (chk.jid) exact = identity.num(chk.jid);
        if (chk && chk.lid) identity.learn(chk.lid, exact + '@s.whatsapp.net');
      } catch { /* offline lookup failed — carry on with the typed number */ }
      if (!found)
        return await sock.sendMessage(from, { text: `${frame('👁️ SPY')}\n ➤ +${t.number}\n ➤ is not on WhatsApp.\n ➤ Check the number.\n${TOP}` });

      watch.addWatch(exact);
      await identity.lookupLid(sock, exact + '@s.whatsapp.net');       // listen on the @lid address too
      for (const j of watch.subscribeJids().filter(j => identity.num(identity.canon(j)) === exact)) await sock.presenceSubscribe(j).catch(() => {});
      await sock.sendMessage(from, { text:
`${frame('👁️ SPY · ON')}
 ➤ Watching ${nameOf(exact)}+${exact}
 ➤ You get an alert in your DM
    when they come online or
    go offline.
 ➤ Only works if their privacy
    settings show their status.
${TOP}` });
      break;
    }

    case 'schedule': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      const mins     = parseInt(args[0]);
      const schedMsg = args.slice(1).join(' ');
      if (!mins || !schedMsg)
        return await sock.sendMessage(from, { text: '⏰ Format: *.schedule [minutes] [message]*' });
      setTimeout(async () => {
        await (current.sock || sock).sendMessage(from, {
          text: `${S}\n📅 *SCHEDULED MESSAGE*\n${S}\n\n${schedMsg}\n\n${S}`,
        });
      }, mins * 60 * 1000);
      await sock.sendMessage(from, { text: `✅ Scheduled in *${mins} minute(s)*.` });
      break;
    }

    // FIX — auth check added
    case 'reminder': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      const mins         = parseInt(args[0]);
      const reminderText = args.slice(1).join(' ');
      if (!mins || !reminderText)
        return await sock.sendMessage(from, { text: '⏰ Format: *.reminder [minutes] [text]*' });
      setTimeout(async () => {
        await (current.sock || sock).sendMessage(from, {
          text: `${S}\n⏰ *REMINDER*\n${S}\n\n@${identity.num(identity.canon(senderJid))}, you asked me to remind you:\n\n_${reminderText}_\n\n${S}`,
          mentions: [senderJid],
        });
      }, mins * 60 * 1000);
      await sock.sendMessage(from, { text: `✅ Reminder set in *${mins} minute(s)*.` });
      break;
    }

    default: break;
  }
}

module.exports = { handleStealthCommand };
