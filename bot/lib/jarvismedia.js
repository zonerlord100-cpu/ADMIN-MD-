// lib/jarvismedia.js — JARVIS's ears and eyes.
//   VOICE NOTES  a voice note that says "Jarvis" (or "Sage") is transcribed (Groq Whisper, lib/speech.js) and answered — Jarvis answers with a VOICE NOTE.
//   VIDEO        "Jarvis, what is in this video?" (caption on a video, or reply to one) → Gemini watches the video (free key: GEMINI_API_KEY).
//                Without a Gemini key he falls back to: 6 frames of the video + the spoken words → a picture-reading model.
//   VOICE CALLS  WhatsApp gives bots NO way to answer a live call (the library can only reject it). So Jarvis rejects the call and
//                sends a short voice note instead — see voiceAfterCall(). Then the person can send a voice note saying "Jarvis".
'use strict';
const fs = require('fs');
const axios = require('axios');
const roles = require('./roles');
const { getBotMode } = require('./database');
const { dl, quotedKey, unwrapQuoted } = require('./mediautil');
const { run, tmpFile, rm } = require('./tools');
const speech = require('./speech');
const { createPool, loadEnvKeys } = require('./keypool');

const GEMINI = createPool('GEMINI-VIDEO', loadEnvKeys(['GEMINI', 'GOOGLE']));
const GEMINI_MODELS = String(process.env.GEMINI_VIDEO_MODELS || process.env.GEMINI_MODELS || 'gemini-3.5-flash,gemini-3.8-flash,gemini-2.5-flash').split(',').map(s => s.trim()).filter(Boolean);
const VOICE_ON = () => String(process.env.JARVIS_VOICE || 'true').toLowerCase() !== 'false' && String(process.env.VOICE_WAKE || 'true').toLowerCase() !== 'false' && require('./jarvisSettings').is('voice_wake');
const CALL_VOICE_ON = () => String(process.env.JARVIS_CALL_VOICE || 'true').toLowerCase() !== 'false';
const MAX_VOICE_SEC = parseInt(process.env.JARVIS_MAX_VOICE_SEC, 10) || 120;
const MAX_VIDEO_MB = parseInt(process.env.JARVIS_MAX_VIDEO_MB, 10) || 40;
const NAME = /\b(jarvis|jarvice|jarvas|jarves|jervis|javis|jarvish|garvis|jarvi)\b/i;
const SAGE = /\bsage\b/i;

const privileged = (jid) => roles.isOwner(jid) || roles.isCoOwner(jid) || roles.isVIP(jid) || (roles.isPaired && roles.isPaired(jid));
const mayTalk = (jid) => privileged(jid) || String(getBotMode()).toLowerCase() === 'public';

// ── voice note → text → Jarvis / Sage ──
// Returns true when the voice note was for Jarvis or Sage (and was answered), false when it was nothing to do with them.
async function onVoice(sock, msg, from, senderJid, { jarvis, sage }) {
  const a = msg.message && msg.message.audioMessage;
  if (!a || !VOICE_ON() || !mayTalk(senderJid)) return false;
  if (from.endsWith('@g.us') && !privileged(senderJid)) return false;                 // groups: only trusted people (saves speech credits)
  if (Number(a.seconds) > MAX_VOICE_SEC) return false;
  let text;
  try {
    const buf = await dl(sock, msg.key, 'audio', a);
    text = await speech.voiceToText(buf, { ext: /mp4|m4a|aac/.test(a.mimetype || '') ? 'm4a' : 'ogg' });
  } catch (e) { console.log('[VOICE] could not read the voice note:', e.message); return false; }
  text = String(text || '').trim();
  if (!text) return false;
  const toJarvis = NAME.test(text), toSage = !toJarvis && SAGE.test(text);
  if (!toJarvis && !toSage) return false;
  const fake = {
    key: msg.key, pushName: msg.pushName, messageTimestamp: msg.messageTimestamp, _rx: msg._rx, _voice: true,
    message: { extendedTextMessage: { text: text.replace(NAME, 'Jarvis'), contextInfo: a.contextInfo } },
  };
  sock.sendMessage(from, { react: { text: '🎧', key: msg.key } }).catch(() => {});
  if (toJarvis) { if (jarvis.matches(fake, senderJid)) return jarvis.handle(sock, fake, from, senderJid).catch(e => { console.log('[VOICE] jarvis failed:', e.message); return true; }); return false; }
  if (sage.matches(fake, senderJid)) return sage.handle(sock, fake, from, senderJid).catch(e => { console.log('[VOICE] sage failed:', e.message); return true; });
  return false;
}

// say something as a voice note instead of text (used by Jarvis when he is answering a voice note). → true if it was sent
async function speak(sock, msg, from, text) {
  const t = String(text || '').replace(/[*_`~]/g, '').replace(/https?:\/\/\S+/g, 'the link').trim();
  if (!t || t.length > 700) return false;
  try {
    const v = await speech.textToVoice(t, { lang: guessLang(t) });
    await sock.sendMessage(from, { audio: v.buffer, mimetype: v.mimetype, ptt: v.ptt }, { quoted: msg });
    return true;
  } catch (e) { console.log('[VOICE] voice reply failed, sending text:', e.message); return false; }
}
const guessLang = (t) => (/\b(nagode|sannu|yaya|ina|wannan|kuma|na gode)\b/i.test(t) ? 'ha' : 'en');

// ── a rejected call → a short voice note ──
async function voiceAfterCall(sock, jid, owner) {
  if (!CALL_VOICE_ON()) return false;
  const t = owner
    ? 'Boss, I cannot pick up calls. Send me a voice note that starts with my name, and I will answer you in voice.'
    : "Hello, this is Jarvis, the assistant. I cannot pick up calls. Please send a message or a voice note, and I will reply.";
  try { const v = await speech.textToVoice(t); await sock.sendMessage(jid, { audio: v.buffer, mimetype: v.mimetype, ptt: v.ptt }); return true; }
  catch (e) { console.log('[CALL] voice note failed:', e.message); return false; }
}

// ── video ──
const sourceOf = (msg, type) => {
  const own = msg.message && msg.message[type + 'Message'];
  if (own) return { mediaMsg: own, key: msg.key };
  const ctx = msg.message && msg.message.extendedTextMessage && msg.message.extendedTextMessage.contextInfo;
  const q = ctx && ctx.quotedMessage && unwrapQuoted(ctx.quotedMessage);
  if (q && q[type + 'Message']) return { mediaMsg: q[type + 'Message'], key: quotedKey(msg, msg.key.remoteJid) };
  return null;
};
const videoSource = (msg) => sourceOf(msg, 'video');
const audioSource = (msg) => (msg._voice ? null : sourceOf(msg, 'audio'));

async function squeeze(buf) {                                         // small, low-fps copy: cheap to send, still enough to understand
  const inF = tmpFile('mp4'), outF = tmpFile('mp4');
  try {
    fs.writeFileSync(inF, buf);
    await run('ffmpeg', ['-y', '-i', inF, '-t', '180', '-vf', 'scale=-2:480,fps=6', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '32', '-c:a', 'aac', '-b:a', '32k', '-ac', '1', '-movflags', '+faststart', outF], 240000);
    return fs.readFileSync(outF);
  } finally { rm(inF, outF); }
}
async function geminiWatch(mp4, prompt, system) {
  const data = mp4.toString('base64');
  let last;
  for (const model of GEMINI_MODELS) {
    try {
      return await GEMINI.withKey(async (key) => {
        const r = await axios.post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          systemInstruction: system ? { parts: [{ text: system }] } : undefined,
          contents: [{ role: 'user', parts: [{ inline_data: { mime_type: 'video/mp4', data } }, { text: prompt }] }],
          generationConfig: { maxOutputTokens: 1200, temperature: 0.4 },
        }, { headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, timeout: 150000, maxBodyLength: Infinity });
        const t = (((r.data.candidates || [])[0] || {}).content || {}).parts;
        const out = (t || []).map(p => p.text || '').join('').trim();
        if (!out) throw new Error('empty answer');
        return out;
      });
    } catch (e) { last = e; console.log(`[VIDEO] gemini ${model} failed:`, (e.response && JSON.stringify(e.response.data).slice(0, 160)) || e.message); if (e.noKeys) break; }
  }
  throw last || new Error('gemini unavailable');
}
async function framesAndWords(buf, prompt, system) {                  // fallback with no Gemini key: 6 frames in one picture + what is said
  const ai = require('./ai');
  const inF = tmpFile('mp4'), jpg = tmpFile('jpg'), wav = tmpFile('mp3');
  try {
    fs.writeFileSync(inF, buf);
    let dur = 30; try { dur = parseFloat(await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', inF], 20000)) || 30; } catch { /* default */ }
    const every = Math.max(0.5, Math.min(dur, 180) / 6);
    await run('ffmpeg', ['-y', '-i', inF, '-t', '180', '-vf', `fps=1/${every.toFixed(2)},scale=480:-2,tile=3x2`, '-frames:v', '1', '-q:v', '4', jpg], 120000);
    let words = '';
    try { await run('ffmpeg', ['-y', '-i', inF, '-t', '120', '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', wav], 90000); words = await speech.voiceToText(fs.readFileSync(wav), { ext: 'mp3' }); } catch { /* silent video */ }
    const q = `${prompt}\n\n[This picture is 6 frames from a video, left to right, top to bottom, in time order.${words ? ` What is SAID in the video: "${words.slice(0, 1500)}"` : ' The video has no speech.'} Describe what happens.]`;
    return await ai.aiVision(q, fs.readFileSync(jpg), 'image/jpeg', { system, maxTokens: 900 });
  } finally { rm(inF, jpg, wav); }
}
// → text answer about the video the message carries / quotes
async function watch(sock, msg, prompt, system) {
  const src = videoSource(msg);
  if (!src) return null;
  const buf = await dl(sock, src.key, 'video', src.mediaMsg);
  if (buf.length > MAX_VIDEO_MB * 1048576) throw new Error('video too big');
  const p = `${prompt}\n\n(Watch the video, listen to it, and answer the request above.)`;
  if (GEMINI.count()) { try { return await geminiWatch(await squeeze(buf), p, system); } catch (e) { console.log('[VIDEO] falling back to frames:', e.message); } }
  return framesAndWords(buf, p, system);
}
// the voice note the message replies to, as text ("Jarvis, what did he say?")
module.exports = { onVoice, speak, voiceAfterCall, watch, videoSource, NAME };
