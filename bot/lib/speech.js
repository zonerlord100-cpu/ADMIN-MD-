// lib/speech.js — text → voice note (.tts) and voice note → text (.lyric on a voice message).
//
// TEXT → VOICE  (first one that works wins)
//   1. Pollinations (gen.pollinations.ai)  — natural voices, uses POLLINATIONS_API_KEY if you set one
//   2. Pollinations (old endpoint)
//   3. Google Translate voice              — no key, many languages (incl. Hausa "ha"), always the safety net
//   → converted with ffmpeg to a real WhatsApp voice note (ogg/opus)
//
// VOICE → TEXT  (first one that works wins)
//   1. Groq Whisper        (free key: GROQ_API_KEY)        — fastest and most accurate
//   2. Pollinations Whisper (POLLINATIONS_API_KEY optional)
//   3. Pollinations audio chat model (old endpoint)
'use strict';
const fs    = require('fs');
const axios = require('axios');
const { run, tmpFile, rm } = require('./tools');

const pollkeys = require('./pollkeys');      // many Pollinations keys, switched automatically
const { createPool, loadEnvKeys } = require('./keypool');
const GROQ = createPool('GROQ-WHISPER', loadEnvKeys(['GROQ']));                 // every Groq key you have: one out of credit rests, the next one transcribes
const GEMINI = createPool('GEMINI-STT', loadEnvKeys(['GEMINI', 'GOOGLE']));       // Gemini hears audio natively: works with only a Gemini key
const OPENAI_STT = createPool('OPENAI-STT', loadEnvKeys(['OPENAI', 'CHATGPT']));
const STT_GEMINI_MODELS = String(process.env.STT_GEMINI_MODELS || 'gemini-flash-lite-latest,gemini-flash-latest,gemini-3.5-flash').split(',').map(x => x.trim()).filter(Boolean);
const WHISPER_MODELS = String(process.env.WHISPER_MODELS || 'whisper-large-v3,whisper-large-v3-turbo').split(',').map(x => x.trim()).filter(Boolean);
const WHISPER_PROMPT = String(process.env.WHISPER_PROMPT || '').slice(0, 220);   // optional hint, e.g. 'Nigerian English and Hausa'
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36';

const LANGS = {
  en: 'English', ha: 'Hausa', yo: 'Yoruba', ig: 'Igbo', fr: 'French', ar: 'Arabic', sw: 'Swahili', es: 'Spanish',
  pt: 'Portuguese', de: 'German', it: 'Italian', hi: 'Hindi', zh: 'Chinese', ja: 'Japanese', ko: 'Korean', ru: 'Russian', tr: 'Turkish', id: 'Indonesian',
};

// does this buffer look like real audio (and not an error page)?
function looksAudio(b) {
  if (!b || b.length < 800) return false;
  const h = b.subarray(0, 12).toString('latin1');
  return h.startsWith('ID3') || h.startsWith('OggS') || h.startsWith('RIFF') || h.startsWith('fLaC') || h.slice(4, 8) === 'ftyp' ||
    (b[0] === 0xFF && (b[1] & 0xE0) === 0xE0);
}

// split long text into pieces a voice service accepts (sentence aware)
function chunkText(text, max = 180) {
  const parts = String(text).replace(/\s+/g, ' ').trim().split(/(?<=[.!?;:,،。！？])\s+/);
  const out = []; let cur = '';
  for (let p of parts) {
    while (p.length > max) {                                  // very long sentence → cut at a space
      let cut = p.lastIndexOf(' ', max); if (cut < 40) cut = max;
      if (cur) { out.push(cur); cur = ''; }
      out.push(p.slice(0, cut).trim()); p = p.slice(cut).trim();
    }
    if (!p) continue;
    if ((cur + ' ' + p).trim().length > max) { if (cur) out.push(cur); cur = p; } else cur = (cur + ' ' + p).trim();
  }
  if (cur) out.push(cur);
  return out.filter(Boolean);
}

async function getAudio(url, opts = {}) {
  const res = await axios.get(url, { responseType: 'arraybuffer', timeout: opts.timeout || 30000, headers: { 'User-Agent': UA, ...(opts.headers || {}) }, validateStatus: s => s === 200 });
  const b = Buffer.from(res.data);
  if (!looksAudio(b)) throw new Error('not audio');
  return b;
}

async function ttsPollinations(text, voice) {
  try {
    return await pollkeys.withKey((key) => {
      const q = `voice=${encodeURIComponent(voice)}${key ? `&key=${encodeURIComponent(key)}` : ''}`;
      return getAudio(`https://gen.pollinations.ai/audio/${encodeURIComponent(text)}?${q}`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, timeout: 40000 });
    });
  } catch (e1) {
    console.log('[TTS] gen.pollinations failed:', e1.message);
    return await getAudio(`https://text.pollinations.ai/${encodeURIComponent(text)}?model=openai-audio&voice=${encodeURIComponent(voice)}`, { timeout: 40000 });
  }
}

async function ttsGoogle(text, lang) {
  const bufs = [];
  for (const piece of chunkText(text, 180).slice(0, 12)) {
    bufs.push(await getAudio(`https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(piece)}`, { timeout: 20000, headers: { Referer: 'https://translate.google.com/' } }).catch(async () => {
      return getAudio(`https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(piece)}`, { timeout: 20000 });
    }));
  }
  return Buffer.concat(bufs);
}

// → { buffer, mimetype, ptt }
async function textToVoice(text, { lang = 'en', voice = 'onyx' } = {}) {
  text = String(text || '').trim().slice(0, 1500);
  if (!text) throw new Error('empty text');
  let raw = null, via = '';
  // Hausa / Yoruba / Igbo etc: Google's voice is more reliable than the AI voice
  const preferGoogle = lang !== 'en' && ['ha', 'yo', 'ig', 'sw'].includes(lang);
  const order = preferGoogle ? ['google', 'poll'] : ['poll', 'google'];
  for (const src of order) {
    try {
      raw = src === 'poll' ? await ttsPollinations(text.slice(0, 1000), voice) : await ttsGoogle(text, lang);
      via = src; break;
    } catch (e) { console.log(`[TTS] ${src} failed:`, e.message); }
  }
  if (!raw) throw new Error('no voice service answered');

  const inF = tmpFile('mp3'), outF = tmpFile('ogg');
  try {
    fs.writeFileSync(inF, raw);
    await run('ffmpeg', ['-y', '-i', inF, '-vn', '-c:a', 'libopus', '-b:a', '40k', '-ar', '48000', '-ac', '1', '-application', 'voip', '-f', 'ogg', outF], 60000);
    return { buffer: fs.readFileSync(outF), mimetype: 'audio/ogg; codecs=opus', ptt: true, via };
  } catch (e) {
    console.log('[TTS] ffmpeg convert failed:', e.message, e.stderr || '');
    return { buffer: raw, mimetype: 'audio/mpeg', ptt: false, via };        // still playable, just not a "voice note" bubble
  } finally { rm(inF, outF); }
}

// ── speech → text ──
async function toMp3(buffer, ext = 'ogg') {
  const inF = tmpFile(ext), outF = tmpFile('mp3');
  try {
    fs.writeFileSync(inF, buffer);
    // mono 16 kHz is what Whisper reads best; the filters cut rumble and even out quiet / loud speech (a clearer voice = more correct words)
    try { await run('ffmpeg', ['-y', '-i', inF, '-vn', '-t', '900', '-ac', '1', '-ar', '16000', '-af', 'highpass=f=70,dynaudnorm=f=150:g=15', '-b:a', '64k', outF], 120000); }
    catch (e) { if (e && e.missing) throw e; await run('ffmpeg', ['-y', '-i', inF, '-vn', '-t', '900', '-ac', '1', '-ar', '16000', '-b:a', '64k', outF], 120000); }
    return fs.readFileSync(outF);
  } finally { rm(inF, outF); }
}

async function whisper(url, key, model, mp3, language) {
  const fd = new FormData();
  fd.append('file', new Blob([mp3], { type: 'audio/mpeg' }), 'voice.mp3');
  fd.append('model', model);
  fd.append('response_format', 'json');
  fd.append('temperature', '0');                                                   // no guessing: the most likely words only
  if (language) fd.append('language', language);
  if (WHISPER_PROMPT) fd.append('prompt', WHISPER_PROMPT);
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 120000);
  try {
    const res = await fetch(url, { method: 'POST', headers: key ? { Authorization: `Bearer ${key}` } : {}, body: fd, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 120)}`);
    const j = await res.json();
    const text = String(j.text || '').trim();
    if (!text) throw new Error('empty transcript');
    return text;
  } finally { clearTimeout(t); }
}

// → transcript text
async function voiceToText(buffer, { ext = 'ogg', language } = {}) {
  const mp3 = await toMp3(buffer, ext);
  if (mp3.length < 500) throw new Error('no sound found');
  const tries = [];
  if (GROQ.count()) for (const model of WHISPER_MODELS) tries.push([`groq ${model}`, () => GROQ.withKey((k) => whisper('https://api.groq.com/openai/v1/audio/transcriptions', k, model, mp3, language))]);
  if (GEMINI.count()) for (const model of STT_GEMINI_MODELS) tries.push([`gemini ${model}`, () => GEMINI.withKey(async (k) => {
    const r = await axios.post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(k)}`, {
      contents: [{ parts: [
        { text: 'Transcribe this audio exactly, word for word, in the language spoken (Hausa, Pidgin, Yoruba, English…). Reply with ONLY the transcript, nothing else.' },
        { inline_data: { mime_type: 'audio/mp3', data: mp3.toString('base64') } },
      ] }],
      generationConfig: { temperature: 0 },
    }, { timeout: 40000, headers: { 'Content-Type': 'application/json' } });
    const t = (r.data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
    if (!t) throw new Error('empty transcript');
    return t;
  })]);
  if (OPENAI_STT.count()) tries.push(['openai whisper', () => OPENAI_STT.withKey((k) => whisper('https://api.openai.com/v1/audio/transcriptions', k, 'whisper-1', mp3, language))]);
  if (pollkeys.count && pollkeys.count() > 0) tries.push(['pollinations', () => pollkeys.withKey((key) => whisper('https://gen.pollinations.ai/v1/audio/transcriptions', key, 'whisper-large-v3', mp3, language))]);
  tries.push(['pollinations-chat', async () => {
    const res = await axios.post('https://text.pollinations.ai/openai', {
      model: 'openai-audio',
      messages: [{ role: 'user', content: [
        { type: 'text', text: 'Transcribe this audio exactly, word for word, in the language spoken. Reply with ONLY the transcript.' },
        { type: 'input_audio', input_audio: { data: mp3.toString('base64'), format: 'mp3' } },
      ] }],
    }, { timeout: 120000, headers: { 'Content-Type': 'application/json', 'User-Agent': UA } });
    const t = String(res.data?.choices?.[0]?.message?.content || '').trim();
    if (!t) throw new Error('empty transcript');
    return t;
  }]);
  let last;
  for (const [name, fn] of tries) {
    try { return await fn(); } catch (e) { last = e; console.log(`[STT] ${name}: ${String(e.message).slice(0, 80)}`); }
  }
  throw last || new Error('transcription failed');
}

module.exports = { textToVoice, voiceToText, chunkText, looksAudio, LANGS };
