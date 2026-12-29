// commands/main/index.js — alive, owner
// plus the pairing commands: pair, listpair, unpair   (see lib/pairing.js)
'use strict';
const { frame, TOP } = require('../../lib/style');
const pics = require('../../lib/pics');
const { DEV_NAME, DEV_NUMBER } = require('../../lib/brand');
const { isOwner } = require('../../lib/roles');
const { getBotMode } = require('../../lib/database');
const { takeNumber } = require('../../lib/phone');
const settings = require('../../lib/settings');
const limiter = require('../../lib/limiter');
const identity = require('../../lib/identity');
const { als } = require('../../lib/context');
const pkg = require('../../package.json');

const say = (sock, from, title, lines) => sock.sendMessage(from, { text: `${frame(title)}\n${[].concat(lines).join('\n')}\n${TOP}` });
const ownerNum = () => (process.env.OWNER_NUMBER || '').replace(/\D/g, '');
const botName = () => process.env.BOT_NAME || 'ADMIN-MD';
const link = (...names) => { for (const n of names) { const v = (process.env[n] || '').trim(); if (/^https?:\/\//i.test(v)) return v; } return ''; };

function uptimeText(sec = process.uptime()) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  return [d && `${d}d`, (d || h) && `${h}h`, `${m}m`, `${s}s`].filter(Boolean).join(' ');
}
const ramText = () => `${Math.round(process.memoryUsage().rss / 1048576)} MB`;

async function handleMainCommand(sock, msg, from, senderJid, command, args) {
  switch (command) {

    // ── .alive ──
    case 'alive': {
      const t0 = Date.now();
      await sock.sendPresenceUpdate('composing', from).catch(() => {});
      const ping = Date.now() - t0;
      await say(sock, from, `🟢 ${botName()} · ONLINE`, [
        ` ➤ Status: alive and ready`,
        ` ➤ Uptime: ${uptimeText()}`,
        ` ➤ Speed: ${ping} ms`,
        ` ➤ Mode: ${String(getBotMode()).toUpperCase()}`,
        ` ➤ Prefix: ${settings.getPrefix()}`,
        ` ➤ RAM: ${ramText()}`,
        ` ➤ Version: v${pkg.version}`,
        ` ➤ Type ${settings.getPrefix()}menu to begin`,
      ]);
      break;
    }

    // ── .owner — the developer's details (always the developer, whoever runs the bot) ──
    case 'owner': {
      // ONE message: the developer's contact card, with the ADMIN picture and the details shown on top of it
      const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:${DEV_NAME} (Developer)\nORG:${DEV_NAME};\nTEL;type=CELL;type=VOICE;waid=${DEV_NUMBER}:+${DEV_NUMBER}\nEND:VCARD`;
      const thumb = require('../../lib/pics').buffer('admin.jpg') || require('../../lib/pics').buffer('bot_image.jpg');
      const body = { contacts: { displayName: `${DEV_NAME} (Developer)`, contacts: [{ vcard }] } };
      if (thumb) body.contextInfo = { externalAdReply: { title: 'DEVELOPER INFO', body: `Developer: ${DEV_NAME} | Contact: +${DEV_NUMBER}`, thumbnail: thumb, mediaType: 1, renderLargerThumbnail: true, showAdAttribution: false } };
      await sock.sendMessage(from, body, { quoted: msg });
      break;
    }

    // ── .pair <number> — link another WhatsApp number to this bot (OWNER ONLY) ──
    // The pairing code is sent in the SAME chat where .pair was typed (not into your DM).
    case 'pair': {
      // Only the real owner (lib/brand.js — fixed in code). Co-owners, VIPs, paired people and anyone who just runs the file can not.
      // A command that arrives through a paired person's own connection is refused too, whoever typed it.
      const viaPaired = !!(als.getStore() && als.getStore().session);
      if (!isOwner(senderJid) || viaPaired) {
        return say(sock, from, '🔒 OWNER ONLY', [' ➤ Only the bot owner can pair', '    a new number.']);
      }
      const pairing = require('../../lib/pairing');
      const { number } = takeNumber(args);
      if (!number) return say(sock, from, '🔗 PAIR', [` ➤ ${settings.getPrefix()}pair <number>`, ' ➤ Example: .pair 2349012345678', ' ➤ The person gets a code to type', '    in WhatsApp → Linked Devices.', ` ➤ Paired now: ${pairing.count()} / ${pairing.LIMIT}`]);
      if (number === ownerNum()) return say(sock, from, '🔗 PAIR', [' ➤ That is your own number.']);
      try {
        const [check] = await sock.onWhatsApp(number + '@s.whatsapp.net').catch(() => []);
        if (check && check.exists === false) return say(sock, from, '🔗 PAIR', [` ➤ +${number} is not on WhatsApp.`]);
      } catch { /* checking is optional */ }
      sock.sendMessage(from, { react: { text: '🔗', key: msg.key } }).catch(() => {});
      // later news (linked / ran out of time) comes back to the chat you used .pair in
      const notify = (text, pic) => {
        const body = `${frame('🔗 PAIR')}\n${text.split('\n').map(l => ' ' + l).join('\n')}\n${TOP}`;
        const img = pic && pics.buffer(pic);
        return sock.sendMessage(from, img ? { image: img, caption: body } : { text: body }).catch(() => {});
      };
      try {
        const { code } = await pairing.startPairing(number, notify);
        const shown = code && code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
        const codeText = `${frame('🔗 PAIRING CODE')}\n ➤ For: +${number}\n\n     *${shown}*\n\n 1. Open WhatsApp\n 2. Linked Devices\n 3. Link a Device\n 4. \"Link with phone\n    number instead\"\n 5. Type the code\n ➤ Valid for 3 minutes.\n${TOP}`;
        const codePic = pics.buffer('bot');
        await sock.sendMessage(from, codePic ? { image: codePic, caption: codeText } : { text: codeText });
      } catch (e) {
        console.log('[PAIR] failed:', e.message);
        await say(sock, from, '🔗 PAIR', [` ➤ ${e.message}`]);
      }
      break;
    }

    // ── .pairlink — a ONE-TIME web link: the person opens it, types their number, gets the pairing code on the page ──
    case 'pairlink': case 'weblink': {
      const viaPaired = !!(als.getStore() && als.getStore().session);
      if (!isOwner(senderJid) || viaPaired) return say(sock, from, '🔒 OWNER ONLY', [' ➤ Only the bot owner can make', '    a pairing link.']);
      const web = require('../../lib/webpair');
      if (!web.ENABLED()) return say(sock, from, '🌐 PAIR LINK', [' ➤ The web pairing site is turned off.', ' ➤ Set WEBPAIR_ENABLED=true in .env.']);
      const pairing = require('../../lib/pairing');
      if (pairing.count() >= pairing.LIMIT) return say(sock, from, '🌐 PAIR LINK', [` ➤ Pair limit reached (${pairing.LIMIT}).`, ' ➤ Remove one with .unpair, or raise', '    PAIR_LIMIT in .env.']);
      const { url, minutes } = web.makeLink();
      const how = {
        tunnel: [' ➤ Valid for ' + minutes + ' minutes, one person, 3 tries.', ' ➤ Send the next message to them.'],
        url: [' ➤ Valid for ' + minutes + ' minutes, one person, 3 tries.', ' ➤ Send the next message to them.'],
        starting: [' ➤ The public tunnel is still starting.', '    Send .pairlink again in 20 seconds.'],
        lan: [' ➤ This link works only on the SAME Wi-Fi.', ' ➤ For anyone else, install a tunnel:', '    pkg install cloudflared'],
        local: [' ➤ This link works only on this phone.', ' ➤ So other people can open it:', '    pkg install cloudflared', '    then restart the bot.'],
      }[web.reach()];
      // when the link is ready, ONLY the link message is sent (the "PAIR LINK" notice before it is gone)
      if (!['tunnel', 'url', 'lan'].includes(web.reach())) await say(sock, from, '🌐 PAIR LINK', how);
      if (['tunnel', 'url', 'lan'].includes(web.reach())) {
        const pics = require('../../lib/pics');
        const dp = pics.buffer('pairlink_dp.jpg');
        const caption = `Link your WhatsApp to ${process.env.BOT_NAME || 'ADMIN-MD'}:\n${url}`;
        await sock.sendMessage(from, dp ? { image: dp, caption } : { text: caption });
      }
      break;
    }

    case 'listpair': {
      if (!isOwner(senderJid)) return say(sock, from, '🔒 OWNER ONLY', [' ➤ Only the bot owner can use this.']);
      const rows = require('../../lib/pairing').list();
      if (!rows.length) return say(sock, from, '🔗 PAIRED NUMBERS', [' ➤ Nobody is paired.', ` ➤ Use ${settings.getPrefix()}pair <number>`]);
      const icon = { online: '🟢', connecting: '🟡', pairing: '⏳', offline: '⚫', closed: '⚫' };
      await say(sock, from, `🔗 PAIRED · ${rows.length}`, [...rows.map(r => ` ${icon[r.status] || '⚫'} +${r.number} · ${r.status}`), ` ➤ Remove: ${settings.getPrefix()}unpair <number>`]);
      break;
    }

    case 'unpair': {
      if (!isOwner(senderJid)) return say(sock, from, '🔒 OWNER ONLY', [' ➤ Only the bot owner can use this.']);
      const { number } = takeNumber(args);
      if (!number) return say(sock, from, '🔗 UNPAIR', [` ➤ ${settings.getPrefix()}unpair <number>`, ` ➤ See them: ${settings.getPrefix()}listpair`]);
      const r = await require('../../lib/pairing').unpair(number);
      await say(sock, from, '🔗 UNPAIR', r
        ? [` ➤ +${number} removed ✅`, ' ➤ Their paired rank and login are deleted.', !r.loggedOut && ' ➤ Their bot was offline, so ask them to', '    remove ADMIN in Linked Devices.'].filter(Boolean)
        : [` ➤ +${number} was not paired.`]);
      break;
    }
  }
}

module.exports = { handleMainCommand, uptimeText };
