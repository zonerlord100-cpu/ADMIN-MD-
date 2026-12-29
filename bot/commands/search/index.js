// commands/search/index.js — SEARCH commands: imdb, wallpaper, npm, gitstalk
// (lyrics, weather, wiki, news, dictionary already existed and are only listed under SEARCH in the menu)
'use strict';
const axios = require('axios');
const { frame, TOP } = require('../../lib/style');

const W = require('../../lib/webkit');

const say = (sock, from, title, lines, extra = {}) =>
  sock.sendMessage(from, { text: `${frame(title)}\n${[].concat(lines).join('\n')}\n${TOP}`, ...extra });
const usage = (sock, from, title, lines) => say(sock, from, title, lines);

const GH_HEAD = () => ({ Accept: 'application/vnd.github+json', ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) });
const ghFail = (e) => (e.response && e.response.status === 403 ? 'GitHub says too many requests. Try again later.' : e.response && e.response.status === 404 ? 'Not found on GitHub.' : 'Could not reach GitHub. Try again.');

async function handleSearchCommand(sock, msg, from, senderJid, command, args) {
  const q = W.queryOf(args, msg);

  switch (command) {

    // ── .imdb <title> ──
    case 'imdb': {
      if (!q) return usage(sock, from, '🎬 IMDB', [' ➤ .imdb <movie or series name>', ' ➤ Example: .imdb Money Heist']);
      sock.sendMessage(from, { react: { text: '🎬', key: msg.key } }).catch(() => {});
      let hit;
      try {
        const k = encodeURIComponent(q.toLowerCase());
        const first = /[a-z0-9]/.test(q[0].toLowerCase()) ? q[0].toLowerCase() : 'x';
        const j = await W.getJson(`https://v3.sg.media-imdb.com/suggestion/${first}/${k}.json`);
        hit = (j.d || []).find(x => x.id && /^tt/.test(x.id) && x.l);
      } catch (e) { console.log('[IMDB] suggest failed:', e.message); }
      if (!hit) return say(sock, from, '🎬 IMDB', [' ➤ I could not find that title.', ' ➤ Check the spelling.']);

      const info = { title: hit.l, year: hit.y, cast: hit.s, type: hit.q || hit.qid, rank: hit.rank, id: hit.id };
      try {                                             // richer details: OMDb (key) or the IMDb page itself
        if (process.env.OMDB_API_KEY) {
          const o = await W.getJson('https://www.omdbapi.com/', { params: { apikey: process.env.OMDB_API_KEY, i: hit.id, plot: 'short' } });
          if (o && o.Response !== 'False') Object.assign(info, { rating: o.imdbRating, votes: o.imdbVotes, genre: o.Genre, plot: o.Plot, runtime: o.Runtime, director: o.Director, released: o.Released, awards: o.Awards });
        } else {
          const html = await W.getText(`https://www.imdb.com/title/${hit.id}/`, { headers: { 'Accept-Language': 'en-US,en;q=0.9' }, timeout: 15000 });
          const ld = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s);
          if (ld) {
            const d = JSON.parse(ld[1]);
            Object.assign(info, {
              rating: d.aggregateRating && d.aggregateRating.ratingValue, votes: d.aggregateRating && W.fmtNum(d.aggregateRating.ratingCount),
              genre: Array.isArray(d.genre) ? d.genre.join(', ') : d.genre, plot: d.description,
              runtime: d.duration && String(d.duration).replace('PT', '').toLowerCase(),
              director: Array.isArray(d.director) ? d.director.map(x => x.name).join(', ') : d.director && d.director.name,
            });
          }
        }
      } catch (e) { console.log('[IMDB] details failed:', e.message); }

      const lines = [
        ` ➤ ${info.title}${info.year ? ` (${info.year})` : ''}`,
        info.type && ` ➤ Type: ${info.type}`,
        info.rating && ` ➤ ⭐ ${info.rating}/10${info.votes ? ` · ${info.votes} votes` : ''}`,
        info.genre && ` ➤ Genre: ${W.cut(info.genre, 50)}`,
        info.runtime && ` ➤ Length: ${info.runtime}`,
        info.director && ` ➤ Director: ${W.cut(info.director, 40)}`,
        info.cast && ` ➤ Cast: ${W.cut(info.cast, 70)}`,
        info.plot && ` ➤ ${W.cut(info.plot, 280)}`,
        info.awards && info.awards !== 'N/A' && ` ➤ 🏆 ${W.cut(info.awards, 80)}`,
        ` ➤ https://www.imdb.com/title/${info.id}/`,
      ].filter(Boolean);
      const caption = `${frame('🎬 IMDB')}\n${lines.join('\n')}\n${TOP}`;
      const poster = hit.i && hit.i.imageUrl;
      if (poster) {
        try { await sock.sendMessage(from, { image: await W.getImage(poster), caption }, { quoted: msg }); break; } catch { /* text only */ }
      }
      await sock.sendMessage(from, { text: caption });
      break;
    }

    // ── .wallpaper <query> ──
    case 'wallpaper': {
      if (!q) return usage(sock, from, '🖼️ WALLPAPER', [' ➤ .wallpaper <what you want>', ' ➤ Example: .wallpaper dark city']);
      sock.sendMessage(from, { react: { text: '🖼️', key: msg.key } }).catch(() => {});
      let urls = [];
      if (process.env.UNSPLASH_ACCESS_KEY || process.env.UNSPLASH_API_KEY) {      // Unsplash first (real photographers) — the others below stay as backups
        try {
          const key = String(process.env.UNSPLASH_ACCESS_KEY || process.env.UNSPLASH_API_KEY).split(',')[0].trim();
          const j = await W.getJson('https://api.unsplash.com/search/photos', { params: { query: q, per_page: 10, orientation: 'portrait' }, headers: { Authorization: `Client-ID ${key}`, 'Accept-Version': 'v1' } });
          urls = (j.results || []).map(x => x.urls && (x.urls.regular || x.urls.full)).filter(Boolean);
        } catch (e) { console.log('[WALLPAPER] unsplash failed:', e.message); }
      }
      if (!urls.length) try {
        const j = await W.getJson('https://wallhaven.cc/api/v1/search', { params: { q, sorting: 'relevance', purity: '100', categories: '111', atleast: '1280x720' } });
        urls = (j.data || []).slice(0, 10).map(x => x.path).filter(Boolean);
      } catch (e) { console.log('[WALLPAPER] wallhaven failed:', e.message); }
      if (!urls.length) { try { urls = await W.bingImages(`${q} wallpaper hd`); } catch (e) { console.log('[WALLPAPER] bing failed:', e.message); } }
      const n = urls.length ? await W.sendImages(sock, from, msg, urls, `${frame('🖼️ WALLPAPER')}\n ➤ ${W.cut(q, 40)}\n${TOP}`, 3) : 0;
      if (!n) await say(sock, from, '🖼️ WALLPAPER', [' ➤ No wallpapers found.', ' ➤ Try different words.']);
      break;
    }

    // ── .npm <package> ──
    case 'npm': {
      const name = (q.split(/\s+/)[0] || '').trim();
      if (!name) return usage(sock, from, '📦 NPM', [' ➤ .npm <package name>', ' ➤ Example: .npm axios']);
      try {
        const enc = name.startsWith('@') ? '@' + encodeURIComponent(name.slice(1)) : encodeURIComponent(name);
        const j = await W.getJson(`https://registry.npmjs.org/${enc}`);
        const latest = j['dist-tags'] && j['dist-tags'].latest;
        const v = (j.versions && j.versions[latest]) || {};
        let weekly = null;
        try { weekly = (await W.getJson(`https://api.npmjs.org/downloads/point/last-week/${enc}`)).downloads; } catch { /* optional */ }
        const repo = (v.repository && (v.repository.url || v.repository)) || (j.repository && j.repository.url) || '';
        const lines = [
          ` ➤ ${j.name} @ ${latest}`,
          j.description && ` ➤ ${W.cut(j.description, 140)}`,
          weekly != null && ` ➤ Downloads (week): ${W.fmtNum(weekly)}`,
          (v.license || j.license) && ` ➤ License: ${typeof (v.license || j.license) === 'string' ? (v.license || j.license) : (v.license || j.license).type}`,
          j.author && j.author.name && ` ➤ Author: ${W.cut(j.author.name, 40)}`,
          j.time && j.time.modified && ` ➤ Updated: ${String(j.time.modified).slice(0, 10)}`,
          ` ➤ Install: npm i ${j.name}`,
          repo && ` ➤ ${String(repo).replace(/^git\+/, '').replace(/\.git$/, '')}`,
          ` ➤ https://www.npmjs.com/package/${j.name}`,
        ].filter(Boolean);
        await say(sock, from, '📦 NPM', lines);
      } catch (e) {
        await say(sock, from, '📦 NPM', [e.response && e.response.status === 404 ? ' ➤ No package with that name.' : ' ➤ Could not reach npm. Try again.']);
      }
      break;
    }

    // ── .gitstalk <user> ──
    case 'gitstalk': {
      const user = (q.split(/\s+/)[0] || '').replace(/^@/, '');
      if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(user)) return usage(sock, from, '🐙 GITHUB PROFILE', [' ➤ .gitstalk <github username>', ' ➤ Example: .gitstalk torvalds']);
      try {
        const u = await W.getJson(`https://api.github.com/users/${user}`, { headers: GH_HEAD() });
        const lines = [
          ` ➤ ${u.name || u.login} (@${u.login})`,
          u.bio && ` ➤ ${W.cut(u.bio, 120)}`,
          u.company && ` ➤ Company: ${W.cut(u.company, 40)}`,
          u.location && ` ➤ Location: ${W.cut(u.location, 40)}`,
          ` ➤ Repos: ${u.public_repos} · Gists: ${u.public_gists}`,
          ` ➤ Followers: ${W.fmtNum(u.followers)} · Following: ${W.fmtNum(u.following)}`,
          u.blog && ` ➤ ${W.cut(u.blog, 60)}`,
          ` ➤ Joined: ${String(u.created_at).slice(0, 10)}`,
          ` ➤ ${u.html_url}`,
        ].filter(Boolean);
        const caption = `${frame('🐙 GITHUB PROFILE')}\n${lines.join('\n')}\n${TOP}`;
        try { await sock.sendMessage(from, { image: await W.getImage(u.avatar_url), caption }, { quoted: msg }); }
        catch { await sock.sendMessage(from, { text: caption }); }
      } catch (e) { await say(sock, from, '🐙 GITHUB PROFILE', [` ➤ ${ghFail(e)}`]); }
      break;
    }

  }
}

module.exports = { handleSearchCommand };
