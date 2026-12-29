// lib/credits.js — who built this bot. Printed to the Termux console every time the
// bot connects (fresh pairing AND every reconnect), on every deployment, everywhere.
// This is NOT shown to WhatsApp chats — it is a console-only credit, so it never
// clutters the bot's messages, but it is impossible to miss when running in Termux.
'use strict';

const { DEV_NAME, DEV_NUMBER } = require('./brand');

function printBanner() {
  const lines = [
    '════════════════════════════════════════',
    '              A D M I N   B O T',
    '════════════════════════════════════════',
    `  Developer : ${DEV_NAME}`,
    `  Contact   : +${DEV_NUMBER}`,
    '  This bot and its code belong to the',
    '  developer above, no matter who runs',
    '  this copy or where it is deployed.',
    '════════════════════════════════════════',
  ];
  console.log('\n' + lines.join('\n') + '\n');
}

module.exports = { printBanner };
