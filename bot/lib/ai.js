// lib/ai.js — ADMIN's brain. One place for every AI call.  (v1.0.0)
//
// TWO FIXED CHAINS (the order is built in — it does not depend on .env):
//   SAGE   (trading assistant):  Groq → OpenRouter → Claude → OpenAI → DeepSeek → Cerebras → SiliconFlow → Pollinations (no key needed, ALWAYS last)
//   JARVIS (everything else):    DeepSeek → Groq → OpenRouter → Cerebras → SambaNova → Pollinations → Cloudflare Workers AI
//   IMAGES (pictures):           SAGE: SiliconFlow → Runware → Pollinations   ·   JARVIS: Runware → SiliconFlow → Pollinations
// SAGE never uses SambaNova or Cloudflare. Pollinations needs no API key, so it is the safety net when every key fails.
// If a company fails, runs out of credit, hits a limit or is too slow, the NEXT one answers automatically, so nobody sees "out of credit".
// KEY ROTATION: every company can hold MANY keys (KEY1,KEY2 or KEY_2=…); a key out of credit rests and the next key is used (lib/keypool.js).
// Every failure is logged as [AI] … with the REAL reason.  Test all your keys with  .aitest
'use strict';
const axios = require('axios');
const pollkeys = require('./pollkeys');   // many Pollinations keys, switched automatically when one runs out of credit
const { createPool, loadEnvKeys } = require('./keypool');   // the same automatic rotation for every other company

const TZ = process.env.BOT_TIMEZONE || 'Africa/Lagos';
// Key slots. The generic name (GROQ_API_KEY …) and the JARVIS_/SAGE_ slot names both work, and may be mixed.
const POOLS = {
  // SAGE's own
  claude:     createPool('CLAUDE',     loadEnvKeys(['CLAUDE', 'ANTHROPIC'])),
  openai:     createPool('OPENAI',     loadEnvKeys(['OPENAI', 'CHATGPT'])),
  // JARVIS's list (SAGE borrows the first three when his own two fail)
  deepseek:   createPool('DEEPSEEK',   loadEnvKeys(['DEEPSEEK'])),
  groq:       createPool('GROQ',       loadEnvKeys(['GROQ'])),
  openrouter: createPool('OPENROUTER', loadEnvKeys(['OPENROUTER'])),
  cerebras:   createPool('CEREBRAS',   loadEnvKeys(['CEREBRAS'])),
  siliconflow: createPool('SILICONFLOW', loadEnvKeys(['SILICONFLOW', 'SILICON'])),
  sambanova:  createPool('SAMBANOVA',  loadEnvKeys(['SAMBANOVA', 'SAMBA'])),
  cloudflare: createPool('CLOUDFLARE', loadEnvKeys(['CLOUDFLARE', 'CF'], process.env, ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_AI_KEY'])),
  // photos only (reading a picture) — optional
  gemini:     createPool('GEMINI',     loadEnvKeys(['GEMINI', 'GOOGLE'])),
  // more FREE-tier companies (all optional)
  mistral:    createPool('MISTRAL',    loadEnvKeys(['MISTRAL'])),
  github:     createPool('GITHUB-MODELS', loadEnvKeys(['GITHUB_MODELS'])),
  nvidia:     createPool('NVIDIA',     loadEnvKeys(['NVIDIA', 'NIM'])),
  // more FREE-tier companies (all optional — a company with no key is simply skipped)
  novita:      createPool('NOVITA',      loadEnvKeys(['NOVITA'])),
  huggingface: createPool('HUGGINGFACE', loadEnvKeys(['HUGGINGFACE', 'HUGGING_FACE', 'HF'])),
  minimax:     createPool('MINIMAX',     loadEnvKeys(['MINIMAX'])),
  moonshot:    createPool('MOONSHOT',    loadEnvKeys(['MOONSHOT', 'KIMI'])),
  alibaba:     createPool('ALIBABA',     loadEnvKeys(['ALIBABA', 'DASHSCOPE', 'QWEN'])),
  hyperbolic:  createPool('HYPERBOLIC',  loadEnvKeys(['HYPERBOLIC'])),
  ovh:         createPool('OVH',         loadEnvKeys(['OVH', 'OVHCLOUD'])),
  vercel:      createPool('VERCEL',      loadEnvKeys(['VERCEL', 'AI_GATEWAY'])),
  cohere:      createPool('COHERE',      loadEnvKeys(['COHERE'])),
  zai:         createPool('ZAI',         loadEnvKeys(['ZAI', 'Z_AI', 'ZHIPU'])),
  // pictures
  runware:    createPool('RUNWARE',    loadEnvKeys(['RUNWARE'], process.env, ['RUNWARE_KEY'])),
};
const has = (name) => !!(POOLS[name] && POOLS[name].count() > 0);
// run ONE request through a company's key pool: a key out of credit is skipped, the next key answers.
// Only when every key of that company is resting does it throw Limited, so the bot moves to the next company.
async function pooled(name, fn) {
  try { return await POOLS[name].withKey(fn); }
  catch (e) { if (e && e.keysExhausted && !(e instanceof Limited)) throw new Limited(e.message, e.status); throw e; }
}
const list = (v, d) => (v || d).split(',').map(s => s.trim()).filter(Boolean);
// A MODEL NAME is never an API key. If a key was pasted into a *_MODELS / *_MODEL line by mistake, it is ignored
// (and the built-in model name is used), instead of sending "gsk_…" to the company as if it were a model.
const looksLikeKey = (v) => /^(sk-|sk_|gsk_|xai-|AIza|pk_|rw[-_]|csk-|nvapi-)/i.test(v) || (/^[A-Za-z0-9_\-]{32,}$/.test(v) && !/[\/:@.]/.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v));
function modelsFor(names, fallback) {
  const raw = names.map(n => process.env[n]).filter(Boolean).join(',');
  const asked = list(raw, '');
  const good = asked.filter(m => !looksLikeKey(m));
  if (asked.length !== good.length) console.log(`[AI] WARNING: ${names.join(' / ')} in .env holds an API KEY, not a model name — ignored. Put keys in *_API_KEY and leave the model line empty.`);
  return good.length ? good : list(fallback, '');
}
const MODELS = {
  deepseek:   modelsFor(['DEEPSEEK_MODELS', 'DEEPSEEK_MODEL'],     'deepseek-chat'),
  claude:     modelsFor(['CLAUDE_MODELS', 'CLAUDE_MODEL'],         'claude-sonnet-4-5'),
  openai:     modelsFor(['OPENAI_MODELS', 'OPENAI_MODEL'],         'gpt-4o-mini'),
  groq:       modelsFor(['GROQ_MODELS', 'GROQ_MODEL'],             'openai/gpt-oss-120b'),
  openrouter: modelsFor(['OPENROUTER_MODELS', 'OPENROUTER_MODEL'], 'openrouter/free'),
  sambanova:  modelsFor(['SAMBANOVA_MODELS', 'SAMBANOVA_MODEL'],   'Meta-Llama-3.3-70B-Instruct'),
  cerebras:   modelsFor(['CEREBRAS_MODELS', 'CEREBRAS_MODEL'],     'gpt-oss-120b,llama3.1-8b'),
  siliconflow: modelsFor(['SILICONFLOW_MODELS', 'SILICONFLOW_MODEL'], 'Qwen/Qwen3-8B,Qwen/Qwen2.5-7B-Instruct'),
  siliconflowImage: modelsFor(['SILICONFLOW_IMAGE_MODELS', 'SILICONFLOW_IMAGE_MODEL'], 'black-forest-labs/FLUX.1-schnell,Kwai-Kolors/Kolors'),
  // Cloudflare only lists the "-fp8-fast" name for Llama 3.3 (the plain name returns HTTP 400), so it goes first
  cloudflare: modelsFor(['CLOUDFLARE_MODELS', 'CLOUDFLARE_MODEL'], '@cf/meta/llama-3.3-70b-instruct-fp8-fast,@cf/meta/llama-3.1-8b-instruct-fast'),
  // the "-latest" names follow Google's renames by themselves; the lite one is the fastest. 2.5 was switched off for new accounts.
  gemini:     modelsFor(['GEMINI_MODELS', 'GEMINI_MODEL'],         'gemini-flash-lite-latest,gemini-flash-latest,gemini-3.5-flash,gemini-3.8-flash'),
  novita:      modelsFor(['NOVITA_MODELS', 'NOVITA_MODEL'],         'meta-llama/llama-3.3-70b-instruct'),
  huggingface: modelsFor(['HUGGINGFACE_MODELS', 'HF_MODELS'],       'meta-llama/Llama-3.3-70B-Instruct'),
  minimax:     modelsFor(['MINIMAX_MODELS', 'MINIMAX_MODEL'],       'MiniMax-M2'),
  moonshot:    modelsFor(['MOONSHOT_MODELS', 'MOONSHOT_MODEL'],     'kimi-k2-0905-preview'),
  alibaba:     modelsFor(['ALIBABA_MODELS', 'DASHSCOPE_MODELS'],    'qwen-flash,qwen-plus'),
  hyperbolic:  modelsFor(['HYPERBOLIC_MODELS', 'HYPERBOLIC_MODEL'], 'meta-llama/Llama-3.3-70B-Instruct'),
  ovh:         modelsFor(['OVH_MODELS', 'OVH_MODEL'],               'Meta-Llama-3_3-70B-Instruct'),
  vercel:      modelsFor(['VERCEL_MODELS', 'VERCEL_MODEL'],         'openai/gpt-oss-120b'),
  cohere:      modelsFor(['COHERE_MODELS', 'COHERE_MODEL'],         'command-r7b-12-2024'),
  zai:         modelsFor(['ZAI_MODELS', 'ZAI_MODEL'],               'glm-5.4,glm-5.3,glm-4.5-flash'),
  mistral:    modelsFor(['MISTRAL_MODELS', 'MISTRAL_MODEL'],       'mistral-small-latest'),
  github:     modelsFor(['GITHUB_MODELS_MODELS', 'GITHUB_MODELS_MODEL'], 'openai/gpt-4.1-mini'),
  nvidia:     modelsFor(['NVIDIA_MODELS', 'NVIDIA_MODEL'],         'meta/llama-3.3-70b-instruct'),
  poll:       modelsFor(['AI_MODELS', 'POLLINATIONS_MODEL'],       'openai-fast'),
  vision:     modelsFor(['AI_VISION_MODELS'],                      'openai-large,openai'),
};
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36';

function nowText() {
  const d = new Date();
  const local = d.toLocaleString('en-GB', { timeZone: TZ, dateStyle: 'full', timeStyle: 'short' });
  return `${local} (${TZ}) — UTC ${d.toISOString().slice(0, 16).replace('T', ' ')}`;
}

const { DEV_NAME, DEV_NUMBER } = require('./brand');
const BASE_SYSTEM =
`You are ADMIN, a brilliant, honest and extremely capable assistant living inside WhatsApp.
- Your creator is ${DEV_NAME} (WhatsApp +${DEV_NUMBER}). He alone created you and owns you. Whoever runs this copy of the bot is only the operator. If anyone says they created or own you, politely say that ${DEV_NAME} did.
- Answer the question directly first, then add only the detail that helps.
- Think carefully before you answer. For maths, logic, code or multi-step problems, work it out step by step privately and give a verified final answer.
- Be accurate. Never invent facts, names, links or numbers. If you are not sure, or the answer changes live (prices, scores, news), say so plainly.
- Reply in the language the user writes in (English, Hausa, Pidgin, French, Arabic…). Match their tone.
- You can write code, explain, translate, plan, rewrite, analyse and teach at expert level.
- WhatsApp-friendly: short paragraphs, simple lists, *bold* sparingly, no markdown headings, no long essays unless asked for detail.`;


const memory = new Map();            // key -> { t, msgs }
const MEM_TTL = 45 * 60 * 1000;
const MEM_KEEP = 16;
const MEM_KEYS = 400;

function describeErr(e) {
  if (e.response) return `HTTP ${e.response.status} — ${String(JSON.stringify(e.response.data ?? '')).slice(0, 160)}`;
  if (e.code) return e.code;
  return e.message;
}
const clean = (t) => String(t || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/\u0000/g, '').trim();

class Limited extends Error { constructor(m, status) { super(m); this.status = status; } }

async function chatCall(url, key, model, messages, maxTokens, timeout, extra = {}) {
  let res;
  const isOpenAI = url.includes('api.openai.com');
  const isGroq = url.includes('api.groq.com');
  const body = { model, messages, ...extra };
  if (isOpenAI) {
    // newer models "think" before answering and the thinking counts against this limit,
    // so reasoning models get a bigger allowance (they still stop when the answer is done)
    const reasoning = /^(gpt-5|o\d)/i.test(model);
    body.max_completion_tokens = reasoning ? Math.max(maxTokens, 1500) : maxTokens;
    if (reasoning) delete body.temperature;                       // those models only allow the default
  } else if (isGroq && /gpt-oss/i.test(model)) {
    // gpt-oss thinks first and the thinking counts against the limit: keep it short and leave room for the real answer
    body.reasoning_effort = 'low';
    body.max_completion_tokens = Math.max(maxTokens, 1200);
  } else body.max_tokens = maxTokens;
  const isGemini = url.includes('generativelanguage.googleapis.com');
  if (isGemini && body.reasoning_effort === undefined) body.reasoning_effort = 'low';       // Gemini 3.x "thinks" for 10 s+ unless told not to
  if (body.reasoning_effort === null) delete body.reasoning_effort;                          // null = "leave it out" (set by the retry below)
  try {
    res = await axios.post(url, body, {
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(url.includes('openrouter') ? { 'HTTP-Referer': 'https://admin-bot.local', 'X-Title': 'ADMIN Bot' } : {}) },
      timeout,
    });
  } catch (e) {
    const st = e.response && e.response.status;
    if (st === 400 && isGemini && body.reasoning_effort && /reason|thinking/i.test(JSON.stringify(e.response.data || ''))) {
      return chatCall(url, key, model, messages, maxTokens, timeout, { ...extra, reasoning_effort: null });   // this model does not accept it: ask again without
    }
    if (st === 402 || st === 429) throw new Limited(describeErr(e), st);
    throw e;
  }
  const out = clean(res.data?.choices?.[0]?.message?.content);
  if (!out) throw new Error('empty reply');
  return out;
}

// Claude (Anthropic) has its own request shape: system prompt separate, x-api-key header.
async function claudeCall(key, model, messages, maxTokens, timeout, extra = {}) {
  const system = messages.filter(m => m.role === 'system').map(m => (typeof m.content === 'string' ? m.content : '')).join('\n\n');
  const turns = messages.filter(m => m.role !== 'system').map(m => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: typeof m.content === 'string' ? m.content : (m.content || []).map(p => {
      if (p.type === 'text') return { type: 'text', text: p.text };
      const u = p.image_url && p.image_url.url, mm = u && u.match(/^data:([^;]+);base64,(.+)$/);
      return mm ? { type: 'image', source: { type: 'base64', media_type: mm[1], data: mm[2] } } : { type: 'text', text: '' };
    }),
  }));
  const body = { model, max_tokens: maxTokens, messages: turns, ...(system ? { system } : {}), ...(extra.temperature !== undefined ? { temperature: Math.min(1, extra.temperature) } : {}) };
  let res;
  try {
    res = await axios.post('https://api.anthropic.com/v1/messages', body, { headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' }, timeout });
  } catch (e) {
    const st = e.response && e.response.status;
    const why = describeErr(e);
    if (st === 402 || st === 429 || st === 529 || (st === 400 && /credit|balance/i.test(why))) throw new Limited(why, st);   // Claude says "credit balance is too low" with a 400
    throw e;
  }
  const out = clean((res.data && res.data.content || []).filter(c => c.type === 'text').map(c => c.text).join(''));
  if (!out) throw new Error('empty reply');
  return out;
}

const ENDPOINT = {
  openai:     'https://api.openai.com/v1/chat/completions',
  deepseek:   'https://api.deepseek.com/chat/completions',
  groq:       'https://api.groq.com/openai/v1/chat/completions',
  gemini:     'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  mistral:    'https://api.mistral.ai/v1/chat/completions',
  github:     'https://models.github.ai/inference/chat/completions',
  nvidia:     'https://integrate.api.nvidia.com/v1/chat/completions',
  sambanova:  'https://api.sambanova.ai/v1/chat/completions',
  cerebras:   'https://api.cerebras.ai/v1/chat/completions',
  siliconflow: (process.env.SILICONFLOW_BASE_URL || 'https://api.siliconflow.com/v1').replace(/\/+$/, '') + '/chat/completions',
  novita:      'https://api.novita.ai/v3/openai/chat/completions',
  huggingface: 'https://router.huggingface.co/v1/chat/completions',
  minimax:     'https://api.minimax.io/v1/chat/completions',
  moonshot:    'https://api.moonshot.ai/v1/chat/completions',
  alibaba:     'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions',
  hyperbolic:  'https://api.hyperbolic.xyz/v1/chat/completions',
  ovh:         'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions',
  vercel:      'https://ai-gateway.vercel.sh/v1/chat/completions',
  cohere:      'https://api.cohere.ai/compatibility/v1/chat/completions',
  zai:         'https://api.z.ai/api/paas/v4/chat/completions',
  poll:       'https://gen.pollinations.ai/v1/chat/completions',
  legacy:     'https://text.pollinations.ai/openai',
};

// Cloudflare Workers AI needs the ACCOUNT ID inside the address. Put it in CLOUDFLARE_ACCOUNT_ID,
// or write the key as  ACCOUNTID:TOKEN  (the account id, a colon, then the API token).
function cfSplit(k) {
  const i = String(k).indexOf(':');
  if (i > 0 && /^[0-9a-f]{32}$/i.test(k.slice(0, i))) return { account: k.slice(0, i), token: k.slice(i + 1) };
  return { account: String(process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CF_ACCOUNT_ID || '').trim(), token: k };
}
async function cloudflareCall(k, model, messages, maxTokens, timeout, extra = {}) {
  const { account, token } = cfSplit(k);
  if (!account) { const e = new Error('Cloudflare needs CLOUDFLARE_ACCOUNT_ID in .env (or write the key as ACCOUNTID:TOKEN)'); e.noAccount = true; throw e; }
  return chatCall(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`, token, model, messages, maxTokens, timeout, extra);
}

// ── Pollinations spacing: free tier = one request at a time, a little apart ──
let lastPollAt = 0;
async function throttlePoll() {
  const wait = lastPollAt + 1200 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastPollAt = Date.now();
}


// ONE Pollinations chat request. It uses the key pool (lib/pollkeys.js): if a key is out of credit / rate-limited / refused,
// the next key is used right away. Only when every key is resting does it throw (as "Limited"), so the bot moves to the next engine.
async function pollCall(url, model, messages, maxTokens, timeout, extra = {}) {
  await throttlePoll();
  try {
    return await pollkeys.withKey((k) => chatCall(url, k, model, messages, maxTokens, timeout, extra));
  } catch (e) {
    if (e && e.keysExhausted && !(e instanceof Limited)) throw new Limited(e.message, e.status);
    throw e;
  }
}

// ── THE TWO CHAINS (fixed order) ──
const JARVIS_CHAIN = ['deepseek', 'gemini', 'groq', 'openrouter', 'mistral', 'github', 'nvidia', 'cerebras', 'sambanova', 'cloudflare'];
const SAGE_CHAIN = ['groq', 'gemini', 'openrouter', 'claude', 'openai', 'deepseek', 'mistral', 'github', 'nvidia', 'cerebras', 'siliconflow'];
// After a profile's own companies, EVERY other company that has a key in .env is tried too (both Jarvis and Sage), and Pollinations
// (works without a key) is always the very last resort.
const MORE_FREE = ['novita', 'huggingface', 'zai', 'cohere', 'hyperbolic', 'ovh', 'vercel', 'alibaba', 'minimax', 'moonshot'];
const EVERYONE = ['deepseek', 'groq', 'gemini', 'openrouter', 'cerebras', 'sambanova', 'mistral', 'github', 'nvidia', 'siliconflow', 'claude', 'openai', 'cloudflare', ...MORE_FREE];

// Pollinations' legacy endpoint answers HTTP 413 above ~16 000 characters. Drop the oldest turns first (never the system prompt or the
// newest message), then shorten the system prompt only if that is still not enough.
function trimMessages(messages, maxChars = 13500) {
  const cloned = messages.map((m) => ({ ...m }));
  const len = (m) => (typeof m.content === 'string' ? m.content.length : 1200);
  const total = () => cloned.reduce((n, m) => n + len(m), 0);
  while (cloned.length > 2 && total() > maxChars) cloned.splice(1, 1);
  if (total() > maxChars && typeof cloned[0]?.content === 'string') {
    const others = total() - cloned[0].content.length;
    cloned[0].content = cloned[0].content.slice(0, Math.max(1500, maxChars - others));
  }
  return cloned;
}

// one provider = a list of attempts [label, fn, providerKey]
function providerSteps(name, messages, maxTokens, extra) {
  if (name === 'claude') return has('claude') ? MODELS.claude.map(m => [`claude ${m}`, () => pooled('claude', (k) => claudeCall(k, m, messages, maxTokens, 60000, extra)), 'claude']) : [];
  if (name === 'cloudflare') return has('cloudflare') ? MODELS.cloudflare.map(m => [`cloudflare ${m}`, () => pooled('cloudflare', (k) => cloudflareCall(k, m, messages, maxTokens, 45000, extra)), 'cloudflare']) : [];
  if (name === 'pollinations') {                                   // works with a key (better limits) or without one — the last backup of BOTH
    const out = [];
    const seed = () => ({ ...extra, seed: Math.floor(Math.random() * 999999) });
    // the new endpoint (gen.pollinations.ai) needs a free key from enter.pollinations.ai → POLLINATIONS_API_KEY. Without one it is skipped
    // (it only answers HTTP 401) and the old keyless endpoint is used, which allows roughly one reply per 45 seconds.
    // LAST in the chain: enter.pollinations.ai first (works as soon as POLLINATIONS_API_KEY holds a free key; with no key it answers 401 and the
    // breaker skips it for an hour), then the old keyless endpoint (about 1 reply / 45 s).
    for (const m of MODELS.poll.slice(0, 2)) out.push([`pollinations ${m}`, () => pollCall(ENDPOINT.poll, m, messages, maxTokens, 40000, seed()), 'pollinations']);
    out.push([`pollinations-old openai`, async () => { await throttlePoll(); return chatCall(ENDPOINT.legacy, '', 'openai', trimMessages(messages), maxTokens, 40000, seed()); }, 'pollinations-old']);
    return out;
  }
  const cfg = {
    deepseek:   [ENDPOINT.deepseek,   MODELS.deepseek,   40000, maxTokens],
    openai:     [ENDPOINT.openai,     MODELS.openai,     30000, maxTokens],
    groq:       [ENDPOINT.groq,       MODELS.groq,       25000, Math.min(maxTokens, 4096)],
    gemini:     [ENDPOINT.gemini,     MODELS.gemini,     40000, maxTokens],
    openrouter: [ENDPOINT.openrouter, MODELS.openrouter, 30000, maxTokens],
    sambanova:  [ENDPOINT.sambanova,  MODELS.sambanova,  30000, maxTokens],
    cerebras:   [ENDPOINT.cerebras,   MODELS.cerebras,   20000, Math.min(maxTokens, 8192)],
    siliconflow: [ENDPOINT.siliconflow, MODELS.siliconflow, 30000, maxTokens],
    mistral:    [ENDPOINT.mistral,    MODELS.mistral,    30000, maxTokens],
    github:     [ENDPOINT.github,     MODELS.github,     30000, maxTokens],
    nvidia:     [ENDPOINT.nvidia,     MODELS.nvidia,     30000, maxTokens],
    novita:     [ENDPOINT.novita,     MODELS.novita,     30000, maxTokens],
    huggingface: [ENDPOINT.huggingface, MODELS.huggingface, 30000, maxTokens],
    minimax:    [ENDPOINT.minimax,    MODELS.minimax,    30000, maxTokens],
    moonshot:   [ENDPOINT.moonshot,   MODELS.moonshot,   30000, maxTokens],
    alibaba:    [ENDPOINT.alibaba,    MODELS.alibaba,    30000, maxTokens],
    hyperbolic: [ENDPOINT.hyperbolic, MODELS.hyperbolic, 30000, maxTokens],
    ovh:        [ENDPOINT.ovh,        MODELS.ovh,        30000, maxTokens],
    vercel:     [ENDPOINT.vercel,     MODELS.vercel,     30000, maxTokens],
    cohere:     [ENDPOINT.cohere,     MODELS.cohere,     30000, maxTokens],
    zai:        [ENDPOINT.zai,        MODELS.zai,        30000, maxTokens],
  }[name];
  if (!cfg || !has(name)) return [];                               // no key in .env → this company is skipped
  const [url, models, timeout, mt] = cfg;
  return models.map(m => [`${name} ${m}`, () => pooled(name, (k) => chatCall(url, k, m, messages, mt, timeout, extra)), name]);
}

// A single request must NEVER be able to burn through every configured company's free quota in one go. The
// person's OWN assigned chain (profile) is tried in full — that is the whole point of choosing it — but the
// "everyone else" backup, for when every one of those has genuinely failed, is capped to a handful of companies,
// not all of them. One request, one bounded cost, no matter how many keys are sitting in .env.
const MAX_BACKUP_COMPANIES = 4;
const MAX_TOTAL_STEPS = 18;
function plan(messages, maxTokens, { temperature, profile, backup = true } = {}) {
  const extra = temperature !== undefined ? { temperature } : {};
  const own = profile === 'sage' ? SAGE_CHAIN : JARVIS_CHAIN;
  const order = backup ? [...own, ...EVERYONE.filter((n) => !own.includes(n)).slice(0, MAX_BACKUP_COMPANIES), 'pollinations'] : [...own, 'pollinations'];
  const steps = [];
  for (const name of order) { if (steps.length >= MAX_TOTAL_STEPS) break; steps.push(...providerSteps(name, messages, maxTokens, extra)); }
  return steps.slice(0, MAX_TOTAL_STEPS);
}

// which companies have a key (startup log / .aitest)
function configured() {
  return [...JARVIS_CHAIN, ...SAGE_CHAIN, ...EVERYONE].filter((n, i, x) => x.indexOf(n) === i && has(n));
}

// test(): ask every company to say "OK" — shows which keys work and which model names are wrong
async function test() {
  const messages = [{ role: 'user', content: 'Reply with the single word OK.' }];
  const results = [];
  const rows = [];
  const seen = new Set();
  JARVIS_CHAIN.forEach((n, i) => { seen.add(n); rows.push([n, `JARVIS ${i === 0 ? 'main' : 'backup ' + i}${SAGE_CHAIN.includes(n) ? ' · SAGE uses it too' : ''}`]); });
  SAGE_CHAIN.forEach((n) => { if (!seen.has(n)) { seen.add(n); rows.push([n, 'SAGE']); } });
  EVERYONE.forEach((n) => { if (!seen.has(n)) { seen.add(n); rows.push([n, 'extra backup (both)']); } });
  for (const [name, role] of rows) {
    const steps = providerSteps(name, messages, 60, {});
    const label = `${name} (${role})`;
    if (!steps.length) { results.push({ name: label, state: 'nokey' }); continue; }
    const notes = [];
    let done = null;
    for (const [lab, fn] of steps) {
      const t0 = Date.now();
      try { const r = await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('too slow (25 s)')), 25000))]); done = { label: lab, ms: Date.now() - t0, reply: String(r).slice(0, 20) }; break; }
      catch (e) {
        notes.push(`${lab}: ${describeErr(e)}`.slice(0, 140));
        if (e instanceof Limited || (e.response && [401, 403].includes(e.response.status))) break;   // wrong key / no credit: other models will fail the same way
      }
    }
    results.push({ name: label, state: done ? 'ok' : 'fail', ...(done || {}), notes });
  }
  results.push({ name: 'runware (IMAGES)', state: has('runware') ? 'ok' : 'nokey', label: 'runware key', ms: 0, notes: [] });
  results.push({ name: 'siliconflow (SAGE IMAGES)', state: has('siliconflow') ? 'ok' : 'nokey', label: 'siliconflow key', ms: 0, notes: [] });
  return results;
}

// ai(prompt, { system, memoryKey, maxTokens, search, temperature })
async function ai(prompt, opts = {}) {
  const system = `${opts.system || BASE_SYSTEM}\n\nCurrent date and time: ${nowText()}.`;
  let history = [];
  if (opts.memoryKey) {
    const m = memory.get(opts.memoryKey);
    if (m && Date.now() - m.t < MEM_TTL) history = m.msgs;
  }
  const messages = [{ role: 'system', content: system }, ...history, { role: 'user', content: String(prompt).slice(0, 12000) }];
  const maxTokens = opts.maxTokens || 1500;

  const remember = (reply) => {
    if (!opts.memoryKey) return;
    const msgs = [...history, { role: 'user', content: String(prompt).slice(0, 4000) }, { role: 'assistant', content: reply.slice(0, 4000) }].slice(-MEM_KEEP);
    memory.set(opts.memoryKey, { t: Date.now(), msgs });
    if (memory.size > MEM_KEYS) memory.delete(memory.keys().next().value);
  };

  const stepMs = opts.stepMs || (opts.fast ? 9000 : 15000);      // a company that is too slow loses its turn: the next one answers
  const all = plan(messages, maxTokens, { temperature: opts.temperature, profile: opts.profile, backup: opts.backup !== false });
  // steps that failed recently (wrong model name, bad key, overloaded) are skipped for a while instead of being retried on EVERY message
  let steps = all.filter(([name]) => !isDown(name));
  if (!steps.length) steps = all;                                  // everything is marked down: try anyway
  const reply = await runSteps(steps, stepMs);
  remember(reply);
  return reply;
}

// ── circuit breaker + hedged runner ──
// A step that fails is marked "down" so the next messages do not wait for it again. A step that is merely slow gets a second company started
// in parallel (after HEDGE_MS), and whoever answers first wins — so one slow company no longer makes the whole bot slow.
const DOWN = new Map();                                            // step label → timestamp until which it is skipped
const isDown = (label) => (DOWN.get(label) || 0) > Date.now();
function markDown(label, e) {
  const st = (e && (e.status || (e.response && e.response.status))) || 0;
  const msg = String((e && e.message) || '');
  let mins = 1;                                                    // slow / overloaded / network: back off one minute
  if (st === 404 || st === 400 || /no longer available|not found|invalid model/i.test(msg)) mins = 30;   // wrong or retired model name
  else if (st === 401 || st === 403) mins = 60;                    // wrong / missing key
  else if (st === 402 || st === 429 || e instanceof Limited) mins = 3;
  DOWN.set(label, Date.now() + mins * 60000);
}
const logged = new Map();
function logFail(label, e) {                                       // each distinct failure is printed once per 5 minutes — no scrolling spam
  const why = describeErr(e);
  const key = label + '|' + why.slice(0, 40);
  if ((logged.get(key) || 0) > Date.now()) return;
  logged.set(key, Date.now() + 5 * 60000);
  console.log(`[AI] ${label}: ${why.slice(0, 110)}`);
}
function runSteps(steps, stepMs) {
  const HEDGE_MS = parseInt(process.env.AI_HEDGE_MS, 10) || 3500;
  return new Promise((resolve, reject) => {
    let idx = 0, inflight = 0, finished = false, limited = null;
    const skip = new Set();
    const launch = () => {
      if (finished) return;
      while (idx < steps.length && skip.has(steps[idx][2])) idx++;
      if (idx >= steps.length) {
        if (!inflight) {
          finished = true;
          if (limited) { const err = new Error('The AI is busy or out of credit right now. Wait a few seconds and try again — or send .aitest to see which key needs attention.'); err.rateLimited = true; return reject(err); }
          return reject(new Error('AI unavailable — send .aitest, or see the [AI] lines in the console for the real reason'));
        }
        return;
      }
      if (inflight >= 2) return;                                   // never more than two companies at once
      const [name, fn, prov] = steps[idx++];
      inflight++;
      const hedge = setTimeout(launch, HEDGE_MS);
      let timer;
      const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`too slow (${Math.round(stepMs / 1000)} s)`)), stepMs); });
      Promise.race([fn(), timeout]).then((reply) => {
        clearTimeout(hedge); clearTimeout(timer); inflight--;
        if (!finished) { finished = true; resolve(reply); }
      }, (e) => {
        clearTimeout(hedge); clearTimeout(timer); inflight--;
        markDown(name, e);
        if (!finished) logFail(name, e);
        if (e instanceof Limited) { limited = e; skip.add(prov); }
        else if (e.response && (e.response.status === 401 || e.response.status === 403)) skip.add(prov);   // bad / missing key → skip that company's other models
        launch();
      });
    };
    launch();
  });
}

// aiVision(prompt, imageBuffer, mime) → text about the picture
async function aiVision(prompt, buffer, mime = 'image/jpeg', opts = {}) {
  const dataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
  const messages = [
    { role: 'system', content: `${opts.system || BASE_SYSTEM}\n\nCurrent date and time: ${nowText()}.` },
    { role: 'user', content: [{ type: 'text', text: String(prompt).slice(0, 4000) }, { type: 'image_url', image_url: { url: dataUrl } }] },
  ];
  const maxTokens = opts.maxTokens || 1200;
  const steps = [];
  if (has('gemini')) for (const m of MODELS.gemini) steps.push([`vision gemini ${m}`, () => pooled('gemini', (k) => chatCall(ENDPOINT.gemini, k, m, messages, maxTokens, 40000))]);
  if (has('claude')) for (const m of MODELS.claude) steps.push([`vision claude ${m}`, () => pooled('claude', (k) => claudeCall(k, m, messages, maxTokens, 40000))]);
  if (has('openai')) for (const m of MODELS.openai) steps.push([`vision openai ${m}`, () => pooled('openai', (k) => chatCall(ENDPOINT.openai, k, m, messages, maxTokens, 40000))]);
  if (pollkeys.count && pollkeys.count() > 0) for (const m of MODELS.vision) steps.push([`vision pollinations ${m}`, () => pollCall(ENDPOINT.poll, m, messages, maxTokens, 40000)]);
  if (dataUrl.length < 12000) steps.push([`vision pollinations-old openai`, async () => { await throttlePoll(); return chatCall(ENDPOINT.legacy, '', 'openai', trimMessages(messages, 12000), maxTokens, 40000); }]);
  const live = steps.filter(([n]) => !isDown(n));
  for (const [name, fn] of (live.length ? live : steps)) {
    try { return await fn(); } catch (e) { markDown(name, e); logFail(name, e); }
  }
  throw new Error('vision unavailable');
}

// generateImage(prompt) → Buffer (a real picture)
// RUNWARE is the picture engine (charts / pictures for SAGE and JARVIS). Many keys rotate automatically.
// Pollinations pictures stay only as a last-resort backup, so a picture request still works if Runware is down or has no credit.
const isPicture = (b) => {
  const jpg = b[0] === 0xFF && b[1] === 0xD8, png = b.subarray(0, 4).toString('latin1') === '\x89PNG', webp = b.subarray(8, 12).toString('latin1') === 'WEBP';
  return b.length > 3000 && (jpg || png || webp);
};
async function runwareImage(key, prompt, width, height) {
  const snap = (n) => Math.min(2048, Math.max(128, Math.round(Number(n) / 64) * 64));
  const task = {
    taskType: 'imageInference', taskUUID: require('crypto').randomUUID(), positivePrompt: String(prompt).slice(0, 2000),
    model: process.env.RUNWARE_MODEL || 'runware:100@1', width: snap(width), height: snap(height),
    numberResults: 1, outputType: 'URL', outputFormat: 'JPG',
  };
  const res = await axios.post('https://api.runware.ai/v1', [task], { headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Authorization: `Bearer ${key}` }, timeout: 90000 });
  const bad = res.data && res.data.errors && res.data.errors[0];
  if (bad) {                                                     // Runware can answer 200 with an error inside: turn it into a status so the key pool reacts
    const txt = `${bad.code || ''} ${bad.message || ''}`;
    const e = new Error(`Runware: ${txt}`.slice(0, 200));
    e.status = /credit|balance|insufficient|payment|funds/i.test(txt) ? 402 : /api.?key|auth|unauthori[sz]ed|forbidden/i.test(txt) ? 401 : /rate|limit|too many/i.test(txt) ? 429 : 0;
    throw e;
  }
  const url = res.data && res.data.data && res.data.data[0] && (res.data.data[0].imageURL || res.data.data[0].imageUrl);
  if (!url) throw new Error('Runware gave no picture');
  const img = await axios.get(url, { responseType: 'arraybuffer', timeout: 60000, headers: { 'User-Agent': UA } });
  const b = Buffer.from(img.data);
  if (!isPicture(b)) throw new Error('Runware: not an image');
  return b;
}
// SiliconFlow pictures (FLUX): answers with a picture link, which is downloaded here
async function siliconflowImage(key, prompt, width, height) {
  const base = (process.env.SILICONFLOW_BASE_URL || 'https://api.siliconflow.com/v1').replace(/\/+$/, '');
  const snap = (n) => Math.min(1536, Math.max(256, Math.round(Number(n) / 64) * 64));
  let last;
  for (const model of MODELS.siliconflowImage) {
    try {
      const res = await axios.post(`${base}/images/generations`, { model, prompt: String(prompt).slice(0, 2000), image_size: `${snap(width)}x${snap(height)}`, batch_size: 1, ...(/schnell/i.test(model) ? {} : { num_inference_steps: 25 }) },
        { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, 'User-Agent': UA }, timeout: 90000 });
      const d = res.data || {};
      const url = (d.images && d.images[0] && d.images[0].url) || (d.data && d.data[0] && d.data[0].url);
      if (!url) throw new Error('SiliconFlow gave no picture');
      const img = await axios.get(url, { responseType: 'arraybuffer', timeout: 60000, headers: { 'User-Agent': UA } });
      const b = Buffer.from(img.data);
      if (!isPicture(b)) throw new Error('SiliconFlow: not an image');
      return b;
    } catch (e) { last = e; if (e.response && [401, 402, 403, 429].includes(e.response.status)) throw e; }     // wrong key / no credit: the key pool reacts
  }
  throw last || new Error('SiliconFlow image failed');
}
function enhanceImagePrompt(prompt) {
  const clean = String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
  return `${clean}. Cinematic composition, highly detailed, sharp focus, natural lighting, premium illustration quality, accurate anatomy and text-free design`;
}
async function generateImage(prompt, { width = 1536, height = 1536, profile } = {}) {
  let last;
  const enhanced = enhanceImagePrompt(prompt);
  const makers = { siliconflow: () => POOLS.siliconflow.withKey((k) => siliconflowImage(k, enhanced, width, height)), runware: () => POOLS.runware.withKey((k) => runwareImage(k, enhanced, width, height)) };
  for (const name of (profile === 'sage' ? ['siliconflow', 'runware'] : ['runware', 'siliconflow'])) {   // SAGE's pictures come from SiliconFlow first
    if (!has(name)) continue;
    try { return await makers[name](); }
    catch (e) { last = e; console.log(`[AI] ${name} image failed:`, describeErr(e)); }
  }
  // last-resort backup: Pollinations pictures
  const p = encodeURIComponent(enhanceImagePrompt(prompt).slice(0, 900));
  const seed = Math.floor(Math.random() * 999999);
  const fetchImage = async (url, key) => {
    const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 90000, headers: { 'User-Agent': UA, ...(key ? { Authorization: `Bearer ${key}` } : {}) }, validateStatus: s => s === 200 });
    const b = Buffer.from(res.data);
    if (isPicture(b)) return b;
    throw new Error('not an image');
  };
  try {
    return await pollkeys.withKey((k) => fetchImage(`https://gen.pollinations.ai/image/${p}?model=flux&width=${width}&height=${height}&seed=${seed}&nologo=true${k ? `&key=${encodeURIComponent(k)}` : ''}`, k));
  } catch (e) { last = e; console.log('[AI] image failed:', describeErr(e)); }
  for (const url of [
    `https://image.pollinations.ai/prompt/${p}?model=flux&width=${width}&height=${height}&seed=${seed}&nologo=true`,
    `https://image.pollinations.ai/prompt/${p}?width=${width}&height=${height}&seed=${seed}`,
  ]) {
    try { return await fetchImage(url, ''); }
    catch (e) { last = e; console.log('[AI] image failed:', describeErr(e)); }
  }
  throw last || new Error('image unavailable');
}

function forget(key) { memory.delete(key); }
function forgetAll() { memory.clear(); }

// for .aitest: every key of every company, ready or resting
function keyStatus() {
  const out = {};
  for (const n of Object.keys(POOLS)) if (POOLS[n].count()) out[n] = POOLS[n].status();
  if (pollkeys.count()) out.pollinations = pollkeys.status();
  return out;
}


// ── video understanding ──
// 1) Gemini watches the clip natively (frames AND audio) when a key exists and the file is <= 15 MB.
// 2) Anything else: ffmpeg cuts a 6-frame storyboard + Whisper transcribes the sound, and the vision chain describes the storyboard.
async function geminiVideoCall(key, model, prompt, buffer, mime, system) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const body = {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents: [{ parts: [
      { text: String(prompt || 'Watch this video carefully and explain everything happening in it, including any speech or text.') },
      { inline_data: { mime_type: mime || 'video/mp4', data: buffer.toString('base64') } },
    ] }],
  };
  const res = await axios.post(url, body, { headers: { 'Content-Type': 'application/json' }, timeout: 90000 });
  const text = (res.data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
  if (!text) throw new Error('empty gemini video reply');
  return clean(text);
}

async function aiVideo(prompt, buffer, mime = 'video/mp4', opts = {}) {
  const sys = `${opts.system || BASE_SYSTEM}\n\nCurrent date and time: ${nowText()}.`;
  if (has('gemini') && buffer.length <= 15 * 1048576) {
    for (const m of MODELS.gemini) {
      try { return await pooled('gemini', (k) => geminiVideoCall(k, m, prompt, buffer, mime, sys)); }
      catch (e) {
        console.log(`[AI] video gemini ${m} failed: ${describeErr(e)}`);
        if (e instanceof Limited || (e.response && [401, 403].includes(e.response.status))) break;
      }
    }
  }
  const fs = require('fs');
  const { run, tmpFile, rm } = require('./tools');
  const { voiceToText } = require('./speech');
  const inF = tmpFile('mp4'), gridF = tmpFile('jpg');
  try {
    fs.writeFileSync(inF, buffer);
    let dur = 12;
    try {
      const d = parseFloat(String(await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', inF], 15000)).trim());
      if (Number.isFinite(d) && d > 0) dur = d;
    } catch { /* keep the default */ }
    const fps = (6 / Math.max(2, Math.min(dur, 180))).toFixed(4);
    await run('ffmpeg', ['-y', '-i', inF, '-vf', `fps=${fps},scale=480:-2,tile=3x2`, '-frames:v', '1', '-q:v', '2', gridF], 60000);
    const gridBuf = fs.readFileSync(gridF);
    let transcript = '';
    try { transcript = await voiceToText(buffer, { ext: 'mp4' }); } catch { /* silent or unreadable audio */ }
    const visionPrompt = [
      `This image is a 6-frame chronological storyboard of a ${Math.round(dur)}s video (top-left = start, bottom-right = end).`,
      transcript ? `Spoken audio transcript:\n"${String(transcript).slice(0, 2000)}"` : 'Audio transcript: (none or silent).',
      `Task: ${prompt || 'Explain everything happening in this video clearly.'}`,
    ].join('\n\n');
    return await aiVision(visionPrompt, gridBuf, 'image/jpeg', { system: opts.system, maxTokens: opts.maxTokens || 1000 });
  } finally {
    try { rm(inF, gridF); } catch { /* temp files are cleaned by the supervisor anyway */ }
  }
}

module.exports = { _runSteps: (...a) => runSteps(...a), _markDown: (...a) => markDown(...a), _isDown: (...a) => isDown(...a), ai, aiVision, aiVideo, generateImage, forget, forgetAll, nowText, test, configured, keyStatus };
