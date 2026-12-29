// commands/protection/index.js
'use strict';

const { isOwner, isCoOwner }                                     = require('../../lib/roles');
const { setDefense, isDefenseActive } = require('../../lib/database');
const { getAttackLog }                                           = require('../../lib/bankia');

const S = '═════════ ✦༒✦ ═════════';

async function handleProtectionCommand(sock, msg, from, senderJid, command) {
  const isAdmin = isOwner(senderJid) || isCoOwner(senderJid);

  switch (command) {

    case 'defense': {
      if (!isAdmin) return await sock.sendMessage(from, { text: '❌ Admins only.' });
      const active = isDefenseActive();
      if (active) {
        setDefense(false);
        await sock.sendMessage(from, {
          text: `${S}\n🔓 *STRICT MODE: OFF*\n${S}\n\nCore Shield stays ON (it can never be\nturned off). Strict mode is now OFF.\n\n${S}`,
        });
      } else {
        setDefense(true);
        await sock.sendMessage(from, {
          text:
`${S}
🛡️ *STRICT MODE: ON ✅*
${S}

*Active Shields:*

• Deep message scan (whole payload)  ✅\n• Media size / metadata checks       ✅\n• Command rate limit + auto-ignore   ✅\n• Safe-link filter (no local access) ✅
• Contact / vcard bomb blocker       ✅
• Mass-mention + nesting blocker     ✅
• Interactive / order / template     ✅
  payload limits
• Invisible / bidi / zalgo filter    ✅
• Flood + rate limit                 ✅
• Auto-blacklist + remove / block    ✅
• Rate-limited owner alerts          ✅
• Memory + freeze watchdog restart   ✅
• Saved attack log (.attacklog)      ✅

${S}

_Core Shield is always on. Strict mode\nlowers flood limits even further._

${S}`,
        });
      }
      break;
    }

    case 'attacklog': {
      if (!isAdmin) return;
      const log = getAttackLog();
      if (!log.length) return await sock.sendMessage(from, { text: `${S}\n📋 No attacks logged yet.\n${S}` });
      const text = `${S}\n*🚨 ATTACK LOG (Last ${Math.min(log.length, 10)})*\n${S}\n\n` +
        log.slice(-10).reverse().map((l, i) =>
          `${i + 1}. 👤 ${l.jid?.split('@')[0]}\n   🔴 ${l.type}\n   🕐 ${new Date(l.time).toLocaleString()}`
        ).join('\n\n') + `\n\n${S}`;
      await sock.sendMessage(from, { text });
      break;
    }

    default: break;
  }
}

module.exports = { handleProtectionCommand };
