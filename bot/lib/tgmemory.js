// lib/tgmemory.js — PERMANENT MEMORY in Telegram (owner only).
// A SECOND Telegram bot (its own token, separate from the command-log bot in lib/telegram.js) keeps one backup file in the owner's private
// Telegram chat: the bot's data folder (memory, settings, roles, Sage plans, saved files) and, unless switched off, the WhatsApp login.
// On a host that wipes its disk on every restart (Render free, Replit...) the bot pulls that backup back before it starts, so nothing is lost.
// Setup: @BotFather → /newbot → token in TELEGRAM_MEMORY_TOKEN (or BOT_TOKEN below) → send  .tgmemory  on WhatsApp → send the code it gives you to the new bot.
'use strict';
const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// ▼▼▼ OPTIONAL: paste the memory bot's token between the quotes (the .env value TELEGRAM_MEMORY_TOKEN also works) ▼▼▼
const BOT_TOKEN = '';
const ROOT = path.join(__dirname, '..');
const STATE = path.join(ROOT, 'data', 'tgmemory.json');
const TMP = path.join(ROOT, 'data', '.tgmemory.tar.gz');
const TOKEN = () => String(BOT_TOKEN || process.env.TELEGRAM_MEMORY_TOKEN || '').trim();
const API = () => `https://api.telegram.org/bot${TOKEN()}`;
const FILE_API = () => `https://api.telegram.org/file/bot${TOKEN()}`;
const withSession = () => String(process.env.TGMEMORY_SESSION || 'true').toLowerCase() !== 'false';
const INCLUDE = () => ['data', ...(withSession() ? ['session'] : [])].filter((d) => fs.existsSync(path.join(ROOT, d)));
const MEMORY_KEY = () => String(process.env.TGMEMORY_HMAC_KEY || '').trim();
const integrity = (buf) => {
  const key = MEMORY_KEY();
  return key ? crypto.createHmac('sha256', key).update(buf).digest('hex') : null;
};

let st = { chatId: null, lastUpdateId: 0, code: '', codeUntil: 0, attempts: 0, lastBackup: 0 };
try { st = { ...st, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }; } catch { /* first run */ }
const save = () => { try { fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(st)); } catch { /* best effort */ } };
const on = () => !!TOKEN();
const call = (method, data, cfg = {}) => axios.post(`${API()}/${method}`, data, { timeout: 30000, ...cfg }).then((r) => r.data && r.data.result);

// step 1 of the owner check: .tgmemory gives a one-time code; whoever sends it to the memory bot becomes THE owner chat
function newCode() {
  st.code = crypto.randomBytes(16).toString('hex');
  st.codeUntil = Date.now() + 10 * 60000;
  st.attempts = 0;
  st.chatId = null;
  save();
  return st.code;
}
async function bindFromUpdates() {
  if (!on() || st.chatId || !st.code) return !!st.chatId;
  if (st.codeUntil && Date.now() > st.codeUntil) { st.code = ''; st.codeUntil = 0; st.attempts = 0; save(); return false; }
  if (st.attempts >= 20) return false;
  try {
    await axios.get(`${API()}/deleteWebhook`, { timeout: 8000 }).catch(() => {});
    const r = await axios.get(`${API()}/getUpdates`, { params: { offset: st.lastUpdateId + 1, timeout: 0 }, timeout: 10000 });
    for (const u of (r.data && r.data.result) || []) {
      st.lastUpdateId = Math.max(st.lastUpdateId, u.update_id);
      const m = u.message;
      if (m && m.chat && m.chat.type === 'private' && String(m.text || '').trim()) {
        const sent = String(m.text).trim();
        if (sent !== st.code) { st.attempts = (st.attempts || 0) + 1; continue; }
        st.chatId = m.chat.id; st.code = ''; save();
        await call('sendMessage', { chat_id: st.chatId, text: '✅ Linked. This chat is now the permanent memory of your ADMIN bot (owner only).' }).catch(() => {});
      }
    }
    save();
  } catch { /* try again next time */ }
  return !!st.chatId;
}

function pack() {
  const r = spawnSync('tar', ['czf', TMP, '--exclude=data/bin', '--exclude=data/.tgmemory.tar.gz', '-C', ROOT, ...INCLUDE()], { stdio: 'ignore' });
  if (r.status !== 0) throw new Error('could not pack the backup (tar is missing on this host)');
  return TMP;
}

async function backup() {
  if (!on()) return { ok: false, why: 'no memory bot token' };
  if (!st.chatId && !(await bindFromUpdates())) return { ok: false, why: 'not linked yet — send .tgmemory and send the code to your memory bot' };
  try {
    const file = pack();
    if (fs.statSync(file).size > 49 * 1024 * 1024) throw new Error('backup is over Telegram\'s 49 MB limit');
    const buf = fs.readFileSync(file);
    const mac = integrity(buf);
    if (!mac) throw new Error('TGMEMORY_HMAC_KEY is required for signed permanent-memory backups');
    const f = new FormData();                                  // built into Node 18+, nothing to install
    f.append('chat_id', String(st.chatId)); f.append('caption', `ADMIN memory · ${new Date().toISOString()} · hmac-sha256=${mac}`);
    f.append('document', new Blob([buf]), 'admin-memory.tar.gz');
    const sent = await axios.post(`${API()}/sendDocument`, f, { timeout: 120000, maxBodyLength: Infinity });
    const id = sent.data && sent.data.result && sent.data.result.message_id;
    if (id) await call('pinChatMessage', { chat_id: st.chatId, message_id: id, disable_notification: true }).catch(() => {});
    st.lastBackup = Date.now(); save();
    return { ok: true };
  } catch (e) { return { ok: false, why: (e.response && e.response.data && e.response.data.description) || e.message }; }
  finally { try { fs.unlinkSync(TMP); } catch { /* gone */ } }
}

// before the bot connects: if this host lost its files (no WhatsApp login on disk), pull the pinned backup back
async function restoreIfEmpty() {
  if (!on() || !st.chatId) return false;
  const hasLogin = fs.existsSync(path.join(ROOT, 'session', 'creds.json')) || fs.existsSync(path.join(ROOT, 'session', 'creds.json.bak'));
  if (hasLogin) return false;
  return restore();
}
async function restore() {
  if (!on() || !st.chatId) return false;
  try {
    const chat = await call('getChat', { chat_id: st.chatId });
    const doc = chat && chat.pinned_message && chat.pinned_message.document;
    if (!doc) return false;
    const key = MEMORY_KEY();
    if (!key) return false;
    const info = await call('getFile', { file_id: doc.file_id });
    const r = await axios.get(`${FILE_API()}/${info.file_path}`, { responseType: 'arraybuffer', timeout: 120000 });
    const archive = Buffer.from(r.data);
    const mac = crypto.createHmac('sha256', key).update(archive).digest('hex');
    const caption = String(chat.pinned_message.caption || '');
    const saved = (caption.match(/hmac-sha256=([a-f0-9]{64})/i) || [])[1];
    if (!saved) return false;
    const expected = Buffer.from(mac, 'hex'), actual = Buffer.from(saved, 'hex');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(expected, actual)) return false;
    fs.mkdirSync(path.dirname(TMP), { recursive: true }); fs.writeFileSync(TMP, archive);
    const safeDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'admin-memory-'));
    const members = spawnSync('tar', ['-tzf', TMP], { encoding: 'utf8', stdio: 'pipe' });
    if (members.status !== 0) return false;
    const names = String(members.stdout || '').split(/\r?\n/).filter(Boolean);
    if (names.some((n) => n.startsWith('/') || n.includes('..') || (!n.startsWith('data/') && !n.startsWith('session/') && n !== 'data' && n !== 'session'))) return false;
    const details = spawnSync('tar', ['-tvzf', TMP], { encoding: 'utf8', stdio: 'pipe' });
    if (details.status !== 0 || String(details.stdout || '').split(/\r?\n/).some((l) => /^[lh]/.test(l))) return false;
    const x = spawnSync('tar', ['xzf', TMP, '-C', safeDir], { stdio: 'ignore' });
    if (x.status !== 0) return false;
    const keep = { ...st };                                     // the link to the owner chat must survive the restore
    for (const dir of ['data', 'session']) {
      const src = path.join(safeDir, dir);
      if (fs.existsSync(src)) fs.cpSync(src, path.join(ROOT, dir), { recursive: true, force: true });
    }
    fs.rmSync(safeDir, { recursive: true, force: true });
    st = keep; save();
    if (x.status !== 0) return false;
    console.log('[MEMORY] restored your data and login from the Telegram backup ✅');
    return true;
  } catch { return false; } finally { try { fs.unlinkSync(TMP); } catch { /* gone */ } }
}

let timer = null;
function startAuto() {
  if (!on() || timer) return;
  const every = Math.max(10, parseInt(process.env.TGMEMORY_MINUTES, 10) || 60) * 60000;
  timer = setInterval(() => { backup().catch(() => {}); }, every); timer.unref();
  setTimeout(() => { backup().catch(() => {}); }, 3 * 60000).unref();      // first backup 3 minutes after start
}
const status = () => ({ on: on(), linked: !!st.chatId, last: st.lastBackup, session: withSession() });

module.exports = { on, newCode, bindFromUpdates, backup, restore, restoreIfEmpty, startAuto, status };
