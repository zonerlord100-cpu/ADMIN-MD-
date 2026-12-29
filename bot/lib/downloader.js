// lib/downloader.js — .download engine: gets the video(s) / picture(s) behind ANY link.
//
// Tries, in order:
//   1. direct file link (.jpg .png .mp4 …)                       → plain download
//   2. yt-dlp   (YouTube, TikTok, Instagram, Facebook, X/Twitter, Reddit, Pinterest,
//                Snapchat, Vimeo, Likee, Threads … 1000+ sites)
//   3. gallery-dl (picture sites) — only if you installed it
//   4. TikTok helper API (slideshows / when yt-dlp is blocked)
//   5. any other file link (pdf, zip, apk, docx, xlsx, txt …)      → sent as a document
//   6. the page itself: its og:video / og:image / <video> / <img> tags, JSON video links,
//      and HLS streams (.m3u8 → mp4 with ffmpeg)
//
// Safe by design: every address is checked (lib/safeurl.js), size and time are capped,
// files live in a private temp folder that is always removed afterwards.
// Needs (Termux):  pkg install yt-dlp ffmpeg      optional: pip install gallery-dl
'use strict';
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const axios = require('axios');
const { run } = require('./tools');
const { assertPublicUrl, safeGet, UA } = require('./safeurl');

const MAX_MB   = parseInt(process.env.MAX_DOWNLOAD_MB, 10) || 80;
const MAX_HEIGHT = parseInt(process.env.DOWNLOAD_MAX_HEIGHT, 10) || 720;   // lower = noticeably faster fetch + convert; raise for quality
const MAX_BYTES = MAX_MB * 1048576;
const MAX_ITEMS = 10;
const COOKIES  = process.env.YTDLP_COOKIES || '';        // optional path to a cookies.txt (for private / age-gated links)

const IMG = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif', 'tiff']);
const VID = new Set(['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', '3gp', 'flv', 'ts']);
const AUD = new Set(['mp3', 'm4a', 'ogg', 'opus', 'wav', 'aac', 'flac']);
const DOC = new Set(['pdf', 'zip', 'rar', '7z', 'tar', 'gz', 'apk', 'xapk', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'txt', 'csv', 'json', 'epub', 'mobi', 'odt', 'ods', 'rtf', 'srt', 'vcf', 'exe', 'msi', 'iso']);
const DOC_MIME = { pdf: 'application/pdf', zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed', apk: 'application/vnd.android.package-archive', xapk: 'application/octet-stream', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', txt: 'text/plain', csv: 'text/csv', json: 'application/json', epub: 'application/epub+zip' };
const mimeOf = (file) => DOC_MIME[path.extname(String(file)).slice(1).toLowerCase()] || 'application/octet-stream';
const extOf = (p) => path.extname(String(p).split('?')[0]).slice(1).toLowerCase();
const kindOf = (ext) => IMG.has(ext) ? 'image' : VID.has(ext) ? 'video' : AUD.has(ext) ? 'audio' : 'file';
const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' };

function makeDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'admin_dl_')); }
function removeDir(d) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
const sniff = (b) => {                                       // what is this file REALLY (not what the server claims)
  if (!b || b.length < 12) return null;
  const h = b.subarray(0, 16);
  if (h[0] === 0xFF && h[1] === 0xD8) return 'jpg';
  if (h.slice(0, 8).toString('latin1') === '\x89PNG\r\n\x1a\n') return 'png';
  if (h.slice(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (h.slice(0, 4).toString('latin1') === 'RIFF' && h.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (h.slice(4, 8).toString('latin1') === 'ftyp') return /qt/.test(h.slice(8, 12).toString('latin1')) ? 'mov' : (/avif|avis/.test(h.slice(8, 12).toString('latin1')) ? 'avif' : 'mp4');
  if (h[0] === 0x1A && h[1] === 0x45 && h[2] === 0xDF && h[3] === 0xA3) return 'webm';
  if (h.slice(0, 3).toString('latin1') === 'ID3' || (h[0] === 0xFF && (h[1] & 0xE0) === 0xE0)) return 'mp3';
  if (h.slice(0, 4).toString('latin1') === 'OggS') return 'ogg';
  return null;
};

async function saveBuffer(dir, name, buffer, hintExt) {
  const real = sniff(buffer);
  if (!real) throw new Error('not a media file');             // an HTML error page, a script, anything else → refused
  const f = path.join(dir, `${name}.${real || hintExt || 'bin'}`);
  fs.writeFileSync(f, buffer);
  return f;
}

// a document (pdf / zip / apk …): never an HTML page, never a script
async function saveDoc(dir, name, buffer, ext) {
  if (!buffer || buffer.length < 20) throw new Error('empty file');
  const head = buffer.subarray(0, 512).toString('latin1').trimStart().toLowerCase();
  if (/^(<!doctype html|<html|<head|<body|<\?xml|<script)/.test(head)) throw new Error('that is a web page, not a file');
  const f = path.join(dir, `${name}.${ext || 'bin'}`);
  fs.writeFileSync(f, buffer);
  return f;
}
const docExtFrom = (url, contentType, buffer) => {
  const fromUrl = extOf(new URL(url).pathname);
  if (DOC.has(fromUrl)) return fromUrl;
  const h = buffer.subarray(0, 8);
  if (h.subarray(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (h[0] === 0x50 && h[1] === 0x4B && h[2] === 0x03 && h[3] === 0x04) return 'zip';
  if (h.subarray(0, 4).toString('latin1') === 'Rar!') return 'rar';
  if (h[0] === 0x37 && h[1] === 0x7A && h[2] === 0xBC && h[3] === 0xAF) return '7z';
  const byType = { 'application/pdf': 'pdf', 'application/zip': 'zip', 'application/vnd.android.package-archive': 'apk', 'application/x-rar-compressed': 'rar', 'text/plain': 'txt', 'text/csv': 'csv', 'application/json': 'json' };
  return byType[contentType] || null;
};

function listFiles(dir) {
  return fs.readdirSync(dir)
    .filter(f => !/\.(part|ytdl|json|txt|tmp|description|vtt|srt)$/i.test(f))
    .map(f => path.join(dir, f))
    .filter(f => { try { return fs.statSync(f).isFile() && fs.statSync(f).size > 1000; } catch { return false; } })
    .sort();
}

// ── 1. direct file ──
async function viaDirect(url, dir) {
  const ext = extOf(new URL(url).pathname);
  const isMedia = IMG.has(ext) || VID.has(ext) || AUD.has(ext);
  if (!(isMedia || DOC.has(ext))) return null;
  const r = await safeGet(url, { maxBytes: MAX_BYTES });
  if (isMedia) return [await saveBuffer(dir, '01_file', r.buffer, MIME_EXT[r.contentType] || ext)];
  return [await saveDoc(dir, '01_' + path.basename(new URL(url).pathname, '.' + ext).replace(/[^\w.-]+/g, '_').slice(0, 50), r.buffer, ext)];
}

// ── 1b. any other file link (download.php?id=… style): fine as long as it is not a web page ──
async function viaFile(url, dir) {
  const r = await safeGet(url, { maxBytes: MAX_BYTES });
  if (/text\/html|application\/xhtml/.test(r.contentType || '')) return null;
  const real = sniff(r.buffer);
  if (real) return [await saveBuffer(dir, '01_file', r.buffer, real)];
  const ext = docExtFrom(r.finalUrl || url, r.contentType, r.buffer);
  if (!ext) return null;
  return [await saveDoc(dir, '01_file', r.buffer, ext)];
}

// ── 2. yt-dlp ──
let hasAria2 = null;
async function viaYtDlp(url, dir) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  const single = /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|twitch\.tv)$/.test(host);
  const args = [
    '-q', '--no-warnings', '--no-mtime', '--restrict-filenames', '--socket-timeout', '15', '--retries', '1', '--concurrent-fragments', '4',
    single ? '--no-playlist' : '--yes-playlist', '--playlist-end', String(MAX_ITEMS),
    '--max-filesize', `${MAX_MB}M`,
    '--extractor-args', 'youtube:player_client=android,ios,web',   // bypasses YouTube's 403 bot-check more often than the default client
    '-f', `bv*[vcodec^=avc1][height<=${MAX_HEIGHT}]+ba[ext=m4a]/b[ext=mp4][height<=${MAX_HEIGHT}]/bv*[height<=${MAX_HEIGHT}]+ba/b[height<=${MAX_HEIGHT}]/b`,
    '--merge-output-format', 'mp4',
    '-o', path.join(dir, '%(autonumber)02d_%(id).40s.%(ext)s'),
  ];
  if (COOKIES && fs.existsSync(COOKIES)) args.push('--cookies', COOKIES);
  // aria2c downloads a file over several parallel connections at once — noticeably faster than yt-dlp's own
  // downloader on a big video — used automatically whenever it is installed (`pkg install aria2`); harmless if not.
  if (hasAria2 === null) { try { require('child_process').execSync('command -v aria2c', { stdio: 'ignore' }); hasAria2 = true; } catch { hasAria2 = false; } }
  if (hasAria2) args.push('--downloader', 'aria2c', '--downloader-args', 'aria2c:-x 8 -s 8 -k 1M');
  args.push('--', url);
  await run('yt-dlp', args, 420000);
  const files = listFiles(dir);
  return files.length ? files : null;
}

// ── 3. gallery-dl (optional) ──
async function viaGalleryDl(url, dir) {
  const args = ['-q', '--range', `1-${MAX_ITEMS}`, '-D', dir];
  if (COOKIES && fs.existsSync(COOKIES)) args.push('--cookies', COOKIES);
  args.push(url);
  await run('gallery-dl', args, 240000);
  const files = listFiles(dir);
  return files.length ? files : null;
}

// ── 4. TikTok helper ──
async function viaTikTok(url, dir) {
  const host = new URL(url).hostname;
  if (!/tiktok\.com$/.test(host)) return null;
  const res = await axios.get(`https://tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`, { timeout: 20000, headers: { 'User-Agent': UA } });
  const d = res.data && res.data.data;
  if (!d) return null;
  const urls = Array.isArray(d.images) && d.images.length ? d.images.slice(0, MAX_ITEMS) : [d.hdplay || d.play].filter(Boolean);
  const out = await Promise.all(urls.map(async (u, i) => {
    const r = await safeGet(u, { maxBytes: MAX_BYTES });
    return saveBuffer(dir, String(i + 1).padStart(2, '0') + '_tt', r.buffer);
  }));
  return out.length ? out : null;
}

// ── 5. the page's own media tags ──
function metaUrls(html, base) {
  const vids = [], imgs = [];
  const add = (arr, u) => { try { const a = new URL(u.replace(/&amp;/g, '&'), base).href; if (!arr.includes(a)) arr.push(a); } catch {} };
  const metaRe = /<meta[^>]+(?:property|name)=["']([^"']+)["'][^>]*content=["']([^"']+)["'][^>]*>|<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = metaRe.exec(html))) {
    const key = (m[1] || m[4] || '').toLowerCase(), val = m[2] || m[3];
    if (/^(og:video(:secure_url|:url)?|twitter:player:stream)$/.test(key)) add(vids, val);
    else if (/^(og:image(:secure_url|:url)?|twitter:image(:src)?)$/.test(key)) add(imgs, val);
  }
  const srcRe = /<(?:video|source)[^>]+src=["']([^"']+\.(?:mp4|webm|mov)[^"']*)["']/gi;
  while ((m = srcRe.exec(html))) add(vids, m[1]);
  return { vids: vids.slice(0, 3), imgs: imgs.slice(0, 5) };
}
// video links hidden in scripts / JSON:  "contentUrl":"https:\/\/…mp4"   file:"…m3u8"
function scanScripts(html) {
  const text = String(html).replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
  const pick = (re) => [...new Set([...text.matchAll(re)].map(m => m[0]))];
  const mp4 = pick(/https?:\/\/[^"'\s<>\\]+?\.(?:mp4|webm|mov)(?:\?[^"'\s<>\\]*)?/gi);
  const hls = pick(/https?:\/\/[^"'\s<>\\]+?\.m3u8(?:\?[^"'\s<>\\]*)?/gi);
  return { mp4: mp4.slice(0, 3), hls: hls.slice(0, 2) };
}

// HLS stream → one mp4 (ffmpeg only follows http/https; capped at 15 minutes and the size limit)
async function hlsToMp4(streamUrl, dir, n) {
  await assertPublicUrl(streamUrl);
  const out = path.join(dir, String(n).padStart(2, '0') + '_hls.mp4');
  await run('ffmpeg', ['-y', '-protocol_whitelist', 'http,https,tcp,tls,crypto', '-user_agent', UA,
    '-i', streamUrl, '-t', '900', '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', '-fs', String(MAX_BYTES), out], 420000);
  return out;
}
async function viaHls(url, dir) {
  if (!/\.m3u8(\?|$)/i.test(new URL(url).pathname + new URL(url).search)) return null;
  return [await hlsToMp4(url, dir, 1)];
}

async function viaPage(url, dir) {
  const page = await safeGet(url, { maxBytes: 3 * 1048576, asText: true, headers: { Accept: 'text/html,*/*' } });
  if (!/html|xml|text|json|javascript/.test(page.contentType || 'text/html')) return null;
  const { vids, imgs } = metaUrls(page.text || '', page.finalUrl);
  const scripts = scanScripts(page.text || '');
  for (const u of scripts.mp4) if (!vids.includes(u) && vids.length < 4) vids.push(u);
  const out = [];
  for (const [list, tag] of [[vids, 'v'], [imgs, 'i']]) {
    for (const u of list) {
      if (out.length >= MAX_ITEMS) break;
      try {
        const r = await safeGet(u, { maxBytes: MAX_BYTES });
        out.push(await saveBuffer(dir, String(out.length + 1).padStart(2, '0') + '_' + tag, r.buffer));
      } catch { /* try the next one */ }
    }
    if (out.length && tag === 'v') break;                    // a video was found — that is the post
  }
  if (!out.length) {                                           // no plain video → try a streaming (HLS) link
    for (const h of scripts.hls) {
      try { out.push(await hlsToMp4(h, dir, 1)); break; } catch (e) { console.log('[DOWNLOAD] hls failed:', String(e.message).split('\n')[0]); }
    }
  }
  return out.length ? out : null;
}

// make sure WhatsApp can play it: h264 + aac mp4;  gif → mp4;  webp/avif/heic → jpg
async function makeSendable(file) {
  const ext = extOf(file), kind = kindOf(ext);
  const out = (e) => file.replace(/\.[^.]+$/, '') + '_w.' + e;
  try {
    if (kind === 'image' && !['jpg', 'jpeg', 'png'].includes(ext) && ext !== 'gif') {
      const o = out('jpg'); await run('ffmpeg', ['-y', '-i', file, '-frames:v', '1', '-q:v', '2', o], 60000); return { file: o, kind: 'image' };
    }
    if (ext === 'gif') {
      const o = out('mp4');
      await run('ffmpeg', ['-y', '-i', file, '-movflags', '+faststart', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-preset', 'veryfast', '-an', o], 120000);
      return { file: o, kind: 'video', gif: true };
    }
    if (kind === 'video') {
      let vc = '', ac = '';
      try {
        vc = (await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file], 20000)).trim();
        ac = (await run('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file], 20000)).trim();
      } catch { /* ffprobe missing → just try to send */ return { file, kind: 'video' }; }
      if (ext === 'mp4' && vc === 'h264' && (!ac || ac === 'aac')) return { file, kind: 'video' };
      const o = out('mp4');
      const v = vc === 'h264'
        ? ['-c:v', 'copy']
        : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2'];
      await run('ffmpeg', ['-y', '-i', file, ...v, '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', o], 420000);
      return { file: o, kind: 'video' };
    }
  } catch (e) { console.log('[DOWNLOAD] convert failed:', e.message, e.stderr || ''); }
  return { file, kind };
}

// → { dir, items: [{ file, kind, gif?, bytes }] }   caller MUST call removeDir(dir)
async function fetchMedia(link) {
  const u = await assertPublicUrl(link);
  const url = u.href;
  const dir = makeDir();
  const errors = [];
  const methods = [
    ['direct', viaDirect], ['hls', viaHls], ['yt-dlp', viaYtDlp], ['gallery-dl', viaGalleryDl], ['tiktok', viaTikTok], ['file', viaFile], ['page', viaPage],
  ];
  let missingYt = false;
  try {
    for (const [name, fn] of methods) {
      try {
        const files = await fn(url, dir);
        if (files && files.length) {
          const items = [];
          let total = 0;
          for (const f of files.slice(0, MAX_ITEMS)) {
            const s = await makeSendable(f);
            const bytes = fs.statSync(s.file).size;
            total += bytes;
            if (total > MAX_BYTES * 1.5) break;
            items.push({ ...s, bytes });
          }
          if (items.length) return { dir, items, via: name };
        }
      } catch (e) {
        if (e.missing && name === 'yt-dlp') missingYt = true;
        if (!e.missing) errors.push(`${name}: ${String(e.message).split('\n')[0].slice(0, 80)}${e.stderr ? ' | ' + String(e.stderr).trim().split('\n').pop().slice(0, 100) : ''}`);
        // a failed method must not leave half files behind for the next one
        for (const f of fs.readdirSync(dir)) if (/\.(part|ytdl)$/i.test(f)) { try { fs.unlinkSync(path.join(dir, f)); } catch {} }
      }
    }
  } catch (e) { removeDir(dir); throw e; }
  removeDir(dir);
  const err = new Error(missingYt ? 'yt-dlp is not installed' : 'nothing could be downloaded from that link');
  err.missingYt = missingYt; err.details = errors;
  throw err;
}


// ── text search → pick ONE result → download it (no API key: yt-dlp's own search prefix talks to the site directly) ──
// SEARCH_SOURCE in .env picks which site: "youtube" (default), "soundcloud" (audio search), or a bare "ytsearch"-style
// prefix for any other site yt-dlp supports search on.
const SEARCH_PREFIX = { youtube: 'ytsearch', soundcloud: 'scsearch' };
async function searchOne(query, pool = 6) {
  const src = String(process.env.SEARCH_SOURCE || 'youtube').toLowerCase();
  const prefix = SEARCH_PREFIX[src] || src;
  const dir = makeDir();
  try {
    const args = ['-q', '--no-warnings', '--no-mtime', '--restrict-filenames', '--max-filesize', `${MAX_MB}M`,
      '--extractor-args', 'youtube:player_client=android,ios,web',
      '-f', `bv*[vcodec^=avc1][height<=${MAX_HEIGHT}]+ba[ext=m4a]/b[ext=mp4][height<=${MAX_HEIGHT}]/b`,
      '--merge-output-format', 'mp4', '--playlist-items', `1-${pool}`,
      '-o', path.join(dir, '%(autonumber)02d_%(id).40s.%(ext)s'), '--', `${prefix}${pool}:${query}`];
    await run('yt-dlp', args, 420000);
    const files = listFiles(dir);
    if (!files.length) { removeDir(dir); return null; }
    const pick = files[Math.floor(Math.random() * files.length)];
    const s = await makeSendable(pick);
    const bytes = fs.statSync(s.file).size;
    for (const f of files) if (f !== pick) { try { fs.unlinkSync(f); } catch { /* cleanup only */ } }
    return { dir, items: [{ ...s, bytes }] };
  } catch (e) { removeDir(dir); throw e; }
}
module.exports = { fetchMedia, searchOne, removeDir, extOf, kindOf, sniff, metaUrls, scanScripts, mimeOf, MAX_MB };
