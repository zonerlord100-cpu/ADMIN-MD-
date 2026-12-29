// lib/target.js — finds "who did the command mean?" the same way for every command.
//   1. the person whose message you replied to   (groups only)
//   2. the person you @mentioned
//   3. a phone number typed in the command (any style: +234 906…, 0906…, 234906…)
//   4. optional: whoever this private chat is with
// Returns the REAL phone number whenever WhatsApp lets us find it.
'use strict';
const identity = require('./identity');
const { takeNumber } = require('./phone');
const { findParticipant } = require('./groupUtil');

function ctxOf(msg) {
  const m = msg?.message || {};
  for (const k of Object.keys(m)) {
    const c = m[k] && typeof m[k] === 'object' ? m[k].contextInfo : null;
    if (c) return c;
  }
  return null;
}

async function toReal(sock, id, meta, alt) {
  let jid = await identity.resolve(sock, id, alt);
  if (identity.isLid(jid) && meta) { identity.learnFromGroup(meta); jid = identity.canon(jid); }
  return jid;
}

function pack(jid, mention, meta, rest, source) {
  return {
    jid,                                              // best identity (real number if known)
    mention,                                          // what to put in mentions: []
    number: identity.isPn(jid) ? identity.num(jid) : '',
    participantId: meta ? (findParticipant(meta, jid)?.id || findParticipant(meta, mention)?.id || jid) : jid,
    rest, source,
  };
}

async function resolveTarget(sock, msg, args, opts = {}) {
  const { groupMetadata: meta = null, dmFallback = false, from = msg?.key?.remoteJid, numberFirst = false } = opts;
  const isGroup = typeof from === 'string' && from.endsWith('@g.us');
  const ctx = ctxOf(msg);
  const plainArgs = args.filter(a => !String(a).startsWith('@'));

  // numberFirst: a number the person TYPED is an explicit choice, so it beats a reply / @tag
  // (otherwise  "block 0916…"  typed as a reply to someone in a group would block THAT someone instead)
  if (numberFirst) {
    const typed = takeNumber(args);
    if (typed.number) {
      const jid = typed.number + '@s.whatsapp.net';
      return pack(jid, jid, meta, typed.rest, 'number');
    }
  }

  if (isGroup && ctx?.participant && ctx.participant.includes('@')) {
    const jid = await toReal(sock, ctx.participant, meta);
    return pack(jid, ctx.participant, meta, plainArgs, 'reply');
  }
  const mentioned = ctx?.mentionedJid?.[0];
  if (mentioned && mentioned.includes('@')) {
    const jid = await toReal(sock, mentioned, meta);
    return pack(jid, mentioned, meta, plainArgs, 'mention');
  }
  const { number, rest } = takeNumber(args);
  if (number) {
    const jid = number + '@s.whatsapp.net';
    return pack(jid, jid, meta, rest, 'number');
  }
  if (dmFallback && !isGroup && from) {
    const jid = await identity.resolve(sock, from, msg.key?.remoteJidAlt);
    return pack(jid, from, meta, args, 'dm');
  }
  return null;
}

// "@2349063307323" text for a mention (uses the real number when known)
const tagText = (t) => '@' + (t.number || identity.num(t.mention || t.jid));

module.exports = { resolveTarget, ctxOf, tagText };
