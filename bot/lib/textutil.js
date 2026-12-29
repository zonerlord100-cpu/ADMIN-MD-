// lib/textutil.js — small text helpers shared by Jarvis, Sage, Oracle and Gojo (one copy instead of four).
'use strict';

// cut a long text into WhatsApp-sized pieces, preferring line breaks, then spaces
function splitText(text, max = 850) {
  const out = []; let rest = String(text).trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max); if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max); if (cut < 1) cut = max;
    out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// the text of the message that was replied to (empty when there is none)
function quotedText(msg) {
  const q = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  if (!q) return '';
  return q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption || q.videoMessage?.caption || '';
}

module.exports = { splitText, quotedText };
