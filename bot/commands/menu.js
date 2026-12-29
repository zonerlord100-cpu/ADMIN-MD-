// commands/menu.js
//   .menu      image + live info card, then every group (commands only), one message per group
//   .allmenu   same image + every command WITH what it does, then the song LAST
//   .ownermenu .groupmenu .mediamenu .gamemenu .aimenu .protectionmenu .settingsmenu .stealthmenu .toolsmenu
//              → only that one group (commands only)
'use strict';

const fs   = require('fs');
const path = require('path');
const { frame, BOT, wrap } = require('../lib/style');
const pics = require('../lib/pics');
const settings = require('../lib/settings');
const plugins = require('../lib/plugins');
const { DEV_NAME: DEV } = require('../lib/brand');   // fixed: whoever runs this bot, the developer is ADMIN

// ── COMMAND GROUPS (this is the order they are sent in) ──────
const BLOCKS = [
  {
    key: 'owner', icon: '👑', label: 'OWNER', menu: 'ownermenu', aliases: ['mainmenu', 'ownersmenu'],
    cmds: ['menu', 'allmenu', 'alive', 'ping', 'owner', 'pair', 'pairlink', 'listpair', 'unpair', 'stats', 'botinfo', 'broadcast', 'addco', 'removeco', 'listco', 'addvip', 'removevip', 'listvip', 'block', 'unblock', 'listban', 'public', 'mute', 'unmute', 'private', 'setreply', 'delreply', 'wake', 'commandlog', 'deleted', 'send', 'join', 'pin', 'unpin', 'del', 'dmoff', 'dmon', 'spam', 'aitest', 'restart', 'shutdown'],
  },
  {
    key: 'group', icon: '👥', label: 'GROUP', menu: 'groupmenu', aliases: [],
    cmds: ['tagall', 'hidetag', 'kick', 'kickall', 'add', 'promote', 'demote', 'mute', 'unmute', 'warn', 'unwarn', 'ban', 'invite', 'revoke', 'ginfo', 'opentime', 'closetime', 'leave', 'ghostlist', 'graveyard', 'mostactive', 'crown', 'welcome', 'goodbye', 'autohype', 'protection', 'grouplock', 'groupreport', 'ghostrandom', 'sendtoall'],
  },
  {
    key: 'media', icon: '📸', label: 'MEDIA', menu: 'mediamenu', aliases: ['dlmenu', 'downloadmenu', 'searchmenu'],
    cmds: ['dp', 'sticker', 'enhance', 'vv', 'wow', 'stt', 'vt', 'save', 'meme', 'blur', 'gray', 'download', 'tiktok', 'instagram', 'facebook', 'twitter', 'play', 'video', 'girlvideo', 'girlpic', 'apk', 'mediafire', 'gitclone', 'pinterest', 'anime', 'imdb', 'wallpaper', 'lyrics'],
  },
  {
    key: 'games', icon: '🎮', label: 'GAMES', menu: 'gamemenu', aliases: ['gamesmenu'],
    cmds: ['roastme', 'oracle', 'cursed', 'drama', '8ball', 'ship', 'tictactoe', 'ttt', 'riddle', 'truth', 'dare', 'wyr', 'roastbattle', 'verdict', 'flex', 'certificate', 'wanted', 'roll'],
  },
  {
    key: 'ai', icon: '🤖', label: 'AI', menu: 'aimenu', aliases: [],
    cmds: ['ai', 'removebg', 'summarize', 'grammar', 'spell', 'story', 'vibe', 'joke', 'quote', 'fact', 'advice', 'motivation', 'pickup', 'tts', 'persona', 'quotefromimage', 'app', 'marry'],
  },
  {
    key: 'protection', icon: '🔒', label: 'PROTECTION', menu: 'protectionmenu', aliases: ['protectmenu'],
    cmds: ['defense', 'attacklog', 'antilink', 'antispam', 'antiflood', 'antitoxic', 'antiraid', 'antidelete', 'antibot', 'antifake', 'antiswear'],
  },
  {
    key: 'settings', icon: '⚙️', label: 'SETTINGS', menu: 'settingsmenu', aliases: ['switchmenu'],
    cmds: ['settings', 'setprefix', 'presence', 'alwaysonline', 'anticall', 'antiedit', 'autoviewstatus', 'autoreactstatus', 'autorecording', 'autoreact', 'wakegate', 'rolereact', 'viplog', 'denyalert', 'triggers', 'autoreply', 'cid'],
  },
  {
    key: 'stealth', icon: '🕵️', label: 'STEALTH', menu: 'stealthmenu', aliases: [],
    cmds: ['schedule', 'reminder', 'autodel', 'spy'],
  },
  {
    key: 'fun', icon: '🎭', label: 'FUN', menu: 'funmenu', aliases: [],
    cmds: ['happy', 'angry', 'shy', 'confused', 'sad', 'breakup', 'crush', ...require('./fun/index').GIF_COMMANDS],
  },
  {
    key: 'tools', icon: '🛠️', label: 'TOOLS', menu: 'toolsmenu', aliases: ['toolmenu'],
    cmds: ['calc', 'translate', 'qr', 'getdevice', 'setfont', 'listfont', 'defaultfont', 'setmenuimg', 'delmenuimg', 'fakechat', 'tourl', 'logo', 'html', 'npm', 'gitstalk', 'weather', 'news', 'dictionary', 'time'],
  },
];

// ── WHAT EACH COMMAND DOES (used by .allmenu) ────────────────
const DESC = {
  join: 'Makes the bot join a WhatsApp group from its invite link (.join <link>, or reply to a message that has the link)',
  pin: 'Pins the message you reply to (.pin 24h · 7d · 30d)',
  unpin: 'Unpins the message you reply to',
  del: 'Deletes the message you reply to',
  time: 'The time and date now',
  // owner
  menu: 'Live info card + every group of commands',
  allmenu: 'Every command with what it does, plus the song',
  alive: 'Shows the bot is online (uptime, speed, RAM)',
  ping: 'Shows bot speed',
  owner: 'Sends the owner\'s contact',
  pair: 'Links another WhatsApp number to this bot with a pairing code (.pair 234xxx) — owner only',
  pairlink: 'Makes a one-time web link: the person opens it and gets their pairing code on the page — owner only',
  listpair: 'Lists paired numbers',
  unpair: 'Removes a paired number (.unpair 234xxx)',
  stats: 'RAM, platform and bot status',
  botinfo: 'Bot name, version and owner',
  broadcast: 'Sends a message to all groups',
  addco: 'Makes someone Co-Owner, group or DM (also .addcoowner)',
  removeco: 'Removes a Co-Owner',
  listco: 'Lists all Co-Owners',
  addvip: 'Gives VIP access for 24 hours, group or DM',
  removevip: 'Removes VIP access',
  listvip: 'Lists active VIPs and time left',
  block: 'Blacklists a user',
  unblock: 'Removes a user from the blacklist',
  listban: 'Lists blocked people',
  public: 'Anyone can talk to the bot',
  private: 'Bot ignores unauthorized users',
  setreply: 'Sets an auto-reply (.setreply hi Hello)',
  delreply: 'Deletes an auto-reply',
  wake: 'Wakes the bot up',
  commandlog: 'Last commands used by VIPs',
  deleted: 'Sends deleted messages to your DM (.deleted <number> = that person only)',
  aitest: 'Tests every AI key in .env and shows which one is working',
  send: 'Sends a message to a number (.send 0801… hi). With a command, that command runs and its answer goes to that number (.send 0801… .menu)',
  dmon: 'Makes the bot PUBLIC for one number\'s DM specifically, even if the bot is overall in private mode (.dmon <number>)',
  dmoff: 'Undoes .dmon for that number — back to normal rules',
  mute: 'Silences the bot in this chat until .unmute (or .mute <number>)',
  unmute: 'Bot replies to that person again',
  spam: 'Repeats a message or command (.spam hi 20 / .spam .tagall 5)',
  restart: 'Restarts the bot',
  shutdown: 'Turns the bot off',
  // group
  tagall: 'Tags everyone A-Z, 10 people per message',
  hidetag: 'Hidden tag, command is deleted',
  kick: 'Removes a member',
  kickall: 'Removes every non-admin (.kickall confirm)',
  add: 'Adds a number to the group',
  promote: 'Makes a member admin',
  demote: 'Removes admin rank',
  mute: 'Only admins can chat',
  unmute: 'Everyone can chat again',
  warn: 'Gives a warning (3 = out)',
  unwarn: 'Removes a warning',
  ban: 'Kicks and blacklists a member',
  invite: 'Group invite link',
  revoke: 'Resets the group invite link',
  ginfo: 'Group info card',
  opentime: 'Opens the group after a time (.opentime 30m / 14:30 / off)',
  closetime: 'Closes the group after a time (.closetime 2h / off)',
  leave: 'Bot leaves the group',
  ghostlist: 'Members who never talk',
  graveyard: 'Most inactive members',
  mostactive: 'Most active members',
  crown: 'Crowns the top chatter',
  welcome: 'Welcome message on/off',
  goodbye: 'Goodbye message on/off',
  autohype: 'Random hype reactions on/off',
  protection: 'Shows all protection switches',
  grouplock: 'Only admins can edit group info',
  groupreport: 'Members, active and inactive count',
  // media
  dp: 'Profile picture of a group, chat or person',
  girlvideo: 'Random video from your Google Drive folder',
  girlpic: 'Random picture from your Google Drive folder',
  sticker: 'Image/video to sticker, sticker back to media',
  enhance: 'HD upscale + cleans an image or video (also .remini)',
  vv: 'Reveals view-once photo/video/voice here (content only)',
  wow: 'Saves a view-once photo / video / voice note to your own chat. Reply to it with .wow, or type .wow <number> in your own chat to get the last view-once that number sent',
  save: 'Saves a status to your DM',
  meme: 'Random meme',
  blur: 'Blurs an image',
  gray: 'Black and white image',
  download: 'Downloads from ANY link: videos, pictures, audio, files, streams (also .download)',
  tiktok: 'Downloads a TikTok video/slideshow',
  instagram: 'Downloads an Instagram post',
  facebook: 'Downloads a Facebook video',
  twitter: 'Downloads an X / Twitter video or photo',
  play: 'Downloads a song and sends the audio (also .song)',
  video: 'YouTube video by name or link',
  apk: 'Downloads an app\'s APK (.apk whatsapp)',
  mediafire: 'Downloads a MediaFire file',
  gitclone: 'GitHub repository as a zip',
  pinterest: 'Pinterest pictures by search words, or a pin link',
  anime: 'Anime info card: rating, episodes, story, trailer',
  imdb: 'Movie / series info with rating and poster',
  wallpaper: 'HD wallpapers by search words',
  lyrics: 'Song lyrics; reply to a voice message with .lyrics = text',
  // games
  roastme: 'AI roasts you (also .roast)',
  oracle: 'The oracle answers (a quick cryptic one-liner — owner can also just say "Oracle, ..." for real deep research)',
  cursed: 'Gives a cursed fact',
  drama: 'Makes drama from nothing',
  '8ball': 'Magic 8-ball answer',
  ship: 'Love match between two people (also .lovetest .compatibility)',
  tictactoe: 'Starts a Tic Tac Toe game',
  ttt: 'Plays a move (.ttt 5)',
  riddle: 'Random riddle',
  truth: 'Truth question',
  dare: 'Dare challenge',
  wyr: 'Would you rather',
  roastbattle: 'Roast battle',
  verdict: 'Funny verdict on a topic',
  flex: 'Over-the-top flex for someone',
  certificate: 'Certificate of honor',
  wanted: 'Wanted poster for the person you tag (hidetags group)',
  roll: 'Rolls a dice (also .dice)',
  // ai
  sage: 'SAGE, the trading brain: .sage gold · or just say "Sage, analyze Gold" (entry, SL, TP, rating, news)',
  ai: 'ONE AI for everything: ask, reply to a photo, "draw a lion", "reset"',
  removebg: 'Removes a picture\'s background (needs a free remove.bg key)',
  summarize: 'Short summary of a text',
  grammar: 'Fixes your grammar',
  spell: 'Fixes spelling',
  story: 'Writes a short story',
  vibe: 'Reads the vibe of a chat',
  joke: 'Random joke',
  quote: 'Random quote',
  fact: 'Random fact',
  advice: 'Gives advice',
  motivation: 'Motivation boost',
  pickup: 'Pickup line (tag someone to aim it)',
  tts: 'Text to voice note. Reply to a message with .tts to hear it (.tts -ha for Hausa)',
  quotefromimage: 'Looks at a photo and writes a quote',
  app: 'Finds an app',
  marry: 'Marriage proposal (accept / decline)',
  // protection
  defense: 'Bot defense mode on/off',
  attacklog: 'Shows recent attacks caught',
  antilink: 'Blocks links on/off',
  antispam: 'Blocks spam on/off',
  antiflood: 'Blocks flooding on/off',
  antitoxic: 'Blocks toxic words on/off',
  antiraid: 'Locks group on mass joins',
  antidelete: 'Reposts deleted messages',
  antibot: 'Blocks other bots on/off',
  antifake: 'Blocks fake numbers on/off',
  antiswear: 'Blocks swear words on/off',
  // settings
  settings: 'Shows every switch and its state',
  setprefix: 'Changes the command prefix',
  presence: 'Online / offline / typing / recording style',
  alwaysonline: 'Stay online all the time',
  anticall: 'Reject calls automatically',
  antiedit: 'Shows what a message said before it was edited',
  autoviewstatus: 'Auto-open everyone\'s status',
  autoreactstatus: 'Auto-react to statuses',
  autorecording: 'Shows "recording…" on new messages',
  autoreact: 'Auto-react to chat messages',
  wakegate: 'Bot sleeps until someone says ADMIN (on/off)',
  rolereact: 'Emoji reactions for Owner / Co-Owner / VIP (on/off)',
  viplog: 'Tells you every VIP command (on/off)',
  denyalert: 'Warns you when a stranger tries a command (on/off)',
  triggers: 'Secret keyword images (on/off)',
  autoreply: 'Your .setreply replies (on/off)',
  cid: 'Gets a channel\'s ID from its link',
  // stealth
  schedule: 'Sends a message later (.schedule 5 text)',
  reminder: 'Reminds you later',
  autodel: 'Deletes your last msg if no reply (.autodel <number>)',
  spy: 'Alerts you when a number goes online / offline, with the name you saved them as: .spy 0906xxxxxxx · .spy off <number> · .spy list',
  // tools
  calc: 'Calculator',
  translate: 'Translates text (.translate how are you to French)',
  qr: 'Makes a QR code',
  getdevice: 'Shows if a person uses Android, iPhone or Web',
  setfont: 'Changes how the bot\'s text looks for you',
  listfont: 'Shows every font style',
  defaultfont: 'Resets your text style to normal',
  setmenuimg: 'Reply to a photo to set it as the .allmenu image',
  delmenuimg: 'Resets the .allmenu image',
  fakechat: 'Makes a fake WhatsApp chat image (.fakechat Name | msg1 | msg2) (also .fakemsg)',
  tourl: 'Reply to any media to get a link',
  logo: 'Makes a logo from your text',
  html: 'Your HTML code as a page.html file',
  npm: 'Info about an npm package',
  gitstalk: 'GitHub profile card of a user',
  weather: 'Weather of a city',
  stt: 'Reply to a voice note: it is written as text',
  vt: 'Reply to a voice note: written AND translated (.vt fr)',
  persona: 'Write a text in the voice of the bot or of the owner (owner only)',
  news: 'Latest news',
  dictionary: 'Word meaning',
};

// commands from commands/plugins/ join their group automatically
Object.assign(DESC, {
  happy: 'Sends a happy emoji, then edits that same message rapidly through ~20 happy emoji',
  angry: 'Sends an angry emoji, then edits that same message rapidly through ~20 angry emoji',
  shy: 'Sends a shy emoji, then edits that same message rapidly through ~20 shy emoji',
  confused: 'Sends a confused emoji, then edits that same message rapidly through ~20 confused emoji',
  sad: 'Sends a sad emoji, then edits that same message rapidly through ~20 sad emoji',
  cry: 'Sends an anime crying GIF',
  kiss: 'Sends an anime kiss GIF',
  hug: 'Sends an anime hug GIF',
  slap: 'Sends an anime slap GIF',
  laugh: 'Sends an anime laughing GIF',
  breakup: 'Group only — picks two random members and sends a funny breakup message tagging them',
  crush: 'Group only — picks two random members and sends a funny crush message tagging them',
  'apk admin': 'Type  apk admin  (no dot) — sends a joke link to a fake "send bug" page with a zoomable world map; always shows success, never actually does anything',
  ghost: 'Owner only. Creative writing + communication brain: "Ghost, write me a caption for..." / "Ghost, help me reply to this". Also reads links and tells you what they are. QR codes in images are read automatically, no command needed.',
  gojo: 'Owner only. Software-engineering brain: "Gojo, why is this failing?" Attach a file or .zip with an instruction and he edits it directly and sends it back fixed.',
  ghostrandom: 'Lets Ghost occasionally chime in on its own in this group — off by default, turn on with .ghostrandom',
  sendtoall: 'Owner only. DMs every group member individually with a message or whatever you replied to',
});

for (const p of plugins.list()) {
  const b = BLOCKS.find(x => x.key === p.group) || BLOCKS.find(x => x.key === 'tools');
  if (!b.cmds.includes(p.name)) b.cmds.push(p.name);
  DESC[p.name] = p.desc;
}

// command name → block key  (e.g. 'gamemenu' → 'games')
pics.setGroups(BLOCKS);

// every anime GIF command without its own line above gets a plain description
for (const g of require('./fun/index').GIF_COMMANDS) if (!DESC[g]) DESC[g] = `Sends an anime ${g} GIF`;

const MENU_COMMANDS = {};
for (const b of BLOCKS) {
  MENU_COMMANDS[b.menu] = b.key;
  for (const a of b.aliases) MENU_COMMANDS[a] = b.key;
}

const TOTAL = new Set(BLOCKS.flatMap(b => b.cmds)).size;

const head = (b) => frame(`${b.icon} ${b.label}`);

// Commands only — with a side rail
function renderBlock(b) {
  const P = settings.getPrefix();
  return `${head(b)}\n${b.cmds.map(c => `┃ ➤ ${P}${c}`).join('\n')}\n${BOT}`;
}

// Commands + what they do
function renderBlockFull(b) {
  const P = settings.getPrefix();
  const rows = b.cmds.flatMap(c => [`┃ ➤ ${P}${c}`, ...wrap(DESC[c] || '', 12).map((l, i) => `┃    ${i === 0 ? '↳' : ' '} ${l}`)]);
  return `${head(b)}\n${rows.join('\n')}\n${BOT}`;
}

// ── the live info card (top of .menu) ──
const TZ = process.env.BOT_TIMEZONE || 'Africa/Lagos';
function clock() {
  try {
    const now = new Date();
    const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ }).format(now);
    let zone = (new Intl.DateTimeFormat('en-GB', { timeZone: TZ, timeZoneName: 'short' }).formatToParts(now).find(p => p.type === 'timeZoneName') || {}).value || '';
    if (TZ === 'Africa/Lagos' && /GMT\+1|WAT/.test(zone)) zone = 'WAT';
    const date = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: TZ }).format(now);
    return { time: `${time} ${zone}`.trim(), date };
  } catch { return { time: new Date().toTimeString().slice(0, 5), date: new Date().toDateString() }; }
}
const upText = (sec) => { const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60); return [d && `${d}d`, (d || h) && `${h}h`, `${m}m`].filter(Boolean).join(' '); };

async function infoCard(sock, from, botMs) {
  sock.sendPresenceUpdate('composing', from).catch(() => {});
  const { getBotMode } = require('../lib/database');
  const c = clock();
  const P = settings.getPrefix();
  return `${frame(process.env.BOT_NAME || 'ADMIN-MD')}
┃ ◈ Dev ⟜ ${DEV}
┃ ◈ Mode ⟜ ${String(getBotMode()).toUpperCase()}
┃ ◈ Prefix ⟜ ${P}
┃ ◈ Speed ⟜ ${botMs} ms
┃ ◈ Uptime ⟜ ${upText(process.uptime())}
┃ ◈ RAM ⟜ ${Math.round(process.memoryUsage().rss / 1048576)} MB
┃ ◈ Time ⟜ ${c.time}
┃ ◈ Date ⟜ ${c.date}
┃ ◈ Commands ⟜ ${TOTAL}
${BOT}`;
}

// ── .menu — info card (under the menu image), then every group separately, commands only ──
async function menuCommand(sock, msg, from) {
  await sock.sendMessage(from, { react: { text: '⚕️', key: msg.key } });
  const card = await infoCard(sock, from, Math.max(0, Date.now() - (msg._rx || Date.now())));
  const img = pics.buffer('bot');
  let sentCard = false;
  try {
    if (img) { await sock.sendMessage(from, { image: img, caption: card }, { noSign: true }); sentCard = true; }
  } catch (e) { console.log('[MENU] image failed:', e.message); }
  if (!sentCard) await sock.sendMessage(from, { text: card }, { noSign: true });
  for (const b of BLOCKS) {
    await sock.sendMessage(from, { text: renderBlock(b) }, { noSign: true });
  }
}

// ── .allmenu — image, every group with descriptions, song LAST ──
async function allMenuCommand(sock, msg, from) {
  await sock.sendMessage(from, { react: { text: '♾️', key: msg.key } });

  const audioPath = path.join(__dirname, '../assets/allmenu.mp3');
  const P = settings.getPrefix();

  const caption =
`${frame(process.env.BOT_NAME || 'ADMIN')}
 ➤ ${BLOCKS.length} groups · ${TOTAL} commands
 ➤ Each command + what it does
 ➤ Prefix: ${P}
 ➤ One group only? ${P}gamemenu
 ➤ Commands only? ${P}menu
${BOT}`;

  try {
    const img = pics.buffer('bot');
    if (img) {
      await sock.sendMessage(from, { image: img, caption }, { noSign: true });
    } else {
      await sock.sendMessage(from, { text: caption }, { noSign: true });
    }
    for (const b of BLOCKS) {
      await sock.sendMessage(from, { text: renderBlockFull(b) }, { noSign: true });
    }
  } catch (e) {
    console.log('[ALLMENU] text step failed:', e.message);
  }

  // song goes LAST (mp3 must use audio/mpeg) — always attempted
  if (!fs.existsSync(audioPath)) { console.log('[AUDIO] file missing:', audioPath); return; }
  try {
    await sock.sendMessage(from, { audio: fs.readFileSync(audioPath), mimetype: 'audio/mpeg', ptt: false });
  } catch (e) {
    console.log('[AUDIO FAIL] allmenu.mp3 -', e.message);
  }
}

// ── .gamemenu / .mediamenu / ... — ONE group only ────────────
async function groupMenuCommand(sock, msg, from, senderJid, key) {
  const b = BLOCKS.find(x => x.key === key);
  if (!b) return;
  await sock.sendMessage(from, { react: { text: b.icon, key: msg.key } });
  await sock.sendMessage(from, { text: renderBlock(b) }, { noSign: true });
}

module.exports = { menuCommand, allMenuCommand, groupMenuCommand, MENU_COMMANDS, BLOCKS, DESC, TOTAL };
