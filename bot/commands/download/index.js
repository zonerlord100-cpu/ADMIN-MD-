// commands/download/index.js — DOWNLOAD group (v26)
//   .facebook .twitter .apk .mediafire .gitclone .pinterest .anime .video
// (.download / .tiktok / .instagram / .play already existed; .download, .alldownload → .download, .song → .play)
'use strict';
const fs   = require('fs');
const path = require('path');
const { frame, TOP } = require('../../lib/style');
const { run, tmpFile, rm } = require('../../lib/tools');
const W = require('../../lib/webkit');
const { downloadTo } = require('../media/index');


const MAX_MB = parseInt(process.env.MAX_DOWNLOAD_MB, 10) || 80;
const MAX_BYTES = MAX_MB * 1048576;

const say = (sock, from, title, lines) => sock.sendMessage(from, { text: `${frame(title)}\n${[].concat(lines).join('\n')}\n${TOP}` });
const react = (sock, from, msg, e) => sock.sendMessage(from, { react: { text: e, key: msg.key } }).catch(() => {});
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };
const mb = (b) => (b / 1048576).toFixed(1) + ' MB';

// ── GitHub ──
const GH_HEAD = () => ({ Accept: 'application/vnd.github+json', ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) });
function parseRepo(link) {
  const u = new URL(link);
  if (!/(^|\.)github\.com$/i.test(u.hostname)) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0], repo = parts[1].replace(/\.git$/i, '');
  let branch = null;
  if (parts[2] === 'tree' && parts[3]) branch = decodeURIComponent(parts.slice(3).join('/'));
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return null;
  return { owner, repo, branch };
}

// ── APK: Aptoide's public search ──
async function findApk(name) {
  const j = await W.getJson('https://ws75.aptoide.com/api/7/apps/search', { params: { query: name, limit: 5, trusted: 'true' } });
  const list = (j && j.datalist && j.datalist.list) || [];
  return list.filter(a => a && a.file && a.file.path);
}

// ── MediaFire: the page holds the real link ──
async function mediafireLink(pageUrl) {
  const page = await W.safeGet(pageUrl, { maxBytes: 3 * 1048576, asText: true, headers: { Accept: 'text/html' } });
  const html = page.text || '';
  const m = html.match(/href="(https?:\/\/download[^"]+mediafire\.com[^"]+)"/i) || html.match(/data-scrambled-url="([^"]+)"/i) || html.match(/aria-label="Download file"[^>]*href="([^"]+)"/i);
  if (!m) return null;
  let link = m[1].replace(/&amp;/g, '&');
  if (!/^https?:/i.test(link)) { try { link = Buffer.from(link, 'base64').toString('utf8'); } catch { return null; } }
  const name = (html.match(/<div class="filename">([^<]+)</i) || html.match(/<title>([^<|]+)/i) || [])[1];
  return { link, name: name ? W.esc(name).replace(/[\\/:*?"<>|]+/g, '_') : null };
}

// ── YouTube video (.video) ──
async function ytVideo(target, outBase) {
  const printed = (await run('yt-dlp', [
    '-q', '--no-warnings', '--no-playlist', '--socket-timeout', '25', '--retries', '2',
    '-f', 'bv*[vcodec^=avc1][height<=480]+ba[ext=m4a]/b[ext=mp4][height<=480]/bv*[height<=480]+ba/b[height<=480]/b',
    '--merge-output-format', 'mp4', '--max-filesize', `${Math.min(MAX_MB, 60)}M`,
    '--print', '%(title)s||%(uploader)s||%(duration_string)s', '--no-simulate',
    '-o', outBase + '.%(ext)s', '--', target,
  ], 420000)).trim().split('\n').pop() || '';
  return printed;
}

async function handleDownloadCommand(sock, msg, from, senderJid, command, args) {
  const q = W.queryOf(args, msg);
  const link = W.extractUrl(q);

  switch (command) {

    case 'facebook':
    case 'twitter': {
      const label = command === 'facebook' ? 'Facebook' : 'X / Twitter';
      const okHost = command === 'facebook' ? /(^|\.)(facebook\.com|fb\.watch|fb\.com)$/ : /(^|\.)(twitter\.com|x\.com|t\.co)$/;
      if (!link) return say(sock, from, `⬇️ ${label.toUpperCase()}`, [` ➤ .${command} <${label} link>`, ' ➤ Or reply to a message that has', '    the link and send the command']);
      if (!okHost.test(hostOf(link))) return say(sock, from, `⬇️ ${label.toUpperCase()}`, [` ➤ That is not a ${label} link.`, ' ➤ For other websites use .download']);
      await downloadTo(sock, msg, from, link, { label: `${label} · by ADMIN` });
      break;
    }

    // ── .apk <app name> ──
    case 'apk': {
      if (!q) return say(sock, from, '📲 APK', [' ➤ .apk <app name>', ' ➤ Example: .apk whatsapp']);
      react(sock, from, msg, '📲');
      let list;
      try { list = await findApk(q); } catch (e) { console.log('[APK] search failed:', e.message); list = null; }
      if (!list) return say(sock, from, '📲 APK', [' ➤ The APK store is not answering.', ' ➤ Try again in a moment.']);
      if (!list.length) return say(sock, from, '📲 APK', [` ➤ No app found for:`, `    ${W.cut(q, 40)}`]);
      const app = list.find(a => (a.file.filesize || 0) <= MAX_BYTES) || null;
      const top = list[0];
      if (!app) return say(sock, from, '📲 APK', [` ➤ ${W.cut(top.name, 40)} is ${mb(top.file.filesize || 0)}.`, ` ➤ My limit is ${MAX_MB} MB.`, ` ➤ Get it here: ${top.file.path}`]);
      try {
        const r = await W.safeGet(app.file.path, { maxBytes: MAX_BYTES, timeout: 90000 });
        if (!(r.buffer[0] === 0x50 && r.buffer[1] === 0x4B)) throw new Error('not an APK');
        const ver = (app.file.vername || '').replace(/[^\w.-]/g, '');
        const fileName = `${String(app.name).replace(/[\\/:*?"<>|]+/g, '').trim()}${ver ? '_' + ver : ''}.apk`;
        await sock.sendMessage(from, {
          document: r.buffer, mimetype: 'application/vnd.android.package-archive', fileName,
          caption: `${frame('📲 APK')}\n ➤ ${W.cut(app.name, 40)}\n ➤ Version: ${app.file.vername || '?'}\n ➤ Size: ${mb(r.buffer.length)}\n ➤ Source: Aptoide\n${TOP}`,
        }, { quoted: msg });
        react(sock, from, msg, '✅');
      } catch (e) {
        console.log('[APK] download failed:', e.message);
        await say(sock, from, '📲 APK', [` ➤ Found ${W.cut(app.name, 40)} but could not`, '    download it.', ` ➤ Link: ${app.file.path}`]);
      }
      break;
    }

    // ── .mediafire <link> ──
    case 'mediafire': {
      if (!link || !/mediafire\.com$/i.test(hostOf(link))) return say(sock, from, '🔥 MEDIAFIRE', [' ➤ .mediafire <mediafire link>']);
      react(sock, from, msg, '⏬');
      try {
        const f = await mediafireLink(link);
        if (!f) return say(sock, from, '🔥 MEDIAFIRE', [' ➤ I could not find the file there.', ' ➤ The link may be dead or private.']);
        const r = await W.safeGet(f.link, { maxBytes: MAX_BYTES, timeout: 120000 });
        if (/text\/html/.test(r.contentType || '')) throw new Error('got a web page');
        const urlName = decodeURIComponent(path.basename(new URL(f.link).pathname) || '');
        const fileName = (urlName && /\.\w{1,6}$/.test(urlName) ? urlName : f.name) || 'mediafire_file';
        const ext = path.extname(fileName).slice(1).toLowerCase();
        await sock.sendMessage(from, {
          document: r.buffer, fileName, mimetype: require('../../lib/downloader').mimeOf(fileName),
          caption: `${frame('🔥 MEDIAFIRE')}\n ➤ ${W.cut(fileName, 40)}\n ➤ Size: ${mb(r.buffer.length)}${ext ? '' : ''}\n${TOP}`,
        }, { quoted: msg });
        react(sock, from, msg, '✅');
      } catch (e) {
        console.log('[MEDIAFIRE] failed:', e.message);
        await say(sock, from, '🔥 MEDIAFIRE', [/too big/i.test(e.message) ? ` ➤ ${e.message}` : ' ➤ Could not download that file.', ' ➤ It may be too big or private.']);
      }
      break;
    }

    // ── .gitclone <repo link> → the repo as a zip ──
    case 'gitclone': {
      let repo = null;
      try { repo = link ? parseRepo(link) : null; } catch { repo = null; }
      if (!repo) return say(sock, from, '🐙 GITCLONE', [' ➤ .gitclone <github repo link>', ' ➤ Example:', '    .gitclone https://github.com/user/repo', ' ➤ A branch link works too.']);
      react(sock, from, msg, '⏬');
      try {
        const info = await W.getJson(`https://api.github.com/repos/${repo.owner}/${repo.repo}`, { headers: GH_HEAD() });
        const branch = repo.branch || info.default_branch || 'main';
        if ((info.size || 0) * 1024 > MAX_BYTES * 3) return say(sock, from, '🐙 GITCLONE', [` ➤ ${info.full_name} is about ${mb(info.size * 1024)}.`, ` ➤ That is too big for WhatsApp (${MAX_MB} MB).`]);
        const url = `https://codeload.github.com/${info.full_name}/zip/refs/heads/${encodeURIComponent(branch).replace(/%2F/g, '/')}`;
        const r = await W.safeGet(url, { maxBytes: MAX_BYTES, timeout: 120000 });
        await sock.sendMessage(from, {
          document: r.buffer, mimetype: 'application/zip', fileName: `${info.name}-${branch.replace(/[^\w.-]+/g, '_')}.zip`,
          caption: `${frame('🐙 GITCLONE')}\n ➤ ${info.full_name}\n ➤ Branch: ${branch}\n ➤ Size: ${mb(r.buffer.length)}\n${info.description ? ` ➤ ${W.cut(info.description, 90)}\n` : ''}${TOP}`,
        }, { quoted: msg });
        react(sock, from, msg, '✅');
      } catch (e) {
        console.log('[GITCLONE] failed:', e.message);
        const why = e.response && e.response.status === 404 ? 'Repository not found (or it is private).'
          : e.response && e.response.status === 403 ? 'GitHub says too many requests. Try later.'
          : /too big/i.test(e.message) ? e.message : 'Could not download that repository.';
        await say(sock, from, '🐙 GITCLONE', [` ➤ ${why}`]);
      }
      break;
    }

    // ── .pinterest <search words | pin link> ──
    case 'pinterest': {
      if (!q) return say(sock, from, '📌 PINTEREST', [' ➤ .pinterest <what to look for>', ' ➤ .pinterest <pin link>', ' ➤ Example: .pinterest anime wallpaper']);
      if (link && /(^|\.)(pinterest\.[a-z.]+|pin\.it)$/i.test(hostOf(link))) {
        await downloadTo(sock, msg, from, link, { label: 'Pinterest · by ADMIN' });
        break;
      }
      react(sock, from, msg, '📌');
      let urls = [];
      try {
        const data = JSON.stringify({ options: { query: q, scope: 'pins' }, context: {} });
        const j = await W.getJson('https://www.pinterest.com/resource/BaseSearchResource/get/', {
          params: { source_url: `/search/pins/?q=${encodeURIComponent(q)}`, data },
          headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-Pinterest-AppState': 'active', Referer: 'https://www.pinterest.com/' },
        });
        const results = (j.resource_response && j.resource_response.data && j.resource_response.data.results) || [];
        urls = results.map(r => r.images && (r.images.orig || r.images['736x'] || {}).url).filter(Boolean);
      } catch (e) { console.log('[PINTEREST] direct search failed:', e.message); }
      if (!urls.length) { try { urls = await W.bingImages(q, { site: 'pinterest.com' }); } catch (e) { console.log('[PINTEREST] bing failed:', e.message); } }
      const n = urls.length ? await W.sendImages(sock, from, msg, urls, `${frame('📌 PINTEREST')}\n ➤ ${W.cut(q, 40)}\n${TOP}`, 4) : 0;
      if (!n) await say(sock, from, '📌 PINTEREST', [' ➤ No pictures found.', ' ➤ Try different words.']);
      break;
    }

    // ── .anime <name> → the anime's info card (rating, episodes, story, trailer) ──
    case 'anime': {
      if (!q) return say(sock, from, '🎌 ANIME', [' ➤ .anime <anime name>', ' ➤ Example: .anime One Piece']);
      react(sock, from, msg, '🎌');
      try {
        const j = await W.getJson('https://api.jikan.moe/v4/anime', { params: { q, limit: 1, sfw: 'true', order_by: 'popularity' } });
        const a = j && j.data && j.data[0];
        if (!a) return say(sock, from, '🎌 ANIME', [' ➤ I could not find that anime.']);
        const lines = [
          ` ➤ ${a.title_english || a.title}${a.title_japanese ? ` (${a.title_japanese})` : ''}`,
          ` ➤ Type: ${a.type || '?'} · Episodes: ${a.episodes || '?'}`,
          ` ➤ Status: ${a.status || '?'}${a.aired && a.aired.string ? ` · ${a.aired.string}` : ''}`,
          a.score && ` ➤ ⭐ ${a.score}/10${a.scored_by ? ` · ${W.fmtNum(a.scored_by)} votes` : ''}${a.rank ? ` · Rank #${W.fmtNum(a.rank)}` : ''}`,
          a.genres && a.genres.length && ` ➤ Genres: ${a.genres.map(g => g.name).join(', ')}`,
          a.studios && a.studios.length && ` ➤ Studio: ${a.studios.map(g => g.name).join(', ')}`,
          a.duration && ` ➤ Length: ${a.duration}`,
          a.synopsis && ` ➤ ${W.cut(a.synopsis.replace(/\[Written by.*?\]/i, ''), 320)}`,
          a.trailer && a.trailer.url && ` ➤ Trailer: ${a.trailer.url}`,
          a.url && ` ➤ ${a.url}`,
        ].filter(Boolean);
        const caption = `${frame('🎌 ANIME')}\n${lines.join('\n')}\n${TOP}`;
        const poster = a.images && a.images.jpg && (a.images.jpg.large_image_url || a.images.jpg.image_url);
        if (poster) { try { await sock.sendMessage(from, { image: await W.getImage(poster), caption }, { quoted: msg }); break; } catch { /* text only */ } }
        await sock.sendMessage(from, { text: caption });
      } catch (e) {
        console.log('[ANIME] failed:', e.message);
        await say(sock, from, '🎌 ANIME', [e.response && e.response.status === 429 ? ' ➤ Too many requests. Wait a few seconds.' : ' ➤ The anime service is not answering.']);
      }
      break;
    }

    // ── .video <name | link> → YouTube video ──
    case 'video': {
      if (!q) return say(sock, from, '🎬 VIDEO', [' ➤ .video <video name>', ' ➤ .video <youtube link>', ' ➤ Example: .video burna boy ye']);
      react(sock, from, msg, '🎬');
      if (link) { try { await W.assertPublicUrl(link); } catch (e) { return say(sock, from, '🎬 VIDEO', [` ➤ ${e.message}`]); } }
      const base = tmpFile('x').replace(/\.x$/, '');
      const outFile = base + '.mp4';
      const targets = link ? [link] : [`ytsearch1:${q}`];
      let done = false, missing = false;
      for (const target of targets) {
        try {
          const printed = await ytVideo(target, base);
          if (!fs.existsSync(outFile)) throw new Error('no file');
          const size = fs.statSync(outFile).size;
          const [title = q, who = '', dur = ''] = printed.split('||');
          const cap = `${frame('🎬 VIDEO')}\n ➤ ${W.cut(title, 60)}\n${who && who !== 'NA' ? ` ➤ ${W.cut(who, 30)}\n` : ''}${dur && dur !== 'NA' ? ` ➤ ${dur}\n` : ''}${TOP}`;
          if (size <= 64 * 1048576) await sock.sendMessage(from, { video: { url: outFile }, mimetype: 'video/mp4', caption: cap }, { quoted: msg });
          else await sock.sendMessage(from, { document: { url: outFile }, mimetype: 'video/mp4', fileName: `${title.slice(0, 60)}.mp4`, caption: cap }, { quoted: msg });
          done = true;
        } catch (e) {
          console.log('[VIDEO] failed:', e.message, e.stderr || '');
          if (e.missing) missing = true;
        } finally { rm(outFile); }
        if (done || missing) break;
      }
      if (done) react(sock, from, msg, '✅');
      else await say(sock, from, '🎬 VIDEO', missing ? [' ➤ yt-dlp is not installed.', ' ➤ In Termux run:', '    pkg install yt-dlp ffmpeg'] : [' ➤ Could not get that video.', ' ➤ Try another name or link.']);
      break;
    }
  }
}

module.exports = { handleDownloadCommand, parseRepo, mediafireLink };
