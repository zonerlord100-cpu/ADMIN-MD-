// lib/telegram.js — mirrors every command run on the bot to a private Telegram chat, so the owner can watch activity
// without it ever touching WhatsApp (no read receipts, no "online" ping) or printing to the Termux screen.
// Setup: @BotFather on Telegram → /newbot → paste the token into TELEGRAM_BOT_TOKEN in .env, then DM your new bot once
// (any message) so it can find your chat, then send .telegramid in WhatsApp to the owner to confirm and save it.
'use strict';
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = path.join(__dirname, '../data/telegram.json');
// ▼▼▼ PASTE YOUR TELEGRAM BOT TOKEN BETWEEN THE QUOTES (from @BotFather → /newbot). Putting it in .env as TELEGRAM_BOT_TOKEN also works. ▼▼▼
const BOT_TOKEN = '';
const TOKEN = () => String(BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '').trim();
const API = () => `https://api.telegram.org/bot${TOKEN()}`;
let chatId = null;
let lastUpdateId = 0;
let pendingBind = null;

function load() { try { const d = JSON.parse(fs.readFileSync(FILE, 'utf8')); chatId = d.chatId || null; lastUpdateId = d.lastUpdateId || 0; } catch { /* first run */ } }
function save() { try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify({ chatId, lastUpdateId })); } catch { /* best effort */ } }
load();

function on() { return !!TOKEN(); }

// finds the chat id of whoever last DM'd the bot (called by .telegramid, or automatically once a minute until a chat is found)
let lastError = '';
async function findChat() {
  if (!on()) return chatId;
  lastError = '';
  try {
    // getUpdates returns NOTHING while a webhook is set on this bot (even one set by accident, e.g. testing in
    // BotFather) — Telegram requires it to be cleared first, silently, with no error of its own either way.
    await axios.get(`${API()}/deleteWebhook`, { timeout: 8000 }).catch(() => {});
    const r = await axios.get(`${API()}/getUpdates`, { params: { offset: lastUpdateId + 1, timeout: 0 }, timeout: 10000 });
    const updates = r.data && r.data.result || [];
    for (const u of updates) {
      lastUpdateId = Math.max(lastUpdateId, u.update_id);
      const m = u.message;
      if (!chatId && pendingBind && pendingBind.expires > Date.now() && m && m.chat && m.chat.type === 'private' && String(m.text || '').trim() === pendingBind.code) {
        chatId = m.chat.id;
        pendingBind = null;
        save();
        await axios.post(`${API()}/sendMessage`, { chat_id: chatId, text: 'Linked. This private Telegram chat is now the ADMIN command-log destination.' }, { timeout: 10000 }).catch(() => {});
      }
    }
    save();
    if (!chatId && updates.length === 0) lastError = 'No messages found yet — open your bot in the Telegram app and send it any message (like "hi"), then try .telegramid again.';
  } catch (e) {
    const g = e.response && e.response.data;
    lastError = g ? `Telegram says: ${g.description || JSON.stringify(g)}` : e.message;
    console.log('[TELEGRAM] could not reach Telegram:', lastError);
  }
  return chatId;
}

const BUTTONS = {
  reply_markup: { inline_keyboard: [[{ text: '📊 /status', callback_data: 'status' }, { text: '📜 /logs', callback_data: 'logs' }],
    [{ text: '🔄 /restart', callback_data: 'restart' }, { text: '🤖 /jarvis', callback_data: 'jarvis' }]] },
};

// one line per command, fire-and-forget — never blocks or breaks the command it is reporting on
async function logCommand({ command, senderJid, from, isGroup, groupName, reply }) {
  if (!on()) return;
  if (!chatId) { await findChat(); if (!chatId) return; }
  const who = String(senderJid || '').split('@')[0].split(':')[0];
  const where = isGroup ? `group "${groupName || from}"` : 'DM';
  const text = `🤖 *.${command}*\n👤 +${who}\n💬 ${where}${reply ? `\n↩️ ${reply.slice(0, 1000)}` : ''}`;
  axios.post(`${API()}/sendMessage`, { chat_id: chatId, text, parse_mode: 'Markdown', disable_notification: false }, { timeout: 10000 })
    .catch((e) => console.log('[TELEGRAM] send failed:', e.message));
}

// startup / shutdown / error / status lines. errors stand out in red (🔴); everything else gets a calm icon.
async function notice(kind, text) {
  if (!on()) return;
  if (!chatId) { await findChat(); if (!chatId) return; }
  const icon = { error: '🔴', startup: '🟢', shutdown: '⚫', status: '🔵' }[kind] || 'ℹ️';
  axios.post(`${API()}/sendMessage`, { chat_id: chatId, text: `${icon} ${text}` }, { timeout: 10000 }).catch(() => {});
}

// polls for taps on the inline buttons (/status /logs /restart /jarvis) and answers them right there in Telegram.
let pollTimer = null;
async function pollButtons(getSock) {
  if (!on() || !chatId) return;
  try {
    const r = await axios.get(`${API()}/getUpdates`, { params: { offset: lastUpdateId + 1, timeout: 0 }, timeout: 10000 });
    for (const u of r.data.result || []) {
      lastUpdateId = Math.max(lastUpdateId, u.update_id);
      const cb = u.callback_query;
      if (!cb || String(cb.message.chat.id) !== String(chatId)) continue;
      axios.post(`${API()}/answerCallbackQuery`, { callback_query_id: cb.id }).catch(() => {});
      const sock = getSock && getSock();
      let text = 'Not available right now.';
      if (cb.data === 'status') text = sock ? `🟢 WhatsApp connected\nUptime: ${Math.round(process.uptime() / 60)} min` : '🔴 WhatsApp not connected';
      else if (cb.data === 'logs') text = require('./logtail').tail(12).join('\n') || '(nothing logged yet)';
      else if (cb.data === 'restart') { text = '🔄 Restarting…'; setTimeout(() => process.exit(0), 800); }
      else if (cb.data === 'jarvis') text = 'Jarvis is online and listening on WhatsApp.';
      await axios.post(`${API()}/sendMessage`, { chat_id: chatId, text: text.slice(0, 3500), reply_markup: BUTTONS.reply_markup }, { timeout: 10000 }).catch(() => {});
    }
    save();
  } catch { /* try again next tick */ }
}
function startPolling(getSock) { if (!pollTimer) pollTimer = setInterval(() => pollButtons(getSock).catch(() => {}), 4000).unref(); }

async function confirmChat(sock, msg, from) {
  if (!on()) return { ok: false, text: 'The Telegram bot token is not set. Create a bot with @BotFather, then paste the token into lib/telegram.js (BOT_TOKEN) or .env.' };
  if (chatId) return { ok: true, text: `✅ Linked to Telegram chat ${chatId}.` };
  pendingBind = { code: crypto.randomBytes(16).toString('hex'), expires: Date.now() + 10 * 60000 };
  await findChat();
  if (chatId) return { ok: true, text: `✅ Linked to Telegram chat ${chatId}.` };
  return { ok: true, text: `Send this one-time code to your Telegram command bot within 10 minutes:\n\n${pendingBind.code}\n\nOnly a private chat that sends this code can receive command logs.` };
}

module.exports = { on, logCommand, confirmChat, findChat, notice, startPolling, BUTTONS };
