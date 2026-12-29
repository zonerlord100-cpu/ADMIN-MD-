// commands/fun/index.js
// Emoji-edit reactions (.happy/.angry/.shy/.confused/.sad) and anime kiss/hug GIFs.
'use strict';

const axios = require('axios');

// ── Emoji-edit effect: send ONE message, then edit that SAME message rapidly
// through ~20 emoji, using WhatsApp's edit-message feature (no new messages). ──
const EMOJI_SETS = {
  happy:    ['😀','😃','😄','😁','😆','😊','🙂','😇','😸','🤗','😺','😍','🥳','😁','😄','😀','😃','🤩','😄','😁'],
  angry:    ['😠','😡','🤬','😤','👿','😾','💢','😠','😡','🤬','😤','👺','😠','😡','💢','😤','👿','😾','😡','😠'],
  shy:      ['😳','☺️','🙈','😊','🥺','😅','😶','😖','😳','🙊','☺️','😊','🥺','😳','🙈','😅','😳','🥺','😊','😳'],
  confused: ['😕','🤔','😵','🤷','😵‍💫','🫤','😖','😣','😕','🤨','😵','🤷','😖','🫤','😕','🤔','😵‍💫','😣','😕','🤷'],
  sad:      ['😢','😭','🥺','😞','😔','💔','😿','😥','😢','😭','😞','🥺','😔','💔','😿','😥','😢','😭','😔','😞'],
};

async function emojiEdit(sock, msg, from, name) {
  const list = EMOJI_SETS[name];
  // When you typed the command yourself (fromMe — e.g. your own "Message Yourself" chat),
  // WhatsApp lets this same account edit that very message. So instead of sending a new
  // message, your own ".angry" turns directly into the emoji and cycles from there.
  // Only your own account can edit a message it sent — when someone else triggers this
  // (a group member, a paired number), the bot sends a fresh message and edits that one.
  const canEditOwn = !!(msg.key && msg.key.fromMe);
  let key;
  if (canEditOwn) {
    await sock.sendMessage(from, { text: list[0], edit: msg.key }, { rawText: true }).catch(() => {});
    key = msg.key;
  } else {
    const sent = await sock.sendMessage(from, { text: list[0] }, { quoted: msg, rawText: true });
    if (!sent || !sent.key) return;
    key = sent.key;
  }
  for (let i = 1; i < list.length; i++) {
    await new Promise((r) => setTimeout(r, 250));
    await sock.sendMessage(from, { text: list[i], edit: key }, { rawText: true }).catch(() => {});
  }
}

// ── Kiss / Hug — real anime GIFs (never still images) from nekos.best (free, no key) ──
// Exactly one GIF per trigger.
// every command below sends ONE random anime GIF (a different one each time — each category holds hundreds), no frame, no text.
// nekos.best is the main source, waifu.pics the backup (and the source of the few that only it has).
const NEKO_GIFS = ['baka','bite','blush','bored','cry','cuddle','dance','facepalm','feed','handhold','handshake','highfive','hug','kick','kiss','laugh','lurk','nod','nom','nope','pat','peck','poke','pout','punch','run','shoot','shrug','slap','sleep','smile','smug','stare','think','thumbsup','tickle','wave','wink','yawn','yeet'];
const WAIFU_ONLY = ['bonk','lick','glomp','kill','cringe','bully','awoo'];
const WAIFU_HAS = new Set(['bully','cuddle','cry','hug','awoo','kiss','lick','pat','smug','bonk','yeet','blush','smile','wave','highfive','handhold','nom','bite','glomp','slap','kill','kick','wink','poke','dance','cringe']);
const GIF_COMMANDS = [...new Set([...NEKO_GIFS, ...WAIFU_ONLY])];

const UA = { 'User-Agent': 'ADMIN-MD (WhatsApp bot)' };
async function nekoGif(category) {
  // nekos.best REJECTS requests with no User-Agent header at all (its docs require one on every call)
  if (NEKO_GIFS.includes(category)) {
    try {
      const { data } = await axios.get(`https://nekos.best/api/v2/${category}`, { timeout: 12000, headers: UA });
      const r = data && data.results && data.results[0];
      if (r && r.url) return r.url;
    } catch { /* fall through to the backup source */ }
  }
  if (WAIFU_HAS.has(category)) {
    const { data } = await axios.get(`https://api.waifu.pics/sfw/${category}`, { timeout: 12000, headers: UA });
    if (data && data.url) return data.url;
  }
  return null;
}

async function sendWaifu(sock, msg, from, category, caption) {
  const fs = require('fs');
  const { run, tmpFile, rm } = require('../../lib/tools');
  let gifPath, mp4Path;
  try {
    const url = await nekoGif(category);
    if (!url || !/\.gif($|\?)/i.test(url)) throw new Error('no gif');
    const { data } = await axios.get(url, { responseType: 'arraybuffer', timeout: 20000, headers: { 'User-Agent': 'ADMIN-MD (WhatsApp bot)' } });
    // Raw .gif bytes sent as "video" don't actually play in WhatsApp — WhatsApp's "GIF" is
    // really a looping MP4 under the hood. Convert it for real with ffmpeg first (same tool
    // already used elsewhere in this bot), or it just delivers as a frozen/broken video.
    gifPath = tmpFile('gif');
    mp4Path = tmpFile('mp4');
    fs.writeFileSync(gifPath, Buffer.from(data));
    await run('ffmpeg', ['-i', gifPath, '-movflags', 'faststart', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', mp4Path]);
    const mp4Buf = fs.readFileSync(mp4Path);
    await sock.sendMessage(from, { video: mp4Buf, gifPlayback: true });   // the GIF alone — no caption, no frame, no quoted reply box
  } catch (e) {
    if (e.missing) {
      await sock.sendMessage(from, { text: `❌ This needs ffmpeg installed. In Termux, run:\npkg install ffmpeg` });
    } else {
      console.log(`[FUN] ${category} gif failed:`, e.message);
      await sock.sendMessage(from, { text: `❌ Could not fetch that right now. Try again in a moment.` });
    }
  } finally {
    rm(gifPath, mp4Path);
  }
}

// ── Breakup / Crush — group only, two random members (no gender logic), English only ──
const BREAKUP_LINES = [
  '💔 Heartbreak alert! @A and @B just broke up — it\'s over!',
  '💔 @A caught feelings for someone else and left @B heartbroken!',
  '💔 @A and @B are officially done. No more "we", just "me"!',
];
const CRUSH_LINES = [
  '😳 @A has a secret crush on @B! The group knows now 👀',
  '😳 Someone saw @A staring at @B all night... crush confirmed!',
  '😳 @A can\'t stop thinking about @B. It\'s giving crush energy!',
];

async function pickTwo(sock, msg, from, meta, lines, emoji) {
  const participants = (meta && meta.participants) || [];
  const botIdsNow = require('../../lib/groupUtil').botIds(sock);
  const identity = require('../../lib/identity');
  const pool = participants.filter((p) => !botIdsNow.includes(identity.canon(p.id)));
  if (pool.length < 2) return await sock.sendMessage(from, { text: `❌ Not enough people in this group for that.` });
  const shuffled = [...pool].sort(() => Math.random() - 0.5);
  const [a, b] = shuffled;
  const line = lines[Math.floor(Math.random() * lines.length)]
    .replace('@A', `@${a.id.split('@')[0]}`)
    .replace('@B', `@${b.id.split('@')[0]}`);
  await sendWaifu(sock, msg, from, emoji, undefined).catch(() => {});
  await sock.sendMessage(from, { text: line, mentions: [a.id, b.id] }, { quoted: msg });
}

async function handleFunCommand(sock, msg, from, senderJid, command, args, isGroup, meta) {
  if (EMOJI_SETS[command]) { await emojiEdit(sock, msg, from, command); return true; }
  if (GIF_COMMANDS.includes(command)) { await sendWaifu(sock, msg, from, command); return true; }
  if (command === 'breakup' || command === 'crush') {
    if (!isGroup) { await sock.sendMessage(from, { text: '❌ This command can only be used in groups!' }); return true; }
    await pickTwo(sock, msg, from, meta, command === 'breakup' ? BREAKUP_LINES : CRUSH_LINES, command === 'breakup' ? 'cry' : 'blush');
    return true;
  }
  return false;
}

module.exports = { handleFunCommand, EMOJI_SETS, GIF_COMMANDS };
