'use strict';
const identity = require('./identity');
const { normalizePhone } = require('./phone');
const presence = require('./presence');
const jarvischat = require('./jarvischat');
const ai = require('./ai');

const HOURS = (h) => Math.max(1, Math.min(Number(h) || 8, 24 * 365)) * 3600 * 1000;
const ctxOf = (msg) => (msg.message && msg.message.extendedTextMessage && msg.message.extendedTextMessage.contextInfo) || {};
const lastOf = (msg) => [{ key: msg.key, messageTimestamp: Number(msg.messageTimestamp && (msg.messageTimestamp.low ?? msg.messageTimestamp)) || Math.floor(Date.now() / 1000) }];

function chatJid(a, from) {
  const c = a && (a.chat || a.to || a.number);
  if (!c) return from;
  const s = String(c);
  if (/@(g\.us|s\.whatsapp\.net|lid)$/.test(s)) return s;
  const n = normalizePhone(s);
  return n ? n + '@s.whatsapp.net' : from;
}
const fail = (e) => ({ ok: false, text: String((e && e.message) || e || 'WhatsApp refused').slice(0, 120) });

const ACTIONS = {
  archive_chat:   async (sock, msg, from, a) => { await sock.chatModify({ archive: true, lastMessages: lastOf(msg) }, chatJid(a, from)); return { ok: true, text: 'Chat archived.' }; },
  unarchive_chat: async (sock, msg, from, a) => { await sock.chatModify({ archive: false, lastMessages: lastOf(msg) }, chatJid(a, from)); return { ok: true, text: 'Chat unarchived.' }; },
  mute_chat:      async (sock, msg, from, a) => { await sock.chatModify({ mute: HOURS(a.hours || 8) }, chatJid(a, from)); return { ok: true, text: `Chat muted for ${a.hours || 8} hour(s).` }; },
  unmute_chat:    async (sock, msg, from, a) => { await sock.chatModify({ mute: null }, chatJid(a, from)); return { ok: true, text: 'Chat unmuted.' }; },
  pin_chat:       async (sock, msg, from, a) => { await sock.chatModify({ pin: true }, chatJid(a, from)); return { ok: true, text: 'Chat pinned to the top.' }; },
  unpin_chat:     async (sock, msg, from, a) => { await sock.chatModify({ pin: false }, chatJid(a, from)); return { ok: true, text: 'Chat unpinned.' }; },
  mark_read:      async (sock, msg, from, a) => { await sock.chatModify({ markRead: true, lastMessages: lastOf(msg) }, chatJid(a, from)); return { ok: true, text: 'Marked as read.' }; },
  mark_unread:    async (sock, msg, from, a) => { await sock.chatModify({ markRead: false, lastMessages: lastOf(msg) }, chatJid(a, from)); return { ok: true, text: 'Marked as unread.' }; },
  star_message:   async (sock, msg, from) => {
    const c = ctxOf(msg); if (!c.stanzaId) return { ok: false, text: 'Reply to the message you want starred.' };
    const mine = String(c.participant || '').split(':')[0].split('@')[0] === String((sock.user && sock.user.id) || '').split(':')[0].split('@')[0];
    await sock.chatModify({ star: { messages: [{ id: c.stanzaId, fromMe: mine }], star: true } }, from); return { ok: true, text: 'Message starred.' };
  },
  unstar_message: async (sock, msg, from) => {
    const c = ctxOf(msg); if (!c.stanzaId) return { ok: false, text: 'Reply to the message you want unstarred.' };
    const mine = String(c.participant || '').split(':')[0].split('@')[0] === String((sock.user && sock.user.id) || '').split(':')[0].split('@')[0];
    await sock.chatModify({ star: { messages: [{ id: c.stanzaId, fromMe: mine }], star: false } }, from); return { ok: true, text: 'Message unstarred.' };
  },
  disappearing:   async (sock, msg, from, a) => { const secs = { off: 0, '24h': 86400, '7d': 604800, '90d': 7776000 }[String(a.duration || a.value || 'off').toLowerCase()]; if (secs === undefined) return { ok: false, text: 'Use off, 24h, 7d or 90d.' }; await sock.sendMessage(chatJid(a, from), { disappearingMessagesInChat: secs || false }); return { ok: true, text: secs ? `Disappearing messages: ${a.duration || a.value}.` : 'Disappearing messages are off.' }; },
  set_about:      async (sock, msg, from, a) => { const t = String(a.text || '').trim(); if (!t) return { ok: false, text: 'What should the About say?' }; await sock.updateProfileStatus(t.slice(0, 139)); return { ok: true, text: 'Your About text is changed.' }; },
  set_name:       async (sock, msg, from, a) => { const t = String(a.text || a.name || '').trim(); if (!t) return { ok: false, text: 'What name?' }; await sock.updateProfileName(t.slice(0, 25)); return { ok: true, text: `Your WhatsApp name is now ${t.slice(0, 25)}.` }; },
  set_privacy:    async (sock, msg, from, a) => {
    const setting = String(a.setting || '').toLowerCase().replace(/[^a-z]/g, ''), v = String(a.value || '').toLowerCase().replace(/[^a-z]/g, '');
    const VAL = { everyone: 'all', all: 'all', contacts: 'contacts', mycontacts: 'contacts', nobody: 'none', none: 'none' };
    const val = VAL[v];
    if (setting === 'readreceipts') { await sock.updateReadReceiptsPrivacy(v === 'off' || v === 'none' || v === 'nobody' ? 'none' : 'all'); return { ok: true, text: `Read receipts: ${v}.` }; }
    if (!val) return { ok: false, text: 'Value must be everyone, contacts or nobody.' };
    const fn = { lastseen: 'updateLastSeenPrivacy', profilepicture: 'updateProfilePicturePrivacy', profilephoto: 'updateProfilePicturePrivacy', status: 'updateStatusPrivacy', about: 'updateStatusPrivacy', groupadd: 'updateGroupsAddPrivacy', groups: 'updateGroupsAddPrivacy' }[setting];
    if (!fn || typeof sock[fn] !== 'function') return { ok: false, text: 'I cannot change that privacy setting.' };
    await sock[fn](val); return { ok: true, text: `${setting} privacy is now ${v}.` };
  },
  list_blocked:   async (sock) => { const l = (await sock.fetchBlocklist()) || []; return { ok: true, text: l.length ? `Blocked on WhatsApp (${l.length}): ` + l.slice(0, 30).map(j => '+' + identity.num(identity.canon(j))).join(', ') : 'Nobody is blocked on WhatsApp.' }; },
  check_number:   async (sock, msg, from, a) => { const n = normalizePhone(String(a.number || a.chat || '')); if (!n) return { ok: false, text: 'Which number?' }; const [r] = (await sock.onWhatsApp(n + '@s.whatsapp.net')) || []; return { ok: true, text: r && r.exists ? `+${n} is on WhatsApp.` : `+${n} is NOT on WhatsApp.` }; },
  check_online:   async (sock, msg, from, a) => {
    const n = normalizePhone(String(a.number || a.chat || ''));
    if (!n) return { ok: false, text: 'Which number should I check, Sir?' };
    const cands = await identity.resolveSendTarget(sock, n + '@s.whatsapp.net');
    if (!cands.length) return { ok: false, text: `+${n} is not registered on WhatsApp.` };
    const r = await presence.check(sock, n, 7000);
    if (r.status === 'online') return { ok: true, text: `+${n} is currently ONLINE.` };
    if (r.status === 'offline') return { ok: true, text: `+${n} is OFFLINE.${r.lastSeen ? ` Last seen: ${new Date(r.lastSeen).toLocaleString()}.` : ''}` };
    return { ok: true, text: `Unable to read +${n}'s live presence — their privacy settings hide Online / Last Seen.` };
  },
  get_status:     async (sock, msg, from, a) => { const n = normalizePhone(String(a.number || a.chat || '')); if (!n) return { ok: false, text: 'Which number?' }; const r = await sock.fetchStatus(n + '@s.whatsapp.net'); const st = Array.isArray(r) ? r[0] : r; const t = st && (st.status && (st.status.status || st.status)); return { ok: true, text: t ? `+${n}'s About: ${String(t).slice(0, 200)}` : `+${n} has no About text I can see.` }; },
  // the WHATSAPP STATUS (story — photo/video/text update), NOT the "About" line above. Honest limit: this can only
  // return a status that actually reached this account (their privacy must allow it) while the bot was online to
  // catch it — there is no way to pull an arbitrary PAST status from WhatsApp on demand, for anyone, bot or not.
  download_status: async (sock, msg, from, a) => {
    if (!bossOnly(msg)) return BOSS_ONLY;
    let n = normalizePhone(String(a.number || a.chat || ''));
    if (!n && !String(from).endsWith('@g.us') && !require('./roles').isOwner(from)) n = identity.num(identity.canon(from));
    if (!n) return { ok: false, text: 'Whose status, Sir?' };
    const statuscache = require('./statuscache');
    const list = statuscache.forPerson(n + '@s.whatsapp.net');
    if (!list.length) return { ok: false, text: `I have nothing of +${n}'s status cached from the last 24 hours. Either they have not posted one since I was last online, or their privacy hides it from this account.` };
    const entry = list[list.length - 1];      // newest
    try {
      const media = await statuscache.fetchMedia(sock, entry);
      const when = new Date(entry.t).toLocaleString();
      if (media.type === 'text') {
        await sock.sendMessage(from, { text: `+${n}'s status (${when}):\n${media.text || '(no text)'}` }, { quoted: msg });
      } else {
        await sock.sendMessage(from, { [media.type]: media.buffer, mimetype: media.mimetype, caption: `+${n}'s status (${when})${media.caption ? '\n' + media.caption : ''}` }, { quoted: msg });
      }
      return { ok: true, text: '' };
    } catch (e) {
      console.log(`[DOWNLOAD_STATUS] fetch failed for +${n}:`, e && e.message);
      return { ok: false, text: `I had +${n}'s status cached but could not fetch the file: ${e.message}` };
    }
  },
  chat_with:      async (sock, msg, from, a) => {
    let n = normalizePhone(String(a.number || a.to || a.chat || ''));
    if (!n && a.name) { try { const p = require('./names').findByName(String(a.name))[0]; if (p) { n = String(p.number); a = { ...a, name: p.name }; } } catch { /* no saved name */ } }
    if (!n && /\b(call|called|calling|caller)\b/i.test(String(a.hint || a.goal || ''))) { const c = require('./auto').lastCaller(); if (c) n = identity.num(identity.canon(c)); }
    if (!n) n = lastTexterNumber(msg, a);
    if (!n && !String(from).endsWith('@g.us') && !require('./roles').isOwner(from)) n = String(from).split('@')[0].replace(/\D/g, '');
    if (!n) return { ok: false, text: 'Who should I chat with? Give a saved name or a number.' };
    const cands = await identity.resolveSendTarget(sock, n + '@s.whatsapp.net');
    if (!cands.length) return { ok: false, text: `+${n} is not reachable on WhatsApp.` };
    const targetJid = cands[0];
    await jarvischat.start(sock, {
      jid: targetJid,
      label: String(a.name || `+${n}`),
      mode: a.mode === 'assistant' ? 'assistant' : 'human',
      goal: String(a.goal || a.topic || a.text || ''),
      ignoreId: msg?.key?.id,
      silent: !!a.silent || /\b(silent(ly)?|quiet(ly)?|secretly|without (notif|telling|letting)|don'?t (notify|tell|let)|no notif|continue (the|my|our)\b.{0,20}(conv|chat|talk))/i.test(bodyOf(msg)),
    });
    return { ok: true, text: `Conversation with +${n} started. I will step aside automatically if you message them directly.` };
  },
  stop_chat:      async (sock, msg, from, a) => {
    let n = normalizePhone(String(a.number || a.chat || ''));
    if (!n && a.name) { try { const p = require('./names').findByName(String(a.name))[0]; if (p) n = String(p.number); } catch { /* ignore */ } }
    if (!n) { const cnt = jarvischat.stopAll(); return { ok: true, text: `Stopped ${cnt} active Jarvis conversation(s).` }; }
    const ok = jarvischat.stop(n + '@s.whatsapp.net');
    return { ok, text: ok ? `Stopped conversation with +${n}.` : `No active conversation with +${n}.` };
  },
  list_chats:     async () => {
    const l = jarvischat.list();
    return { ok: true, text: l.length ? l.map((s) => `${s.label} (${s.mode}): ${s.goal || 'general'}`).join('\n') : 'No active autonomous conversations.' };
  },
  group_rename:   async (sock, msg, from, a) => { if (!String(from).endsWith('@g.us')) return { ok: false, text: 'That works inside a group.' }; const t = String(a.text || a.name || '').trim(); if (!t) return { ok: false, text: 'What name?' }; await sock.groupUpdateSubject(from, t.slice(0, 100)); return { ok: true, text: 'Group name changed.' }; },
  group_description: async (sock, msg, from, a) => { if (!String(from).endsWith('@g.us')) return { ok: false, text: 'That works inside a group.' }; await sock.groupUpdateDescription(from, String(a.text || '').slice(0, 2000)); return { ok: true, text: 'Group description changed.' }; },
  group_leave:    async (sock, msg, from) => { if (!String(from).endsWith('@g.us')) return { ok: false, text: 'That works inside a group.' }; await sock.groupLeave(from); return { ok: true, text: 'Left the group.' }; },
};


// ── advanced .spy: find the number, start recording, read the diary, answer in one go ──
// "the person that just messaged / texted me" → the last person who texted the Boss (tracked by lib/lasttexter.js)
const bodyOf = (msg) => { const m = (msg && msg.message) || {}; return String(m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) || ''); };
const WANTS_LAST_TEXTER = /\b(just|last|latest|recent(ly)?)\b.{0,20}\b(messag|text|chat|dm|wrote|sent)|\b(messag|text)ed me\b|last[_ ]?texter/i;
function lastTexterNumber(msg, a) {
  const hay = [a && a.hint, a && a.goal, a && a.name, bodyOf(msg)].join(' ');
  if (!WANTS_LAST_TEXTER.test(hay)) return '';
  const r = require('./lasttexter').last();
  return r ? identity.num(r.sender) : '';
}
async function targetNumber(sock, msg, from, a) {
  let n = normalizePhone(String((a && (a.number || a.chat)) || ''));
  if (n) return n;
  // "the person/number that just called me" — resolve it from the real call log instead of asking for digits
  if (/\b(call|called|calling|caller)\b/i.test(String((a && a.hint) || ''))) {
    const c = require('./auto').lastCaller();
    if (c) return identity.num(identity.canon(c));
  }
  { const lt = lastTexterNumber(msg, a); if (lt) return lt; }
  try {                                   // "this person / him / her": the replied-to person, or the person whose DM this is
    const meta = String(from).endsWith('@g.us') ? await require('./groupUtil').getMeta(sock, from) : null;
    const t = await require('./target').resolveTarget(sock, msg, [], { groupMetadata: meta, dmFallback: true, from });
    if (t && t.number && !(t.source === 'dm' && require('./roles').isOwner(t.jid))) return String(t.number);
  } catch { /* fall through */ }
  return '';
}
async function startTracking(sock, n) {
  const watch = require('./watch');
  const cands = await identity.resolveSendTarget(sock, n + '@s.whatsapp.net');
  if (!cands.length) return { found: false };
  let exact = n;
  try { const [chk] = (await sock.onWhatsApp(n + '@s.whatsapp.net')) || []; if (chk && chk.jid) exact = identity.num(chk.jid); if (chk && chk.lid) identity.learn(chk.lid, exact + '@s.whatsapp.net'); } catch { /* keep the typed number */ }
  const fresh = watch.addWatch(exact);
  try { await identity.lookupLid(sock, exact + '@s.whatsapp.net'); } catch { /* optional */ }
  for (const j of watch.subscribeJids().filter((j) => identity.num(identity.canon(j)) === exact)) await sock.presenceSubscribe(j).catch(() => {});
  return { found: true, exact, fresh };
}
const dur = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

const SPY = {
  spy_report: async (sock, msg, from, a) => {
    if (!require('./jarvisSettings').is('spy')) return { ok: false, text: 'Presence tracking is currently turned off.' };
    const n = await targetNumber(sock, msg, from, a);
    if (!n) return { ok: false, text: 'Which number should I watch? Give it, reply to the person, or ask me inside their chat.' };
    const tr = await startTracking(sock, n);
    if (!tr.found) return { ok: false, text: `+${n} is not on WhatsApp.` };
    const live = await presence.check(sock, tr.exact, 6000).catch(() => ({ status: 'unknown' }));
    if (live.status === 'online') require('./presencelog').note(tr.exact, 'available');
    else if (live.status === 'offline') require('./presencelog').note(tr.exact, 'unavailable', live.lastSeen);
    const S = require('./presencelog').summary(tr.exact, process.env.BOT_TIMEZONE || 'Africa/Lagos');
    // every real fact, gathered — then the answer is composed to fit EXACTLY what was asked, because "when did this person
    // come online" (asked while they're offline = asking for the last time they came on) is a different question from the
    // same words asked while they're online (confirming when THIS session started), and different again from "when did they
    // go offline". A fixed template can't tell those apart; reading the actual question can.
    const facts = [
      `Live status right now: ${live.status === 'online' ? 'ONLINE' : live.status === 'offline' ? 'OFFLINE' : 'unknown (privacy hides it)'}.`,
      S.known ? `Last came online: ${S.lastOn ? S.fmt(S.lastOn) : 'not recorded yet'}.` : '',
      S.known ? (S.lastOff ? (S.lastOffExact ? `Went offline (their exact last seen): ${S.fmt(S.lastOff)}.` : `Their real last-seen time is hidden by their privacy settings; the first time I noticed them offline was ${S.fmt(S.lastOff)}.`) : 'Last went offline: not recorded yet.') : '',
      S.known && S.firstToday ? `Today: first online ${S.fmt(S.firstToday)} · ${S.sessionsToday} session(s) · about ${dur(S.onlineMsToday)} online so far.` : '',
      S.known ? `I have been recording since ${S.fmt(S.since)} — nothing earlier than that is known.` : 'Nothing recorded yet before this check.',
      (!S.known || tr.fresh) ? 'This is the first time I am tracking this number, so exact times start from right now.' : '',
    ].filter(Boolean).join('\n');
    let text;
    try {
      const out = await ai.ai(
        `The Boss asked: "${a.question || 'is this person online, and when did they come online or go offline?'}"\n\nReal facts about +${tr.exact} (use ONLY these, never invent a time):\n${facts}\n\n` +
        `Answer EXACTLY what he asked, in 1-2 short sentences — if he asked when they came online, give that; if he asked when they went offline, give that; if he asked whether they're online, give that. Don't dump every fact unless he asked broadly.`,
        { system: 'You are Jarvis. Be precise and direct — answer only the specific question asked, using only the facts given.', maxTokens: 120, fast: true },
      );
      text = String(out).trim() || facts;
    } catch { text = facts; }
    text += `\n\nTracking stays ON${tr.fresh ? ' — I will message you the moment this number\'s status changes' : ''}.`;
    return { ok: true, text };
  },
  spy_stop: async (sock, msg, from, a) => {
    const n = await targetNumber(sock, msg, from, a);
    if (!n) { const l = require('./watch').listWatch(); for (const x of l) require('./watch').removeWatch(x); return { ok: true, text: `Stopped watching ${l.length} number(s).` }; }
    require('./watch').removeWatch(n); return { ok: true, text: `No longer watching +${n}.` };
  },
  spy_list: async () => {
    const l = require('./watch').listWatch();
    return { ok: true, text: l.length ? 'Watching: ' + l.map((n) => `+${n} (${require('./watch').stateOf(n)})`).join(', ') : 'I am not watching anyone.' };
  },
};

// ── sending in the style of .spam: every item is its OWN message, one after the other ──
const PACE = () => Math.max(0, parseInt(process.env.JARVIS_SEND_DELAY_MS, 10) || 0);       // about as fast as .spam, still in order
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function sendEach(sock, to, items, delay) {
  let sent = 0;
  for (const t of items) { try { await sock.sendMessage(to, { text: String(t) }); sent++; } catch { break; } if (sent < items.length && delay > 0) await sleep(delay); }
  return sent;
}
const SEND = {
  countdown: async (sock, msg, from, a) => {
    const start = Math.floor(Number(a.from ?? a.start ?? a.number ?? 10)), end = Math.floor(Number(a.to ?? a.end ?? 1));
    if (!Number.isFinite(start) || !Number.isFinite(end)) return { ok: false, text: 'Count down from which number?' };
    const step = start >= end ? -1 : 1, items = [];
    for (let i = start; step < 0 ? i >= end : i <= end; i += step) { items.push(i); if (items.length >= 200) break; }
    const to = chatJid(a, from);
    const sent = await sendEach(sock, to, [...items, ...(a.end_text ? [a.end_text] : [])], a.delay_ms ? Math.max(0, Number(a.delay_ms)) : PACE());
    return { ok: true, text: `Countdown sent: ${items[0]} → ${items[items.length - 1]} (${sent} messages).` };
  },
  send_each: async (sock, msg, from, a) => {
    const items = (Array.isArray(a.items) ? a.items : String(a.text || '').split('\n')).map((x) => String(x).trim()).filter(Boolean).slice(0, 100);
    if (!items.length) return { ok: false, text: 'What should I send?' };
    const sent = await sendEach(sock, chatJid(a, from), items, a.delay_ms ? Math.max(0, Number(a.delay_ms)) : PACE());
    return { ok: true, text: `Sent ${sent} separate message(s).` };
  },
  repeat_message: async (sock, msg, from, a) => {
    const text = String(a.text || '').trim(), n = Math.max(1, Math.min(parseInt(a.count || a.times, 10) || 1, parseInt(process.env.SPAM_MAX, 10) || 100));
    if (!text) return { ok: false, text: 'What should I repeat?' };
    const sent = await sendEach(sock, chatJid(a, from), Array(n).fill(text), PACE());
    return { ok: true, text: `Sent "${text.slice(0, 40)}" ${sent} time(s).` };
  },
  // "clear my chat" = empty it on the Boss's OWN device only — the other person keeps everything
  clear_chat: async (sock, msg, from, a) => {
    const to = chatJid(a, from);
    try { await sock.chatModify({ clear: true, lastMessages: lastOf(msg) }, to); }
    catch (e1) {
      try { await sock.chatModify({ clear: 'all', lastMessages: lastOf(msg) }, to); }
      catch (e2) { return { ok: false, text: `WhatsApp refused to clear that chat (${(e2 && e2.message) || e1.message}).` }; }
    }
    return { ok: true, text: `Cleared the chat with ${to.endsWith('@g.us') ? 'this group' : '+' + identity.num(identity.canon(to))} — on your device only; they still have their copy.` };
  },
  // "delete the chat" = gone from BOTH sides as far as WhatsApp allows: first every message this account sent is deleted for
  // everyone (the only thing WhatsApp lets anyone delete on the other side), then the chat is removed from the Boss's phone.
  delete_chat: async (sock, msg, from, a) => {
    const to = chatJid(a, from);
    let both = '';
    try {
      const since = Math.floor((Date.now() - 3 * 86400000) / 1000);
      const r = await require('./sentlog').deleteAll(sock, to, since);
      if (r && r.total) both = ` Your own messages were deleted for everyone (${r.ok}/${r.total}).`;
    } catch { /* nothing recorded, or WhatsApp refused — the local delete below still happens */ }
    await sock.chatModify({ delete: true, lastMessages: lastOf(msg) }, to);
    try { require('./chatlog').forget && require('./chatlog').forget(to); } catch { /* optional */ }
    return { ok: true, text: `Chat with ${to.endsWith('@g.us') ? 'this group' : '+' + identity.num(identity.canon(to))} deleted.${both} Their own messages stay on their phone — WhatsApp never lets anyone remove those.` };
  },
  // "delete all the messages I/you sent" — delete-for-everyone, scoped to THIS account's own sent messages only.
  // WhatsApp never allows deleting someone else's message for everyone, no matter who asks — that is a WhatsApp rule,
  // not a limit of this bot. Only messages sent WHILE the bot was online got their id recorded, so anything sent during
  // an offline gap can't be reached this way; this also enforces its own cap even if asked for longer, since WhatsApp
  // itself refuses delete-for-everyone past its own time window anyway.
  delete_my_messages: async (sock, msg, from, a) => {
    const to = chatJid(a, from);
    const scope = String(a.scope || a.when || '').toLowerCase();
    const days = scope.includes('today') ? 0 : Math.max(0, Math.min(3, Number(a.days) || 3));
    const since = Math.floor((scope.includes('today') ? new Date().setHours(0, 0, 0, 0) : Date.now() - days * 86400000) / 1000);
    const r = await require('./sentlog').deleteAll(sock, to, since);
    if (!r.total) return { ok: true, text: `I have no messages recorded as sent here${scope.includes('today') ? ' today' : ` in the last ${days} day(s)`} — I only track ones sent while I was online.` };
    return { ok: true, text: `Deleted for everyone: ${r.ok}/${r.total}${r.failed ? ` (${r.failed} refused by WhatsApp — usually too old for its delete window)` : ''}.` };
  },
};
const SETTINGS = {
  feature_on: async (sock, msg, from, a) => {
    const js = require('./jarvisSettings');
    const key = js.findKey(a.feature || a.name || '');
    if (!key) return { ok: false, text: `I don't have a feature called "${a.feature || a.name || ''}". My features: ${js.list().join(', ')}` };
    js.set(key, true);
    return { ok: true, text: `✅ ${js.LABELS[key]} is now ON.` };
  },
  feature_off: async (sock, msg, from, a) => {
    const js = require('./jarvisSettings');
    const key = js.findKey(a.feature || a.name || '');
    if (!key) return { ok: false, text: `I don't have a feature called "${a.feature || a.name || ''}". My features: ${js.list().join(', ')}` };
    js.set(key, false);
    return { ok: true, text: `⚫ ${js.LABELS[key]} is now OFF.` };
  },
  feature_list: async () => ({ ok: true, text: 'My features:\n' + require('./jarvisSettings').list().join('\n') }),
  // best-effort song ID: downloads the clip's audio and asks the AI to name it from what it can hear / read in the clip's own title.
  // There is no free music-fingerprinting API wired in, so this works for well-known songs with audible lyrics or a clear title —
  // it is a guess, not a guaranteed match, and Jarvis says so.
  identify_song: async (sock, msg, from, a) => {
    if (!require('./jarvisSettings').is('song_id')) return { ok: false, text: 'Song identification is currently turned off.' };
    const link = String(a.link || a.url || '').match(/https?:\S+/)?.[0];
    if (!link) return { ok: false, text: 'Send me the link (or reply to it) and ask again.' };
    const { fetchMedia, removeDir } = require('./downloader');
    let job;
    try { job = await fetchMedia(link); } catch (e) { return { ok: false, text: `Could not open that link: ${e.message}` }; }
    if (!job || !job.items || !job.items.length) return { ok: false, text: 'I could not get any audio from that link.' };
    try {
      const it = job.items.find((x) => x.kind === 'video' || x.kind === 'audio') || job.items[0];
      const buf = require('fs').readFileSync(it.file);
      let transcript = ''; try { transcript = await require('./speech').voiceToText(buf, { ext: 'mp4' }); } catch { /* instrumental / unclear audio */ }
      const out = await ai.ai(
        `Words I could make out from the clip's audio: "${transcript.slice(0, 500) || '(none clear)'}".\n` +
        `Guess the song and artist playing in the background, if you can tell from this. If you genuinely cannot tell, say so plainly — never invent a title.`,
        { system: 'You are Jarvis. Be honest: only name a song you can actually identify from the given clues; otherwise say you cannot tell.', maxTokens: 150, fast: true },
      );
      return { ok: true, text: String(out).trim() };
    } finally { try { removeDir(job.dir); } catch { /* temp files are cleaned by the supervisor anyway */ } }
  },
  search_video: async (sock, msg, from, a) => {
    if (!require('./jarvisSettings').is('downloads')) return { ok: false, text: 'Downloads are currently turned off.' };
    const q = String(a.query || a.text || '').trim();
    if (!q) return { ok: false, text: 'Search for what?' };
    const { searchOne, removeDir } = require('./downloader');
    let job;
    try { job = await searchOne(q); } catch (e) { return { ok: false, text: `Search failed: ${e.message}` }; }
    if (!job) return { ok: false, text: `Nothing found for "${q}".` };
    try {
      const it = job.items[0];
      if (it.kind === 'video') await sock.sendMessage(from, { video: { url: it.file }, mimetype: 'video/mp4' });
      else await sock.sendMessage(from, { document: { url: it.file }, mimetype: require('./downloader').mimeOf(it.file), fileName: 'result' });
      return { ok: true, text: '' };
    } finally { try { removeDir(job.dir); } catch { /* cleaned up anyway */ } }
  },
  post_status: async (sock, msg, from, a) => {
    const text = String(a.text || a.caption || '').trim();
    const q = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage || msg.message?.imageMessage
      || msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.videoMessage || msg.message?.videoMessage;
    try {
      if (q) {
        const mod = await import('@whiskeysockets/baileys');
        const buf = await mod.downloadMediaMessage({ key: msg.key, message: q.seconds !== undefined ? { videoMessage: q } : { imageMessage: q } }, 'buffer', {});
        const isVid = q.seconds !== undefined;
        await sock.sendMessage('status@broadcast', { [isVid ? 'video' : 'image']: buf, caption: text || undefined });
      } else if (text) {
        await sock.sendMessage('status@broadcast', { text });
      } else return { ok: false, text: 'Send or quote what you want posted, or give me the text.' };
      return { ok: true, text: '✅ Posted to your status.' };
    } catch (e) { return { ok: false, text: `Could not post to status: ${e.message}` }; }
  },
  schedule_command: async (sock, msg, from, a) => {
    if (!require('./jarvisSettings').is('scheduling')) return { ok: false, text: 'Scheduling is currently turned off.' };
    const text = String(a.text || a.command || '').trim();
    if (!text) return { ok: false, text: 'What should I run, and when?' };
    const when = require('./scheduler').parseWhen(a);
    if (!when) return { ok: false, text: 'Tell me when — "in 20 minutes" or "at 18:30".' };
    require('./scheduler').add({ text, from, senderJid: from, runAt: when, kind: 'command' });
    const mins = Math.round((when - Date.now()) / 60000);
    return { ok: true, text: `⏰ Scheduled: "${text}" — runs in about ${mins < 1 ? 'under a minute' : mins + ' min'}.` };
  },
};
const WASET = require('./jarvis_waset');
// account/privacy settings are owner-only, no matter who is talking to Jarvis — wrap every one of them with that check
const OWNER_GATED = {};
for (const [name, fn] of Object.entries(WASET.ACTIONS)) {
  OWNER_GATED[name] = async (sock, msg, from, a) => {
    if (!require('./roles').isOwner(from)) return { ok: false, text: 'Only the Boss can change WhatsApp account settings.' };
    return fn(sock, msg, from, a);
  };
}

// ── who texted last / reply to them / ask another brain ──
const senderOf = (msg) => String((msg.key && (msg.key.participant || msg.key.remoteJid)) || '');
const bossOnly = (msg) => !!(msg.key && msg.key.fromMe) || require('./roles').isOwner(senderOf(msg));
const BOSS_ONLY = { ok: false, text: 'That is for the Boss only.' };
const NEWACTIONS = {
  who_texted: async (sock, msg) => {
    if (!bossOnly(msg)) return BOSS_ONLY;
    const r = require('./lasttexter').last();
    if (!r) return { ok: false, text: 'Nobody has texted since I came online, Sir.' };
    const who = r.name ? `${r.name} (+${identity.num(r.sender)})` : `+${identity.num(r.sender)}`;
    const mins = Math.max(0, Math.round((Date.now() - r.at) / 60000));
    return { ok: true, text: `${who} texted last${r.group ? ' in a group' : ''}, ${mins < 1 ? 'just now' : mins + ' min ago'}.` };
  },
  last_texter_reply: async (sock, msg, from, a) => {
    if (!bossOnly(msg)) return BOSS_ONLY;
    const text = String(a.text || a.message || '').trim();
    if (!text) return { ok: false, text: 'What should I tell them, Sir?' };
    const r = require('./lasttexter').last();
    if (!r) return { ok: false, text: 'Nobody has texted since I came online, Sir.' };
    const body = r.group ? { text: `@${identity.num(r.sender)} ${text}`, mentions: [r.sender] } : { text };
    await sock.sendMessage(r.chat, body);
    return { ok: true, text: `Sent to ${r.name || '+' + identity.num(r.sender)}${r.group ? ' (in their group)' : ''}.` };
  },
  // Jarvis relays to Sage / Oracle / Ghost: the brain answers exactly as it would if the Boss had spoken to it directly
  ask_brain: async (sock, msg, from, a) => {
    if (!bossOnly(msg)) return BOSS_ONLY;
    const brain = String(a.brain || '').toLowerCase().replace(/[^a-z]/g, '');
    const q = String(a.question || a.text || '').trim();
    if (!['sage', 'oracle', 'ghost'].includes(brain)) return { ok: false, text: 'Which brain: Sage, Oracle or Ghost?' };
    if (!q) return { ok: false, text: `What should I ask ${brain}?` };
    const synth = { ...msg, message: { conversation: `${brain}, ${q}` } };
    const mod = require(brain === 'sage' ? './sage' : './' + brain);
    await mod.handle(sock, synth, from, senderOf(msg));
    return { ok: true, text: '' };
  },
};
Object.assign(ACTIONS, SPY, SEND, SETTINGS, OWNER_GATED, NEWACTIONS);

const NAMES = Object.keys(ACTIONS);
ACTIONS.check_online = ACTIONS.spy_report;   // the Boss asking "is he online?" now also starts tracking and reads the diary
// a plain live look — no tracking started, nothing saved (used when ANYONE asks whether the Boss / developer is online)
ACTIONS.peek_online = async (sock, msg, from, a) => {
  const n = normalizePhone(String(a.number || a.chat || ''));
  if (!n) return { ok: false, text: 'Which number should I check?' };
  const cands = await identity.resolveSendTarget(sock, n + '@s.whatsapp.net');
  if (!cands.length) return { ok: false, text: `+${n} is not registered on WhatsApp.` };
  const r = await presence.check(sock, n, 7000);
  if (r.status === 'online') return { ok: true, text: `+${n} is currently ONLINE.` };
  if (r.status === 'offline') return { ok: true, text: `+${n} is OFFLINE.${r.lastSeen ? ` Last seen: ${new Date(r.lastSeen).toLocaleString()}.` : ''}` };
  return { ok: true, text: `I cannot read +${n}'s live status — their privacy settings hide it.` };
};
ACTIONS.chat_stop = ACTIONS.stop_chat; ACTIONS.chat_list = ACTIONS.list_chats;   // old names still work
const DOC = [
  'archive_chat, unarchive_chat, pin_chat, unpin_chat, mark_read, mark_unread ("chat" optional)',
  'mute_chat ("hours"), unmute_chat, disappearing ("duration": off|24h|7d|90d)',
  'star_message, unstar_message, set_about ("text"), set_name ("text")',
  'set_privacy ("setting": lastseen|profilepicture|status|readreceipts|groupadd, "value": everyone|contacts|nobody)',
  'list_blocked, check_number ("number")',
  'get_status ("number") — their About/bio TEXT line only, NOT their story',
  'download_status ("number" — OPTIONAL: leave out for the person in this chat) — fetch and SEND their WhatsApp status/story (photo, video or text) if I caught one from them in the last 24h; honestly says so if nothing is cached. Use for "send/download his status"',
  'who_texted — tell the Boss who texted last; last_texter_reply ("text") — send "text" to the person who most recently texted the Boss (use for "reply the person that just texted me with ...")',
  'ask_brain ("brain": sage|oracle|ghost, "question") — ask Sage, Oracle or Ghost and hand back their answer unchanged',
  'spy_report (\"number\" — OPTIONAL: leave it out for \"this person\"/the person in this chat or the one replied to): use for ANY question about when someone came online / went offline / was last seen / is online / how long they were on. It finds them, starts tracking, reads the recorded times and answers. spy_stop, spy_list',
  'countdown (\"from\", \"to\" default 1, \"end_text\" optional) — each number is its OWN separate message, like .spam',
  'send_each (\"items\": [\"msg1\",\"msg2\"]) — every item its own message; repeat_message (\"text\", \"count\")',
  'clear_chat (\"chat\" optional) — "clear" the chat: empties it on the Boss\'s OWN device only. delete_chat (\"chat\" optional — leave out for THIS chat / \"this number\") — "delete" the chat: deletes the Boss\'s sent messages for everyone, then removes the chat',
  'delete_my_messages (\"chat\" optional, \"scope\": \"today\" or omit for the last 3 days) — delete-for-everyone, ONLY messages this account itself sent, only ones sent while I was online to record them',
  'feature_on (\"feature\": a name like \"voice replies\", \"auto chat\", \"spy\", \"downloads\", \"image gen\", \"scheduling\", \"song id\", \"voice wake\") — turn one of MY OWN features on',
  'feature_off (\"feature\") — turn one of my own features off, feature_list — show them all',
  'schedule_command (\"text\": the command to run, \"in_minutes\" OR \"at\": \"HH:MM\") — run a command later, once',
  'identify_song (\"link\") — best-effort: name the song/background music in a link (TikTok, etc), honestly says \"cannot tell\" when unsure',
  'search_video (\"query\") — search and send ONE random matching video (no link needed, no API key)',
  'post_status (\"text\" optional, or quote/send a photo or video with the request) — post to the Boss\'s own WhatsApp status',
  ...require('./jarvis_waset').DOC,
  'chat_with ("number" or "name" — if the Boss means "the person who just called", pass no number and set "hint":"call" so I resolve it from the real call log; if he means "the person that just messaged/texted me", pass no number and set "hint":"texted" (I resolve the last person who texted him); "mode": "human" (plain text, pretending to be the Boss) or "assistant" (my own voice, picture, watermark); "goal" optional), stop_chat ("number" optional), list_chats',
  'group_rename ("text"), group_description ("text"), group_leave',
].join('\n');

async function perform(sock, msg, from, a) {
  const name = String((a && a.action) || '').toLowerCase();
  if (!ACTIONS[name]) return { ok: false, text: `I do not know the action "${name}".` };
  try { return await ACTIONS[name](sock, msg, from, a || {}); }
  catch (e) { console.log(`[JARVIS ACTION] ${name} failed:`, (e && e.message) || e); return fail(e); }
}

module.exports = { perform, NAMES, DOC };
