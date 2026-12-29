// lib/triggers.js — Hidden Special Triggers v19
//   ADMIN · DOMAINEXPANSION · BANKAI · ALLMIGHTYPUSH
// Rule for every trigger that has audio: ALL text/image first, audio LAST.
'use strict';

const fs   = require('fs');
const path = require('path');
const { isOwner, isCoOwner, isVIP } = require('./roles');
const { wakeUp }          = require('./wake');
const { activateBankia }  = require('./bankia');
const { TOP, BOT, frame, center, sleep } = require('./style');
const pics = require('./pics');

const asset = (name) => path.join(__dirname, '../assets', name);

// Audio is ALWAYS attempted last, and a failure is printed in Termux (never hidden).
async function sendAudioLast(sock, from, file) {
  const p = asset(file);
  if (!fs.existsSync(p)) { console.log('[AUDIO] file missing:', p); return; }
  try {
    await sock.sendMessage(from, { audio: fs.readFileSync(p), mimetype: 'audio/mpeg', ptt: false });
  } catch (e) {
    console.log('[AUDIO FAIL]', file, '-', e.message);
  }
}

// Run one step; if it fails, say why and carry on so the audio still goes out.
async function step(label, fn) {
  try { await fn(); } catch (e) { console.log('[TRIGGER STEP FAIL]', label, '-', e.message); }
}

// ── ADMIN TRIGGER — role-based image + AWAIT YOUR COMMAND ─────
async function handleADMIN(sock, msg, from, senderJid) {
  if (!isOwner(senderJid) && !isCoOwner(senderJid) && !isVIP(senderJid)) return;

  wakeUp(senderJid);
  await sock.sendMessage(from, { react: { text: '🥷', key: msg.key } });

  const caption =
`${frame('ADMIN')}
${center('.')}
${center('.')}
${center('.')}
${center('AWAIT YOUR COMMAND')}
${TOP}`;

  const img = pics.buffer('admin');
  if (img) await sock.sendMessage(from, { image: img, caption });
  else await sock.sendMessage(from, { text: caption });
}

// ── DOMAIN EXPANSION TRIGGER ──────────────────────────────────
// Laid out exactly like the draft: boxes and the words ADMIN / SHADOW REALM / BANKAI centered,
// everything else left, long lines broken by hand so no word is left alone on a line.
// Timing: 3 s after the reaction, then 2 s · 2 s · 2 s · 3 s between the messages, 1.5 s before the song.
const bullet = (...lines) => lines.map((l, i) => (i === 0 ? '◆ ' : '   ') + l).join('\n');

async function handleDOMAINEXPANSION(sock, msg, from, senderJid) {
  if (!isOwner(senderJid) && !isCoOwner(senderJid)) return;

  await sock.sendMessage(from, { react: { text: '💀', key: msg.key } });
  await sleep(3000);

  try {
    await sock.sendMessage(from, { text: `${frame('𝗗𝗢𝗠𝗔𝗜𝗡 𝗘𝗫𝗣𝗔𝗡𝗦𝗜𝗢𝗡')}\n\n\n${center('𝗦𝗛𝗔𝗗𝗢𝗪 𝗥𝗘𝗔𝗟𝗠')}` });
    await sleep(2000);

    await sock.sendMessage(from, {
      text: ['The heavens darken...', 'The boundaries of', 'reality disappear.', 'An endless shadow', 'engulfs existence.', 'The presence of ADMIN', 'TERRIFIES the nature'].join('\n'),
    });
    await sleep(2000);

    const effects = `${frame('𝗗𝗢𝗠𝗔𝗜𝗡 𝗘𝗙𝗙𝗘𝗖𝗧𝗦')}\n\n${[bullet('All attacks are granted', 'access denied'), bullet('All knees shall bow'), bullet('All attacks return', '10× stronger')].join('\n')}`;
    const img = pics.buffer('domainexpansion.jpg');
    if (img) await sock.sendMessage(from, { image: img, caption: effects });
    else await sock.sendMessage(from, { text: effects });
    await sleep(2000);

    await sock.sendMessage(from, {
      text: `${frame('𝗗𝗢𝗠𝗔𝗜𝗡 𝗧𝗘𝗖𝗛𝗡𝗜𝗤𝗨𝗘𝗦')}\n\n${center('Absolute Authority')}\n${center('Cursed Authority')}\n${center('Overruled Dominion')}`,
    });
    await sleep(3000);

    await sock.sendMessage(from, {
      text: `${TOP}\n\n${center('ADMIN')}\n\nEvery command is law.\nEvery message is fate.\nEvery system obeys.\n\n${center('𝗕𝗔𝗡𝗞𝗔𝗜!!')}\n\n${TOP}`,
    });
  } catch (e) {
    console.log('[DOMAINEXPANSION] text step failed:', e.message);
  }

  // song is LAST — always attempted, even if a text step failed
  await sleep(1500);
  await sendAudioLast(sock, from, 'domainexpansion.mp3');
}

// ── ALLMIGHTYPUSH TRIGGER — the Pain picture with his speech, audio last ───────
async function handleALLMIGHTYPUSH(sock, msg, from, senderJid) {
  if (!isOwner(senderJid) && !isCoOwner(senderJid)) return;

  await sock.sendMessage(from, { react: { text: '⚡', key: msg.key } });
  await sleep(1500);

  try {
    const speech =
`${frame('P A I N')}
Feel pain.
Contemplate pain.
Accept pain.
Know pain.
${TOP}
Those who do not
know pain will never
understand true peace.
${BOT}
I will never forget
the pain that Yahiko
suffered.

And now...
this world shall
know pain.
${TOP}
${center('⚡ ALMIGHTY PUSH! ⚡')}
${BOT}`;
    const img = pics.buffer('allmightypush.jpg');
    if (img) await sock.sendMessage(from, { image: img, caption: speech });
    else await sock.sendMessage(from, { text: speech });

    // ── YOUR OWN ADDITION — edit lib/custom/almightypush_custom.js ───────────
    // Runs right after the original speech above, still before the audio.
    // Does nothing until you replace the placeholder text in that file.
    await sleep(1200);
    const { CUSTOM_TEXT } = require('./custom/almightypush_custom');
    if (CUSTOM_TEXT && CUSTOM_TEXT.trim() && CUSTOM_TEXT.trim() !== 'ADD YOUR TEXT HERE') {
      await step('custom text', () => sock.sendMessage(from, { text: CUSTOM_TEXT }));
    }
  } catch (e) {
    console.log('[ALLMIGHTYPUSH] text step failed:', e.message);
  }

  // audio is LAST — always attempted
  await sleep(1500);
  await sendAudioLast(sock, from, 'allmightypush.mp3');
}

// ── BANKAI TRIGGER ────────────────────────────────────────────
async function handleBANKAI(sock, msg, from, senderJid) {
  if (!isOwner(senderJid) && !isCoOwner(senderJid)) {
    return;
  }
  await sock.sendMessage(from, { react: { text: '⚔️', key: msg.key } });
  await activateBankia(sock, from, msg.key);
}

// ── SUKUNA — "I FORBID YOU FROM USING WHATSAPP" ──────────────────────────────
// Unlike .angry/.sad, this ONE keeps the bot's default boxed draft style, on purpose.
async function handleSUKUNA(sock, msg, from, senderJid) {
  await sock.sendMessage(from, { react: { text: '👹', key: msg.key } });
  const img = pics.buffer('sukuna.jpg');
  const caption = frame('👹 KNOW YOUR PLACE, FOOL');
  if (img) await sock.sendMessage(from, { image: img, caption });
  else await sock.sendMessage(from, { text: caption });
}

// ── HOLLOW TECHNIQUE: PURPLE — GOJO's signature sequence ─────────────────────
async function handleHOLLOWPURPLE(sock, msg, from, senderJid) {
  await sock.sendMessage(from, { react: { text: '🟣', key: msg.key } });
  const img1 = pics.buffer('gojo1.jpg');
  if (img1) await sock.sendMessage(from, { image: img1 });
  await sleep(1000);
  const img2 = pics.buffer('gojo2.jpg');
  const caption = 'Throughout Heaven and Earth, I alone am the Honored One.';
  if (img2) await sock.sendMessage(from, { image: img2, caption });
  else await sock.sendMessage(from, { text: caption });
}

// ── SILENT REACT ──────────────────────────────────────────────
// Wrong / unknown commands get NO reaction at all.
async function handleSilentReact() {}

module.exports = { handleADMIN, handleDOMAINEXPANSION, handleBANKAI, handleALLMIGHTYPUSH, handleSUKUNA, handleHOLLOWPURPLE, handleSilentReact };
