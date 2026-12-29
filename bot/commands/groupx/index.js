// commands/groupx/index.js — GROUP commands added in v26:
//   kickall invite revoke ginfo opentime closetime leave
// Like every group command: owner / co-owner / paired only, and the bot must be a group admin.
'use strict';
const fs   = require('fs');
const path = require('path');
const { frame, TOP } = require('../../lib/style');
const { isOwner, isCoOwner } = require('../../lib/roles');
const { botIsAdmin, botIds } = require('../../lib/groupUtil');
const identity = require('../../lib/identity');
const { current } = require('../../lib/context');
const settings = require('../../lib/settings');
const W = require('../../lib/webkit');

const say = (sock, from, title, lines, extra = {}) => sock.sendMessage(from, { text: `${frame(title)}\n${[].concat(lines).join('\n')}\n${TOP}`, ...extra });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── scheduled open / close ──────────────────────────────────
const FILE = path.join(__dirname, '../../data/grouptimers.json');
let timers = null;
function loadTimers() {
  if (timers) return timers;
  try { timers = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (!Array.isArray(timers)) timers = []; } catch { timers = []; }
  return timers;
}
function saveTimers() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(timers));
    fs.renameSync(tmp, FILE);
  } catch (e) { console.log('[GROUPTIMER] save failed:', e.message); }
}
async function tick() {
  const sock = current.sock;
  if (!sock) return;
  const list = loadTimers();
  const due = list.filter(t => t.at <= Date.now());
  if (!due.length) return;
  for (const t of due) {
    try {
      await sock.groupSettingUpdate(t.group, t.action === 'open' ? 'not_announcement' : 'announcement');
      await sock.sendMessage(t.group, { text: `${frame(t.action === 'open' ? '🔓 GROUP OPENED' : '🔒 GROUP CLOSED')}\n ➤ ${t.action === 'open' ? 'Everyone can send messages now.' : 'Only admins can send messages.'}\n${TOP}` });
    } catch (e) { console.log('[GROUPTIMER] could not', t.action, t.group, '-', e.message); }
  }
  timers = list.filter(t => !due.includes(t));
  saveTimers();
}
setInterval(() => tick().catch(() => {}), 15000).unref();

const fmtDate = (sec) => (sec ? new Date(sec * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '?');

async function handleGroupxCommand(sock, msg, from, senderJid, command, args, meta) {
  if (!from.endsWith('@g.us')) return say(sock, from, '👥 GROUP', [' ➤ This command only works in groups.']);
  const admin = isOwner(senderJid) || isCoOwner(senderJid);
  if (!admin) return;                                                           // same rule as .kick, .mute …
  const botAdmin = botIsAdmin(sock, meta);
  const needBotAdmin = () => say(sock, from, '👥 GROUP', [' ➤ Make me a group admin first.']);
  const text = args.join(' ').trim();
  const P = settings.getPrefix();

  switch (command) {

    // ── .kickall confirm — remove every non-admin ──
    case 'kickall': {
      if (!botAdmin) return needBotAdmin();
      const mine = botIds(sock);
      const targets = (meta.participants || []).filter(p => !p.admin && ![p.id, p.lid, p.phoneNumber].filter(Boolean).some(x => mine.includes(identity.canon(x))) && !isOwner(p.id) && !isOwner(p.phoneNumber || ''));
      if (!targets.length) return say(sock, from, '🧹 KICKALL', [' ➤ There are no non-admin members.']);
      if (args[0] !== 'confirm')
        return say(sock, from, '🧹 KICKALL', [` ➤ This removes ${targets.length} members`, '    (everyone who is not an admin).', ` ➤ To do it, send:`, `    ${P}kickall confirm`]);
      await say(sock, from, '🧹 KICKALL', [` ➤ Removing ${targets.length} members…`]);
      let removed = 0;
      for (let i = 0; i < targets.length; i += 5) {                             // small batches, with a pause — never a burst
        const batch = targets.slice(i, i + 5).map(p => p.id);
        try { await sock.groupParticipantsUpdate(from, batch, 'remove'); removed += batch.length; }
        catch (e) { console.log('[KICKALL] batch failed:', e.message); }
        await sleep(1800);
      }
      await say(sock, from, '🧹 KICKALL', [` ➤ Done ✅ ${removed} of ${targets.length} removed.`]);
      break;
    }

    case 'invite': {
      if (!botAdmin) return needBotAdmin();
      try { const code = await sock.groupInviteCode(from); await say(sock, from, '🔗 GROUP LINK', [` ➤ https://chat.whatsapp.com/${code}`]); }
      catch (e) { console.log('[INVITE] failed:', e.message); await say(sock, from, '🔗 GROUP LINK', [' ➤ I could not get the link.']); }
      break;
    }

    case 'revoke': {
      if (!botAdmin) return needBotAdmin();
      try { const code = await sock.groupRevokeInvite(from); await say(sock, from, '🔗 LINK RESET', [' ➤ The old link no longer works.', ` ➤ New: https://chat.whatsapp.com/${code}`]); }
      catch (e) { console.log('[REVOKE] failed:', e.message); await say(sock, from, '🔗 LINK RESET', [' ➤ I could not reset the link.']); }
      break;
    }

    // ── .ginfo ──
    case 'ginfo': {
      const ps = meta.participants || [];
      const admins = ps.filter(p => p.admin);
      const ownerP = ps.find(p => p.admin === 'superadmin');
      const ownerJid = meta.owner || (ownerP && ownerP.id);
      const ownerReal = ownerJid ? await identity.resolve(sock, ownerJid, ownerP && ownerP.phoneNumber).catch(() => ownerJid) : null;
      const lines = [
        ` ➤ Name: ${W.cut(meta.subject, 50)}`,
        ` ➤ Members: ${ps.length} · Admins: ${admins.length}`,
        ownerReal && ` ➤ Creator: +${identity.num(identity.canon(ownerReal))}`,
        ` ➤ Created: ${fmtDate(meta.creation)}`,
        ` ➤ Who can talk: ${meta.announce ? 'admins only 🔒' : 'everyone 🔓'}`,
        ` ➤ Who can edit info: ${meta.restrict ? 'admins only' : 'everyone'}`,
        meta.ephemeralDuration && ` ➤ Disappearing: ${Math.round(meta.ephemeralDuration / 86400)} day(s)`,
        meta.desc && ` ➤ About: ${W.cut(meta.desc, 200)}`,
        ` ➤ ID: ${from.split('@')[0]}`,
      ].filter(Boolean);
      const caption = `${frame('👥 GROUP INFO')}\n${lines.join('\n')}\n${TOP}`;
      let pic = null;
      try { const u = await sock.profilePictureUrl(from, 'image', 12000); if (u) pic = await W.getImage(u); } catch { /* no picture */ }
      if (pic) await sock.sendMessage(from, { image: pic, caption }, { quoted: msg });
      else await sock.sendMessage(from, { text: caption });
      break;
    }

    // ── .opentime 30m / .closetime 2h / .opentime 14:30 / .opentime off ──
    case 'opentime':
    case 'closetime': {
      const action = command === 'opentime' ? 'open' : 'close';
      const list = loadTimers();
      if (/^(off|cancel|stop|clear)$/i.test(args[0] || '')) {
        const before = list.length;
        timers = list.filter(t => !(t.group === from && t.action === action));
        saveTimers();
        return say(sock, from, action === 'open' ? '🔓 OPEN TIMER' : '🔒 CLOSE TIMER', [before !== timers.length ? ' ➤ Timer cancelled ✅' : ' ➤ There was no timer.']);
      }
      if (!botAdmin) return needBotAdmin();
      const ms = W.parseWhen(args.join(' '));
      if (!ms || ms < 10000 || ms > 30 * 86400000)
        return say(sock, from, action === 'open' ? '🔓 OPEN TIMER' : '🔒 CLOSE TIMER', [` ➤ ${P}${command} 30m`, ` ➤ ${P}${command} 2h`, ` ➤ ${P}${command} 14:30  (clock time)`, ` ➤ ${P}${command} off  (cancel)`, ` ➤ It will ${action} the group then.`]);
      timers = list.filter(t => !(t.group === from && t.action === action));
      timers.push({ group: from, action, at: Date.now() + ms });
      saveTimers();
      const at = new Date(Date.now() + ms).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
      await say(sock, from, action === 'open' ? '🔓 OPEN TIMER' : '🔒 CLOSE TIMER', [` ➤ The group will ${action} in ${W.humanMs(ms)}`, ` ➤ At: ${at}`, ` ➤ Cancel: ${P}${command} off`]);
      break;
    }

    case 'leave': {
      await say(sock, from, '👋 GOODBYE', [' ➤ I am leaving this group.']);
      await sleep(1200);
      try { await sock.groupLeave(from); } catch (e) { console.log('[LEAVE] failed:', e.message); }
      break;
    }
  }
}

module.exports = { handleGroupxCommand, tick, loadTimers };
