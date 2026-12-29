// lib/fakechat.js — renders a fake WhatsApp-style dark chat as a PNG image.
// Needs: npm install sharp  (already a dependency)
'use strict';
// sharp is loaded lazily (inside renderChat) so a broken sharp install
// never crashes the whole bot — it only breaks .fakechat itself.

function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

// crude text wrapper for the SVG bubbles (no real font metrics, good enough at this size)
function wrap(text, maxChars) {
  const words = String(text).split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars) { if (cur) lines.push(cur); cur = w; }
    else cur = (cur ? cur + ' ' : '') + w;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

function initialsAvatar(name, cx, cy, r, color) {
  const letter = esc((name || '?').trim()[0] || '?').toUpperCase();
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>
          <text x="${cx}" y="${cy + r * 0.35}" font-size="${r}" text-anchor="middle" fill="#fff" font-family="sans-serif">${letter}</text>`;
}

// messages: [{ from: 'them'|'me', text }], name: contact's display name
// photoBuffer: contact's real profile picture (PNG/JPEG buffer) or null
async function renderChat({ name, messages, photoBuffer }) {
  const sharp = require('sharp');   // thrown here, not at bot startup
  const W = 720;
  const pad = 20, bubblePad = 14, maxChars = 30, lineH = 26, bubbleGap = 14;
  const headerH = 80;

  let y = headerH + 20;
  const bubbles = [];
  for (const m of messages) {
    const lines = wrap(m.text, maxChars);
    const h = lines.length * lineH + bubblePad * 2;
    const w = Math.min(460, Math.max(90, Math.max(...lines.map(l => l.length)) * 11 + bubblePad * 2));
    const mine = m.from === 'me';
    const x = mine ? W - pad - w : pad;
    bubbles.push({ x, y, w, h, lines, mine });
    y += h + bubbleGap;
  }
  const H = y + 20;

  let photoTag = '';
  if (photoBuffer) {
    const b64 = (await sharp(photoBuffer).resize(72, 72).png().toBuffer()).toString('base64');
    photoTag = `<clipPath id="pc"><circle cx="56" cy="40" r="22"/></clipPath>
      <image href="data:image/png;base64,${b64}" x="34" y="18" width="44" height="44" clip-path="url(#pc)"/>`;
  }

  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${W}" height="${H}" fill="#0b141a"/>
    <rect width="${W}" height="${headerH}" fill="#202c33"/>
    ${photoTag || initialsAvatar(name, 56, 40, 22, '#128C7E')}
    <text x="92" y="36" font-size="20" fill="#e9edef" font-family="sans-serif">${esc(name)}</text>
    <text x="92" y="58" font-size="13" fill="#8696a0" font-family="sans-serif">online</text>
    ${bubbles.map(b => `
      <rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="10" fill="${b.mine ? '#005c4b' : '#202c33'}"/>
      ${b.lines.map((l, i) => `<text x="${b.x + bubblePad}" y="${b.y + bubblePad + 18 + i * lineH}" font-size="16" fill="#e9edef" font-family="sans-serif">${esc(l)}</text>`).join('')}
    `).join('')}
  </svg>`;

  return sharp(Buffer.from(svg)).png().toBuffer();
}

module.exports = { renderChat };
