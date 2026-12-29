// lib/style.js — ONE design for the whole bot ("Style 7")
//
//   ◤━━━━━━━━━━━━━◥
//     TITLE
//   ◣━━━━━━━━━━━━━◢
//
// One width for every message the bot sends (20 characters), so all the bubbles are the same
// size and nothing wraps on a phone, not even under a picture. Keep every line short enough
// (use wrap()) so a long line never makes one bubble wider than the others.
'use strict';

const DASHES = 18;
const TOP = '◤' + '━'.repeat(DASHES) + '◥';
const BOT = '◣' + '━'.repeat(DASHES) + '◢';

const DRAFTS = {
  admin: { top: TOP, bot: BOT, dash: '━', dashCount: DASHES, title: 'center' },
  minimal: { top: '┌' + '─'.repeat(DASHES) + '┐', bot: '└' + '─'.repeat(DASHES) + '┘', dash: '─', dashCount: DASHES, title: 'center' },
  mono: { top: '┏' + '━'.repeat(DASHES) + '┓', bot: '┗' + '━'.repeat(DASHES) + '┛', dash: '━', dashCount: DASHES, title: 'center' },
  cyber: { top: '╔' + '═'.repeat(DASHES) + '╗', bot: '╚' + '═'.repeat(DASHES) + '╝', dash: '═', dashCount: DASHES, title: 'center' },
};

function draftConfig() {
  try {
    const draft = require('./settings').get('draft');
    return DRAFTS[draft] || DRAFTS.admin;
  } catch {
    return DRAFTS.admin;
  }
}
function draftTop() { return draftConfig().top; }
function draftBot() { return draftConfig().bot; }

// WhatsApp is NOT monospace, so "centering" means estimating how wide each
// character is (in em) and padding with normal spaces (~0.28em each).
const FRAME_EM = (DASHES + 2) * 0.8;       // estimated width of the frame line
function _w(ch) {
  if (ch === '\uFE0F') return 0;            // emoji variation selector: no width of its own
  if (ch === ' ') return 0.28;
  if (/[A-Z]/.test(ch)) return 0.68;
  if (/[a-z]/.test(ch)) return 0.54;
  if (/[0-9]/.test(ch)) return 0.56;
  if (ch === '·' || ch === '.' || ch === ',' || ch === '!' || ch === ':') return 0.3;
  if (ch === '—') return 0.9;
  if (/[\u{1D400}-\u{1D7FF}]/u.test(ch)) return 0.74;   // 𝗕𝗢𝗟𝗗 𝗟𝗘𝗧𝗧𝗘𝗥𝗦
  if (/[\u2000-\u2BFF\uFE0F]|[\u{1F000}-\u{1FFFF}]/u.test(ch)) return 1.15; // symbols / emoji
  return 0.6;
}
function _width(str) { let t = 0; for (const ch of str) t += _w(ch); return t; }

// Center any single line of text under a frame of the given width (in em)
function center(text, frameEm = FRAME_EM) {
  const pad = Math.max(0, Math.round((frameEm - _width(text)) / 2 / 0.28));
  return ' '.repeat(pad) + text;
}

// Break a sentence into lines that fit inside the frame (maxEm = width of text, in em)
function wrap(text, maxEm = FRAME_EM - 1) {
  const out = []; let line = '';
  for (const word of String(text).split(' ')) {
    const next = line ? line + ' ' + word : word;
    if (line && _width(next) > maxEm) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out;
}

// Header: frame('ADMIN · ONLINE') — always the same width. The title is centered; a title that is
// too long for the frame is broken into two centered lines instead of making the frame wider.
function frame(title) {
  const lines = wrap(title, FRAME_EM - 0.6).map(l => center(l));
  return `${draftTop()}\n${lines.join('\n')}\n${draftBot()}`;
}

// Full card: header + body lines + closing line
function card(title, lines = []) {
  const body = (Array.isArray(lines) ? lines : [lines]).filter(l => l !== null && l !== undefined);
  return body.length ? `${frame(title)}\n${body.join('\n')}\n${TOP}` : `${frame(title)}`;
}

// ── one layout for every message ──
const FRAME_LINE = /^(?:[◤◣]━+[◥◢]|[┌└]─+[┐┘]|[┏┗]━+[┓┛]|[╔╚]═+[╗╝])$/;
const STATUS = [[/^❌\s*/, '❌ ERROR'], [/^(✅|✔️)\s*/, '✅ DONE'], [/^⚠️\s*/, '⚠️ NOTICE'], [/^🚫\s*/, '🚫 BLOCKED'], [/^⏳\s*/, '⏳ WAIT'], [/^ℹ️\s*/, 'ℹ️ INFO']];

// one line → one or more lines that fit inside the frame (keeps the ➤ / ┃ / 1. start of the line)
function fitLine(line) {
  if (FRAME_LINE.test(line)) return [line.startsWith('◤') || line.startsWith('┌') || line.startsWith('┏') || line.startsWith('╔') ? draftTop() : draftBot()];
  if (_width(line) <= FRAME_EM - 0.4) return [line];
  const m = line.match(/^(\s*(?:[➤◆•▸┃]|\d+\.)?\s*)(.*)$/);
  const prefix = m[1];
  const parts = wrap(m[2], FRAME_EM - 1 - _width(prefix));
  if (parts.length <= 1) return [line];
  return parts.map((p, i) => (i === 0 ? prefix : ' '.repeat(Math.max(3, prefix.length))) + p);
}

// Messages that already have a frame get the standard frame (same width, centered heading, no line wider
// than the frame). Short ❌ ✅ ⚠️ 🚫 ⏳ ℹ️ messages without a frame get one. Content (AI answers, lists of
// mentions, long text) is left alone.
function normalize(str, { skip = false } = {}) {
  if (skip || typeof str !== 'string' || str.length < 2 || str.length > 1500 || str.includes('```')) return str;
  const lines = str.split('\n');
  const bi = lines.findIndex((l, i) => i >= 2 && i <= 3 && /^(?:◣━+◢|└─+┘|┗━+┛|╚═+╝)$/.test(l));
  if (FRAME_LINE.test(lines[0]) && bi > 0) {
    const title = lines.slice(1, bi).map(l => l.trim()).filter(Boolean).join(' ');
    return [frame(title), ...lines.slice(bi + 1).flatMap(fitLine)].join('\n');
  }
  if (str.length <= 400 && lines.length <= 6) {
    for (const [re, title] of STATUS) {
      if (!re.test(lines[0])) continue;
      const body = [lines[0].replace(re, ''), ...lines.slice(1)].filter(l => l.trim()).flatMap(l => fitLine(' ➤ ' + l.trim()));
      return [frame(title), ...body, TOP].join('\n');
    }
    // any other short message that starts with an emoji (usage hints, small results) → framed, titled with the command
    const cmd = (require('./context').als.getStore() || {}).command;
    const em0 = cmd && str.length <= 200 && lines.length <= 4 && str.match(/^(\p{Extended_Pictographic}\uFE0F?)\s*/u);
    if (em0) {
      const body = [str.slice(em0[0].length).split('\n')[0], ...lines.slice(1)].filter(l => l.trim()).flatMap(l => fitLine(' ➤ ' + l.trim()));
      return [frame(`${em0[1]} ${cmd.toUpperCase()}`), ...body, TOP].join('\n');
    }
  }
  return str;
}

// Safety net — every outgoing text/caption passes through here.
//  • "ADMIN" / "ADMIN"  →  "ADMIN"
//  • the old ═════ ✦༒✦ ═════ line (too wide for a phone) → ◤━◥ / ◣━◢ pairs
function restyle(str, opts) {
  if (typeof str !== 'string') return str;
  let out = str.replace(/\*{1,3}ADMIN\*{1,3}/g, 'ADMIN');
  let n = 0;
  out = out.replace(/═{5,} ✦༒✦ ═{5,}/g, () => (n++ % 2 === 0 ? draftTop() : draftBot()));
  return normalize(out, opts);
}

function restyleContent(content) {
  if (!content || typeof content !== 'object') return content;
  const c = { ...content };
  const skip = Array.isArray(c.mentions) && c.mentions.length > 3;      // .tagall / .hidetag: the text must stay exactly as it is
  if (typeof c.text    === 'string') c.text    = restyle(c.text, { skip });
  if (typeof c.caption === 'string') c.caption = restyle(c.caption, { skip });
  return c;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

module.exports = { TOP, BOT, DRAFTS, draftTop, draftBot, frame, wrap, center, card, restyle, restyleContent, sleep };
