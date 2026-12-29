// lib/guard.js — makes the group protection switches actually DO something.
//   .antilink .antiswear .antitoxic .antispam .antiflood .antibot  (messages)
//   .antifake                                                      (new members)
// Owner, Co-Owners, VIPs and group admins are never touched.
'use strict';
const { getGroup, addWarning, clearWarnings } = require('./database');
const { isOwner, isCoOwner, isVIP } = require('./roles');
const { botIsAdmin, isGroupAdmin, participantId } = require('./groupUtil');
const { frame, TOP } = require('./style');
const identity = require('./identity');

const LINK_RE = /(?:https?:\/\/|www\.|chat\.whatsapp\.com\/|wa\.me\/|t\.me\/)\S+|\b[a-z0-9-]{2,}\.(?:com|net|org|xyz|info|link|ly|gl|me|io|ng|tk|cc|ru|biz)\b(?:\/\S*)?/i;

const SWEAR = ['fuck', 'shit', 'bitch', 'asshole', 'bastard', 'dickhead', 'pussy', 'motherfucker', 'cunt', 'whore', 'slut', 'wanker', 'bullshit'];
const TOXIC = ['idiot', 'stupid', 'moron', 'dumbass', 'useless', 'loser', 'shut up', 'kill yourself', 'kys', 'trash', 'ugly', 'fool'];
const EXTRA = (process.env.BAD_WORDS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

const wordRe = (list) => new RegExp('(^|[^a-z0-9])(' + list.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?![a-z0-9])', 'i');
const SWEAR_RE = wordRe([...SWEAR, ...EXTRA]);
const TOXIC_RE = wordRe(TOXIC);

const recent = new Map();   // "group|sender" -> [{ t, text }]
function track(key, text) {
  const now = Date.now();
  const arr = (recent.get(key) || []).filter(x => now - x.t < 10000);
  arr.push({ t: now, text });
  recent.set(key, arr);
  if (recent.size > 2000) recent.delete(recent.keys().next().value);
  return arr;
}

async function punish(sock, from, msg, sender, meta, reason, canKick) {
  try { await sock.sendMessage(from, { delete: msg.key }); } catch {}
  const n = addWarning(sender);
  const who = msg.key.participant || sender;          // the @text must match the mentioned address or WhatsApp will not make it a tag
  const tag = identity.num(who);
  await sock.sendMessage(from, {
    text: `${frame('🛡️ ' + reason)}\n @${tag}\n ➤ Warning ${n}/3\n${TOP}`,
    mentions: [who],
  }).catch(() => {});
  if (n >= 3 && canKick) {
    clearWarnings(sender);
    try { await sock.groupParticipantsUpdate(from, [participantId(meta, sender)], 'remove'); } catch {}
  }
}

// returns true when the message was handled (deleted) and must not be processed further
async function checkMessage(sock, msg, from, sender, body, meta) {
  if (!from.endsWith('@g.us') || msg.key.fromMe) return false;
  const s = getGroup(from);
  if (!(s.antilink || s.antiswear || s.antitoxic || s.antispam || s.antiflood || s.antibot)) return false;
  if (isOwner(sender) || isCoOwner(sender) || isVIP(sender)) return false;
  if (meta && isGroupAdmin(meta, sender)) return false;
  const canAct = botIsAdmin(sock, meta);
  if (!canAct) return false;                       // can't delete anything without admin rights

  const id = msg.key.id || '';
  if (s.antibot && id.startsWith('BAE5') && id.length === 16) {
    try { await sock.sendMessage(from, { delete: msg.key }); } catch {}
    try { await sock.groupParticipantsUpdate(from, [participantId(meta, sender)], 'remove'); } catch {}
    return true;
  }
  if (!body) return false;
  if (s.antilink && LINK_RE.test(body))  { await punish(sock, from, msg, sender, meta, 'LINK BLOCKED', true);  return true; }
  if (s.antiswear && SWEAR_RE.test(body)) { await punish(sock, from, msg, sender, meta, 'LANGUAGE', true);    return true; }
  if (s.antitoxic && TOXIC_RE.test(body)) { await punish(sock, from, msg, sender, meta, 'TOXIC WORDS', true); return true; }

  if (s.antispam || s.antiflood) {
    const arr = track(from + '|' + identity.canon(sender), body.toLowerCase());
    const same = arr.filter(x => x.text === body.toLowerCase()).length;
    if (s.antispam && same >= 4)  { await punish(sock, from, msg, sender, meta, 'SPAM', true);  return true; }
    if (s.antiflood && arr.length >= 8) { await punish(sock, from, msg, sender, meta, 'FLOODING', true); return true; }
  }
  return false;
}

// .antifake — removes new members whose number does not start with an allowed country code
async function checkNewMembers(sock, from, participants, meta) {
  const s = getGroup(from);
  if (!s.antifake || !botIsAdmin(sock, meta)) return;
  const allowed = (process.env.ANTIFAKE_PREFIXES || process.env.DEFAULT_COUNTRY_CODE || '234')
    .split(',').map(x => x.trim().replace(/\D/g, '')).filter(Boolean);
  for (const jid of participants) {
    const real = identity.canon(jid);
    if (!identity.isPn(real)) continue;             // can't judge a hidden number
    if (isOwner(real) || isCoOwner(real) || isVIP(real)) continue;
    const n = identity.num(real);
    if (allowed.some(p => n.startsWith(p))) continue;
    try {
      await sock.groupParticipantsUpdate(from, [jid], 'remove');
      await sock.sendMessage(from, { text: `${frame('🛡️ ANTI-FAKE')}\n +${n}\n ➤ removed (number not allowed)\n${TOP}` });
    } catch {}
  }
}

const isActive = (groupId) => {
  const s = getGroup(groupId);
  return !!(s.antilink || s.antiswear || s.antitoxic || s.antispam || s.antiflood || s.antibot);
};

module.exports = { checkMessage, checkNewMembers, isActive };
