// commands/utility/index.js — TOOLS added in v26:
//   .tourl .logo .html .removebg
'use strict';
const fs = require('fs');
const { frame, TOP } = require('../../lib/style');
const { run } = require('../../lib/tools');
const { downloadMedia } = require('../../lib/mediautil');
const { isOwner, isCoOwner } = require('../../lib/roles');
const identity = require('../../lib/identity');

const fonts = require('../../lib/fonts');

const W = require('../../lib/webkit');

const say = (sock, from, title, lines) => sock.sendMessage(from, { text: `${frame(title)}\n${[].concat(lines).join('\n')}\n${TOP}` });
const react = (sock, from, msg, e) => sock.sendMessage(from, { react: { text: e, key: msg.key } }).catch(() => {});
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// SVG → PNG. sharp is loaded only here, so a broken sharp install can only break these commands.
async function svgToPng(svg) {
  const sharp = require('sharp');
  return sharp(Buffer.from(svg)).png().toBuffer();
}

// ── logo styles ──
const LOGO_STYLES = [
  { name: 'Neon Night',  bg: ['#0f0c29', '#302b63'], fg: ['#00f5ff', '#7b2ff7'], line: '#00f5ff' },
  { name: 'Gold Royal',  bg: ['#141414', '#2b2b2b'], fg: ['#fff3b0', '#d4a017'], line: '#d4a017' },
  { name: 'Fire',        bg: ['#1a0000', '#4a0e0e'], fg: ['#ffe259', '#ff3d00'], line: '#ff6a00' },
  { name: 'Ocean',       bg: ['#001f3f', '#0074d9'], fg: ['#ffffff', '#7fdbff'], line: '#7fdbff' },
  { name: 'Toxic',       bg: ['#051a05', '#0b3d0b'], fg: ['#c6ff00', '#00e676'], line: '#76ff03' },
  { name: 'Sunset',      bg: ['#2d0036', '#ff5e62'], fg: ['#fff1eb', '#ffd194'], line: '#ffd194' },
];
function logoSvg(text, style) {
  const t = text.length > 26 ? text.slice(0, 26) : text;
  const fs_ = Math.max(52, Math.min(170, Math.floor(880 / (t.length * 0.62))));
  const dots = Array.from({ length: 14 }, (_, i) => `<circle cx="${(i * 97 + 40) % 1000}" cy="${(i * 61 + 30) % 420}" r="${4 + (i % 4) * 3}" fill="${style.line}" opacity="0.12"/>`).join('');
  return `<svg width="1000" height="420" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${style.bg[0]}"/><stop offset="1" stop-color="${style.bg[1]}"/></linearGradient>
    <linearGradient id="fg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${style.fg[0]}"/><stop offset="1" stop-color="${style.fg[1]}"/></linearGradient>
    <filter id="glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="7" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <rect width="1000" height="420" fill="url(#bg)"/>${dots}
  <rect x="24" y="24" width="952" height="372" rx="22" fill="none" stroke="${style.line}" stroke-width="3" opacity="0.55"/>
  <text x="500" y="${210 + fs_ * 0.28}" text-anchor="middle" font-size="${fs_}" font-weight="900" font-family="Impact, 'Arial Black', Arial, sans-serif" fill="url(#fg)" stroke="${style.line}" stroke-width="2" filter="url(#glow)">${xml(t)}</text>
  <line x1="300" y1="338" x2="700" y2="338" stroke="${style.line}" stroke-width="3" opacity="0.7"/>
  <text x="500" y="372" text-anchor="middle" font-size="24" letter-spacing="9" font-family="Arial, sans-serif" fill="${style.fg[0]}" opacity="0.75">${xml((process.env.BOT_NAME || 'ADMIN').toUpperCase())}</text>
</svg>`;
}

const extFromMime = (m) => {
  const t = String(m || '').split(';')[0].split('/')[1] || 'bin';
  return ({ jpeg: 'jpg', mpeg: 'mp3', 'x-matroska': 'mkv', quicktime: 'mov', 'vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx' })[t] || t.replace(/[^\w]/g, '').slice(0, 5) || 'bin';
};

async function handleUtilityCommand(sock, msg, from, senderJid, command, args, meta) {
  const isAdmin = isOwner(senderJid) || isCoOwner(senderJid);
  const text = args.join(' ').trim();

  switch (command) {

    // ── .tourl — reply to any media → a link ──
    case 'tourl': {
      const media = await downloadMedia(sock, msg, ['image', 'video', 'sticker', 'audio', 'document']).catch(() => null);
      if (!media) return say(sock, from, '🔗 TOURL', [' ➤ Reply to a picture, video,', '    sticker, voice note or file', '    with .tourl']);
      react(sock, from, msg, '⏫');
      try {
        const mime = media.mediaMsg.mimetype || 'application/octet-stream';
        const url = await W.upload(media.buffer, `admin_${Date.now()}.${extFromMime(mime)}`, mime);
        await say(sock, from, '🔗 YOUR LINK', [` ➤ ${url}`, ` ➤ Size: ${(media.buffer.length / 1048576).toFixed(2)} MB`, ' ➤ Hosted on a free service.', '    Some links expire.']);
      } catch (e) {
        console.log('[TOURL] failed:', e.message, (e.details || []).join(' | '));
        await say(sock, from, '🔗 TOURL', [' ➤ The upload services are not', '    answering. Try again soon.']);
      }
      break;
    }

    // ── .logo <text> ──
    case 'logo': {
      const t = (text || W.quotedText(msg)).replace(/\s+/g, ' ').trim();
      if (!t) return say(sock, from, '🎨 LOGO MAKER', [' ➤ .logo <your name>', ' ➤ Example: .logo ADMIN']);
      react(sock, from, msg, '🎨');
      try {
        const style = LOGO_STYLES[Math.floor(Math.random() * LOGO_STYLES.length)];
        const png = await svgToPng(logoSvg(t, style));
        await sock.sendMessage(from, { image: png, caption: `${frame('🎨 LOGO')}\n ➤ Style: ${style.name}\n ➤ Send .logo again for\n    another style\n${TOP}` }, { quoted: msg });
      } catch (e) {
        console.log('[LOGO] failed:', e.message);
        await say(sock, from, '🎨 LOGO MAKER', [' ➤ I could not draw the logo.', ' ➤ In Termux run:', '    npm install sharp']);
      }
      break;
    }

    // ── .html <code> — your HTML as a page you can open ──
    case 'html': {
      let code = (text || W.quotedText(msg)).replace(/^```(?:html)?\s*/i, '').replace(/```\s*$/, '').trim();
      if (!code) return say(sock, from, '🌐 HTML', [' ➤ .html <your html code>', ' ➤ Or reply to a message with code.', ' ➤ You get a page.html file —', '    open it in your browser.']);
      if (!/<\s*html[\s>]/i.test(code)) code = `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ADMIN page</title></head>\n<body>\n${code}\n</body></html>`;
      await sock.sendMessage(from, { document: Buffer.from(code, 'utf8'), mimetype: 'text/html', fileName: 'page.html', caption: `${frame('🌐 HTML')}\n ➤ Open page.html in your browser.\n${TOP}` }, { quoted: msg });
      break;
    }

    // ── .removebg — reply to a picture → transparent background (needs a free remove.bg key) ──
    case 'removebg': {
      const media = await downloadMedia(sock, msg, ['image']).catch(() => null);
      if (!media) return say(sock, from, '✂️ REMOVE BACKGROUND', [' ➤ Reply to a picture with .removebg']);
      const key = process.env.REMOVEBG_API_KEY;
      if (!key) return say(sock, from, '✂️ REMOVE BACKGROUND', [' ➤ This needs a free key from', '    remove.bg/api', ' ➤ Put it in .env as:', '    REMOVEBG_API_KEY=your_key']);
      react(sock, from, msg, '✂️');
      try {
        const fd = new FormData();
        fd.append('size', 'auto');
        fd.append('image_file', new Blob([media.buffer], { type: media.mediaMsg.mimetype || 'image/jpeg' }), 'photo.jpg');
        const r = await fetch('https://api.remove.bg/v1.0/removebg', { method: 'POST', headers: { 'X-Api-Key': key }, body: fd, signal: AbortSignal.timeout(60000) });
        if (!r.ok) throw new Error(`remove.bg ${r.status} ${(await r.text()).slice(0, 120)}`);
        const out = Buffer.from(await r.arrayBuffer());
        await sock.sendMessage(from, { document: out, mimetype: 'image/png', fileName: 'no-background.png', caption: `${frame('✂️ BACKGROUND REMOVED')}\n ➤ Sent as a file so the\n    transparency is kept.\n${TOP}` }, { quoted: msg });
      } catch (e) {
        console.log('[REMOVEBG] failed:', e.message);
        await say(sock, from, '✂️ REMOVE BACKGROUND', [/402|403|401/.test(e.message) ? ' ➤ Your remove.bg key is invalid or out of credits.' : ' ➤ I could not remove the background.']);
      }
      break;
    }
  }
}

module.exports = { handleUtilityCommand, logoSvg, LOGO_STYLES };
