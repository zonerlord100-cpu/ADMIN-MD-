// commands/media/index.js — v25
'use strict';

const axios = require('axios');
const path  = require('path');
const fs    = require('fs');
const os    = require('os');
const { isOwner } = require('../../lib/roles');
const { frame, TOP } = require('../../lib/style');
const { run, tmpFile, rm } = require('../../lib/tools');
const { downloadMediaMessage, quotedKey, downloadMedia, dl, findAudioSource } = require('../../lib/mediautil');
const { fetchMedia, removeDir, mimeOf } = require('../../lib/downloader');
const { extractUrl, assertPublicUrl } = require('../../lib/safeurl');
const { voiceToText } = require('../../lib/speech');

const FFMPEG_MISSING = '❌ ffmpeg is missing. In Termux run: pkg install ffmpeg';
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36';
// ── Google Drive random picker (.girlvideo / .girlpic): your own folder, shared as "Anyone with the link can view" ──
let hasFfmpeg = null;
const recentDriveIds = [];
// a folder ID, or the whole share link — either is fine, the ID is pulled out of a link automatically
function driveFolderIdFrom(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/\/folders\/([a-zA-Z0-9_-]{10,})/) || s.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  return m ? m[1] : s;
}
async function fetchDriveRandom(folderIdRaw, apiKey, kind = 'video') {
  const folderId = driveFolderIdFrom(folderIdRaw);
  const mimeQ = kind === 'video' ? "mimeType contains 'video/'" : "mimeType contains 'image/'";
  const q = `'${folderId}' in parents and ${mimeQ} and trashed = false`;
  let listRes;
  try {
    listRes = await axios.get('https://www.googleapis.com/drive/v3/files', {
      params: { q, key: apiKey, fields: 'files(id,name,mimeType,size)', pageSize: 100, supportsAllDrives: true, includeItemsFromAllDrives: true },
      timeout: 20000,
    });
  } catch (e) {
    // a 401 (bad/invalid key) and a 403 (API not enabled, or key restricted) need completely different fixes —
    // conflating them sends someone down the wrong troubleshooting path, so they are kept separate here.
    const status = e.response && e.response.status;
    const g = e.response && e.response.data && e.response.data.error;
    const hint = status === 401 ? ' — GDRIVE_API_KEY itself looks wrong or was mistyped. Copy it again from console.cloud.google.com → APIs & Services → Credentials.'
      : status === 403 ? ' — either the Drive API is not enabled for this key\'s project (APIs & Services → Library → "Google Drive API" → Enable), or the key has restrictions (HTTP referrer / API restrictions) blocking server-side requests like this one.'
      : '';
    throw new Error(g ? `Google says: ${g.message}${status ? ` (HTTP ${status})` : ''}${hint}` : e.message);
  }
  const all = (listRes.data && listRes.data.files) || [];
  if (!all.length) throw new Error(`Google found 0 files in that folder. Check: (1) the folder really contains ${kind} files, (2) the folder itself — not a subfolder — is shared "Anyone with the link", (3) GDRIVE_FOLDER_ID matches the folder you shared.`);
  const fresh = all.filter((f) => !recentDriveIds.includes(f.id));          // do not repeat the last 25 picks
  const pool = fresh.length ? fresh : all;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  recentDriveIds.push(pick.id);
  if (recentDriveIds.length > 25) recentDriveIds.shift();
  const maxBytes = (parseInt(process.env.MAX_MEDIA_MB, 10) || 100) * 1048576;
  if (pick.size && Number(pick.size) > maxBytes) throw new Error(`Picked file ${pick.name} is too large (limit ${Math.round(maxBytes / 1048576)} MB).`);
  const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(pick.id)}?alt=media&key=${encodeURIComponent(apiKey)}&supportsAllDrives=true`;
  const mediaRes = await axios.get(mediaUrl, { responseType: 'arraybuffer', timeout: 90000, maxContentLength: maxBytes });
  return { buffer: Buffer.from(mediaRes.data), mimeType: pick.mimeType || (kind === 'video' ? 'video/mp4' : 'image/jpeg'), name: pick.name };
}

const quotedTextOf = (msg) => {
  const q = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  return (q?.conversation || q?.extendedTextMessage?.text || q?.imageMessage?.caption || q?.videoMessage?.caption || '').trim();
};

// width / height of an image or video (needs ffprobe, which comes with ffmpeg)
async function probeSize(file) {
  try {
    const out = (await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0', file], 20000)).trim();
    const [w, h] = out.split('x').map(Number);
    return w > 0 && h > 0 ? { w, h } : null;
  } catch { return null; }
}
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// try each ffmpeg recipe until one works (best quality first, safest last)
async function firstThatWorks(recipes, outF) {
  let last;
  for (const [name, args, ms] of recipes) {
    try { await run('ffmpeg', args, ms); if (fs.existsSync(outF) && fs.statSync(outF).size > 500) return name; }
    catch (e) { last = e; console.log(`[ENHANCE] recipe "${name}" failed:`, e.message, e.stderr || ''); }
  }
  throw last || new Error('all recipes failed');
}


// ── .enhance: the AI pass. The picture is hosted for a moment, then an image-editing model redraws it with this exact instruction. ──
const ENHANCE_PROMPT = 'Add high quality and 120hz directly—improve sharpness, lighting, and resolution without changing her facial features, add high resolution';
async function aiEnhanceImage(buffer, mime) {
  const W = require('../../lib/webkit');
  const pollkeys = require('../../lib/pollkeys');
  const ext = /png/i.test(mime) ? 'png' : 'jpg';
  const link = await W.upload(buffer, `enh_${Date.now()}.${ext}`, mime || 'image/jpeg');
  const p = encodeURIComponent(ENHANCE_PROMPT);
  const img = encodeURIComponent(link);
  const isPic = (b) => b && b.length > 2000 && ((b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50) || (b.slice(0, 4).toString('latin1') === 'RIFF'));
  const get = async (url, key) => {
    const r = await axios.get(url, { responseType: 'arraybuffer', timeout: 120000, headers: { 'User-Agent': 'ADMIN-MD', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, validateStatus: (st) => st === 200 });
    const b = Buffer.from(r.data);
    if (!isPic(b)) throw new Error('not an image');
    return b;
  };
  const seed = Math.floor(Math.random() * 999999);
  const tries = [];
  for (const model of ['kontext', 'gptimage', 'nanobanana']) {
    tries.push(() => pollkeys.withKey((k) => get(`https://gen.pollinations.ai/image/${p}?model=${model}&image=${img}&seed=${seed}&nologo=true${k ? `&key=${encodeURIComponent(k)}` : ''}`, k)));
  }
  tries.push(() => get(`https://image.pollinations.ai/prompt/${p}?model=kontext&image=${img}&seed=${seed}&nologo=true`, ''));
  let last;
  for (const t of tries) { try { return await t(); } catch (e) { last = e; } }
  throw last || new Error('AI enhance unavailable');
}

// send downloaded items (.download / .tiktok / .instagram)
const BIG_VIDEO = 64 * 1048576;
// the file(s) themselves ARE the reply — no "DOWNLOAD / Downloaded by ADMIN · N items" box around them, and every item
// is sent to WhatsApp at once instead of one after another, so a multi-item link (a slideshow, a thread) lands in one burst.
async function sendItems(sock, from, msg, items) {
  await Promise.all(items.map((it, i) => {
    const opts = {};   // media lands bare — no quoted reply box
    if (it.kind === 'image') return sock.sendMessage(from, { image: { url: it.file } }, opts);
    if (it.kind === 'video' && it.bytes <= BIG_VIDEO) return sock.sendMessage(from, { video: { url: it.file }, mimetype: 'video/mp4', ...(it.gif ? { gifPlayback: true } : {}) }, opts);
    if (it.kind === 'audio') return sock.sendMessage(from, { audio: { url: it.file }, mimetype: 'audio/mpeg' }, opts);
    return sock.sendMessage(from, { document: { url: it.file }, mimetype: it.kind === 'video' ? 'video/mp4' : require('../../lib/downloader').mimeOf(it.file), fileName: path.basename(it.file).replace(/^\d+_/, '') }, opts);
  }));
}

// → true when something was sent
async function downloadTo(sock, msg, from, link, { quietFail = false } = {}) {
  sock.sendMessage(from, { react: { text: '⏬', key: msg.key } }).catch(() => {});
  let job;
  try { job = await fetchMedia(link); }
  catch (e) {
    console.log('[DOWNLOAD] failed:', e.message, (e.details || []).join(' || '));
    sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
    if (!quietFail) {
      const why = e.missingYt
        ? ' ➤ yt-dlp is not installed.\n ➤ In Termux run:\n    pkg install yt-dlp ffmpeg'
        : /not allowed|not valid|Only http|blocked port|login inside|find that website|too big|too long/i.test(e.message)
          ? ` ➤ ${e.message}`
          : ' ➤ I could not get media from that link.\n ➤ It may be private, deleted, or\n    need a login. Try another link.';
      await sock.sendMessage(from, { text: `${frame('⬇️ DOWNLOAD')}\n${why}\n${TOP}` }).catch(() => {});
    }
    return false;
  }
  try {
    await sendItems(sock, from, msg, job.items);
    sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    return true;
  } catch (e) {
    console.log('[DOWNLOAD] send failed:', e.message);
    sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
    if (!quietFail) await sock.sendMessage(from, { text: `${frame('⬇️ DOWNLOAD')}\n ➤ Got the file but could not send it\n    (too big for WhatsApp?).\n${TOP}` }).catch(() => {});
    return false;
  } finally { removeDir(job.dir); }
}

// find lyrics from several free sources
async function findLyrics(query) {
  const clean = (t) => String(t || '').replace(/\r/g, '').trim();
  let dash = query.search(/\s-\s/);
  if (dash < 0) dash = query.indexOf('-');
  let artist = '', title = query;
  if (dash > 0) { artist = query.slice(0, dash).trim(); title = query.slice(dash).replace(/^\s*-\s*/, '').trim(); }
  const H = { 'User-Agent': 'ADMIN-Bot/25 (WhatsApp bot)' };
  if (artist && title) {
    try {
      const r = await axios.get(`https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`, { timeout: 12000 });
      if (clean(r.data?.lyrics)) return { artist, title, text: clean(r.data.lyrics) };
    } catch { /* next source */ }
    try {
      const r = await axios.get(`https://lrclib.net/api/get?artist_name=${encodeURIComponent(artist)}&track_name=${encodeURIComponent(title)}`, { timeout: 12000, headers: H });
      if (clean(r.data?.plainLyrics)) return { artist: r.data.artistName || artist, title: r.data.trackName || title, text: clean(r.data.plainLyrics) };
    } catch { /* next source */ }
  }
  try {                                           // free-text search: ".lyrics blinding lights" works too
    const r = await axios.get(`https://lrclib.net/api/search?q=${encodeURIComponent(query.replace(/\s-\s/g, ' '))}`, { timeout: 12000, headers: H });
    const hit = (r.data || []).find(x => clean(x.plainLyrics));
    if (hit) return { artist: hit.artistName, title: hit.trackName, text: clean(hit.plainLyrics) };
  } catch { /* nothing */ }
  return null;
}

// blur / grayscale: sharp if it is installed, otherwise ffmpeg (sharp often will not build on phones)
async function imageFx(buffer, kind) {
  try {
    const sharp = require('sharp');
    return kind === 'blur' ? await sharp(buffer).blur(10).toBuffer() : await sharp(buffer).grayscale().toBuffer();
  } catch { /* fall through to ffmpeg */ }
  const inF = tmpFile('img'), outF = tmpFile('jpg');
  fs.writeFileSync(inF, buffer);
  try {
    await run('ffmpeg', ['-y', '-i', inF, '-vf', kind === 'blur' ? 'gblur=sigma=12' : 'hue=s=0', '-frames:v', '1', '-q:v', '2', outF], 40000);
    return fs.readFileSync(outF);
  } finally { rm(inF, outF); }
}

// long text → several WhatsApp messages
function splitText(t, max = 3500) {
  const out = []; let cur = '';
  for (const line of String(t).split('\n')) {
    if ((cur + '\n' + line).length > max) { out.push(cur); cur = line; } else cur = cur ? cur + '\n' + line : line;
  }
  if (cur) out.push(cur);
  return out;
}

// ── a voice note → its words as text (used by .stt and by .lyrics on a voice note) ──
async function voiceNoteToText(sock, msg, from, args, src) {
  sock.sendMessage(from, { react: { text: '🎙️', key: msg.key } }).catch(() => {});
  sock.sendPresenceUpdate('composing', from).catch(() => {});
  try {
    const lang = /^[a-z]{2}$/i.test(args[0] || '') ? args[0].toLowerCase() : undefined;
    const buf = await dl(sock, quotedKey(msg, from), src.type, src.mediaMsg);
    const mime = String(src.mediaMsg.mimetype || '');
    const ext = /mp4|video/.test(mime) ? 'mp4' : /mpeg|mp3/.test(mime) ? 'mp3' : /m4a|aac/.test(mime) ? 'm4a' : /wav/.test(mime) ? 'wav' : 'ogg';
    const text = await voiceToText(buf, { ext, language: lang });
    const parts = splitText(text, 3500);
    for (let i = 0; i < parts.length && i < 4; i++)
      await sock.sendMessage(from, { text: i === 0 ? `${frame('🎙️ VOICE → TEXT')}\n${parts[i]}\n${TOP}` : parts[i] }, i === 0 ? { quoted: msg } : undefined);
  } catch (e) {
    console.log('[STT] failed:', e && e.message, e && e.stderr || '');
    await sock.sendMessage(from, { text: e && e.missing ? FFMPEG_MISSING : `${frame('🎙️ VOICE → TEXT')}\n ➤ Could not read that voice message.\n ➤ ${/too big/.test(String(e && e.message)) ? e.message : 'Try again in a moment.'}\n${TOP}` });
  }
}

async function handleMediaCommand(sock, msg, from, senderJid, command, args) {

  switch (command) {

    // ── .sticker — image/video → sticker, sticker → image/video ──
    case 'sticker': {
      const media = await downloadMedia(sock, msg, ['sticker', 'image', 'video']).catch(() => null);
      if (!media)
        return await sock.sendMessage(from, { text: `${frame('🖼️ STICKER')}\n ➤ Send or reply to an image,\n    video or sticker with .sticker\n${TOP}` });

      // sticker → back to image / video (animated stickers become a real mp4)
      if (media.type === 'sticker') {
        try {
          const { stickerToMedia } = require('../../lib/webpanim');
          const out = await stickerToMedia(media.buffer);
          if (out.kind === 'video') await sock.sendMessage(from, { video: out.buffer, gifPlayback: true, caption: '' });
          else await sock.sendMessage(from, { image: out.buffer });
        } catch (e) {
          console.log('[STICKER→MEDIA] failed:', e.message, e.stderr || '');
          await sock.sendMessage(from, { text: e.missing
            ? '❌ ffmpeg is missing. In Termux run: pkg install ffmpeg'
            : '❌ Could not convert that sticker.' });
        }
        break;
      }

      // image → sticker — uses ffmpeg (not sharp), since sharp's native
      // module is unreliable to build on some phones
      if (media.type === 'image') {
        const inF = tmpFile('img'), outF = tmpFile('webp');
        fs.writeFileSync(inF, media.buffer);
        try {
          await run('ffmpeg', ['-y', '-i', inF,
            '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
            '-vcodec', 'libwebp', '-lossless', '0', '-compression_level', '6', '-q:v', '70', '-preset', 'picture',
            '-loop', '0', '-an', outF], 30000);
          await sock.sendMessage(from, { sticker: fs.readFileSync(outF) });
        } catch (e) {
          console.log('[IMAGE→STICKER] ffmpeg failed:', e.message, e.stderr || '');
          await sock.sendMessage(from, { text: e.missing
            ? '❌ ffmpeg is missing. In Termux run: pkg install ffmpeg'
            : '❌ Could not make the sticker.' });
        } finally { rm(inF, outF); }
        break;
      }

      // video → animated sticker (first 8 seconds)
      {
        const inF = tmpFile('mp4'), outF = tmpFile('webp');
        fs.writeFileSync(inF, media.buffer);
        try {
          await run('ffmpeg', ['-y', '-i', inF, '-t', '8', '-an', '-vcodec', 'libwebp',
            '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,fps=15,format=rgba,pad=512:512:-1:-1:color=0x00000000',
            '-loop', '0', '-preset', 'default', '-quality', '60', outF], 120000);
          await sock.sendMessage(from, { sticker: fs.readFileSync(outF) });
        } catch (e) {
          await sock.sendMessage(from, { text: e.missing
            ? '❌ ffmpeg is missing. In Termux run: pkg install ffmpeg'
            : '❌ Could not turn that video into a sticker.' });
        } finally { rm(inF, outF); }
      }
      break;
    }

    // ── .enhance — HD upscale + clean up an image or video ──
    // Tries the strongest recipe first and falls back step by step, so it always returns something.
    case 'enhance': {
      const media = await downloadMedia(sock, msg, ['image', 'video']).catch(() => null);
      if (!media)
        return await sock.sendMessage(from, { text: `${frame('✨ ENHANCE')}\n ➤ Send or reply to an image\n    or video with .enhance\n${TOP}` });
      sock.sendMessage(from, { react: { text: '✨', key: msg.key } }).catch(() => {});
      if (media.type === 'image') {
        const inF = tmpFile('img'), outF = tmpFile('jpg');
        fs.writeFileSync(inF, media.buffer);
        try {
          // 1) AI enhancement with the owner's prompt — sent as a plain picture. 2) if that service is down: the ffmpeg recipes below.
          // the AI redraw first (time-limited); whatever it returns is then ALSO sharpened/upscaled locally below, so the change is always visible
          try {
            const ai = await Promise.race([aiEnhanceImage(media.buffer, (media.mediaMsg && media.mediaMsg.mimetype) || 'image/jpeg'), new Promise((_, rej) => setTimeout(() => rej(new Error('AI took too long')), 45000))]);
            fs.writeFileSync(inF, ai);
          } catch (e) { console.log('[ENHANCE] AI pass unavailable, using the local enhancer:', e.message); }
          const size = await probeSize(inF);
          let W = 0, H = 0, label = 'Sharper, cleaner, richer colour';
          if (size) {
            const long = Math.max(size.w, size.h);
            const factor = long < 1000 ? 3 : long < 2200 ? 2 : 1;                   // small pictures grow the most
            const k = Math.min(factor, 3840 / long);                                // never past 4K
            if (k > 1.05) { W = even(size.w * k); H = even(size.h * k); label = `HD ${W}×${H}`; }
          }
          const sc = W ? `scale=${W}:${H}:flags=lanczos+accurate_rnd+full_chroma_int` : 'scale=iw:ih:flags=lanczos';
          const base = ['-y', '-i', inF, '-vf'];
          const tail = ['-frames:v', '1', '-q:v', '1', outF];
          const recipes = [
            ['ultra',    [...base, `${sc},hqdn3d=1.2:1.2:3:3,unsharp=7:7:1.0:7:7:0.35,cas=0.45,eq=contrast=1.06:saturation=1.14:gamma=1.02`, ...tail], 90000],
            ['strong',   [...base, `${sc},hqdn3d=1.5:1.5:2:2,unsharp=5:5:1.1:5:5:0.0,eq=contrast=1.05:saturation=1.12`, ...tail], 90000],
            ['standard', [...base, `${sc},unsharp=5:5:0.9:5:5:0.0`, ...tail], 60000],
            ['basic',    [...base, 'unsharp=3:3:0.8', ...tail], 40000],
          ];
          await firstThatWorks(recipes, outF);
          await sock.sendMessage(from, { image: fs.readFileSync(outF) });
        } catch (e) {
          console.log('[ENHANCE image] failed:', e.message, e.stderr || '');
          await sock.sendMessage(from, { text: e.missing ? FFMPEG_MISSING : '❌ Could not enhance that image.' });
        } finally { rm(inF, outF); }
      } else {
        const inF = tmpFile('mp4'), outF = tmpFile('mp4');
        fs.writeFileSync(inF, media.buffer);
        try {
          const enc = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-t', '180'];
          const recipes = [
            ['ultra',    ['-y', '-i', inF, '-vf', "hqdn3d=2.5:2:4:4,unsharp=7:7:0.9:7:7:0.35,eq=contrast=1.06:saturation=1.14,scale='min(1920,iw)':-2:flags=lanczos", ...enc, '-preset', 'veryfast', '-crf', '19', outF], 420000],
            ['strong',   ['-y', '-i', inF, '-vf', "hqdn3d=2:2:3:3,unsharp=5:5:1.0:5:5:0.0,eq=contrast=1.06:saturation=1.15,scale='min(1280,iw)':-2:flags=lanczos", ...enc, '-preset', 'veryfast', '-crf', '21', outF], 300000],
            ['basic',    ['-y', '-i', inF, '-vf', "unsharp=3:3:0.8,scale='min(1280,iw)':-2", ...enc, '-preset', 'ultrafast', '-crf', '23', outF], 240000],
          ];
          await firstThatWorks(recipes, outF);
          await sock.sendMessage(from, { video: fs.readFileSync(outF), mimetype: 'video/mp4', caption: `${frame('✨ ENHANCED')}\n ➤ Cleaner, sharper video\n${TOP}` });
        } catch (e) {
          console.log('[ENHANCE video] failed:', e.message, e.stderr || '');
          await sock.sendMessage(from, { text: e.missing ? FFMPEG_MISSING : '❌ Could not enhance that video (it may be too long).' });
        } finally { rm(inF, outF); }
      }
      break;
    }

    // ── .vv — reply to a view-once photo / video / voice note and the bot sends it back as a normal one ──
    // ── .wow — owner only, silent: the same, but it goes to YOUR DM (who sent it, which chat, the time) ──
    // Both live in lib/vvwow.js.
    case 'vv': {
      await require('../../lib/vvwow').vv(sock, msg, from);
      break;
    }
    case 'wow': {
      if (!isOwner(senderJid)) return;                       // silent for everyone else
      await require('../../lib/vvwow').wow(sock, msg, from, senderJid, args);
      break;
    }

    // ── .save — save a STATUS to the owner DM (owner only) ──
    // Open someone's status, reply to it with .save.
    case 'save': {
      if (!isOwner(senderJid)) return;
      const ctx    = msg.message?.extendedTextMessage?.contextInfo;
      const quoted = ctx?.quotedMessage;
      const num1 = (process.env.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
      const ownerJid = num1 ? num1 + '@s.whatsapp.net' : senderJid;
      try { await sock.sendMessage(from, { text: '\u200e', edit: msg.key }); } catch {}   // hide the command by editing it instead of deleting it
      if (!quoted) return;
      const { resolve } = require('../../lib/identity');
      const rawPoster = ctx?.participant || from;
      const poster = await resolve(sock, rawPoster, ctx?.participantAlt);
      const num    = poster.split('@')[0].split(':')[0];
      const info =
`${frame('📥 STATUS · SAVED')}
 ➤ From: +${num}
 ➤ Time: ${new Date().toLocaleString()}
${TOP}`;
      try {
        const text = quoted.conversation || quoted.extendedTextMessage?.text;
        if (text && !quoted.imageMessage && !quoted.videoMessage) {
          await sock.sendMessage(ownerJid, { text: `${info}\n\n${text}` });
          break;
        }
        const type = quoted.videoMessage ? 'video' : (quoted.imageMessage ? 'image' : null);
        if (!type) return;
        const mediaMsg = quoted[type + 'Message'];
        const buffer = await downloadMediaMessage(
          { key: quotedKey(msg, from), message: { [type + 'Message']: mediaMsg } },
          'buffer', {}, { reuploadRequest: sock.updateMediaMessage }
        );
        const cap = mediaMsg.caption ? `${info}\n${mediaMsg.caption}` : info;
        await sock.sendMessage(ownerJid, { [type]: buffer, caption: cap });
      } catch (e) {
        await sock.sendMessage(ownerJid, {
          text: `${frame('❌ SAVE FAILED')}\n ➤ Status from +${num}\n ➤ The bot could not fetch it.\n ➤ It may not have been delivered\n    to this device.\n${TOP}`,
        }).catch(() => {});
      }
      break;
    }

    case 'meme': {
      try {
        const res = await axios.get('https://meme-api.com/gimme', { timeout: 10000 });
        const { url, title } = res.data;
        if (!url) throw new Error('No url');
        await sock.sendMessage(from, { image: { url }, caption: `😂 *${title}*` });
      } catch {
        try {
          const res2 = await axios.get('https://api.imgflip.com/get_memes', { timeout: 10000 });
          const memes = res2.data?.data?.memes || [];
          const meme  = memes[Math.floor(Math.random() * Math.min(memes.length, 50))];
          if (!meme) throw new Error();
          await sock.sendMessage(from, { image: { url: meme.url }, caption: `😂 *${meme.name}*` });
        } catch {
          await sock.sendMessage(from, { text: '❌ Could not fetch meme. Try again.' });
        }
      }
      break;
    }

    // ── .play — searches (or takes a link) and DOWNLOADS the song, sends it as audio ──
    // needs:  pkg install yt-dlp ffmpeg
    case 'play': {
      const query = args.join(' ').trim() || quotedTextOf(msg);
      if (!query) return await sock.sendMessage(from, { text: `${frame('🎵 PLAY')}\n ➤ .play <song name>\n ➤ .play <song link>\n${TOP}` });
      sock.sendMessage(from, { react: { text: '🎵', key: msg.key } }).catch(() => {});
      const isLink = /^https?:\/\//i.test(query);
      if (isLink) { try { await assertPublicUrl(query); } catch (e) { return await sock.sendMessage(from, { text: `${frame('🎵 PLAY')}\n ➤ ${e.message}\n${TOP}` }); } }
      // yt-dlp needs ffmpeg ONLY to re-encode audio to mp3. Detected once and cached: with ffmpeg, mp3 (plays
      // everywhere); without it, the audio is sent in whatever format it was already in (usually m4a/opus/webm —
      // still a normal playable audio file, just not forced into mp3), so .play still works either way.
      if (hasFfmpeg === null) { try { require('child_process').execSync('command -v ffmpeg', { stdio: 'ignore' }); hasFfmpeg = true; } catch { hasFfmpeg = false; } }
      // YouTube periodically throttles/blocks yt-dlp's default client with an HTTP 403 — asking as the Android or
      // iOS client (what the apps themselves present as) usually gets through when the web client is blocked.
      const CLIENTS = '--extractor-args youtube:player_client=android,ios,web'.split(' ');
      const targets = isLink ? [query] : [`ytsearch1:${query}`, `scsearch1:${query}`];
      let sent = false, missing = false, lastErr = '';
      for (const target of targets) {
        const base = tmpFile('x').replace(/\.x$/, '');
        const outFile = hasFfmpeg ? base + '.mp3' : null;
        try {
          const args = ['-q', '--no-warnings', '--no-playlist', '--socket-timeout', '25', '--retries', '2', ...CLIENTS,
            '-f', 'bestaudio/best', '--max-filesize', '60M',
            '--print', '%(title)s||%(uploader)s||%(duration_string)s||%(ext)s', '--no-simulate', '-o', base + '.%(ext)s'];
          if (hasFfmpeg) args.push('-x', '--audio-format', 'mp3', '--audio-quality', '2');
          args.push('--', target);
          const printed = (await run('yt-dlp', args, 300000)).trim().split('\n').pop() || '';
          const [title = query, who = '', dur = '', ext = 'mp3'] = printed.split('||');
          const foundFile = outFile || base + '.' + ext;
          if (!fs.existsSync(foundFile)) throw new Error('no file');
          await sock.sendMessage(from, { text: `${frame('🎵 NOW PLAYING')}\n ➤ ${title}\n${who && who !== 'NA' ? ` ➤ ${who}\n` : ''}${dur && dur !== 'NA' ? ` ➤ ${dur}\n` : ''}${TOP}` });
          await sock.sendMessage(from, { audio: { url: foundFile }, mimetype: hasFfmpeg ? 'audio/mpeg' : mimeOf(foundFile), ptt: false, fileName: `${title.slice(0, 60)}.${hasFfmpeg ? 'mp3' : ext}` });
          sent = true; rm(foundFile);
        } catch (e) {
          lastErr = String(e.message || '');
          console.log('[PLAY] failed on', target.slice(0, 30), ':', lastErr.slice(0, 160));
          if (e.missing) { missing = true; break; }
        } finally { if (outFile) rm(outFile); }
        if (sent) break;
      }
      if (!sent) {
        const blocked = /403|sign in to confirm|not a bot/i.test(lastErr);
        await sock.sendMessage(from, { text: missing
          ? `${frame('🎵 PLAY')}\n ➤ yt-dlp is not installed.\n ➤ In Termux run:\n    pkg install yt-dlp ffmpeg\n${TOP}`
          : blocked
          ? `${frame('🎵 PLAY')}\n ➤ The source blocked this download (anti-bot check).\n ➤ Try again in a bit, or try a direct link instead of a search.\n${TOP}`
          : `${frame('🎵 PLAY')}\n ➤ Could not download that song.\n ➤ Try another name or try again.\n${TOP}` });
      }
      break;
    }

    // ── .stt — reply to a voice note and the bot writes what was said (Groq Whisper large-v3, Pollinations as the backup) ──
    //   .stt         the language is found by itself      .stt ha   tell it the language (en ha yo ig fr ar …)
    case 'stt': case 'transcribe': case 'totext': {
      const src = findAudioSource(msg);
      if (!src) return await sock.sendMessage(from, { text: `${frame('🎙️ VOICE → TEXT')}\n ➤ Reply to a voice note\n    with .stt\n ➤ Tell it the language if you\n    know it:  .stt ha  (Hausa)\n${TOP}` });
      await voiceNoteToText(sock, msg, from, args, src);
      break;
    }

    // ── .vt — reply to a voice note: it is written out AND translated, in one step ──
    //   .vt            → English        .vt fr / .vt french / .vt hausa / .vt to yoruba
    case 'vt': case 'vtranslate': case 'voicetranslate': {
      const src = findAudioSource(msg);
      if (!src) return await sock.sendMessage(from, { text: `${frame('🎙️ VOICE → TRANSLATE')}\n ➤ Reply to a voice note\n    with .vt  (English)\n ➤ Or pick a language:\n    .vt fr   .vt hausa   .vt yo\n${TOP}` });
      const { translateText, LANGS } = require('../tools/index');
      const word = (args.filter((a) => a.toLowerCase() !== 'to')[0] || 'english').toLowerCase();
      const target = LANGS[word] || (/^[a-z]{2}$/.test(word) ? word : null);
      if (!target) return await sock.sendMessage(from, { text: `${frame('🎙️ VOICE → TRANSLATE')}\n ➤ I do not know the language\n    "${word.slice(0, 20)}". Try .vt fr or .vt hausa\n${TOP}` });
      sock.sendMessage(from, { react: { text: '🎙️', key: msg.key } }).catch(() => {});
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      try {
        const buf = await dl(sock, quotedKey(msg, from), src.type, src.mediaMsg);
        const mime = String(src.mediaMsg.mimetype || '');
        const ext = /mp4|video/.test(mime) ? 'mp4' : /mpeg|mp3/.test(mime) ? 'mp3' : /m4a|aac/.test(mime) ? 'm4a' : /wav/.test(mime) ? 'wav' : 'ogg';
        const said = await voiceToText(buf, { ext });
        const tr = await translateText(said.slice(0, 4000), target);
        const out = tr ? tr.text : null;
        const body = out
          ? `🗣️ *Said:*\n${said}\n\n🌍 *${word.length > 2 ? word[0].toUpperCase() + word.slice(1) : word.toUpperCase()}:*\n${out}`
          : `🗣️ *Said:*\n${said}\n\n⚠️ Could not translate it right now.`;
        const parts = splitText(body, 3500);
        for (let i = 0; i < parts.length && i < 4; i++)
          await sock.sendMessage(from, { text: i === 0 ? `${frame('🎙️ VOICE → TRANSLATE')}\n${parts[i]}\n${TOP}` : parts[i] }, i === 0 ? { quoted: msg } : undefined);
      } catch (e) {
        console.log('[VT] failed:', e && e.message);
        await sock.sendMessage(from, { text: e && e.missing ? FFMPEG_MISSING : `${frame('🎙️ VOICE → TRANSLATE')}\n ➤ Could not read that voice message.\n ➤ Try again in a moment.\n${TOP}` });
      }
      break;
    }

    // ── .lyrics / .lyrics ──
    //   (reply to a voice message) .lyrics      → the voice message written out as TEXT
    //   (reply to a voice message) .lyrics ha   → same, telling it the language (en ha fr yo ig ar …)
    //   .lyrics artist - song                  → song lyrics     (.lyrics song name also works)
    case 'lyrics': {
      const src = findAudioSource(msg);
      if (src) { await voiceNoteToText(sock, msg, from, args, src); break; }
      const query = args.join(' ').trim();
      if (!query) return await sock.sendMessage(from, { text: `${frame('🎤 LYRIC')}\n ➤ Reply to a voice message\n    with .lyrics → text\n ➤ .lyrics Drake - Gods Plan\n ➤ .lyrics blinding lights\n${TOP}` });
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const found = await findLyrics(query).catch(() => null);
      if (!found) return await sock.sendMessage(from, { text: `❌ Lyrics not found for *${query.slice(0, 80)}*.\n\nCheck the spelling, or try *.lyrics artist - song*.` });
      const parts = splitText(found.text, 3500);
      for (let i = 0; i < parts.length; i++) {
        await sock.sendMessage(from, { text: i === 0 ? `🎤 *${found.title}* — ${found.artist}\n\n${parts[i]}` : parts[i] });
      }
      break;
    }

    // ── .download <link> — video or picture from ANY website / app link ──
    //   .download https://…      or reply to a message that contains a link with .download
    case 'download': {
      const link = extractUrl(args.join(' ')) || extractUrl(quotedTextOf(msg));
      if (!link) return await sock.sendMessage(from, { text: `${frame('⬇️ DOWNLOAD')}\n ➤ .download <link>\n ➤ Or reply to a message with\n    a link and send .download\n ➤ TikTok, Instagram, YouTube,\n    Facebook, X, Pinterest,\n    Reddit, direct file links…\n${TOP}` });
      await downloadTo(sock, msg, from, link);
      break;
    }

    case 'tiktok': {
      const link = extractUrl(args.join(' ')) || extractUrl(quotedTextOf(msg));
      if (!link) return await sock.sendMessage(from, { text: '📱 Example: *.tiktok <tiktok url>*' });
      await downloadTo(sock, msg, from, link);
      break;
    }

    case 'instagram': {
      const url = extractUrl(args.join(' ')) || extractUrl(quotedTextOf(msg));
      if (!url) return await sock.sendMessage(from, { text: '📸 Example: *.instagram <instagram url>*' });
      if (await downloadTo(sock, msg, from, url, { quietFail: true })) break;
      try {                                                      // couldn't download → at least show the preview
        const res = await axios.get(`https://api.instagram.com/oembed/?url=${encodeURIComponent(url)}`, { timeout: 10000 });
        const { title, author_name, thumbnail_url } = res.data;
        if (thumbnail_url) {
          await sock.sendMessage(from, { image: { url: thumbnail_url }, caption: `📸 *Instagram Post*\n\n👤 ${author_name || 'Unknown'}\n📝 ${title || 'No caption'}\n\n🔗 ${url}` });
        } else {
          await sock.sendMessage(from, { text: `📸 *Instagram Post*\n\n👤 ${author_name || 'Unknown'}\n\n🔗 ${url}` });
        }
      } catch {
        await sock.sendMessage(from, { text: `📸 Could not download that post (private or login needed).\n\n🔗 ${url}` });
      }
      break;
    }

    // ── .dp — profile picture ──
    //   in a GROUP:      .dp  → the group's picture      |  reply / @tag / number → that member's picture
    //   in a PRIVATE chat: .dp → that person's picture   |  .dp <number> → any number's picture
    case 'dp': {
      const isGroup = from.endsWith('@g.us');
      const { resolveTarget } = require('../../lib/target');
      let meta = null;
      if (isGroup) meta = await require('../../lib/groupUtil').getMeta(sock, from).catch(() => null);
      // a number typed with spaces or dashes ("+234 810 396 0188") arrives as SEVERAL args — join them back into one number
      const joined = args.join('').replace(/[\s\-()]/g, '');
      const typedNumber = /^\+?\d{7,15}$/.test(joined) ? joined.replace(/^\+/, '') : '';
      let t = await resolveTarget(sock, msg, typedNumber ? [typedNumber] : args, { groupMetadata: meta, dmFallback: !isGroup && !typedNumber, from }).catch(() => null);
      if (!t && typedNumber) t = { jid: typedNumber + '@s.whatsapp.net', number: typedNumber };
      const forGroup = isGroup && !t;
      const hasTarget = !!(t && (t.jid || t.mention || t.participantId));
      // the chat's own picture is only a fallback when NO person was asked for — never when a number/reply/tag was given
      // (that fallback is what showed the owner's OWN picture for every number whose picture could not be fetched)
      const ids = forGroup ? [from] : [...new Set([t && t.jid, t && t.mention, t && t.participantId, !isGroup && !hasTarget && from].filter(x => typeof x === 'string' && x.includes('@')))];
      if (!ids.length) return await sock.sendMessage(from, { text: `${frame('🖼️ DP')}\n ➤ .dp → this chat's picture\n ➤ .dp <number> / reply / @tag\n${TOP}` });
      let url = null;
      for (const id of ids) {
        for (const kind of ['image', 'preview']) {
          try { url = await sock.profilePictureUrl(id, kind, 15000); } catch { url = null; }
          if (url) break;
        }
        if (url) break;
      }
      if (!url) return await sock.sendMessage(from, { text: `${frame('🖼️ DP')}\n ➤ No picture found.\n ➤ ${forGroup ? 'The group has no picture.' : 'They have none, or their privacy hides it.'}\n${TOP}` });
      try {
        const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 20000, headers: { 'User-Agent': UA } });
        const who = forGroup ? (meta && meta.subject ? meta.subject : 'Group') : (t && t.number ? '+' + t.number : (!isGroup ? 'Private chat' : 'Member'));
        await sock.sendMessage(from, { image: Buffer.from(res.data), caption: `🖼️ ${who}` }, { quoted: msg });
      } catch (e) {
        console.log('[DP] download failed:', e.message);
        await sock.sendMessage(from, { text: '❌ Found the picture but could not download it. Try again.' });
      }
      break;
    }

    case 'blur': {
      const media = await downloadMedia(sock, msg, ['image']).catch(() => null);
      if (!media) return await sock.sendMessage(from, { text: '🖼️ Send or quote an image with *.blur*' });
      try {
        const result = await imageFx(media.buffer, 'blur');
        await sock.sendMessage(from, { image: result, caption: '🌫️ *Blurred by ADMIN*' });
      } catch (e) {
        await sock.sendMessage(from, { text: e && e.missing ? FFMPEG_MISSING : '❌ Image blur failed.' });
      }
      break;
    }

    case 'gray': {
      const media = await downloadMedia(sock, msg, ['image']).catch(() => null);
      if (!media) return await sock.sendMessage(from, { text: '🖼️ Send or quote an image with *.gray*' });
      try {
        const result = await imageFx(media.buffer, 'gray');
        await sock.sendMessage(from, { image: result, caption: '⬛ *Grayscale by ADMIN*' });
      } catch (e) {
        await sock.sendMessage(from, { text: e && e.missing ? FFMPEG_MISSING : '❌ Grayscale failed.' });
      }
      break;
    }

    // ── .girlvideo / .girlpic — a random file from your Google Drive folder (anyone can use it in public mode) ──
    case 'girlvideo':
    case 'girlvid':
    case 'girlpic': {
      const isVid = command === 'girlvideo' || command === 'girlvid';
      const apiKey = (process.env.GDRIVE_API_KEY || '').trim();
      // ONE key + ONE folder: .girlvideo looks only for videos in it, .girlpic only for pictures, and either picks a random one
      const folderId = (process.env.GDRIVE_FOLDER_ID || (isVid ? process.env.GDRIVE_VIDEO_FOLDER_ID : process.env.GDRIVE_PIC_FOLDER_ID) || '').trim();
      if (!apiKey || !folderId) {
        return await sock.sendMessage(from, { text: `${frame(isVid ? '🎬 GIRL VIDEO' : '🖼️ GIRL PIC')}\n ➤ Set GDRIVE_API_KEY and GDRIVE_FOLDER_ID in .env\n ➤ The folder must be shared as "Anyone with the link"\n${TOP}` });
      }
      sock.sendMessage(from, { react: { text: isVid ? '🎬' : '🖼️', key: msg.key } }).catch(() => {});
      try {
        const f = await fetchDriveRandom(folderId, apiKey, isVid ? 'video' : 'image');
        if (isVid) {
          if (f.buffer.length <= 64 * 1048576) await sock.sendMessage(from, { video: f.buffer, mimetype: f.mimeType });
          else await sock.sendMessage(from, { document: f.buffer, mimetype: f.mimeType, fileName: f.name });
        } else {
          await sock.sendMessage(from, { image: f.buffer, mimetype: f.mimeType });
        }
      } catch (e) {
        const why = e.response ? `Google Drive HTTP ${e.response.status}` : e.message;
        await sock.sendMessage(from, { text: `❌ Drive fetch failed.\n${why}\n\nMost common cause: the Drive API is not enabled for this key's Google Cloud project — enable it at console.cloud.google.com → APIs & Services → Library → "Google Drive API" → Enable.` });
      }
      break;
    }

    default: break;
  }
}

module.exports = { handleMediaCommand, downloadTo, sendItems };
