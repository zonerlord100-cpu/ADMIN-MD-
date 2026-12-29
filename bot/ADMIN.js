// ═════════════════════════════════════════════════════════════
//   ✦༒✦  A D M I N  ✦༒✦
//   Start with:  node ADMIN.js      (or: npm start)
//
//   This file is only the LAUNCHER. It starts bot.js and keeps it alive
//   (auto-restart on crash, safe .restart, one copy only).
//   The bot itself is bot.js, the command router is lib/router.js.
// ═════════════════════════════════════════════════════════════
'use strict';

if (process.env.ADMIN_CHILD === '1' || process.env.ADMIN_SUPERVISED === '0') {
  require('./bot.js');
} else {
  require('./lib/supervisor').run(__filename);
}
