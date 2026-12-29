// lib/gojo.js — BRAIN 5: GOJO, the software-engineering brain.
// Owner only (checked by the caller). Default: talks through fixes in chat, like Oracle.
// When a file (or .zip) is attached: actually edits it and sends back the fixed file —
// only then, never on plain chat alone, so nothing on disk changes without you handing it a file.
// Needs the "adm-zip" package for .zip files: npm install adm-zip
'use strict';

const fs = require('fs');
const path = require('path');
const { ai } = require('./ai');
const pics = require('./pics');

const GOJO_SYSTEM = `You are GOJO, the software-engineering brain of this bot.
You are NOT Jarvis, NOT Sage, NOT Ghost, NOT Oracle.
Your job is software development, debugging, code review and system engineering.
Rules:
1. Understand the existing code before changing it. Don't invent files, functions or APIs that weren't shown to you.
2. Avoid unnecessarily rewriting working code — change only what's needed to do what was asked.
3. Preserve existing features when adding new ones.
4. Be confident, precise, direct and solution-oriented — explain the important changes and why, briefly.
5. Never claim to have modified or tested something you weren't actually given.
6. You do not replace Oracle (research/reasoning), Sage (trading) or Ghost (creative/communication).`;

function isGojoQuery(text) {
  return /^gojo[,:]?\s*/i.test(String(text || '').trim());
}

function matches(msg) {
  const m = msg.message || {};
  const text = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption
    || m.videoMessage?.caption || m.documentMessage?.caption || '';
  return isGojoQuery(text);
}

const downloadMediaMessage = async (...a) => {
  const mod = await import('@whiskeysockets/baileys');
  const fn = mod.downloadMediaMessage || (mod.default && mod.default.downloadMediaMessage);
  return fn(...a);
};

// Find a document attached directly, or quoted (replied to).
function findDoc(msg) {
  const direct = msg.message?.documentMessage;
  if (direct) return { doc: direct, key: msg.key };
  const ctx = msg.message?.extendedTextMessage?.contextInfo;
  const quotedDoc = ctx?.quotedMessage?.documentMessage;
  if (quotedDoc) return { doc: quotedDoc, key: { ...msg.key, id: ctx.stanzaId, participant: ctx.participant, fromMe: false } };
  return null;
}

async function fixFileContent(instruction, filePath, content) {
  const prompt = `${instruction}\n\nFile: ${filePath}\n\n--- CURRENT CONTENT ---\n${content}\n--- END ---\n\nReturn ONLY the complete corrected file content. No explanation, no markdown code fences, nothing else — just the raw fixed file from the first character to the last.`;
  const out = await ai(prompt, { system: GOJO_SYSTEM, maxTokens: 4000 });
  return out.replace(/^```[a-zA-Z]*\n/, '').replace(/```\s*$/, '');
}

// Pick which file in a zip is most relevant to the instruction: an exact/partial filename match
// in the instruction wins; otherwise ask the AI to choose from the listing.
async function pickFile(instruction, names) {
  const named = names.find((n) => instruction.toLowerCase().includes(path.basename(n).toLowerCase()));
  if (named) return named;
  const listing = names.join('\n');
  const choice = await ai(
    `Instruction: "${instruction}"\n\nFiles in this project:\n${listing}\n\nWhich ONE file path above is most relevant to this instruction? Reply with ONLY the exact file path, nothing else.`,
    { system: GOJO_SYSTEM, maxTokens: 100 },
  );
  const picked = choice.trim().split('\n')[0].trim();
  return names.includes(picked) ? picked : null;
}

const { quotedText } = require('./textutil');
async function handle(sock, msg, from) {
  const m = msg.message || {};
  const text = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption
    || m.videoMessage?.caption || m.documentMessage?.caption || '';
  let instruction = text.replace(/^gojo[,:]?\s*/i, '').trim();
  const found = findDoc(msg);
  if (!found) {
    const qt = quotedText(msg);
    if (qt) instruction = `${instruction}\n\n[Replying to this message: "${qt}"]`;
  }

  if (!found) {
    // No file — talk it through, same pattern as Oracle.
    if (!instruction) {
      const dp = pics.buffer('gojo1.jpg');
      const caption = `🔧 *GOJO is here.*\n\nTell me what to build, fix, or review — or attach a file/.zip with your instruction and I'll edit it directly and send it back.`;
      await sock.sendMessage(from, dp ? { image: dp, caption } : { text: caption });
      return true;
    }
    await sock.sendMessage(from, { text: '🔧 *GOJO is working...*' });
    try {
      const reply = await ai(instruction, { system: GOJO_SYSTEM, maxTokens: 1500 });
      await sock.sendMessage(from, { text: reply });
    } catch (e) { await sock.sendMessage(from, { text: `❌ ${e.message}` }); }
    return true;
  }

  // A file is attached — actually fix it.
  await sock.sendMessage(from, { text: '🔧 *GOJO is opening the file...*' });
  const tmpDir = path.join(require('os').tmpdir(), `gojo-${Date.now()}`);
  try {
    const buf = await downloadMediaMessage({ key: found.key, message: { documentMessage: found.doc } }, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
    const fileName = found.doc.fileName || 'file.txt';

    if (/\.zip$/i.test(fileName)) {
      const AdmZip = require('adm-zip');
      const zip = new AdmZip(buf);
      const entries = zip.getEntries().filter((e) => !e.isDirectory);
      const codeEntries = entries.filter((e) => /\.(js|ts|json|html|css|py|txt|md)$/i.test(e.entryName));
      const names = codeEntries.map((e) => e.entryName);
      if (!names.length) { await sock.sendMessage(from, { text: `❌ No editable code files found in that zip.` }); return true; }
      const target = await pickFile(instruction || 'general fix / cleanup', names);
      if (!target) { await sock.sendMessage(from, { text: `❓ Couldn't tell which file in the zip you mean — name it directly, e.g. "Gojo fix lib/router.js: ..."` }); return true; }
      const entry = codeEntries.find((e) => e.entryName === target);
      const original = entry.getData().toString('utf8');
      const fixed = await fixFileContent(instruction || 'review and fix obvious bugs', target, original);
      zip.updateFile(entry, Buffer.from(fixed, 'utf8'));
      fs.mkdirSync(tmpDir, { recursive: true });
      const outPath = path.join(tmpDir, fileName);
      zip.writeZip(outPath);
      await sock.sendMessage(from, { document: fs.readFileSync(outPath), fileName, mimetype: 'application/zip', caption: `🔧 Fixed *${target}* and repacked the zip — everything else is untouched.` });
    } else {
      const original = buf.toString('utf8');
      const fixed = await fixFileContent(instruction || 'review and fix obvious bugs', fileName, original);
      await sock.sendMessage(from, { document: Buffer.from(fixed, 'utf8'), fileName, mimetype: found.doc.mimetype || 'text/plain', caption: `🔧 Fixed *${fileName}*.` });
    }
  } catch (e) {
    console.log('[GOJO] file fix failed:', e.message);
    await sock.sendMessage(from, { text: `❌ Could not fix that file: ${e.message}` });
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
  return true;
}

module.exports = { matches, handle, isGojoQuery };
