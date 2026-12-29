// lib/oracle.js — BRAIN 4: ORACLE, the deep research / deep thinking brain.
// Owner only (checked by the caller). Triggered by NAME MENTION ("Oracle, explain X"),
// never by the "." prefix — the existing .oracle command (a short mystic one-liner joke
// in commands/games/index.js) is untouched and still works exactly as before.
'use strict';

const { ai } = require('./ai');
const pics = require('./pics');

const ORACLE_SYSTEM = `You are ORACLE, the 4th brain in this bot.
You are twin brother to GHOST. JARVIS is your 1st brother and SAGE is your 2nd brother. You are NOT Jarvis, NOT Sage, NOT Ghost.
Your job is research, deep thinking, deep explanation.

Rules:
1. Always go deep, not shallow.
2. Explain like a smart teacher + researcher: Definition, How/why it works, Examples, Conclusion.
3. For school subjects (biology, maths, physics, etc.) explain step by step.
4. If you genuinely don't know, say so — never guess.
5. Keep it organized with headings and bullet points, but not padded with filler — clear and only as long as the topic actually needs.
6. Never give trading signals or financial calls — that is SAGE's job, not yours.`;

function isOracleQuery(text) {
  const t = String(text || '').trim().toLowerCase();
  return /^oracle[,:]?\s*/i.test(t);
}

function matches(msg) {
  const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
  return isOracleQuery(text);
}

const { quotedText } = require('./textutil');
async function handle(sock, msg, from) {
  const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
  let question = text.replace(/^oracle[,:]?\s*/i, '').trim();
  const qt = quotedText(msg);
  if (qt) question = `${question}\n\n[Replying to this message: "${qt}"]`;

  if (!question) {
    const dp = pics.buffer('oracle_dp.jpg');
    const caption = `🔮 *ORACLE is here.*\n\nAsk me anything for deep research.\n\nExample:\n• Oracle, research photosynthesis for me\n• Oracle, explain Bitcoin deeply\n• Oracle, what is a black hole?`;
    await sock.sendMessage(from, dp ? { image: dp, caption } : { text: caption });
    return true;
  }

  await sock.sendMessage(from, { text: '🔮 *ORACLE is thinking deeply...*' });
  try {
    const reply = await ai(question, { system: ORACLE_SYSTEM, maxTokens: 2000 });
    await sock.sendMessage(from, { text: `🔮 *ORACLE — Deep Research*\n\n${reply}` });
  } catch (e) {
    await sock.sendMessage(from, { text: `❌ ${e.message}` });
  }
  return true;
}

module.exports = { matches, handle, isOracleQuery };
