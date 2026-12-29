// lib/jarvis_waset.js — "Jarvis, change my profile picture / name / about / last seen privacy, etc." — every WhatsApp
// account setting Baileys actually exposes a method for. Owner-only: this changes the real account the bot is paired
// to, so it is never available to anyone the owner hasn't approved.
'use strict';
const axios = require('axios');

const PRIVACY = ['all', 'contacts', 'contact_blacklist', 'none'];
const ONLINE_V = ['all', 'match_last_seen'];
const GROUP_V = ['all', 'contacts', 'contact_blacklist'];
const RR_V = ['all', 'none'];
const CALL_V = ['all', 'known'];
const pick = (list, word) => {
  const w = String(word || '').toLowerCase();
  if (/everyone|all|anybody/.test(w)) return 'all';
  if (/contact/.test(w) && /block|except|exclude/.test(w)) return 'contact_blacklist';
  if (/contact/.test(w)) return list.includes('contacts') ? 'contacts' : 'all';
  if (/nobody|none|no\s*one|off/.test(w)) return list.includes('none') ? 'none' : list[list.length - 1];
  if (/known/.test(w)) return list.includes('known') ? 'known' : 'all';
  if (/last\s*seen|match/.test(w)) return 'match_last_seen';
  return list.includes(word) ? word : null;
};

const ACTIONS = {
  // ── profile ──
  set_profile_pic: async (sock, msg, from, a) => {
    let buf;
    const q = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage || msg.message?.imageMessage;
    if (q) { const mod = await import('@whiskeysockets/baileys'); buf = await mod.downloadMediaMessage({ key: msg.key, message: { imageMessage: q } }, 'buffer', {}); }
    else if (a.url) { const r = await axios.get(a.url, { responseType: 'arraybuffer', timeout: 15000 }); buf = Buffer.from(r.data); }
    if (!buf) return { ok: false, text: 'Send or quote the picture you want, then ask me again.' };
    await sock.updateProfilePicture(sock.user.id, buf);
    return { ok: true, text: '✅ Profile picture updated.' };
  },
  set_profile_name: async (sock, msg, from, a) => {
    const name = String(a.name || a.text || '').trim().slice(0, 25);
    if (!name) return { ok: false, text: 'What should the name be?' };
    await sock.updateProfileName(name);
    return { ok: true, text: `✅ Profile name set to "${name}".` };
  },
  set_about: async (sock, msg, from, a) => {
    const text = String(a.text || a.status || '').trim().slice(0, 139);
    if (!text) return { ok: false, text: 'What should the About/status text say?' };
    await sock.updateProfileStatus(text);
    return { ok: true, text: `✅ About set to "${text}".` };
  },
  // ── privacy ──
  set_last_seen_privacy:    async (sock, msg, from, a) => { const v = pick(PRIVACY, a.value); if (!v) return bad(); await sock.updateLastSeenPrivacy(v); return done('Last seen', v); },
  set_online_privacy:       async (sock, msg, from, a) => { const v = pick(ONLINE_V, a.value); if (!v) return bad(); await sock.updateOnlinePrivacy(v); return done('Online status', v); },
  set_profile_pic_privacy:  async (sock, msg, from, a) => { const v = pick(PRIVACY, a.value); if (!v) return bad(); await sock.updateProfilePicturePrivacy(v); return done('Profile picture', v); },
  set_status_privacy:       async (sock, msg, from, a) => { const v = pick(PRIVACY, a.value); if (!v) return bad(); await sock.updateStatusPrivacy(v); return done('Status updates', v); },
  set_read_receipts:        async (sock, msg, from, a) => { const v = pick(RR_V, a.value); if (!v) return bad(); await sock.updateReadReceiptsPrivacy(v); return done('Read receipts', v); },
  set_groups_add_privacy:   async (sock, msg, from, a) => { const v = pick(GROUP_V, a.value); if (!v) return bad(); await sock.updateGroupsAddPrivacy(v); return done('Who can add you to groups', v); },
  set_call_privacy:         async (sock, msg, from, a) => { const v = pick(CALL_V, a.value); if (!v) return bad(); await sock.updateCallPrivacy(v); return done('Who can call you', v); },
  set_link_preview_privacy: async (sock, msg, from, a) => { const off = /disable|off|hide|no\b/i.test(String(a.value || '')); await sock.updateDisableLinkPreviewsPrivacy(off); return { ok: true, text: `✅ Link previews in chats are now ${off ? 'OFF' : 'ON'}.` }; },
  set_disappearing_default: async (sock, msg, from, a) => {
    const days = { off: 0, '24h': 86400, '1day': 86400, '7d': 604800, '7days': 604800, '90d': 7776000, '90days': 7776000 };
    const key = String(a.value || '').toLowerCase().replace(/\s+/g, '');
    const dur = days[key] ?? (Number(a.value) || 0);
    await sock.updateDefaultDisappearingMode(dur);
    return { ok: true, text: `✅ Default disappearing messages: ${dur ? `${Math.round(dur / 86400)} day(s)` : 'off'} (new chats only).` };
  },
};
function bad() { return { ok: false, text: 'Say it as: everyone / contacts / nobody (or "known" for calls).' }; }
function done(label, v) { return { ok: true, text: `✅ ${label} privacy set to "${v.replace(/_/g, ' ')}".` }; }

const DOC = [
  'set_profile_pic ("url" optional — or quote/send the picture with the request) — change the WhatsApp profile picture',
  'set_profile_name ("name"), set_about ("text") — change the profile name / About text',
  'set_last_seen_privacy / set_online_privacy / set_profile_pic_privacy / set_status_privacy / set_read_receipts / set_groups_add_privacy / set_call_privacy ("value": everyone/contacts/nobody, or "known" for calls)',
  'set_link_preview_privacy ("value": "on" or "off"), set_disappearing_default ("value": "off"/"24h"/"7d"/"90d") — every one of these changes the REAL WhatsApp account this bot is paired to',
];
module.exports = { ACTIONS, DOC };
