// lib/jarvis_names.js — JARVIS understands NAMES (Boss only).
//
//   "Jarvis, save David as 0906…"          → keeps the name for good (data/contacts.json)
//   "Jarvis, tell David I'm on my way"     → finds David, sends him that message from your number
//   "Jarvis, is David online?"             → checks right now (no .spy needed; see lib/presence.js)
//   "Jarvis, block David" / unblock / spy  → runs that command on David's exact number
// Names come from what the bot has seen while running (WhatsApp never hands a bot your phone's contact list) and from names you saved.
// If two different people match, Jarvis lists them and you answer 1, 2, 3 …
'use strict';
const names = require('./names');
const presence = require('./presence');
const identity = require('./identity');
const { normalizePhone } = require('./phone');

const PICK_MS = 3 * 60 * 1000;
const picks = new Map();                                       // "chat|person" -> { until, options, action }
const pkey = (from, jid) => `${from}|${identity.canon(jid)}`;
const LEADING = /^(?:\s*(?:hi|hey|hello|yo|ok|okay|boss|please|pls|dear)\b[\s,.:;!-]*)+/i;       // only greetings at the START are dropped, never words inside the message
const NOT_NAMES = /^(me|us|them|him|her|it|you|my|the|a|an|everyone|everybody|all|this|that|these|those|jarvis|sage)$/i;
const NUM = '(\\+?\\d[\\d\\s().-]{6,17}\\d)';
const NAME_RE = "([\\p{L}][\\p{L}\\p{N}' .-]{0,30})";

const SAVE_A = new RegExp(`\\b(?:save|remember|store)\\b\\s+(?:the\\s+)?(?:number\\s+|contact\\s+)?${NUM}\\s+(?:as|is|=)\\s+${NAME_RE}\\s*$`, 'iu');
const SAVE_B = new RegExp(`\\b(?:save|remember|store)\\b\\s+(?:the\\s+)?(?:name\\s+|contact\\s+)?${NAME_RE}?\\s+(?:as|is|=|:)\\s*${NUM}\\s*$`, 'iu');
const SAVE_C = new RegExp(`\\b(?:save|remember|store)\\b.*\\bas\\s+${NAME_RE}\\s*$`, 'iu');
const ONLINE = /\b(?:is|check\s+if|see\s+if|find\s+out\s+if|check\s+whether)\s+(.+?)\s+(?:is\s+|currently\s+|now\s+)*(?:online|on\s*line|active|available)\b/i;
const TELL = /^(?:(?:can|could|would|will)\s+you\s+)?(?:tell|message|text|msg|dm|send\s+(?:a\s+)?(?:message|text)\s+to|send\s+to)\s+(.+)$/i;
const CMD = /^(?:(?:can|could|would|will)\s+you\s+)?(block|unblock|spy(?:\s+on)?)\s+(.+)$/i;

const clean = (t) => String(t || '').replace(/\bjarvis\b/gi, ' ').replace(/^[\s,.:;!-]+/, '').replace(LEADING, '').replace(/^[\s,.:;!-]+/, '').replace(/[\s?!.]+$/, '').trim();
const pn = (n) => n + '@s.whatsapp.net';
const show = (p) => `${p.name} (+${p.number})`;

// the longest 1–3 words after the verb that match somebody → { people, used }
function lookup(words) {
  for (let k = Math.min(3, words.length); k >= 1; k--) {
    const cand = words.slice(0, k).join(' ');
    if (k === 1 && NOT_NAMES.test(cand)) return null;
    if (/^\+?\d/.test(cand)) return null;                                      // a typed number is handled elsewhere
    const people = names.findByName(cand);
    if (people.length) return { people, used: k };
  }
  return null;
}

function pickWaiting(from, jid) {
  const p = picks.get(pkey(from, jid));
  if (!p) return null;
  if (p.until < Date.now()) { picks.delete(pkey(from, jid)); return null; }
  return p;
}

async function perform(deps, action, person) {
  const { sock, msg, from, senderJid, say, runCommand, prefix } = deps;
  if (action.type === 'tell') {
    await sock.sendMessage(pn(person.number), { text: action.text });
    return say(sock, msg, from, `Done, Boss. Sent to ${show(person)} ✅`);
  }
  if (action.type === 'cmd') {
    await say(sock, msg, from, `${action.cmd === 'block' ? 'Blocking' : action.cmd === 'unblock' ? 'Unblocking' : 'Running ' + prefix + action.cmd + ' on'} ${show(person)} now.`);
    return runCommand(sock, msg, senderJid, `${prefix}${action.cmd} ${person.number}`);
  }
  const r = await presence.check(sock, person.number);                          // online?
  const ago = r.ageMs > 120000 ? ` (as of ${Math.round(r.ageMs / 60000)} min ago)` : '';
  if (r.status === 'online') return say(sock, msg, from, `${show(person)} is online right now${ago}.`);
  if (r.status === 'offline') return say(sock, msg, from, `${show(person)} is offline${ago}.${r.lastSeen ? ` Last seen ${new Date(r.lastSeen).toLocaleString()}.` : ''}`);
  return say(sock, msg, from, `I cannot see ${person.name}'s status. Either they hide "online" in their privacy settings, or WhatsApp did not answer. Say "Jarvis, spy ${person.name}" to be alerted when they come online.`);
}

// returns true when the message was fully handled here
async function handle(deps, text, numbersIn) {
  const { sock, msg, from, senderJid, say } = deps;
  const k = pkey(from, senderJid);

  // the answer to "which one?"
  const w = pickWaiting(from, senderJid);
  if (w) {
    const t = String(text).trim();
    if (/^(cancel|stop|never\s*mind)$/i.test(t)) { picks.delete(k); await say(sock, msg, from, 'Cancelled, Boss.'); return true; }
    const i = /^[1-5]$/.test(t) ? Number(t) - 1 : -1;
    if (w.options[i]) { picks.delete(k); await perform(deps, w.action, w.options[i]); return true; }
  }

  const c = clean(text);
  if (!c) return false;

  // save a name for good
  let m, number, nm;
  if ((m = c.match(SAVE_A))) { number = m[1]; nm = m[2]; }
  else if ((m = c.match(SAVE_B)) && m[1]) { nm = m[1]; number = m[2]; }
  else if ((m = c.match(SAVE_C))) {
    nm = m[1];
    const ctx = msg.message?.extendedTextMessage?.contextInfo;
    number = (numbersIn(msg)[0]) || (ctx && ctx.participant ? identity.num(identity.canon(ctx.participant)) : '');
    if (!number) return false;
  }
  if (nm && number) {
    const num = normalizePhone(number);
    nm = nm.replace(/\s+(?:in|on|to)\s+(?:your|my)\s+(?:contacts?|memory)$/i, '').trim();
    if (!num || !nm || /^\d+$/.test(nm)) return false;
    names.saveContact(num, nm);
    await say(sock, msg, from, `Saved, Boss. ${nm} = +${num}. I will remember this name.`);
    return true;
  }

  let action = null, words = null, who = null;
  if ((m = c.match(ONLINE))) { who = m[1].replace(/^(?:he|she|they|him|her)$/i, '').trim(); action = { type: 'online' }; words = who.split(/\s+/); }
  else if ((m = c.match(TELL))) { words = m[1].split(/\s+/); action = { type: 'tell' }; }
  else if ((m = c.match(CMD))) { action = { type: 'cmd', cmd: m[1].toLowerCase().startsWith('spy') ? 'spy' : m[1].toLowerCase() }; words = m[2].split(/\s+/); }
  if (!action || !words || !words[0]) return false;

  const found = lookup(words);
  if (!found) {
    if (action.type === 'online' && who && !/^\+?\d/.test(who)) {
      await say(sock, msg, from, `I do not know anyone called "${who}" yet, Boss. Save them first: "Jarvis, save ${who} as 0906…" — or send me their number.`);
      return true;
    }
    return false;                                                              // not a name: the normal Jarvis brain handles it
  }
  if (action.type === 'tell') {
    const body = words.slice(found.used).join(' ').replace(/^(?:that|to say|saying|:|,|-)\s*/i, '').trim();
    if (!body) { await say(sock, msg, from, `What should I tell ${found.people[0].name}, Boss?`); return true; }
    action.text = body;
  }
  if (found.people.length === 1) { await perform(deps, action, found.people[0]); return true; }
  const options = found.people.slice(0, 5);
  picks.set(k, { until: Date.now() + PICK_MS, options, action });
  await say(sock, msg, from, `I know ${found.people.length} people with that name, Boss. Which one?\n${options.map((p, i) => `${i + 1}. ${show(p)}`).join('\n')}\nReply with the number (1-${options.length}).`);
  return true;
}

module.exports = { handle, pickWaiting };
