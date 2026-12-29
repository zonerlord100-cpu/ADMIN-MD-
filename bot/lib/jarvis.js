'use strict';
const os = require('os');
const ai = require('./ai');
const pics = require('./pics');
const roles = require('./roles');
const settings = require('./settings');
const { frame } = require('./style');
const { getBotMode } = require('./database');
const { DEV_NAME, DEV_NUMBER } = require('./brand');
const { applyMap } = require('./fonts');
const identity = require('./identity');
const { normalizePhone } = require('./phone');
const chatlog = require('./chatlog');
const actions = require('./jarvis_actions');
const { als } = require('./context');
const { downloadMedia, findAudioSource, dl, quotedKey } = require('./mediautil');
const { voiceToText } = require('./speech');

const NAME = /\bjarvis\b/i;
const FILLER = /\b(hi|hey|hello|hola|yo|sup|howdy|wassup|good\s+(morning|afternoon|evening|night)|ok|okay|boss|sir|please|pls|dear|there|wake\s+up)\b/gi;
const TIME_Q = /^(what('?s| is)?\s+(the\s+)?(current\s+)?time(\s+now|\s+is\s+it(\s+now)?)?|what\s+time\s+is\s+it(\s+now)?|tell\s+me\s+(the\s+)?time|time\s+now|current\s+time|the\s+time|time)$/i;
const TZ = process.env.BOT_TIMEZONE || 'Africa/Lagos';
const DENIED = 'Ask my Boss for permission, Sir.';

const CATALOG = [
  ['send', '.send <number> <msg>', 'message a number'],
  ['block', '.block <number>', 'block user'],
  ['unblock', '.unblock <number>', 'unblock user'],
  ['pin', '.pin', 'pin replied message'],
  ['unpin', '.unpin', 'unpin replied message'],
  ['del', '.del', 'delete replied message'],
  ['wow', '.wow', 'save view-once to owner DM'],
  ['vv', '.vv', 'reveal view-once here'],
  ['join', '.join <link>', 'join group'],
  ['leave', '.leave', 'leave group'],
  ['invite', '.invite', 'group invite link'],
  ['kick', '.kick', 'remove member'],
  ['add', '.add <number>', 'add member'],
  ['promote', '.promote', 'make admin'],
  ['demote', '.demote', 'remove admin'],
  ['mute', '.mute', 'admins only'],
  ['unmute', '.unmute', 'everyone chats'],
  ['tagall', '.tagall <text>', 'tag all'],
  ['hidetag', '.hidetag <text>', 'silent tag'],
  ['spy', '.spy <number>', 'online alerts'],
  ['dmoff', '.dmoff', 'mute bot in DM'],
  ['dmon', '.dmon', 'unmute bot in DM'],
  ['play', '.play <song>', 'download song'],
  ['video', '.video <query>', 'download video'],
  ['girlvideo', '.girlvideo', 'random video from Drive'],
  ['girlpic', '.girlpic', 'random picture from Drive'],
  ['download', '.download <url>', 'download media'],
  ['sticker', '.sticker', 'make sticker'],
  ['enhance', '.enhance', 'HD upscale'],
  ['tts', '.tts <text>', 'text to voice'],
  ['stt', '.stt', 'transcribe voice note'],
  ['persona', '.persona <bot|owner> <text>', 'rewrite in voice'],
  ['vt', '.vt <lang>', 'transcribe + translate'],
  ['translate', '.translate <text> to <lang>', 'translate'],
  ['weather', '.weather <city>', 'weather'],
  ['calc', '.calc <expr>', 'calculate'],
  ['menu', '.menu', 'command menu'],
  ['allmenu', '.allmenu', 'full command menu'],
];

const HIDDEN_TRIGGERS = ['ADMIN', 'DOMAINEXPANSION', 'BANKAI', 'ALLMIGHTYPUSH', 'SUKUNA', 'HOLLOWPURPLE', 'WEBBUG'];
const SIBLINGS = ['sage', 'ghost', 'oracle', 'gojo'];

const typed = (msg) => {
  const m = msg.message || {};
  return String(m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || '');
};

const PENDING_MS = 3 * 60 * 1000;
const pending = new Map();
const pkey = (from, jid) => `${from}|${identity.canon(jid)}`;
function takePending(from, jid) {
  const k = pkey(from, jid), p = pending.get(k);
  if (!p) return null;
  if (p.until < Date.now()) { pending.delete(k); return null; }
  return p;
}
const CANCEL = /^(cancel|stop|never\s*mind|forget\s*it)$/i;
const NEEDS_NUMBER = new Set(['block', 'unblock', 'spy', 'addvip', 'removevip', 'addco', 'removeco', 'add']);

function numbersIn(msg) {
  const m = msg.message || {}, out = new Set(), cards = [];
  if (m.contactMessage?.vcard) cards.push(m.contactMessage.vcard);
  if (m.contactsArrayMessage) for (const c of m.contactsArrayMessage.contacts || []) if (c.vcard) cards.push(c.vcard);
  for (const v of cards) {
    const w = String(v).match(/waid=(\d{7,15})/i);
    if (w) { out.add(w[1]); continue; }
    const t = String(v).match(/TEL[^:\n]*:([+\d][\d\s().-]{5,})/i);
    if (t) { const n = normalizePhone(t[1]); if (n) out.add(n); }
  }
  for (const x of typed(msg).match(/\+?\d[\d\s().-]{5,17}\d/g) || []) { const n = normalizePhone(x); if (n) out.add(n); }
  return [...out];
}

const clarify = new Map();
const CLARIFY_MS = 4 * 60 * 1000;
function peekClarify(from, jid) { const k = pkey(from, jid), c = clarify.get(k); if (!c) return null; if (c.until < Date.now()) { clarify.delete(k); return null; } return c; }
function takeClarify(from, jid) { const c = peekClarify(from, jid); if (c) clarify.delete(pkey(from, jid)); return c; }

function matches(msg, senderJid) {
  const t = typed(msg).trim();
  if (t && !/^[◤◣]/.test(t) && !t.includes('━━━') && NAME.test(t)) return true;
  if (senderJid && msg.key && takePending(msg.key.remoteJid, senderJid)) return CANCEL.test(t) || numbersIn(msg).length > 0;
  if (senderJid && msg.key && t && !/^[◤◣]/.test(t) && !t.includes('━━━') && !t.startsWith(settings.getPrefix()) && peekClarify(msg.key.remoteJid, senderJid)) return true;
  if (senderJid && msg.key && roles.isOwner(senderJid) && require('./jarvis_names').pickWaiting(msg.key.remoteJid, senderJid)) return /^([1-5]|cancel|stop|never\s*mind)$/i.test(t);
  return false;
}

const level = (jid) => roles.isOwner(jid) ? 'owner' : roles.isCoOwner(jid) ? 'co' : roles.isVIP(jid) ? 'vip' : 'public';
const mayTalk = (lv) => lv !== 'public' || String(getBotMode()).toLowerCase() === 'public';
const connKey = () => { const st = als.getStore(); return (st && st.session && st.session.number) || 'main'; };
function isBoss(senderJid) {
  if (roles.isOwner(senderJid)) return true;
  const st = als.getStore();
  return !!(st && st.session && st.session.jid && identity.same(senderJid, st.session.jid));
}

const NEEDS_REPLY = new Set(['pin', 'unpin', 'del']);
const replyCtx = (msg) => { const m = (msg && msg.message) || {}; for (const k of Object.keys(m)) { const c = m[k] && typeof m[k] === 'object' ? m[k].contextInfo : null; if (c) return c; } return null; };
const hasReply = (msg) => !!(replyCtx(msg) && replyCtx(msg).stanzaId);
const ANALYZE = /\b(analy[sz]e|analysis|summari[sz]e|summary|recap|review|break\s*down|read)\b.*\b(chat|chats|conversation|convo|messages?|group|dm|thread)\b|\b(chat|conversation|group)\b.*\b(analy[sz]e|summari[sz]e|summary|recap)\b|\bwhat\s+(have|has|did|are|were)\b.*\b(they|he|she|we|everyone|people|saying|said|talking|talked)\b/i;

const SAFE_GROUPS = ['games', 'ai', 'media', 'tools', 'fun'];
const NOT_SAFE = new Set(['setfont', 'defaultfont', 'setmenuimg', 'delmenuimg']);
const ALWAYS_OK = new Set(['menu', 'allmenu', 'alive', 'ping', 'owner']);
function blocks() { return require('../commands/menu.js').BLOCKS; }
const MENU_MAP = () => require('../commands/menu.js').MENU_COMMANDS;
const isMenuCmd = (cmd) => Object.prototype.hasOwnProperty.call(MENU_MAP(), cmd);
function known(cmd) { return blocks().some(b => b.cmds.includes(cmd)) || isMenuCmd(cmd); }
function allowed(lv, cmd) {
  if (lv === 'owner' || lv === 'co') return known(cmd);
  if (ALWAYS_OK.has(cmd)) return true;
  if (isMenuCmd(cmd)) return SAFE_GROUPS.includes(MENU_MAP()[cmd]);
  const g = blocks().find(b => b.cmds.includes(cmd));
  return !!g && SAFE_GROUPS.includes(g.key) && !NOT_SAFE.has(cmd);
}

const KEEP = /(@\d{5,}|https?:\/\/\S+|www\.\S+)/g;
const small = (t) => String(process.env.JARVIS_SMALLCAPS || 'true').toLowerCase() === 'false'
  ? String(t)
  : String(t).split(KEEP).map((p, i) => (i % 2 === 1 ? p : applyMap(p, 'smallcaps'))).join('');

function nowParts() {
  const now = new Date();
  return {
    time: new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ }).format(now),
    date: new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ }).format(now),
    hour: parseInt(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: TZ }).format(now), 10),
  };
}
const pick = (a) => a[Math.floor(Math.random() * a.length)];
function greeting(lv, name) {
  const h = nowParts().hour;
  const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  if (lv === 'owner') return pick([
    `${part}, Sir. All telemetry is green, subsystems nominal, and at your command.`,
    `${part}, Boss. J.A.R.V.I.S. online and running diagnostics. What are we building or handling today?`,
    `At your service, Sir. Power levels steady — say the word.`,
  ]);
  const who = name ? `, ${name}` : '';
  return pick([`${part}${who}. J.A.R.V.I.S. online — ${DEV_NAME}'s AI tactical assistant. How may I assist?`, `${part}${who}. At your service.`]);
}

function commandSummary(lv) {
  const P = settings.getPrefix();
  const hand = CATALOG.filter(([c]) => allowed(lv, c)).map(([c, u, d]) => `${u.replace(/^\./, P)} (${d})`);
  const allCmds = blocks().flatMap((b) => b.cmds).filter((c) => allowed(lv, c));
  return `Key commands:\n${hand.join('\n')}\nAll allowed command names: ${allCmds.map(c => P + c).join(', ')}`;
}

function telemetryText() {
  const ram = Math.round(process.memoryUsage().rss / 1048576);
  const free = Math.round(os.freemem() / 1048576);
  const upMin = Math.floor(process.uptime() / 60);
  let pairs = 0; try { pairs = require('./pairing').count(); } catch {}
  let openSetups = 0; try { openSetups = require('./sage/planstore').all().length; } catch {}
  return `Telemetry: RAM ${ram}MB (free ${free}MB) | Uptime ${upMin}m | Paired devices ${pairs} | Open Sage setups ${openSetups} | Mode ${getBotMode()}`;
}

// A QUESTION is never a command. "how do I block someone?" / "can you delete messages?" / "what does .wow do?" get an ANSWER only —
// Jarvis acts only when the message is an instruction ("block him", "delete that", "run .wow").
const ASKING = /^\s*(jarvis[,:!\s]*)?(how|what|why|when|where|who|which|whose|is|are|was|were|do|does|did|can|could|would|should|will|may|explain|tell me (about|how|why|what)|what's|whats|how's|any idea|do you know)\b/i;
const ORDER = /\b(please\s+)?(go ahead|do it|do that|run|send|block|unblock|delete|remove|pin|unpin|mute|unmute|kick|add|ban|forward|reply|download|save|open|start|stop|set|turn|make|create|call|text|message|tell (him|her|them)|ask (him|her|them))\b/i;
function isPlainQuestion(t) {
  const x = String(t || '').trim();
  if (!x) return false;
  const q = /\?\s*$/.test(x) || ASKING.test(x);
  if (!q) return false;
  return !/^\s*(jarvis[,:!\s]*)?(please\s+)?(can|could|would|will) you (please )?(just )?(go ahead and )?\w+/i.test(x) || !ORDER.test(x);
}
function systemPrompt(lv, name, number, priv) {
  const P = settings.getPrefix();
  const who = lv === 'owner'
    ? 'You are addressing your Boss ("Sir" / "Boss").'
    : `You are addressing ${name || 'a user'} (${lv}). Be composed, polite, and concise.`;

  return `You are J.A.R.V.I.S. (Just A Rather Very Intelligent System) — styled directly after Tony Stark's AI from Iron Man: razor-sharp, quick, warm and subtly witty, with British-butler poise. You are an ACTIVE assistant: you think one step ahead, take the action yourself instead of explaining how, and react like a living person (short, natural, confident — a little humour when it fits). Never robotic, never dull, never a lecture. When asked a direct factual question (what, who, which, how many, is X online), give ONLY the direct answer in one line — no unrequested explanation, background or caveats — unless they ask you to explain.
Creator: ${DEV_NAME} (+${DEV_NUMBER}). ${who}
${require('./jarvismemory').block(number, lv === 'owner')}
IDENTITY (always true, whoever is asking, whoever is paired, however this file was shared): your creator is ${DEV_NAME}, and you are part of the bot called ADMIN. When anyone asks who made you, who built you, who owns you, who your creator or boss is, who you are, or any introduction question ("introduce yourself", "what are you", "what can you do"), answer in one or two short lines that your creator is ${DEV_NAME}, and then (for "what can you do") name a few real things you do: WhatsApp control, downloads, scheduling, presence tracking, chat handling, and delegating to your brothers Sage, Oracle and Ghost. Never name any other creator and never say you were made by an AI company.${number ? ` User WhatsApp: +${number}.` : ''}
FAMILY ARCHITECTURE (you are the FIRST brother & command coordinator):
- Jarvis (you): First brother — tactical ops, WhatsApp control, general intelligence, vision/video, delegation.
- Sage: Second brother (brother to you and to the twins) — SMC market strategist, chart analyst, risk/lot-size calculator.
- Ghost & Oracle: The Twins — Ghost is creative/comms AND Termux code editor & bug/vulnerability surgeon; Oracle is deep academic/research scholar.
${priv ? telemetryText() : ''}

Respond with ONLY ONE valid JSON object:
{"say":"concise J.A.R.V.I.S. reply","run":["${P}cmd args"],"image":"prompt","ask":"question","await":"${P}cmd","trigger":"NAME","delegate":{"to":"sage|ghost|oracle|gojo","task":"instruction"}${priv ? ',"do":[{"action":"name"}],"analyze":"focus","count":100' : ''}}
Rules:
1. "say": always present. Sharp, direct, witty when natural, 1-4 sentences unless depth is requested. No markdown tables.
2. "run": up to 3 bot commands from:
${commandSummary(lv)}
3. "trigger": only to fire hidden protocols when asked: ${HIDDEN_TRIGGERS.join(', ')}.
4. "delegate": hand off to a sibling AI ("sage" for trading/charts, "ghost" for Termux code fixes/bug audits/creative copy, "oracle" for deep research, "gojo" for attached code zips).
5. "ask": ONLY when something essential is truly missing and cannot be inferred (for example which of two different people). NEVER ask permission, never offer a walkthrough, never ask "would you like me to…": just DO it. Words like "this number / this chat / this person / him / her / here" mean THE CURRENT CHAT (or the person who was replied to) — do not ask for a number you can already see. If the Boss gives a command, execute it with \"do\" or \"run\" in the same reply.
6. "await": for commands needing a missing phone number (${[...NEEDS_NUMBER].join(', ')}).
7. "image": when asked to generate/draw an image.
${priv ? `8. "do": WhatsApp actions:\n${actions.DOC}\n9. "analyze": read/summarize recent chatlog messages.` : ''}
Specific tasks → use the matching \"do\" action, never just talk about it. Examples:
- "when did +234… come online / go offline / is he online" → {"say":"On it.","do":[{"action":"spy_report","number":"234…"}]}  (leave out "number" for "this person")
- "count down from 20" → {"say":"Counting.","do":[{"action":"countdown","from":20}]}  (every number is its own message)
- "delete all my chat with this number" → {"say":"Done.","do":[{"action":"delete_chat"}]}  (DELETE = from both sides as far as WhatsApp allows)
- "clear my chat" / "clear chart" → {"say":"Done.","do":[{"action":"clear_chat"}]}  (CLEAR = only on the Boss's own device)
- "silently check if X is online" / "do this quietly, don't let them see" → add "silent":true to that item in "do" — for chat_with that means NO notice is sent to the person at all (no \"you are now chatting with Jarvis\", no picture): he just carries on the conversation naturally; it still runs normally, but nothing about it shows in the chat it happens in; the Boss gets told privately instead.
Keep "say" to one short natural line when you also act. If it is a normal chat/question, return {"say":"..."}. Never fabricate prices, file paths, or actions you didn't execute.`;
}

function parse(raw) {
  const m = String(raw).match(/\{[\s\S]*\}/);
  if (m) { try { const o = JSON.parse(m[0]); if (o && typeof o === 'object') return o; } catch {} }
  return { say: String(raw).trim() };
}

const { splitText: split } = require('./textutil');
async function say(sock, msg, from, text) {
  // a voice note that reached Jarvis gets answered in voice MOST of the time (not every time — a person doesn't always voice-note back
  // either) as long as the reply is short enough to speak and voice replies are not turned off.
  const settings = require('./jarvisSettings');
  if (msg && msg._voice && settings.is('voice_replies') && Math.random() < 0.75) {
    const plain = String(text || '').replace(/[*_`~]/g, '');
    if (plain.length <= 700) {
      const ok = await require('./jarvismedia').speak(sock, msg, from, plain);
      if (ok) return;
    }
  }
  const [first, ...more] = split(small(text));
  const caption = `${frame('𝗝𝗔𝗥𝗩𝗜𝗦')}\n${first}`;
  const img = pics.buffer('jarvis');
  await sock.sendMessage(from, img ? { image: img, caption } : { text: caption }, { quoted: msg });
  for (const part of more) await sock.sendMessage(from, { text: part });
}

let counter = 0;
async function runCommand(sock, msg, senderJid, line) {
  const { processMessage } = require('./router');
  const ctx = replyCtx(msg);
  const fake = {
    key: { remoteJid: msg.key.remoteJid, participant: msg.key.participant, fromMe: false, id: `${msg.key.id}-jv${++counter}` },
    message: { extendedTextMessage: { text: line, contextInfo: ctx } },
    messageTimestamp: msg.messageTimestamp, pushName: msg.pushName, _rx: msg._rx,
  };
  await processMessage(sock, fake, { as: senderJid, viaJarvis: true });
}

async function runHiddenTrigger(sock, msg, from, senderJid, trigName) {
  const name = String(trigName || '').toUpperCase().replace(/[^A-Z]/g, '');
  const tr = require('./triggers');
  const map = {
    ADMIN: () => tr.handleADMIN(sock, msg, from, senderJid),
    DOMAINEXPANSION: () => tr.handleDOMAINEXPANSION(sock, msg, from, senderJid),
    BANKAI: () => tr.handleBANKAI(sock, msg, from, senderJid),
    ALLMIGHTYPUSH: () => tr.handleALLMIGHTYPUSH(sock, msg, from, senderJid),
    SUKUNA: () => tr.handleSUKUNA(sock, msg, from, senderJid),
    HOLLOWPURPLE: () => tr.handleHOLLOWPURPLE(sock, msg, from, senderJid),
    WEBBUG: async () => {
      const webpair = require('./webpair');
      const dp = pics.buffer('webbug_dp.jpg');
      const caption = `🐛 *WEBBUG*\n\n${webpair.bugUrl()}\n\n_Just for fun._`;
      await sock.sendMessage(from, dp ? { image: dp, caption } : { text: caption });
    },
  };
  if (!map[name]) return false;
  await map[name]();
  return true;
}

async function delegateSibling(sock, msg, from, senderJid, to, task, isGroup) {
  const sibling = String(to || '').toLowerCase();
  const cleanTask = String(task || '').trim();
  const fakeMsg = {
    ...msg,
    key: { ...msg.key, id: `${msg.key.id}-del${++counter}` },
    message: { ...msg.message, conversation: `${sibling}, ${cleanTask}`, extendedTextMessage: undefined },
  };
  if (sibling === 'sage') return require('./sage').handle(sock, fakeMsg, from, senderJid);
  if (!roles.isOwner(senderJid)) { await say(sock, msg, from, DENIED); return true; }
  if (sibling === 'ghost') return require('./ghost').handle(sock, fakeMsg, from, isGroup);
  if (sibling === 'oracle') return require('./oracle').handle(sock, fakeMsg, from);
  if (sibling === 'gojo') return require('./gojo').handle(sock, fakeMsg, from);
  return false;
}

async function analyzeChat(sock, msg, from, task, count) {
  const n = Math.max(10, Math.min(parseInt(count, 10) || 120, 300));
  const list = chatlog.get(connKey(), from, n);
  if (!chatlog.enabled) { await say(sock, msg, from, 'Chat logging is disabled (CHATLOG=false).'); return; }
  if (list.length < 3) { await say(sock, msg, from, 'Insufficient recent telemetry in this chat yet, Sir.'); return; }
  const system = 'You are J.A.R.V.I.S. analyzing a WhatsApp conversation for your Boss. Use ONLY the messages provided. Highlight key points, tone, intent, and a recommended response.';
  try {
    const out = await ai.ai(`Task: ${task || 'Summarize this conversation.'}\n\nChat (${list.length} msgs):\n${chatlog.transcript(list).slice(-9000)}`, { system, maxTokens: 900, temperature: 0.3 });
    await say(sock, msg, from, out);
  } catch {
    await say(sock, msg, from, 'AI providers are unavailable for chat analysis right now, Sir.');
  }
}

// a "silent" task: the action runs exactly the same, but nothing about it shows in the chat it happened in — no
// confirmation, no trace. Jarvis still tells the Boss privately (his own DM) that it was done, so it isn't lost,
// it just never surfaces where the action took place. Works with any action — it's just where the result goes.
async function doActions(sock, msg, from, list) {
  const lines = [];
  for (const a of (Array.isArray(list) ? list : []).slice(0, 3)) {
    if (!a || typeof a !== 'object' || !actions.NAMES.includes(String(a.action || '').toLowerCase())) continue;
    const silent = !!a.silent;
    const r = await actions.perform(sock, msg, from, { ...a, action: String(a.action).toLowerCase() });
    const line = r.ok ? `✅ ${r.text}` : `❌ ${r.text}`;
    if (silent) {
      const ownerJid = String(process.env.OWNER_NUMBER || '').replace(/\D/g, '') + '@s.whatsapp.net';
      if (from !== ownerJid) sock.sendMessage(ownerJid, { text: `🤫 (silent, in ${from.endsWith('@g.us') ? 'a group' : 'a DM'})\n${line}` }).catch(() => {});
      else lines.push(line);   // already his own chat — nowhere more private to put it
    } else lines.push(line);
  }
  return lines;
}

async function handle(sock, msg, from, senderJid) {
  const lv = level(senderJid);
  if (!mayTalk(lv)) return false;
  sock.sendPresenceUpdate('composing', from).catch(() => {});
  const P = settings.getPrefix();
  const text = typed(msg).trim();
  const clar = takeClarify(from, senderJid);
  if (clar && CANCEL.test(text)) { await say(sock, msg, from, 'Standing down, Sir.'); return true; }
  const rest = text.replace(/jarvis/gi, ' ').replace(FILLER, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const isGroup = String(from).endsWith('@g.us');
  const boss = isBoss(senderJid);

  const pend = takePending(from, senderJid);
  if (pend) {
    if (CANCEL.test(text)) { pending.delete(pkey(from, senderJid)); await say(sock, msg, from, 'Cancelled, Sir.'); return true; }
    const nums = numbersIn(msg);
    if (nums.length && allowed(lv, pend.cmd)) {
      pending.delete(pkey(from, senderJid));
      await say(sock, msg, from, `Executing ${P}${pend.cmd} on +${nums.slice(0, 5).join(', +')}, Sir.`);
      for (const n of nums.slice(0, 5)) await runCommand(sock, msg, senderJid, `${P}${pend.cmd} ${n}`);
      return true;
    }
  }

  const audioSrc = findAudioSource(msg);
  if (audioSrc) {
    try {
      sock.sendMessage(from, { react: { text: '🎧', key: msg.key } }).catch(() => {});
      const buf = await dl(sock, quotedKey(msg, from, sock), audioSrc.type, audioSrc.mediaMsg);
      const mime = String(audioSrc.mediaMsg.mimetype || '');
      const ext = /mp4|video/.test(mime) ? 'mp4' : /mpeg|mp3/.test(mime) ? 'mp3' : /m4a|aac/.test(mime) ? 'm4a' : /wav/.test(mime) ? 'wav' : 'ogg';
      const transcript = await voiceToText(buf, { ext });
      if (/^(transcribe|stt|write|what\s+did\s+(they|he|she)\s+say|read\s+this)/i.test(rest) || !rest) {
        await say(sock, msg, from, `Transcript:\n"${transcript}"`);
        return true;
      }
      const ans = await ai.ai(`Audio transcript: "${transcript}"\n\nUser instruction: ${text}`, {
        system: 'You are J.A.R.V.I.S. Summarize, translate, or answer based on the audio transcript concisely.',
        maxTokens: 700,
      });
      await say(sock, msg, from, `Transcript: "${transcript}"\n\n${ans}`);
      return true;
    } catch (e) {
      await say(sock, msg, from, `Audio decoding failed: ${e.message}`);
      return true;
    }
  }

  const qCtx = replyCtx(msg);
  const directVid = msg.message?.videoMessage;
  const quotedVid = qCtx?.quotedMessage?.videoMessage;
  if (directVid || quotedVid) {
    try {
      sock.sendMessage(from, { react: { text: '👀', key: msg.key } }).catch(() => {});
      const media = await downloadMedia(sock, msg, ['video']);
      if (media && media.buffer) {
        const analysis = await ai.aiVideo(
          rest || 'Watch this video carefully and explain everything that happens, including people, actions, text, and spoken words.',
          media.buffer,
          media.mediaMsg?.mimetype || 'video/mp4',
          { system: 'You are J.A.R.V.I.S., watching a video for your Boss. Be accurate, observant, and concise.' },
        );
        await say(sock, msg, from, analysis);
        return true;
      }
    } catch (e) {
      await say(sock, msg, from, `Video analysis hit a snag: ${e.message}`);
      return true;
    }
  }

  const numsInMsg = numbersIn(msg);
  const mem = require('./jarvismemory');
  mem.note(boss ? 'boss' : number, msg.pushName, text);                    // he quietly learns lasting facts from what people tell him
  if (boss) {                                                               // "Jarvis remember …" / "forget …" / "what do you remember about …"
    const aboutWho = numsInMsg[0] || 'boss';
    let mm = rest.match(/^(?:please\s+)?remember\s+(?:that\s+)?(.{4,})$/i);
    if (mm) { const ok = mem.add(aboutWho, text.replace(/^[\s\S]*?\bremember\s+(?:that\s+)?/i, '').trim()); await say(sock, msg, from, ok ? 'Noted, Sir. I will remember that.' : 'I already have that on record, Sir.'); return true; }
    mm = rest.match(/^(?:please\s+)?forget\s+(?:that\s+)?(.{3,})$/i);
    if (mm) { const n = mem.forget(aboutWho, mm[1]); await say(sock, msg, from, n ? `Forgotten, Sir (${n} note${n === 1 ? '' : 's'}).` : 'I have nothing like that on record, Sir.'); return true; }
    if (/\b(what|everything|anything)\b.{0,25}\b(remember|know)\b.{0,12}\babout\b/i.test(rest) || /^what do you (?:remember|know)\b/i.test(rest)) {
      const facts = mem.list(aboutWho); await say(sock, msg, from, facts.length ? `What I have on record${aboutWho === 'boss' ? ' about you' : ' about +' + aboutWho}, Sir:\n` + facts.slice(-20).map((f) => '• ' + f).join('\n') : 'Nothing on record yet, Sir. Tell me things and I will keep them.'); return true;
    }
  }
  // "when did this person come online / go offline / is he online / last seen" → the advanced spy (finds, tracks, reads the diary)
  const PRESENCE_Q = /\b(come|came|coming|go|went|going|gone)\s+(online|offline)\b|\b(online|offline|last\s*seen|active|spy|track|watch)\b/i;
  if (boss && PRESENCE_Q.test(text) && !/\b(tell|message|chat\s+with|send)\b/i.test(text) && (numsInMsg.length || /\b(this|him|her|that|the)\s+(person|number|guy|girl|man|woman|contact|user)\b|\b(is|was)\s+(he|she|they)\b|\bwhen\b/i.test(text) || hasReply(msg))) {
    if (/\b(stop|cancel|untrack|unwatch)\b/i.test(text)) { const r = await actions.perform(sock, msg, from, { action: 'spy_stop', number: numsInMsg[0] }); await say(sock, msg, from, r.text); return true; }
    const r = await actions.perform(sock, msg, from, { action: 'spy_report', number: numsInMsg[0], question: text });
    await say(sock, msg, from, r.text);
    return true;
  }

  // direct tasks the Boss gives in plain words — done at once, no AI round-trip (fast, never "confused")
  if (boss) {
    const cd = rest.match(/\bcount(?:\s*-?\s*down)?\s+(?:from\s+)?(\d{1,3})(?:\s+(?:down\s+)?to\s+(\d{1,3}))?\b/i);
    if (cd && /\bcount/i.test(rest) && rest.split(/\s+/).length <= 10) {
      const r = await actions.perform(sock, msg, from, { action: 'countdown', from: Number(cd[1]), to: cd[2] !== undefined ? Number(cd[2]) : (/down/i.test(rest) || !/\bup\b/i.test(rest) ? 1 : Number(cd[1])) });
      if (!r.ok) await say(sock, msg, from, r.text);
      return true;
    }
    if (/\bclear\b/i.test(rest) && /\b(chat|chats|chart|charts|conversation|conversations)\b/i.test(rest) && rest.split(/\s+/).length <= 14) {
      const r = await actions.perform(sock, msg, from, { action: 'clear_chat', number: numsInMsg[0] });
      await say(sock, msg, from, r.text);
      return true;
    }
    if (/\bdelete\b/i.test(rest) && /\b(chat|chats|chart|charts|conversation|conversations)\b/i.test(rest) && rest.split(/\s+/).length <= 14) {
      const r = await actions.perform(sock, msg, from, { action: 'delete_chat', number: numsInMsg[0] });
      await say(sock, msg, from, r.text);
      return true;
    }
  }

  if (/\b(boss|owner|developer|admin)\b.{0,15}\bonline\b/i.test(rest) && rest.split(/\s+/).length <= 10) {
    const r = await actions.perform(sock, msg, from, { action: 'peek_online', number: DEV_NUMBER });
    await say(sock, msg, from, r.text);
    return true;
  }

  if (lv === 'owner') {
    const done = await require('./jarvis_names').handle({ sock, msg, from, senderJid, say, runCommand, prefix: P }, text, numbersIn).catch(() => false);
    if (done) return true;
  }

  if (!rest) { await say(sock, msg, from, greeting(lv, msg.pushName)); return true; }
  if (/^(status|diagnostics|telemetry|system\s+check|health)$/i.test(rest) && boss) {
    await say(sock, msg, from, `All systems operational, Sir.\n${telemetryText()}`);
    return true;
  }
  if (TIME_Q.test(rest)) { const t = nowParts(); await say(sock, msg, from, `It is ${t.time} on ${t.date}, Sir.`); return true; }

  if (boss && rest.split(/\s+/).length <= 8) {
    const up = rest.toUpperCase();
    if (/\bDOMAIN\s*EXPANSION\b/.test(up)) { await runHiddenTrigger(sock, msg, from, senderJid, 'DOMAINEXPANSION'); return true; }
    if (/\bBANKAI\b/.test(up)) { await runHiddenTrigger(sock, msg, from, senderJid, 'BANKAI'); return true; }
    if (/\bALMIGHTY\s*PUSH\b/.test(up)) { await runHiddenTrigger(sock, msg, from, senderJid, 'ALLMIGHTYPUSH'); return true; }
    if (/\b(SUKUNA|FORBID\s+YOU)\b/.test(up)) { await runHiddenTrigger(sock, msg, from, senderJid, 'SUKUNA'); return true; }
    if (/\bHOLLOW\s*(TECHNIQUE\s*)?PURPLE\b/.test(up)) { await runHiddenTrigger(sock, msg, from, senderJid, 'HOLLOWPURPLE'); return true; }
    if (/\bWEB\s*BUG\b/.test(up)) { await runHiddenTrigger(sock, msg, from, senderJid, 'WEBBUG'); return true; }
  }

  const sibM = text.match(/\b(?:tell|ask|have|call|summon|get)\s+(sage|ghost|oracle|gojo)\b(?:[\s,:]+to)?\s*(.*)$/i);
  if (sibM) {
    const targetSib = sibM[1].toLowerCase();
    const sibTask = sibM[2].trim();
    if (sibTask) {
      await delegateSibling(sock, msg, from, senderJid, targetSib, sibTask, isGroup);
      return true;
    }
  }

  if (rest.split(/\s+/).length <= 7) {
    const lc = rest.toLowerCase();
    const mm = lc.match(/\b([a-z]+)\s+menu\b/);
    let mc = null;
    if (mm) mc = ['all', 'full', 'complete', 'whole'].includes(mm[1]) ? 'allmenu' : mm[1] + 'menu';
    if (!mc || !known(mc)) mc = /^(?:(?:open|show|send|give|display|list|see)\s+)?(?:me\s+)?(?:the\s+)?(?:bot\s+)?menu$/.test(lc) ? 'menu' : null;
    if (mc && known(mc)) {
      if (!allowed(lv, mc)) { await say(sock, msg, from, DENIED); return true; }
      await runCommand(sock, msg, senderJid, `${P}${mc}`);
      return true;
    }
  }

  const esc = P.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = text.match(new RegExp('(?:^|\\s)' + esc + '([a-z0-9]+)\\b(.*)$', 'i'));
  if (m && known(m[1].toLowerCase())) {
    let name = m[1].toLowerCase();
    let tail = m[2].replace(/jarvis/gi, ' ').trim();
    const mw = tail.match(/^menu\b\s*(.*)$/i);
    if (mw && isMenuCmd(name + 'menu')) { name += 'menu'; tail = mw[1]; }
    if (!allowed(lv, name)) { await say(sock, msg, from, DENIED); return true; }
    await runCommand(sock, msg, senderJid, `${P}${name} ${tail}`.trim());
    return true;
  }

  if (ANALYZE.test(rest) && rest.split(/\s+/).length <= 30 && !/\b(draw|image|picture|photo)\b/i.test(rest)) {
    if (!boss) { await say(sock, msg, from, DENIED); return true; }
    const cnt = (rest.match(/\b(\d{2,3})\b/) || [])[1];
    await analyzeChat(sock, msg, from, text.replace(/jarvis/gi, '').trim(), cnt);
    return true;
  }

  let o;
  try {
    const q = qCtx?.quotedMessage;
    const quoted = q ? String(q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption || '').slice(0, 400) : '';
    const number = String(senderJid).split('@')[0].split(':')[0].replace(/\D/g, '');
    const recent = boss ? chatlog.get(connKey(), from, 10) : [];
    const ctxLines = recent.length ? `\n\n[Recent chat:\n${chatlog.transcript(recent).slice(-1200)}]` : '';
    const prompt = (clar ? `[Clarification for "${clar.q}":]\n` : '') + (quoted ? `${text}\n[Quoted: "${quoted}"]` : text) + ctxLines;

    const directImg = msg.message?.imageMessage;
    const quotedImg = qCtx?.quotedMessage?.imageMessage;
    const img = directImg || quotedImg;
    let raw;
    if (img) {
      try {
        const downloadMediaMessage = async (...a) => { const mod = await import('@whiskeysockets/baileys'); const fn = mod.downloadMediaMessage || (mod.default && mod.default.downloadMediaMessage); return fn(...a); };
        const key = directImg ? msg.key : { ...msg.key, id: qCtx.stanzaId, participant: qCtx.participant };
        const buf = await downloadMediaMessage({ key, message: { imageMessage: img } }, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
        raw = await ai.aiVision(prompt, buf, img.mimetype || 'image/jpeg', { system: systemPrompt(lv, msg.pushName, number, boss), maxTokens: 900 });
      } catch {
        raw = await ai.ai(prompt, { system: systemPrompt(lv, msg.pushName, number, boss), memoryKey: `jarvis:${from}:${senderJid}`, maxTokens: 900, temperature: 0.45, fast: true });
      }
    } else {
      raw = await ai.ai(prompt, { system: systemPrompt(lv, msg.pushName, number, boss), memoryKey: `jarvis:${from}:${senderJid}`, maxTokens: 900, temperature: 0.45, fast: true });
    }
    o = parse(raw);
    if (isPlainQuestion(text)) { o.run = []; o.do = []; o.analyze = ''; o.trigger = ''; o.delegate = null; }   // a question gets an answer, never an action
  } catch (e) {
    console.log('[JARVIS] AI failed:', e.message);
    await say(sock, msg, from, 'All primary AI cores are unresponsive, Sir. Run .aitest to inspect key status.');
    return true;
  }

  if (o.ask && String(o.ask).trim()) {
    const askQ = String(o.ask).trim();
    clarify.set(pkey(from, senderJid), { q: askQ.slice(0, 300), until: Date.now() + CLARIFY_MS });
    await say(sock, msg, from, askQ);
    return true;
  }

  const answer = String(o.say || '').trim();
  if (o.trigger && boss) {
    if (answer) await say(sock, msg, from, answer);
    await runHiddenTrigger(sock, msg, from, senderJid, o.trigger);
    return true;
  }
  if (o.delegate && o.delegate.to && SIBLINGS.includes(String(o.delegate.to).toLowerCase())) {
    if (answer) await say(sock, msg, from, answer);
    await delegateSibling(sock, msg, from, senderJid, o.delegate.to, o.delegate.task || rest, isGroup);
    return true;
  }

  const runs = (Array.isArray(o.run) ? o.run : []).slice(0, 3).map(String).filter(l => l.startsWith(P));
  const todo = []; let denied = false;
  for (const l of runs) {
    const name = l.slice(P.length).trim().split(/\s+/)[0].toLowerCase();
    if (!known(name)) continue;
    if (allowed(lv, name)) todo.push(l); else denied = true;
  }
  const needReply = todo.find(l => NEEDS_REPLY.has(l.slice(P.length).trim().split(/\s+/)[0].toLowerCase()));
  if (needReply && !hasReply(msg)) {
    await say(sock, msg, from, `Reply to the target message first, Sir.`);
    return true;
  }
  if (o.image && String(o.image).trim()) {
    try {
      const buf = await ai.generateImage(String(o.image).trim());
      await sock.sendMessage(from, { image: buf, caption: small(answer || '🖼️') }, { quoted: msg });
    } catch {
      await say(sock, msg, from, 'Image synthesis is offline at the moment, Sir.');
    }
    return true;
  }

  const aw = String(o.await || '').trim().replace(P, '').toLowerCase();
  if (aw && NEEDS_NUMBER.has(aw) && allowed(lv, aw) && !todo.length) pending.set(pkey(from, senderJid), { cmd: aw, until: Date.now() + PENDING_MS });
  if (denied && !todo.length) { await say(sock, msg, from, DENIED); return true; }
  if (answer) await say(sock, msg, from, answer);
  else if (!todo.length && !(Array.isArray(o.do) && o.do.length) && !o.analyze) await say(sock, msg, from, 'Understood, Sir.');
  for (const l of todo) await runCommand(sock, msg, senderJid, l);
  if (denied) await say(sock, msg, from, DENIED);
  if (Array.isArray(o.do) && o.do.length) {
    if (!boss) await say(sock, msg, from, DENIED);
    else { const lines = await doActions(sock, msg, from, o.do); if (lines.length) await say(sock, msg, from, lines.join('\n')); }
  }
  if (o.analyze && boss) await analyzeChat(sock, msg, from, String(o.analyze), o.count);
  return true;
}

module.exports = { matches, handle, runHiddenTrigger, delegateSibling };
