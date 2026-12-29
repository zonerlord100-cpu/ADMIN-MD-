'use strict';
// GHOST — the Boss's creative / comms brain AND his Termux code surgeon.
//   "Ghost, fix .vv it is not working"  → finds the right files by itself, reads the recent console errors, patches, syntax-checks,
//                                          keeps a backup, and tells you. No questions, no confirmation step.
//   "Ghost, audit termux for bugs"      → syntax check of every file + static scan + an AI review of the riskiest findings.
//   "Ghost, undo"                       → puts back the file Ghost changed last.
//   anything else                       → a sharp, quick answer (captions, replies, link checks, ideas).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const axios = require('axios');
const aiMod = require('./ai');
const { ai } = aiMod;
const pics = require('./pics');
const logtail = require('./logtail');

const BOT_ROOT = path.resolve(__dirname, '..');
const BACKUP_DIR = path.join(BOT_ROOT, 'data', 'ghost_backups');
const PROTECTED_PATH = /(^|[\\/])(\.env|session|session_backup|paired_sessions|node_modules|\.git|ghost_backups)([\\/]|$)/i;
const SKIP_DIRS = ['node_modules', '.git', 'session', 'session_backup', 'paired_sessions', 'assets', 'data'];
const lastFixes = [];                       // newest last: { rel, backup, at }

const GHOST_SYSTEM = `You are GHOST — the Boss's shadow: fast, confident, a little dangerous, never dull. Twin brother of ORACLE; JARVIS is your 1st brother, SAGE your 2nd.
Style: short punchy answers, zero filler, zero "as an AI". Decisive: you pick an approach and act. You NEVER ask the Boss for more context when you can work it out from the request, the code or the console log — you look, then you answer or fix.
Specialities: (1) creative production and sharp communication: captions, scripts, replies, hooks, link checks; (2) Termux code surgeon & security auditor for this bot.
Never fabricate file contents, never claim a fix ran unless it did.
Answer a direct factual question with ONLY the direct answer — one line, no unrequested background or explanation — unless they ask you to explain or elaborate.

How this bot fits together (use this to go straight to the right file instead of guessing):
- bot.js — connection, pairing, fresh-pairing wipe, the sendMessage wrapper (retries on "bad-request"), reconnect/backoff.
- lib/router.js — every text command dispatches from here (the big "case" switch is in commands/*).
- lib/jarvis.js (+ jarvis_actions.js, jarvis_waset.js, jarvismedia.js, jarvischat.js, jarvisSettings.js) — Jarvis: his persona, his "do this action" framework, his WhatsApp-account-settings powers, voice notes, his "chat with X" mode, his on/off feature switches.
- lib/sage/ (index.js persona + report text, smc.js the actual trading-signal engine, chart.js the chart image, tracker.js open-trade lifecycle, feed.js price data, watcher.js the background scan loop) — Sage.
- lib/ghost.js — this file (me). lib/oracle.js — Oracle.
- lib/ai.js — the whole AI provider chain (every company tried, in order, with the circuit breaker); lib/speech.js (voice-to-text), lib/downloader.js (.download/.tiktok/.instagram).
- lib/vvwow.js — view-once capture/resend. lib/presencelog.js + lib/auto.js — online/offline tracking and the call log.
- lib/webpair.js + lib/webbug.html — the pairing site and the APK ADMIN panel. lib/customdomain.js — the optional fixed-domain tunnel.
- lib/telegram.js + lib/outlog.js — Telegram mirroring and the central output router every module should log through.
- lib/scheduler.js, lib/sentlog.js (delete-for-everyone), lib/watch.js, lib/limiter.js, lib/identity.js (number/@lid resolution) — supporting services.
- commands/ — the actual handler code for every "." command, one folder per category (media, owner, fun, tools, ownerx, stealth).
- data/ — all persisted state (JSON files); .env — every secret/config; never touch either.`;

// ── paths ────────────────────────────────────────────────────────────────────
function safeBotPath(rel) {
  const cleanRel = String(rel || '').replace(/^["'`]|["'`]$/g, '').trim();
  const abs = path.resolve(BOT_ROOT, cleanRel);
  if (abs !== BOT_ROOT && !abs.startsWith(BOT_ROOT + path.sep)) throw new Error('Access denied outside Termux bot directory');
  if (PROTECTED_PATH.test(path.relative(BOT_ROOT, abs))) throw new Error('Protected file/folder (.env / session / node_modules) cannot be modified by Ghost');
  return abs;
}
function listCodeFiles(dir = BOT_ROOT, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.includes(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) listCodeFiles(full, out);
    else if (/\.(js|json|html)$/i.test(ent.name) && !/package-lock\.json$/.test(ent.name)) out.push(path.relative(BOT_ROOT, full));
  }
  return out;
}

// ── scanning ─────────────────────────────────────────────────────────────────
function staticVulnScan(files) {
  const findings = [];
  for (const rel of files) {
    const full = path.join(BOT_ROOT, rel);
    let src; try { src = fs.readFileSync(full, 'utf8'); } catch { continue; }
    if (rel.endsWith('.js')) {
      try { execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' }); }
      catch (e) { findings.push(`❌ SYNTAX ERROR in ${rel}: ${String(e.stderr || e.message).split('\n').slice(0, 3).join(' ')}`); }
    }
    if (/\beval\s*\(/.test(src)) findings.push(`⚠️ eval() in ${rel}`);
    if (/exec\s*\(\s*`[^`]*\$\{/.test(src)) findings.push(`⚠️ shell command built from variables in ${rel}`);
  }
  return findings;
}

// ── finding the right file(s) for a vague request ("fix .vv it not working") ─────
const STOP = new Set('ghost fix please pls it its is not no working work works the a an and or to of in on for this that my me bot bug bugs error errors broken issue problem now why what how can you check look at see again still keep keeps does doesnt dont wont cant cannot wrong stop stopped fail fails failed failing code file files termux edit patch repair update change make just help sir boss when then with from there have has was were are be been i we'.split(' '));
function keywords(question) {
  const out = [];
  for (const raw of String(question || '').toLowerCase().match(/[a-z0-9_.\-/]{2,}/g) || []) {
    const w = raw.replace(/^[.\-/]+|[.\-/]+$/g, '');
    if (w.length >= 2 && !STOP.has(w) && !out.includes(w)) out.push(w);
  }
  return out.slice(0, 8);
}
function findTargets(question, files, max = 2) {
  const named = [];
  for (const m of String(question).matchAll(/([a-zA-Z0-9_\-/]+\.(?:js|html|json))\b/g)) {
    const hit = files.find((f) => f === m[1] || f.endsWith('/' + m[1]));
    if (hit && !named.includes(hit)) named.push(hit);
  }
  if (named.length) return { files: named.slice(0, max), words: keywords(question) };
  const words = keywords(question);
  const scored = [];
  for (const rel of files) {
    if (!rel.endsWith('.js')) continue;
    let src; try { src = fs.readFileSync(path.join(BOT_ROOT, rel), 'utf8'); } catch { continue; }
    const low = src.toLowerCase(), base = path.basename(rel, '.js').toLowerCase();
    let score = 0;
    for (const w of words) {
      if (base === w || base.includes(w)) score += 40;
      const cmd = low.split(`case '${w}'`).length - 1;              // a command handler: case 'vv'
      score += cmd * 25;
      const occ = Math.min(60, low.split(w).length - 1);
      score += occ;
    }
    if (score > 0) scored.push([score, rel]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return { files: scored.slice(0, max).map((x) => x[1]), words };
}

// the parts of a big file worth showing the AI: the lines around every keyword hit
function excerpt(src, words, budget = 14000) {
  if (src.length <= budget) return src;
  const lines = src.split('\n'), keep = new Set();
  const ws = words.filter((w) => w.length >= 2);
  lines.forEach((l, i) => { const low = l.toLowerCase(); if (ws.some((w) => low.includes(w))) for (let k = Math.max(0, i - 25); k <= Math.min(lines.length - 1, i + 40); k++) keep.add(k); });
  if (!keep.size) for (let k = 0; k < Math.min(lines.length, 300); k++) keep.add(k);
  let out = '', prev = -2, size = 0;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (size > budget) break;
    if (i !== prev + 1) out += '\n/* … */\n';
    out += lines[i] + '\n'; size += lines[i].length + 1; prev = i;
  }
  return out;
}

// ── safe edits ───────────────────────────────────────────────────────────────
function backupOf(abs, rel) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const bak = path.join(BACKUP_DIR, `${Date.now()}_${rel.replace(/[\\/]/g, '__')}.bak`);
  if (fs.existsSync(abs)) fs.copyFileSync(abs, bak);
  return bak;
}
function applySafeWrite(rel, newCode) {
  const abs = safeBotPath(rel);
  const tmp = abs + '.ghost_tmp';
  const bak = backupOf(abs, rel);
  fs.writeFileSync(tmp, newCode, 'utf8');
  if (abs.endsWith('.js')) {
    try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); }
    catch (e) { fs.rmSync(tmp, { force: true }); throw new Error(`Syntax check failed — nothing changed: ${String(e.stderr || e.message).split('\n').slice(0, 2).join(' ').slice(0, 200)}`); }
  }
  fs.renameSync(tmp, abs);
  lastFixes.push({ rel, backup: bak, at: Date.now() });
  return abs;
}
// edits = [{ find, replace }] — each `find` must appear exactly once in the real file
function applyEdits(src, edits) {
  let out = src; const done = [];
  for (const e of edits) {
    const find = String(e.find ?? ''), rep = String(e.replace ?? '');
    if (!find) continue;
    const n = out.split(find).length - 1;
    if (n !== 1) { done.push({ ok: false, why: n === 0 ? 'text not found' : `text appears ${n} times` }); continue; }
    out = out.replace(find, () => rep); done.push({ ok: true });
  }
  return { out, done };
}
function jsonOf(raw) {
  const t = String(raw || '').replace(/```(?:json)?/gi, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; }
}

async function fixFiles(question, targets, words, feedback = '', full = false) {
  const logs = logtail.tail(70, words).join('\n').slice(-5000);
  const parts = targets.map((rel) => {
    const src = fs.readFileSync(safeBotPath(rel), 'utf8');
    return `=== FILE: ${rel} (${src.length} chars) ===\n${full && src.length < 70000 ? src : excerpt(src, words, 22000)}`;
  }).join('\n\n');
  const raw = await ai(
    `The Boss says: "${question}"\n\nRECENT CONSOLE OUTPUT (newest last):\n${logs || '(nothing printed yet)'}\n\n${parts}\n\n${feedback ? `YOUR PREVIOUS ATTEMPT FAILED: ${feedback}\nFix that and try again.\n\n` : ''}` +
    `Do EXACTLY what the Boss asked (fix it, add it, change it, remove it) with the smallest safe change. Edit ANY file of the bot, or create a new one when needed.\n` +
    `Reply with ONLY JSON: {"diagnosis":"one sentence — the real cause / what was needed","summary":"one sentence — what you changed","edits":[...]}\n` +
    `Each edit is ONE of:\n` +
    `  {"file":"lib/x.js","find":"EXACT text copied from the file above (must occur once)","replace":"new text"}\n` +
    `  {"file":"lib/x.js","content":"the COMPLETE new content of the file"}   ← use this to create a new file, or when the file is small / many edits are needed\n` +
    `"find" must be copied character for character and be unique (a few lines is best). Always give a working change — never return an empty edits list for a request that can be done in code.`,
    { system: GHOST_SYSTEM, maxTokens: 7000, temperature: 0.1, stepMs: 60000 },
  );
  const plan = jsonOf(raw);
  if (!plan) throw new Error('my reply was not a usable patch');
  return plan;
}

// apply one plan; returns { changed:[...], problems:[...] }
function applyPlan(plan, targets) {
  const changed = [], problems = [];
  const edits = (Array.isArray(plan.edits) ? plan.edits : []).filter((e) => e && (e.find !== undefined || e.content !== undefined));
  const byFile = new Map();
  for (const e of edits) { const rel = String(e.file || targets[0] || '').trim(); if (!rel) continue; (byFile.get(rel) || byFile.set(rel, []).get(rel)).push(e); }
  for (const [rel, list] of byFile) {
    try {
      const abs = safeBotPath(rel);
      const whole = list.find((e) => typeof e.content === 'string' && e.content.length);
      if (whole) { applySafeWrite(rel, whole.content); changed.push(`${rel} (${fs.existsSync(abs) ? 'rewritten' : 'created'})`); continue; }
      if (!fs.existsSync(abs)) { problems.push(`${rel} does not exist — to create a file give its full "content"`); continue; }
      const { out, done } = applyEdits(fs.readFileSync(abs, 'utf8'), list);
      const ok = done.filter((d) => d.ok).length;
      if (!ok) { problems.push(`in ${rel}: ${[...new Set(done.map((d) => d.why))].join(', ')} — copy "find" exactly from the file, or send the complete "content" instead`); continue; }
      applySafeWrite(rel, out);
      changed.push(`${rel} (${ok}/${done.length} edit${done.length > 1 ? 's' : ''})`);
      if (ok < done.length) problems.push(`in ${rel}: ${done.length - ok} edit(s) did not match`);
    } catch (e) { problems.push(`${rel}: ${e.message}`); }
  }
  return { changed, problems };
}

// ── replies (with Ghost's own picture) ───────────────────────────────────────
async function reply(sock, from, text, msg) {
  const img = pics.buffer('ghost');
  const opts = msg ? { quoted: msg } : undefined;
  if (img && text.length <= 900) return sock.sendMessage(from, { image: img, caption: text }, opts);
  if (img) await sock.sendMessage(from, { image: img, caption: '👻 *GHOST*' }, opts).catch(() => {});
  return sock.sendMessage(from, { text }, opts);
}

// "Ghost, ..." or the short command  .fix <what to change>  (which always means: change the code)
const GHOST_HEAD = /^(ghost\b|[.!#\/]fix\b)[,:!.\s]*/i;
function isGhostQuery(text) { return GHOST_HEAD.test(String(text || '').trim()) && /\S/.test(String(text).trim().replace(GHOST_HEAD, '') + (/^ghost/i.test(String(text).trim()) ? 'x' : '')); }
function matches(msg) {
  const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
  return isGhostQuery(text);
}
function quotedText(msg) {
  const q = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  return q ? (q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption || q.videoMessage?.caption || '') : '';
}
async function fetchLinkSummary(url) {
  try {
    const res = await axios.get(url, { timeout: 8000, maxContentLength: 2 * 1024 * 1024, maxRedirects: 5, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ADMIN-MD/1.0)' }, validateStatus: () => true });
    const html = typeof res.data === 'string' ? res.data : '';
    const title = (html.match(/<title[^>]*>([^<]{1,200})<\/title>/i) || [])[1] || '';
    const desc = (html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,300})["']/i) || [])[1] || '';
    return { ok: true, status: res.status, finalUrl: (res.request?.res?.responseUrl) || url, title: title.trim(), desc: desc.trim() };
  } catch (e) { return { ok: false, error: e.message }; }
}

// what kind of request is it?
const CODE_WORDS = /\b(fix|bug|bugs|broken|not working|doesn'?t work|isn'?t working|stopped working|crash|crashes|error|errors|failing|fails|failed|slow|audit|scan|vulnerab\w*|syntax|patch|repair|debug|refactor|edit|termux|code|improve|upgrade|optimi[sz]e)\b/i;
// "add / change / remove / make X" only counts as a CODE request when it clearly talks about the bot's code
const AUTORESTART = () => String(process.env.GHOST_AUTORESTART || 'true').toLowerCase() !== 'false';   // after a successful fix the bot restarts itself
const EDIT_VERBS = /\b(add|create|build|make|change|replace|rename|remove|delete|set|turn|stop|start|enable|disable|implement|modify|update|rewrite|move|connect|link|host|deploy|print|show|send|reply|respond|react|use|drop|swap|increase|decrease|reduce|speed)\b/i;
const CODE_SUBJECT = /(\.[a-z][a-z0-9]{1,18}\b|\b(lib|commands)\/|\.js\b|\b(command|commands|feature|function|bot|jarvis|sage|ghost|oracle|gojo|menu|pairing|pair|banner|ping|font|prefix|owner|session|handler|trigger|reply|status|sticker|media|gif|server|render|hosting)\b)/i;
const NON_CODE = /\b(caption|post|tweet|story|poem|joke|bio|slogan|script for|write me|rewrite|translate|reply to|message to|idea|hook)\b/i;

async function handle(sock, msg, from) {
  const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
  const forceFix = /^[.!#\/]fix\b/i.test(text.trim());
  let question = text.replace(GHOST_HEAD, '').trim();
  const qt = quotedText(msg);
  if (qt) question = `${question}\n\n[Quoted: "${qt}"]`;
  sock.sendPresenceUpdate('composing', from).catch(() => {});

  if (!question) {
    await reply(sock, from, '👻 *GHOST online.*\nI write, I fix, I guard.\n• "Ghost, fix .vv — it is not working"\n• "Ghost, audit termux for bugs"\n• "Ghost, undo"\n• or just tell me what you need.', msg);
    return true;
  }

  const draftMatch = /\b(?:change|set|switch|use|make)\b.{0,30}\bbot draft\b.{0,30}\b(admin|minimal|mono|cyber)\b/i.exec(question);
  if (draftMatch) {
    const chosen = draftMatch[1].toLowerCase();
    require('./settings').set('draft', chosen);
    await reply(sock, from, `👻 *DRAFT CHANGED*\n➤ Bot draft: ${chosen.toUpperCase()}.\n➤ Future cards now use this style.`, msg);
    return true;
  }

  // undo the last thing Ghost changed
  if (/^(undo|revert|rollback|put it back|undo that)\b/i.test(question)) {
    const last = lastFixes.pop();
    if (!last) { await reply(sock, from, '👻 Nothing of mine to undo.', msg); return true; }
    try { fs.copyFileSync(last.backup, safeBotPath(last.rel)); await reply(sock, from, `👻 *UNDONE*\n➤ ${last.rel} is back to how it was.\n_Run .restart to load it._`, msg); }
    catch (e) { await reply(sock, from, `👻 ❌ Could not undo: ${e.message}`, msg); }
    return true;
  }

  const wantsAudit = /\b(audit|scan|vulnerab\w*|check (everything|all|the bot|termux)|find (all )?(the )?bugs?)\b/i.test(question);
  const wantsFix = forceFix || (CODE_WORDS.test(question) || (EDIT_VERBS.test(question) && CODE_SUBJECT.test(question))) && !NON_CODE.test(question);

  if (wantsAudit || wantsFix) {
    try {
      const files = listCodeFiles();
      if (wantsAudit && !/\bfix\b/i.test(question)) {
        const hits = staticVulnScan(files);
        const errs = logtail.tail(25, []).filter((l) => /^✖|error|fail/i.test(l)).slice(-10).join('\n');
        const verdict = await ai(
          `Termux project: ${files.length} files checked.\nStatic findings:\n${hits.join('\n') || 'none (every file passes the syntax check)'}\n\nRecent console problems:\n${errs || 'none'}\n\nThe Boss asked: "${question}"\nGive a short, sharp verdict: what is actually broken or risky, in order of importance, and which file to fix first. Max 8 lines.`,
          { system: GHOST_SYSTEM, maxTokens: 600, temperature: 0.2, fast: true },
        );
        await reply(sock, from, `👻 *GHOST AUDIT*\n${hits.length ? hits.slice(0, 8).join('\n') + '\n\n' : '✅ Every file passes the syntax check.\n\n'}${String(verdict).trim()}`, msg);
        return true;
      }

      const { files: targets0, words } = findTargets(question, files, 3);
      let targets = targets0;
      if (!targets.length) {                                     // nothing matched by words: let the AI pick from the file list
        try {
          const pick = jsonOf(await ai(`The Boss says: "${question}"\nBot files:\n${files.join('\n')}\nWhich 1-3 files must change to do this? Reply ONLY JSON {"files":["lib/x.js"]}`, { system: GHOST_SYSTEM, maxTokens: 200, temperature: 0, fast: true }));
          targets = (pick && Array.isArray(pick.files) ? pick.files : []).filter((f) => files.includes(f)).slice(0, 3);
        } catch { /* fall through */ }
      }
      if (!targets.length) targets = ['bot.js'];
      sock.sendMessage(from, { react: { text: '🛠️', key: msg.key } }).catch(() => {});
      let result = null, feedback = '', plan = null;
      for (let attempt = 1; attempt <= 3; attempt++) {           // a failed patch is fed back and retried — Ghost does not give up after one miss
        try { plan = await fixFiles(question, targets, words, feedback, attempt > 1); }
        catch (e) { feedback = e.message; continue; }
        const r = applyPlan(plan, targets);
        if (r.changed.length) { result = r; break; }
        feedback = r.problems.join(' | ') || 'the edits list was empty — make the change the Boss asked for';
      }
      if (!result) throw new Error(`I tried 3 times and could not produce a patch that fits the code (${feedback.slice(0, 200)}). Name the exact file or function and I will go again.`);
      await reply(sock, from, `👻 *GHOST DID IT*\n➤ ${plan.diagnosis || '—'}\n➤ Change: ${plan.summary || '—'}\n➤ Files: ${result.changed.join(', ')}\n➤ Syntax check: PASSED ✅ · backup kept${result.problems.length ? `\n➤ Note: ${result.problems[0].slice(0, 120)}` : ''}${AUTORESTART() ? '\n\n_Restarting now to load it. Say "Ghost, undo" to put it back._' : '\n\n_Run .restart to load it. Say "Ghost, undo" to put it back._'}`, msg);
      if (AUTORESTART()) setTimeout(() => require('./lifecycle').exitBot(42), 3000);
    } catch (e) {
      await reply(sock, from, `👻 ❌ ${e.message}`, msg);
    }
    return true;
  }

  // everything else: a quick, sharp answer
  try {
    const url = (question.match(/https?:\/\/\S+/i) || [])[0];
    let prompt = question;
    if (url) {
      const info = await fetchLinkSummary(url);
      prompt = info.ok ? `${question}\n\n[Fetched link: status ${info.status}, final URL ${info.finalUrl}, title "${info.title || 'none'}", desc "${info.desc || 'none'}".]` : `${question}\n\n[Link fetch error: ${info.error}]`;
    }
    const out = await ai(prompt, { system: GHOST_SYSTEM, maxTokens: 600, temperature: 0.7, fast: true, memoryKey: `ghost:${from}` });
    await reply(sock, from, String(out).trim(), msg);
  } catch (e) {
    await reply(sock, from, `👻 ❌ ${e.message}`, msg);
  }
  return true;
}

async function randomChime(sock, from, recentText) {
  const out = await ai(`Someone in the group just said: "${recentText}". React in 1-2 short witty sentences.`, { system: GHOST_SYSTEM, maxTokens: 120, fast: true });
  await sock.sendMessage(from, { text: String(out).trim() });
}

module.exports = { matches, handle, isGhostQuery, randomChime, safeBotPath, applySafeWrite, staticVulnScan, findTargets, applyEdits };
