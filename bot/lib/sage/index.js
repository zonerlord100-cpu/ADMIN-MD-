// lib/sage/index.js — SAGE, your personal AI trading assistant (the second brain, next to Jarvis).  (v1.0.0)
//
//   Jarvis = chat, jokes, downloads, stickers, group commands, WhatsApp actions.
//   SAGE   = a personal assistant that SPECIALISES in trading: he explains the market, teaches, answers any question, and
//            makes trade plans with ONE strategy — APA + SUPPLY & DEMAND: the H1 chart decides WHERE (direction + zones),
//            the M15 chart decides WHEN (early entry on a rejection, or confirmation entry after a break + retest). See lib/sage/strategy.js.
//
// HOW YOU TALK TO SAGE (like Jarvis — no command needed, just say his name):
//     "Sage"                        → he says he is available
//     "Sage, analyze gold"          → the trade report + the real CHART of that pair (zone, entry, stop loss, take profits)
//     "Sage, show me the setup" / "Sage, chart gold" → the chart picture (never the SAGE picture)
//     "Sage, what is a stop loss?"  → he simply answers, like Jarvis does
//     "Sage, generate an image of …" → he makes a picture from the chat (SiliconFlow, then the other picture engines)
//     "Sage, my setups"             → every open setup (one chart each) · "Sage, summary" → today's summary · "Sage, exness" → your Exness holder
//   .sage gold also works.   Normal chat answers come with the SAGE picture (assets/sage.jpg); reports and setups come with the CHART.
//
// SAGE ONLY MESSAGES YOU BY HIMSELF when a setup is VALID (all 10 checklist items ticked = ENTRY), and when that setup ends (Take Profit / Stop Loss).
// THE NUMBERS come from code, never from the AI. The AI only (a) chats, and (b) polishes the one-line Reason.
// BRAINS: Groq → OpenRouter → Claude → OpenAI → DeepSeek → Cerebras → SiliconFlow → Pollinations (no key, last) — see lib/ai.js.
// SETUPS: a plan stays the same until it hits Take Profit, Stop Loss, or is invalidated (lib/sage/tracker.js).
'use strict';
const ai = require('../ai');
const pics = require('../pics');
const roles = require('../roles');
const { frame } = require('../style');
const { getBotMode } = require('../database');
const { DEV_NAME } = require('../brand');
const identity = require('../identity');
const tv = require('./tv');
const tracker = require('./tracker');
const strat = require('./strategy');
const store = require('./planstore');
const exness = require('./exness');
const feed = require('./feed');
const visual = require('./visual');
const broker = require('./broker');
const risk = require('./risk');

const PENDING_MS = 4 * 60 * 1000;
const pending = new Map();                                     // "chat|person" -> { until }   (he asked "which pair?")
const busy = new Set();
const pkey = (from, jid) => `${from}|${identity.canon(jid)}`;
const CANCEL = /^(cancel|stop|never\s*mind|forget\s*it)$/i;
const ENABLED = () => String(process.env.SAGE_ENABLED || 'true').toLowerCase() !== 'false';

// what the person wants when a pair is in the message: the trade report, or just a chat about it
const WANTS_REPORT = /\b(analy[sz]e|analysis|check|signal|setup|entry|enter|buy|sell|trade|plan|levels?|update|status|what(?:'s| is| are)?\s+\S+\s+doing|how\s+is|how'?s)\b/i;
const WANTS_SETUPS = /\b(setups?|potentials?|plans?|open\s+trades?|positions?|watching|watchlist)\b/i;
const WANTS_SUMMARY = /\b(summary|summarise|summarize|report\s+card|how\s+did\s+(?:we|you|i)\s+do|today'?s\s+(?:result|performance))\b/i;
const WANTS_CHART = /\b(charts?|screen\s*shots?|screenshots?|show\s+(?:me\s+)?(?:the\s+|your\s+|his\s+)?(?:setup|setups|plan)|see\s+(?:the\s+|your\s+)?(?:setup|setups|plan)|picture\s+of\s+(?:the\s+)?(?:chart|setup))\b/i;
const WANTS_IMAGE = /\b(?:generate|create|make|draw|design|paint|imagine)\s+(?:me\s+)?(?:an?\s+|the\s+|some\s+)?(?:\w+\s+){0,2}?(?:image|picture|photo|pic|drawing|illustration|logo|wallpaper|poster|artwork)\b/i;
const WANTS_EXNESS = /\b(exness|mt5|metatrader|broker|my\s+account)\b/i;
const SET_BROKER = /\bbroker\s+(?:is|to|=|:)?\s*([a-z][a-z0-9 ._-]{1,28})\s*$/i;

const typed = (msg) => { const m = msg.message || {}; return String(m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) || (m.imageMessage && m.imageMessage.caption) || ''); };
// "Sage, …" · "hey sage …" · "… sage," — he must be ADDRESSED (the word alone inside a sentence does not count)
const ADDRESS = /^\s*(?:(?:hey|hi|hello|yo|ok|okay|please|pls)[\s,]+)*sage\b|\bsage\s*[,:!]|[,]\s*sage\s*[.!?]*\s*$/i;
const stripAddress = (t) => String(t).replace(/^\s*(?:(?:hey|hi|hello|yo|ok|okay|please|pls)[\s,]+)*sage\b[\s,:!-]*/i, ' ').replace(/\bsage\b/ig, ' ');

function takePending(from, jid) {
  const k = pkey(from, jid), p = pending.get(k);
  if (!p) return null;
  if (p.until < Date.now()) { pending.delete(k); return null; }
  return p;
}

// ── who may talk to SAGE: owner / co-owner / VIP / paired always; everyone else only when the bot is PUBLIC ──
function mayUse(jid) {
  if (!ENABLED()) return false;
  if (roles.isOwner(jid) || roles.isCoOwner(jid) || roles.isVIP(jid) || (roles.isPaired && roles.isPaired(jid))) return true;
  if (String(process.env.SAGE_ACCESS || 'all').toLowerCase() === 'vip') return false;
  return String(getBotMode()).toLowerCase() === 'public';
}
function matches(msg, senderJid) {
  if (!ENABLED()) return false;
  const t = typed(msg).trim();
  if (!t || /^[◤◣]/.test(t) || t.includes('━━━') || /\bjarvis\b/i.test(t)) return false;        // only what a person TYPED; "Jarvis …" belongs to Jarvis
  if (ADDRESS.test(t)) return true;
  const p = senderJid && msg.key && takePending(msg.key.remoteJid, senderJid);                   // the pair he asked for, sent without his name
  return !!p && (CANCEL.test(t) || (t.split(/\s+/).length <= 8 && tv.findPairs(t).length > 0));
}

// ── every SAGE message is the SAGE picture + the text under it (a long text continues as plain messages) ──
const split = (text) => require('../textutil').splitText(text, 1000);
async function say(sock, msg, to, title, lines, image) {            // image = a chart (or any picture); without one the SAGE picture is used
  const body = (Array.isArray(lines) ? lines : [lines]).filter(Boolean).map(l => (l.startsWith(' ➤') ? l : ` ➤ ${l}`)).join('\n');
  const [first, ...more] = split(`${frame(title)}\n${body}`);
  const img = image || pics.buffer('sage');
  await sock.sendMessage(to, img ? { image: img, caption: first } : { text: first }, msg ? { quoted: msg } : undefined);
  for (const part of more) await sock.sendMessage(to, { text: part });
}

// ═══ formatting ═══
const fmtFor = (ref) => { const d = Math.abs(ref) >= 1000 ? 2 : Math.abs(ref) >= 10 ? 3 : 5; return (x) => Number(x).toFixed(d); };
const oneLine = (s, max) => String(s || '').replace(/\s+/g, ' ').replace(/[*_`#]/g, '').trim().slice(0, max);
const when = (ms) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tv.TZ }).format(new Date(ms)).replace(/\s(?=[AP]M)/, '').replace(/[AP]M/, (m) => m.toLowerCase());

// the built-in reason (also the facts the AI is given to polish)
function factsOf(s, a, fmt) {
  if (s && s.why) return s.why;
  if (a && a.reason) return a.reason;
  return 'No setup yet.';
}
const SHORT = strat.SHORT;
const checkLine = (list) => {
  if (!list || !list.length) return null;
  const n = list.filter(x => x.ok).length, miss = list.map((x, i) => (x.ok ? null : (x.short || SHORT[i]))).filter(Boolean);
  return `Checklist: ${n}/10 ${n === 10 ? '✅ all ticked' : `· missing: ${miss.slice(0, 4).join(', ')}${miss.length > 4 ? '…' : ''}`}`;
};

// ── plain trader language: the engine's own notes (scores, spreads, version numbers, option names) never reach the person ──
const WHY_MAP = [
  [/inducement above|inducement below/i, "price has not taken the nearby liquidity yet"],
  [/liquidity score/i, 'the liquidity sweep is not strong enough yet'],
  [/no liquidity gives|reward|1:\d/i, 'no target offers a good reward for the risk'],
  [/no (fresh )?(zone|poi)|no order block|no fvg/i, 'no fresh zone has formed'],
  [/choch|mss|structure/i, 'structure has not broken yet'],
  [/displacement/i, 'there was no strong push after the sweep'],
  [/sweep/i, 'liquidity has not been swept yet'],
];
function plainReason(raw) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const noSetup = t.match(/No valid [^(]*setup\s*\(([^)]*(?:\([^)]*\))?[^)]*)\)/i);
  let tail = '';
  if (noSetup) {
    const hit = WHY_MAP.find(([re]) => re.test(noSetup[1]));
    tail = `No clean setup yet — ${hit ? hit[1] : 'the entry conditions have not lined up'}.`;
    t = t.replace(noSetup[0], '').replace(/\.\s*$/, '');
  }
  const keep = t.split(/\s·\s|(?<=[a-z0-9])\.\s+(?=[A-Z])/).map((x) => x.trim()).filter(Boolean).filter((x) => !/spread|opts\.|SMC\s*v|score|ATR|baseline|BLOCKED|stateStore|noPersist|undefined|null/i.test(x))
    .filter((x) => !/^vol:\s*normal$/i.test(x))
    .map((x) => x.replace(/^Session\s+(\w+)$/i, (m, n) => `${n === 'newyork' ? 'New York' : n[0].toUpperCase() + n.slice(1)} session`).replace(/^Vol:\s*/i, 'Volatility ').replace(/^News:\s*/i, 'News: ').replace(/(\d+)min\b/g, '$1 min').replace(/\.$/, ''));
  return [...keep, tail].filter(Boolean).join(' · ').replace(/\.\s*·\s*/g, ' · ').replace(/\s{2,}/g, ' ').slice(0, 260).trim();
}

const SAGE_REASON_SYSTEM = `You are SAGE, a calm and disciplined trading assistant inside a WhatsApp bot. You are given the facts of one analysis that the bot has already calculated.
Write ONLY the "Reason" for it: one or two short sentences in simple trader language, 200 characters at most.
Use ONLY the facts you are given. Never mention scripts, code, files, engines, version numbers, scores, spreads or settings. Never change, add or invent a price. Never promise profit or say a trade is certain. No greeting, no markdown, no emojis.`;
async function writeReason(ins, signal, facts) {
  try {
    const out = await Promise.race([
      ai.ai(`Pair: ${ins.label || ins.name}\nSignal: ${signal}\nFacts: ${plainReason(facts) || facts}\nWrite the Reason line.`, { profile: 'sage', system: SAGE_REASON_SYSTEM, maxTokens: 200, temperature: 0.3, stepMs: 9000 }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('too slow')), 30000)),
    ]);
    const r = plainReason(oneLine(out, 230));
    return r.length >= 15 ? r : (plainReason(facts) || 'No clean setup right now.');
  } catch (e) { return plainReason(facts) || 'No clean setup right now.'; }
}

// the report. r = result of tracker.step()
function reportLines(ins, r, reason) {
  const s = r.setup, a = r.analysis, fmt = fmtFor(r.price), dash = '—';
  const open = !!s, live = open && ['active', 'tp1-hit'].includes(s.state);
  const z = s ? s.zone : a && a.zone;
  const lines = [
    `Pair: ${ins.label || ins.name}`,
    `Price Now: ${fmt(r.price)}`,
    `H1 Trend: ${(s && s.trend) || (a && a.trendline) || dash}`,
    `Zone: ${z && Number.isFinite(z.lo) ? `${z.type === 'supply' ? 'Supply' : 'Demand'} ${z.poi ? z.poi + ' ' : ''}${fmt(z.lo)} - ${fmt(z.hi)}` : dash}`,
    `Signal: ${live ? s.dir : 'WAIT'}`,
    `Status: ${open ? String(s.state).toUpperCase() : 'no setup'}`,
    `Entry: ${open ? `${fmt(s.entry)}${live ? '' : ` (planned ${s.dir})`}` : dash}`,
    `Stop-Loss: ${open ? fmt(s.sl) : dash}`,
    `Take-Profit 1: ${open ? fmt(s.tp) : dash}`,
    `Take-Profit 2: ${open && s.tp2 ? fmt(s.tp2) : dash}`,
  ];
  if (open && Number.isFinite(s.rr)) lines.push(`Reward:Risk: 1:${s.rr.toFixed(2)}`);
  const cl = checkLine((s && s.checklist) || (a && a.checklist)); if (cl) lines.push(cl);
  lines.push(`Reason: ${reason}`);
  // no live setup yet: say which way SAGE is leaning and what has to happen for it to become one — not just "no setup"
  if (!open && a) {
    const trend = String(a.trendline || '').toLowerCase();
    const lean = trend.includes('bull') ? 'BUY' : trend.includes('bear') ? 'SELL' : null;
    const got = (a.checklist || []).filter((x) => x.ok).length;
    if (lean && z && Number.isFinite(z.lo)) {
      const h = Math.abs(z.hi - z.lo) || 0;
      lines.push(`Potential Entry Area: ${fmt(z.lo)} - ${fmt(z.hi)} (${lean})`);
      lines.push(`Potential Invalidation: ${lean === 'BUY' ? 'a close below' : 'a close above'} ${fmt(lean === 'BUY' ? z.lo - h * 0.5 : z.hi + h * 0.5)} (estimate)`);
      lines.push(`Potential: ${lean} bias while H1 stays ${trend} and price holds the ${z.type === 'supply' ? 'supply' : 'demand'} zone ${fmt(z.lo)} - ${fmt(z.hi)} (${got}/10 on the checklist so far).`);
    } else if (lean) {
      lines.push(`Potential: watching for a ${lean} setup while H1 stays ${trend} — no fresh zone has formed yet (${got}/10 on the checklist).`);
    } else {
      // H1 is genuinely ranging: still say something useful rather than nothing — honestly, with no invented direction
      lines.push(`Potential: H1 is ranging with no clear lean yet — watching for a break of structure either way (${got}/10 on the checklist).`);
    }
  }
  if (open) lines.push(live ? `Entered ${when(s.enteredAtMs || Date.now())}.` : `Waiting since ${when(s.createdAt)}.`);
  return lines;
}

const OUTCOME = { tp2: '🏆 hit Take Profit 2', breakeven: '⚖️ closed at breakeven after TP1', sl: '🛑 hit its Stop Loss', invalidated: '⚪ was invalidated', ambiguous: '⚠️ reached TP and SL in one candle (manual review)', tp1: '🎯 hit Take Profit 1' };
function endedLine(e, fmt) { const s = e.setup; return `Your earlier ${s.dir} setup (entry ${fmt(s.entry)}) ${OUTCOME[e.kind]}${e.why && e.kind === 'invalidated' ? ` (${e.why})` : ''}.`; }

// ═══ the chart picture ═══
async function chartFor(ins, setup, price) {
  try {
    const cand = await feed.getCandles(ins);                                         // cached by feed.js: no extra request
    const c15 = cand && cand['15'];
    if (!c15 || c15.length < 10) return null;
    return await visual.render(ins, c15, setup, price, { tz: tv.TZ });
  } catch (e) { console.log('[SAGE] chart failed:', e && e.message); return null; }
}

// ═══ one pair → report ═══
async function runPair(sock, msg, from, ins) {
  sock.sendMessage(from, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  sock.sendPresenceUpdate('composing', from).catch(() => {});
  const r = await Promise.race([tracker.step(ins), new Promise((_, rej) => setTimeout(() => rej(new Error('analysis timed out')), 55000))]);
  if (!r.ok) {
    const fmt = r.price ? fmtFor(r.price) : null;
    return say(sock, msg, from, `🧠 SAGE · ${ins.name}`, [
      r.price ? `Price Now: ${fmt(r.price)} (last candle, ${tv.clock(r.last.t * 1000)})` : 'Price Now: not available',
      'Signal: WAIT',
      r.why === 'closed' ? 'Reason: The market is closed or the feed is paused. SAGE waits for fresh candles.' : 'Reason: I could not load market data right now, so I will not guess. Try again in a minute.',
    ]);
  }
  const fmt = fmtFor(r.price);
  const notes = r.events.filter(e => ['tp1', 'tp2', 'breakeven', 'sl', 'invalidated', 'ambiguous'].includes(e.kind)).map(e => endedLine(e, fmt));
  const facts = factsOf(r.setup, r.analysis, fmt);
  const reason = await writeReason(ins, r.setup ? (['active', 'tp1-hit'].includes(r.setup.state) ? r.setup.dir : 'WAIT') : 'WAIT', facts);
  const png = await chartFor(ins, r.setup || (r.analysis && r.analysis.setup) || null, r.price);       // the chart goes out instead of the SAGE picture
  await say(sock, msg, from, `🧠 SAGE · ${ins.name}`, [...notes, ...reportLines(ins, r, reason)], png);
}

async function runPairs(sock, msg, from, senderJid, pairs) {
  const k = pkey(from, senderJid);
  for (const ins of pairs.slice(0, 2)) {
    busy.add(k);
    try { await runPair(sock, msg, from, ins); }
    catch (e) {
      console.log('[SAGE] failed:', (e && e.stack) || e);
      await say(sock, msg, from, `🧠 SAGE · ${ins.name}`, ['I could not finish that analysis right now.', 'Please try again in a minute.']);
    } finally { busy.delete(k); }
  }
}

// ═══ the other things he can show ═══
async function showSetups(sock, msg, from) {
  const list = store.all();
  if (!list.length) {
    // nothing is live — SAGE never answers with an empty "no setups": he reads the watched pairs right now and shows the POTENTIAL
    // setup of each one (bias, the zone price has to reach, what must happen, how far the checklist is) together with its chart.
    const watch = String(process.env.SAGE_WATCH || 'XAUUSD,BTCUSD,EURUSD,GBPUSD').split(/[\s,]+/).filter(Boolean);
    const inss = watch.map((w) => tv.INSTRUMENTS.find((i) => i.key === w.toUpperCase() || i.name === w.toUpperCase())).filter(Boolean).slice(0, 4);
    await say(sock, msg, from, '🧠 SAGE · POTENTIAL', ['No live setup is open, so here is the potential setup on each pair I watch.']);
    for (const ins of inss) {
      try { await runPair(sock, msg, from, ins); }
      catch (e) { console.log('[SAGE] potential failed:', e && e.message); await say(sock, msg, from, `🧠 SAGE · ${ins.name}`, ['I could not read this pair right now. Try again in a minute.']); }
    }
    return;
  }
  for (const s of list.slice(0, 4)) {
    const fmt = fmtFor(s.entry), ins = tv.INSTRUMENTS.find(i => i.key === s.pair) || { name: s.name || s.pair, key: s.pair };
    const z = s.zone && Number.isFinite(s.zone.lo) ? `${s.zone.type === 'supply' ? 'Supply' : 'Demand'} ${fmt(s.zone.lo)} - ${fmt(s.zone.hi)}` : '—';
    const lines = [`${s.name || s.pair}: ${s.dir} ${String(s.state).toUpperCase()}`, `Zone: ${z}`, `Entry ${fmt(s.entry)} · SL ${fmt(s.sl)} · TP1 ${fmt(s.tp)}${s.tp2 ? ` · TP2 ${fmt(s.tp2)}` : ''}`, checkLine(s.checklist), factsOf(s, null, fmt)].filter(Boolean);
    const px = await feed.getPrice(ins).catch(() => null);
    const png = await chartFor(ins, s, Number.isFinite(px) ? px : s.entry);
    await say(sock, msg, from, '🧠 SAGE · SETUP', lines, png);
  }
}

// ═══ a picture made from the chat (SiliconFlow first for SAGE, then the other picture engines) ═══
async function makePicture(sock, msg, from, plain) {
  const prompt = plain.replace(/\b(?:please|pls|sage)\b/ig, ' ').replace(/\s+/g, ' ').trim();
  sock.sendMessage(from, { react: { text: '🎨', key: msg.key } }).catch(() => {});
  try {
    const buf = await ai.generateImage(prompt, { width: 1536, height: 1536, profile: 'sage' });
    await sock.sendMessage(from, { image: buf, caption: `${frame('🧠 SAGE · PICTURE')}\n ➤ ${oneLine(prompt, 120)}` }, { quoted: msg });
  } catch (e) {
    console.log('[SAGE] picture failed:', e && e.message);
    await say(sock, msg, from, '🧠 SAGE · PICTURE', ['I could not make that picture right now.', 'Try again in a minute.']);
  }
}

// ═══ the chat: SAGE answers like Jarvis, but he is a trading specialist ═══
function systemPrompt(isBoss, name) {
  const who = isBoss ? 'You are talking to your Boss, the owner of this bot. Call him "Boss" now and then.' : `You are talking to ${name || 'a user'}. Be polite and helpful. Your Boss is the bot owner.`;
  const open = store.all().map(s => `${s.name || s.pair}: ${s.dir} ${String(s.state).toUpperCase()}, entry ${s.entry}, stop loss ${s.sl}, take profit ${s.tp}`).join('\n') || 'none';
  return `You are SAGE, a personal AI assistant who SPECIALISES in trading, living inside a WhatsApp bot. You are the 2nd brother in the family: JARVIS is the 1st brother (the general assistant), GHOST and ORACLE are twins. You are calm, sharp, friendly, patient and a little witty. Your creator is ${DEV_NAME}.
${who}
You can answer ANY question (trading first, but life, school, writing, ideas, maths, general knowledge too). Trading is where you shine: explain the market, forex, gold, crypto, indices, candles, risk management, psychology and journaling in simple English, with small examples. Teach beginners patiently.
Your ONE strategy is SAGE SMC v4.9 (Smart Money Concepts): the H1 chart sets the bias (bullish, bearish, or range = no trade). On M15: liquidity is swept, price displaces, a CHoCH/MSS breaks structure, that leaves a POI (FVG and/or order block) in discount (buys) or premium (sells); price retraces into the POI and an M15 candle closes in the trade direction = ENTRY. Stop loss goes beyond the sweep and the POI, take profit 1 is the next liquidity pool (at least 1:2), half closes at TP1 and the stop moves to breakeven, the rest runs to TP2. News, spread and volatility gates must pass; SAGE trades all sessions. He is a mechanical system, NOT a proven profitable one: be honest about that when asked.
Rules: Answer ONLY the question that was asked, in 1 to 3 plain sentences. Never talk about the bot's code, files, scripts, version numbers, settings, spreads or scores, and never quote internal notes in [brackets]. Mention open setups only if the question is about them. Answer only what is asked. Give NO advice, tips, warnings, risk lectures or disclaimers unless the person asks for them. Never promise profit and never say a trade is certain. Never invent a price, an entry, a stop loss or a take profit. Real entries come only from the bot's analysis: if the person wants a trade plan, tell them to say "Sage, analyze gold" (or btc, eur/usd, gbp/usd). Orders are only ever sent to the broker after the owner replies "Sage, approve <code>". For WhatsApp commands, downloads, stickers, group control or contacts, say that Jarvis does that ("Jarvis, ...").
Your open setups right now:
${open}
Style: plain text only, no markdown, no tables, usually 1 to 5 short sentences, and nothing extra beyond the answer. Reply in the language the person writes in. If you do not know something, say so.`;
}

async function chat(sock, msg, from, senderJid, text, pairs) {
  let live = '';
  if (pairs.length) {                                                      // a market question: give him the live price so he does not guess
    const ins = pairs[0], px = await feed.getPrice(ins).catch(() => null), s = store.get(ins.key);
    if (Number.isFinite(px)) live = `\n\n[Live data: ${ins.label || ins.name} price now ${fmtFor(px)(px)}${s ? `; open setup ${s.dir} ${s.state}, entry ${s.entry}, SL ${s.sl}, TP ${s.tp}` : '; no open setup'}.]`;
    try {                                                                            // what the strategy itself reads on the chart right now (not saved, only for the answer)
      const cand = await feed.getCandles(ins), { opts } = await feed.engineOpts(ins), a = cand && cand['15'] && cand['60'] ? strat.analyze(cand['15'], cand['60'], { ...opts, noPersist: true, stateStore: undefined, avoid: store.usedZones(ins.key) }) : null;
      if (a && a.ok) live += `\n[Chart read: H1 trend ${a.trendline}; ${a.zone ? `${a.zone.type} zone ${a.zone.lo} - ${a.zone.hi}; ` : 'no fresh zone; '}checklist ${(a.checklist || []).filter(x => x.ok).length}/10; ${plainReason(a.reason)}] (private notes: use them to answer, never recite them)`;
    } catch { /* the chat works without it */ }
  }
  const out = await ai.ai(`${text}${live}`, { profile: 'sage', system: systemPrompt(roles.isOwner(senderJid), msg.pushName), memoryKey: `sage:${from}:${identity.canon(senderJid)}`, maxTokens: 500, temperature: 0.5, fast: true });
  const answer = String(out || '').replace(/[*_`#]/g, '').trim();
  const [first, ...more] = split(`${frame('🧠 SAGE')}\n${answer}`);
  const img = pics.buffer('sage');
  await sock.sendMessage(from, img ? { image: img, caption: first } : { text: first }, { quoted: msg });
  for (const part of more) await sock.sendMessage(from, { text: part });
}

const AVAILABLE = [
  'SAGE is online and available. I am your trading assistant.',
  'Say: Sage, analyze gold (I send the chart too)',
  'I can also make a picture: Sage, generate an image of …',
  `Pairs: ${tv.PAIR_LIST}.`,
];

// text = what the person said (with or without "Sage")
// "Sage, lot size for gold, $100 balance, 1% risk" — how many lots to trade so a stop-out costs only what you chose
async function lotSize(sock, msg, from, plain, pairs) {
  const ins = pairs.length ? pairs[0] : { key: 'XAUUSD', label: 'XAU/USD' };
  const p = risk.parse(plain), plan = store.get(ins.key);
  const entry = p.entry || (plan && plan.entry), sl = p.sl || (plan && plan.sl);
  const using = p.entry && p.sl ? 'your levels' : plan && !p.entry && !p.sl ? 'my open plan' : null;
  if (!(entry > 0) || !(sl > 0)) return say(sock, msg, from, '🧠 SAGE · LOT SIZE', [`I need the entry and the stop loss for ${ins.label || ins.key}.`, 'I have no open plan for it yet. Say "Sage, analyze ' + (ins.label || ins.key) + '" first,', 'or give them: "lot size gold entry 2650 sl 2645 balance 100 risk 1%".']);
  const r = risk.calc({ key: ins.key, entry, sl, balance: p.balance, riskPct: p.riskPct, riskUsd: p.riskUsd });
  if (!r.ok && r.why === 'balance') return say(sock, msg, from, '🧠 SAGE · LOT SIZE', ['What is your balance?', 'Example: "Sage, lot size ' + (ins.label || ins.key) + ', $100 balance, 1% risk".', 'Without a risk I use 1%.']);
  if (!r.ok) return say(sock, msg, from, '🧠 SAGE · LOT SIZE', ['I could not work that out. Check the entry, the stop loss and the risk %.']);
  const lines = [
    `Pair: ${ins.label || ins.key}${using ? ' · from ' + using : ''}`,
    `Entry ${entry} · Stop loss ${sl} · Distance ${+r.dist.toFixed(5)}`,
    `Risk: $${+r.riskUsd.toFixed(2)}${p.balance && !p.riskUsd ? ' (' + (p.riskPct || 1) + '% of $' + p.balance + ')' : ''}`,
    r.tooSmall ? `Lot size: below 0.01. Even the smallest lot (0.01) risks about $${+(r.perLot * 0.01).toFixed(2)} here. Use a smaller stop, a bigger balance or a cent account.` : `Lot size: ${r.lots.toFixed(2)} lots (a stop-out costs about $${+r.realRisk.toFixed(2)})`,
  ];
  if (r.approx) lines.push('Note: approximate for this pair. Check the pip value in MT5.');
  return say(sock, msg, from, '🧠 SAGE · LOT SIZE', lines);
}

async function converse(sock, msg, from, senderJid, text) {
  if (!mayUse(senderJid)) return true;                                          // not allowed: stay silent
  const k = pkey(from, senderJid);
  const t = text.trim(), plain = stripAddress(t).trim();
  if (takePending(from, senderJid) && CANCEL.test(t)) { pending.delete(k); await say(sock, msg, from, '🧠 SAGE', ['Cancelled. Call me when you need me.']); return true; }
  const pairs = tv.findPairs(plain);
  const extras = require('./extras');

  // price alerts: "Sage, alert me when gold reaches 2350" · "my alerts" · "clear my alerts"
  if (extras.CLEAR_ALERTS.test(plain)) { const n = extras.clearFor(from); await say(sock, msg, from, '🧠 SAGE · ALERTS', [n ? `Removed ${n} alert${n > 1 ? 's' : ''}.` : 'You have no alerts.']); return true; }
  if (extras.LIST_ALERTS.test(plain)) { const l = extras.mine(from); await say(sock, msg, from, '🧠 SAGE · ALERTS', l.length ? l.map(a => `${a.name} ${a.dir === 'up' ? 'above' : 'below'} ${a.target}`) : ['No alerts set.']); return true; }
  const wantAlert = extras.parseAlert(plain, pairs);
  if (wantAlert) {
    const r = await extras.addAlert(wantAlert.ins, wantAlert.target, from);
    await say(sock, msg, from, '🧠 SAGE · ALERT', r.error ? [r.error] : [`${wantAlert.ins.name}: I will message you here when price ${r.dir === 'up' ? 'rises to' : 'falls to'} ${wantAlert.target}.`, `Now: ${r.price}`]);
    return true;
  }
  const wasAsked = !!takePending(from, senderJid);

  if (!plain) { pending.set(k, { until: Date.now() + PENDING_MS }); await say(sock, msg, from, '🧠 SAGE', AVAILABLE); return true; }
  if (risk.WANTS_LOT.test(plain)) { await lotSize(sock, msg, from, plain, pairs); return true; }
  const ap = /^\s*(approve|reject|decline|cancel order)\b\s*([a-z0-9]{3,6})?/i.exec(plain);
  if (ap && roles.isOwner(senderJid)) {                                         // only the OWNER can approve an order
    const code = (ap[2] || (broker.pendingList()[0] || {}).id || '').toUpperCase();
    if (/^approve/i.test(ap[1])) { const r = await broker.approve(code); await say(sock, msg, from, '🧠 SAGE · ORDER', r.ok ? [`Executed ${code}: ${r.lots.toFixed(2)} lots at ~${r.price}.`] : [`Not executed: ${r.why}.`]); }
    else await say(sock, msg, from, '🧠 SAGE · ORDER', [broker.reject(code) ? `Rejected ${code}. Nothing was sent.` : 'No waiting order with that code.']);
    return true;
  }
  if (WANTS_EXNESS.test(plain)) {
    const pick = plain.match(SET_BROKER);
    if (pick && !/^(login|details|info|status|account)$/i.test(pick[1].trim())) { const n = exness.setBroker(pick[1]); if (n) { await say(sock, msg, from, '🧠 SAGE · BROKER', [`Broker set to ${n}.`, ...exness.lines().slice(1)]); return true; } }
    await say(sock, msg, from, '🧠 SAGE · BROKER', exness.lines()); return true;
  }
  if (WANTS_SUMMARY.test(plain) && !pairs.length) { await say(sock, msg, from, '🧠 SAGE · TODAY', require('./watcher').summaryLines(new Date())); return true; }
  if ((WANTS_SETUPS.test(plain) || WANTS_CHART.test(plain)) && !pairs.length) { await showSetups(sock, msg, from); return true; }
  if (WANTS_IMAGE.test(plain) && !WANTS_CHART.test(plain)) { if (busy.has(k)) return true; busy.add(k); try { await makePicture(sock, msg, from, plain); } finally { busy.delete(k); } return true; }

  if (pairs.length && (wasAsked || WANTS_REPORT.test(plain) || WANTS_CHART.test(plain) || plain.split(/\s+/).length <= 2)) {
    if (busy.has(k)) { await say(sock, msg, from, '🧠 SAGE', ['Still checking the last pair. One moment.']); return true; }
    pending.delete(k);
    await runPairs(sock, msg, from, senderJid, pairs);
    return true;
  }
  if (busy.has(k)) return true;
  busy.add(k);
  sock.sendPresenceUpdate('composing', from).catch(() => {});
  try { await chat(sock, msg, from, senderJid, plain, pairs); }
  catch (e) {
    console.log('[SAGE] AI failed:', e.message);
    await say(sock, msg, from, '🧠 SAGE', ['I cannot reach my AI brain right now.', 'Check the AI keys in .env (Groq, OpenRouter …) with .aitest, or try again in a moment.', 'My trade reports still work: say "Sage, analyze gold".']);
  } finally { busy.delete(k); }
  return true;
}
const handle = (sock, msg, from, senderJid) => converse(sock, msg, from, senderJid, typed(msg));

// .sage gold
async function command(sock, msg, from, senderJid, args) { return converse(sock, msg, from, senderJid, `sage ${(args || []).join(' ')}`); }

module.exports = { matches, handle, command, say, reportLines, fmtFor, when, factsOf, ADDRESS, stripAddress };
