// lib/pics.js — pictures that come with commands, added automatically.
// The first normal answer of a command becomes the picture with that answer under it.
//   OWNER · SETTINGS · STEALTH commands → the bot picture      PROTECTION commands → the shield picture
//   .pair → the bot picture on every reply                     Jarvis → the Jarvis picture (lib/jarvis.js)
// Error and usage lines never get a picture (except .pair). Pictures are read once and kept in memory.
'use strict';
const fs = require('fs');
const path = require('path');

const FILES = { ghost: 'ghost.jpg', bot: 'bot_image.jpg', protection: 'protection.jpg', connected: 'connected.jpg', admin: 'admin.jpg', jarvis: 'jarvis.jpg', sage: 'sage.jpg', welcome: 'welcome.jpg' };
const GROUP_PIC = { owner: 'bot', settings: 'bot', stealth: 'bot', protection: 'protection' };
const NEVER = ['send', 'spam', 'broadcast', 'menu', 'allmenu', 'ping'];          // these send other people's text or their own picture

const MAP = { pair: { pic: 'bot', always: true }, protection: { pic: 'protection' }, protectionmenu: { pic: 'protection' }, protectmenu: { pic: 'protection' } };
// called by commands/menu.js once the groups are known
function setGroups(blocks) {
  for (const b of blocks) if (GROUP_PIC[b.key]) for (const c of b.cmds) if (!MAP[c]) MAP[c] = { pic: GROUP_PIC[b.key] };
  for (const c of NEVER) delete MAP[c];
}

const cache = new Map();
function buffer(name) {
  const file = path.join(__dirname, '../assets', FILES[name] || name);
  try {
    const m = fs.statSync(file).mtimeMs;
    const hit = cache.get(file);
    if (hit && hit.m === m) return hit.buf;
    const buf = fs.readFileSync(file);
    cache.set(file, { m, buf });
    return buf;
  } catch { return null; }
}

const PLAIN = ['image', 'video', 'audio', 'sticker', 'document', 'contacts', 'react', 'edit', 'delete', 'poll', 'location', 'forward'];
const BAD_TITLE = /^(❌ ERROR|⚠️ NOTICE|ℹ️ INFO|⏳ WAIT)$/;      // the titles the bot gives to error / notice messages
const USAGE = /<[^>\n]+>|Example:|Format:/;                                // ".block <number>" style help lines
const isBadNews = (text) => BAD_TITLE.test((text.split('\n')[1] || '').trim()) || (text.split('\n').length <= 8 && USAGE.test(text));   // short help lines only
// returns the content with a picture added when this command has one (text only; a long text gets the picture first)
function attach(command, content) {
  const rule = MAP[command];
  if (!rule || !content || typeof content.text !== 'string') return content;
  if (PLAIN.some(k => content[k] !== undefined)) return content;
  if (!rule.always && isBadNews(content.text)) return content;
  const buf = buffer(rule.pic);
  if (!buf) return content;
  if (content.text.length > 1000) return { ...content, _pictureFirst: buf };        // too long for a caption: picture first, then the text
  const { text, ...rest } = content;
  return { ...rest, image: buf, caption: text };
}

module.exports = { buffer, attach, setGroups };
