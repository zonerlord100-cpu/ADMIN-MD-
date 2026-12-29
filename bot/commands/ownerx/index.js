// commands/ownerx/index.js — OWNER switches added in v26 (owner only):
//   settings setprefix presence alwaysonline anticall antiedit autoviewstatus autoreactstatus autorecording autoreact listban cid
'use strict';
const { frame, TOP } = require('../../lib/style');
const { isOwner, getBlacklist } = require('../../lib/roles');
const { getBotMode } = require('../../lib/database');
const identity = require('../../lib/identity');
const settings = require('../../lib/settings');
const auto = require('../../lib/auto');
const W = require('../../lib/webkit');

const say = (sock, from, title, lines) => sock.sendMessage(from, { text: `${frame(title)}\n${[].concat(lines).join('\n')}\n${TOP}` });

const TOGGLES = {
  alwaysonline:    { title: '🟢 ALWAYS ONLINE',     about: 'Shows the bot as online all the time' },
  anticall:        { title: '📵 ANTI CALL',         about: 'Rejects every call and tells the caller' },
  autoviewstatus:  { title: '👁️ AUTO VIEW STATUS',  about: 'Opens every status your contacts post' },
  autoreactstatus: { title: '💚 AUTO REACT STATUS', about: 'Reacts to every status with an emoji' },
  autorecording:   { title: '🎙️ AUTO RECORDING',    about: 'Shows "recording audio…" when you get a message' },
  autoreact:       { title: '😍 AUTO REACT',        about: 'Reacts to messages in chats with an emoji' },
  wakegate:        { title: '😴 WAKE GATE',         about: 'People must say ADMIN first; the bot sleeps after 5 minutes of quiet' },
  rolereact:       { title: '🎭 ROLE REACTIONS',    about: 'Owner / Co-Owner / VIP get an emoji when they type a plain word' },
  viplog:          { title: '👁️ VIP LOG',           about: 'Tells you every command a VIP uses (.commandlog still keeps the record)' },
  denyalert:       { title: '🚫 DENY ALERT',        about: 'Public mode: reacts 🚫 and warns you when a stranger tries a command. Off = ignored quietly' },
  triggers:        { title: '🗝️ HIDDEN TRIGGERS',   about: 'The secret words DOMAINEXPANSION, BANKAI and ALLMIGHTYPUSH (ADMIN always works)' },
  autoreply:       { title: '💬 AUTO REPLY',        about: 'The replies you set with .setreply' },
};
const PRESENCES = ['auto', 'online', 'offline', 'typing', 'recording'];

async function handleOwnerxCommand(sock, msg, from, senderJid, command, args) {
  if (!isOwner(senderJid)) return;
  const P = settings.getPrefix();
  const a0 = (args[0] || '').toLowerCase();

  // simple on/off switches
  if (TOGGLES[command]) {
    const t = TOGGLES[command];
    if (!['on', 'off'].includes(a0)) return say(sock, from, t.title, [` ➤ Now: ${settings.onoff(settings.state(command))}`, ` ➤ ${t.about}`, ` ➤ ${P}${command} on`, ` ➤ ${P}${command} off`]);
    settings.set(command, a0 === 'on');
    const existing = command === 'autoreactstatus' && a0 === 'on' ? auto.reactAllExisting(sock) : -1;
    if (command === 'alwaysonline' || command === 'presence') auto.applyGlobalPresence(sock);
    return say(sock, from, t.title, [` ➤ ${a0 === 'on' ? 'Turned ON ✅' : 'Turned OFF ⚫'}`, ` ➤ ${t.about}`,
      existing >= 0 ? ` ➤ Reacting to ${existing} status${existing === 1 ? '' : 'es'} that already exist${existing ? ' (one every few seconds)' : ' — none caught yet; new ones are reacted to as they arrive'}` : false,
      command === 'autoreactstatus' && a0 === 'on' ? ' ➤ Tip: also turn on .autoviewstatus' : false,
      command === 'autoreact' && a0 === 'on' ? ' ➤ One reaction per chat every 3 s.' : false,
      t.warnOff && a0 === 'off' ? ` ➤ ${t.warnOff}` : false].filter(Boolean));
  }

  switch (command) {
    case 'draft': {
      const style = require('../../lib/style');
      const chosen = (args[0] || '').toLowerCase();
      if (!chosen || chosen === 'list') {
        return say(sock, from, '🎨 BOT DRAFT', [
          ` ➤ Now: ${String(settings.get('draft')).toUpperCase()}`,
          ' ➤ admin — ADMIN boxed draft',
          ' ➤ minimal — thin square draft',
          ' ➤ mono — bold monochrome draft',
          ' ➤ cyber — double-line cyber draft',
          ` ➤ Change: ${P}draft cyber`,
          ` ➤ Ghost: "Ghost, change the bot draft to cyber"`,
        ]);
      }
      if (!style.DRAFTS || !Object.prototype.hasOwnProperty.call(style.DRAFTS, chosen)) {
        return say(sock, from, '🎨 BOT DRAFT', [' ➤ Unknown draft.', ` ➤ Use ${P}draft list`]);
      }
      settings.set('draft', chosen);
      return say(sock, from, '🎨 BOT DRAFT CHANGED', [` ➤ New draft: ${chosen.toUpperCase()} ✅`, ' ➤ All future bot cards now use this draft.']);
    }

    case 'antiedit': {
      if (!['on', 'private', 'off'].includes(a0)) return say(sock, from, '✏️ ANTI EDIT', [` ➤ Now: ${settings.get('antiedit').toUpperCase()}`, ' ➤ Shows what a message said BEFORE it was edited.', ` ➤ ${P}antiedit on       (in the same chat)`, ` ➤ ${P}antiedit private  (only to you)`, ` ➤ ${P}antiedit off`]);
      settings.set('antiedit', a0);
      return say(sock, from, '✏️ ANTI EDIT', [` ➤ ${a0 === 'off' ? 'Turned OFF ⚫' : a0 === 'on' ? 'ON ✅ — edits show in the chat' : 'ON ✅ — edits come to your chat only'}`]);
    }

    case 'presence': {
      if (!PRESENCES.includes(a0)) return say(sock, from, '📡 PRESENCE', [` ➤ Now: ${settings.get('presence').toUpperCase()}`, ` ➤ ${P}presence auto       (normal)`, ` ➤ ${P}presence online     (always shown online)`, ` ➤ ${P}presence offline    (hidden)`, ` ➤ ${P}presence typing     ("typing…" in chats)`, ` ➤ ${P}presence recording  ("recording audio…")`]);
      settings.set('presence', a0);
      auto.applyGlobalPresence(sock);
      return say(sock, from, '📡 PRESENCE', [` ➤ Presence is now: ${a0.toUpperCase()} ✅`]);
    }

    case 'setprefix': {
      const p = args[0];
      if (!p) return say(sock, from, '🔣 PREFIX', [` ➤ Now: ${P}`, ` ➤ ${P}setprefix !`, ` ➤ ${P}setprefix reset  (back to the .env one)`]);
      if (p.toLowerCase() === 'reset') {
        settings.set('prefix', null);
        return say(sock, from, '🔣 PREFIX', [` ➤ Back to: ${settings.getPrefix()}`, ` ➤ Use ${settings.getPrefix()}menu`]);
      }
      if (p.length > 3 || /[\p{L}\p{N}\s]/u.test(p)) return say(sock, from, '🔣 PREFIX', [' ➤ A prefix is 1–3 symbols,', '    like  .  !  #  /  $', ' ➤ No letters, numbers or spaces.']);
      settings.set('prefix', p);
      return say(sock, from, '🔣 PREFIX CHANGED', [` ➤ New prefix: ${p}`, ` ➤ Try: ${p}menu`, ` ➤ Go back: ${p}setprefix reset`]);
    }

    case 'settings': {
      const s = settings.all();
      return say(sock, from, '⚙️ SETTINGS', [
        ` ➤ Prefix: ${settings.getPrefix()}`,
        ` ➤ Mode: ${String(getBotMode()).toUpperCase()}   (.public / .private)`,
        ` ➤ Presence: ${s.presence.toUpperCase()}`,
        ` ➤ Anti edit: ${s.antiedit.toUpperCase()}`,
        ...Object.keys(TOGGLES).map(k => ` ➤ ${k}: ${settings.onoff(settings.state(k))}`),
        ` ➤ Change any: ${P}<name> on/off`,
      ]);
    }

    case 'listban': {
      const ignored = getBlacklist();
      let wa = [];
      try { wa = (await sock.fetchBlocklist()) || []; } catch { /* WhatsApp did not answer */ }
      if (!ignored.length && !wa.length) return say(sock, from, '🚫 BLOCKED LIST', [' ➤ Nobody is blocked.', ` ➤ Block: ${P}block <number>`]);
      const rows = [];
      if (wa.length) { rows.push(` ➤ Blocked on WhatsApp: ${wa.length}`); wa.slice(0, 40).forEach((j, i) => rows.push(` ${i + 1}. +${identity.num(identity.canon(j))}`)); }
      if (ignored.length) { rows.push(` ➤ Ignored by the bot: ${ignored.length}`); ignored.slice(0, 40).forEach((j, i) => rows.push(` ${i + 1}. +${identity.num(identity.canon(j))}`)); }
      return say(sock, from, `🚫 BLOCKED`, [...rows, ` ➤ Unblock: ${P}unblock <number>`]);
    }

    // ── .telegramid — links this bot's Telegram reporting to whichever chat last DM'd your Telegram bot ──
    case 'telegramid': {
      const r = await require('../../lib/telegram').confirmChat(sock, msg, from);
      return say(sock, from, r.ok ? '✅ TELEGRAM LINKED' : '❌ TELEGRAM', [r.text]);
    }

    // ── .tgmemory — permanent memory in a private Telegram chat (owner only): .tgmemory · .tgmemory backup · .tgmemory restore ──
    case 'tgmemory': {
      const tm = require('../../lib/tgmemory');
      if (!tm.on()) return say(sock, from, '🧠 TG MEMORY', [' ➤ Create a bot with @BotFather on Telegram', ' ➤ Put its token in TELEGRAM_MEMORY_TOKEN (.env)', ' ➤ Restart, then send .tgmemory again']);
      const sub = String(args[0] || '').toLowerCase();
      if (sub === 'backup') { const r = await tm.backup(); return say(sock, from, r.ok ? '✅ BACKED UP' : '❌ BACKUP', [r.ok ? ' ➤ Saved to your Telegram chat.' : ` ➤ ${r.why}`]); }
      if (sub === 'restore') { const ok = await tm.restore(); return say(sock, from, ok ? '✅ RESTORED' : '❌ RESTORE', [ok ? ' ➤ Restored. Send .restart to load it.' : ' ➤ No backup found in your chat.']); }
      const s = tm.status();
      if (!s.linked) { const code = tm.newCode(); return say(sock, from, '🧠 TG MEMORY', [` ➤ Open your memory bot in Telegram`, ` ➤ Send it this code: ${code}`, ' ➤ Then send .tgmemory again']); }
      return say(sock, from, '🧠 TG MEMORY', [' ➤ Linked ✅', ` ➤ Last backup: ${s.last ? new Date(s.last).toLocaleString() : 'none yet'}`, ` ➤ WhatsApp login included: ${s.session ? 'yes' : 'no'}`, ` ➤ ${P}tgmemory backup · ${P}tgmemory restore`]);
    }

    // ── .aitest — checks every AI key in .env and says which one works ──
    case 'aitest': {
      const ai = require('../../lib/ai');
      sock.sendMessage(from, { react: { text: '🧪', key: msg.key } }).catch(() => {});
      const res = await ai.test();
      const icon = { ok: '✅', fail: '❌', nokey: '⚪' };
      const rows = [];
      for (const r of res) {
        if (r.state === 'ok') rows.push(` ${icon.ok} ${r.name} — works · ${r.label.split(' ').slice(1).join(' ')} · ${r.ms}ms`);
        else if (r.state === 'nokey') rows.push(` ${icon.nokey} ${r.name} — no key in .env`);
        else { rows.push(` ${icon.fail} ${r.name} — failed`); for (const n of (r.notes || []).slice(0, 2)) rows.push(`    ↳ ${n}`); }
      }
      const ks = ai.keyStatus();                                   // every key of every company (and SAGE's own), ready or resting
      for (const [name, list] of Object.entries(ks)) {
        rows.push(` 🔑 ${name}: ${list.length} key${list.length > 1 ? 's' : ''}${list.length > 1 ? ' (switch automatically)' : ''}`);
        if (list.length > 1 || list.some(k => k.state !== 'ready')) for (const k of list) rows.push(`    ${k.state === 'ready' ? '🟢' : '🟠'} #${k.n} ${k.key} — ${k.state === 'ready' ? 'ready' : 'resting ' + k.minutes + ' min'}`);
      }
      return say(sock, from, '🧪 AI TEST', [...rows, ' ➤ SAGE: Groq → OpenRouter → Claude → OpenAI → DeepSeek → Cerebras → SiliconFlow → Pollinations', ' ➤ JARVIS: DeepSeek → Groq → OpenRouter → Cerebras → SambaNova → Pollinations → Cloudflare', ' ➤ Pictures: SAGE SiliconFlow → Runware → Pollinations · JARVIS Runware → SiliconFlow → Pollinations']);
    }

    // ── .cid <channel link> → the channel's ID ──
    case 'cid': {
      const link = W.extractUrl(args.join(' ') || W.quotedText(msg));
      const code = link && (link.match(/whatsapp\.com\/channel\/([\w-]+)/i) || [])[1];
      if (!code) return say(sock, from, '📢 CHANNEL ID', [` ➤ ${P}cid <channel link>`, ' ➤ Example:', '    .cid https://whatsapp.com/channel/…']);
      try {
        const info = await sock.newsletterMetadata('invite', code);
        if (!info || !info.id) throw new Error('no data');
        return say(sock, from, '📢 CHANNEL ID', [` ➤ Name: ${W.cut(info.name || '?', 50)}`, ` ➤ ID: ${info.id}`, info.subscribers != null && ` ➤ Followers: ${W.fmtNum(info.subscribers)}`, info.state && ` ➤ State: ${String(info.state).toLowerCase()}`].filter(Boolean));
      } catch (e) {
        console.log('[CID] failed:', e.message);
        return say(sock, from, '📢 CHANNEL ID', [' ➤ I could not read that channel.', ' ➤ Check the link.']);
      }
    }
  }
}

const OWNERX = new Set([...Object.keys(TOGGLES), 'antiedit', 'presence', 'setprefix', 'settings', 'draft', 'listban', 'cid', 'aitest', 'tgmemory']);
module.exports = { handleOwnerxCommand, OWNERX };
