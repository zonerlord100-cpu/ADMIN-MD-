// lib/jarvismemory.js — Jarvis's LONG-TERM memory. Two ways facts get in:
//   1. you tell him:   "Jarvis remember that Ada's birthday is 3 May" · "Jarvis forget Ada's birthday" · "what do you remember about me / him / +234…"
//   2. he learns by himself: every few messages from a person, a small background AI call pulls out lasting facts
//      (name, job, place, likes, plans, promises, important dates) from what THEY said — never small talk.
// Facts live in data/jarvis_memory.json, survive restarts and re-pairing, and are folded into Jarvis's prompts
// (his own replies and the "chat with X" modes) so he can pick up where you left off weeks later.
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '../data/jarvis_memory.json');
const MAX_BOSS = 150, MAX_PERSON = 60, LEARN_EVERY = 5;

let db = { boss: [], people: {} };
try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (j && typeof j === 'object') db = { boss: j.boss || [], people: j.people || {} }; } catch { /* first run */ }
let timer = null;
const save = () => { clearTimeout(timer); timer = setTimeout(() => { try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(db)); } catch { /* optional */ } }, 800); };
const num = (n) => String(n || '').replace(/\D/g, '');
const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const bucket = (who, create) => {
  if (who === 'boss') return db.boss;
  const k = num(who); if (!k) return null;
  if (!db.people[k] && create) db.people[k] = { name: '', facts: [] };
  return db.people[k] ? db.people[k].facts : null;
};

function add(who, fact, name) {
  const f = String(fact || '').replace(/\s+/g, ' ').trim().slice(0, 220);
  const arr = bucket(who, true);
  if (!f || f.length < 4 || !arr) return false;
  const n = norm(f);
  if (arr.some((x) => { const m = norm(x.f); return m === n || m.includes(n) || n.includes(m); })) return false;
  arr.push({ f, t: Date.now() });
  const cap = who === 'boss' ? MAX_BOSS : MAX_PERSON;
  while (arr.length > cap) arr.shift();
  if (who !== 'boss' && name && !db.people[num(who)].name) db.people[num(who)].name = String(name).slice(0, 40);
  save();
  return true;
}

function forget(who, query) {
  const arr = bucket(who, false); if (!arr) return 0;
  const words = norm(query).split(' ').filter((w) => w.length > 2);
  if (!words.length) return 0;
  const keep = arr.filter((x) => !words.every((w) => norm(x.f).includes(w)));
  const gone = arr.length - keep.length;
  if (gone) { arr.length = 0; arr.push(...keep); save(); }
  return gone;
}

const list = (who) => (bucket(who, false) || []).map((x) => x.f);

// the text block put into Jarvis's prompts
function block(number, isBoss, aboutContact) {
  const mine = db.boss.slice(-25).map((x) => `- ${x.f}`);
  const p = !isBoss && number ? db.people[num(number)] : null;
  const theirs = p ? p.facts.slice(-25).map((x) => `- ${x.f}`) : [];
  if (!mine.length && !theirs.length) return '';
  return `WHAT YOU REMEMBER (long-term, from earlier conversations — use it naturally when it fits, never recite it as a list, never mention a memory file):\n`
    + (mine.length ? `About ${aboutContact ? 'ADMIN (you)' : 'the Boss'}:\n${mine.join('\n')}\n` : '')
    + (theirs.length ? `About ${p.name || 'this person'}:\n${theirs.join('\n')}\n` : '');
}

// ── automatic learning ──
const recent = new Map();            // who -> { name, lines: [..], n }
function note(who, name, text) {
  try {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length < 12 || /^[.!\/]/.test(t)) return;
    const k = who === 'boss' ? 'boss' : num(who); if (!k) return;
    const r = recent.get(k) || { name: name || '', lines: [], n: 0 };
    r.lines.push(t.slice(0, 300)); if (r.lines.length > 8) r.lines.shift();
    r.n++; if (name && !r.name) r.name = name;
    recent.set(k, r);
    if (r.n >= LEARN_EVERY) { r.n = 0; learn(k, r).catch(() => {}); }
    if (recent.size > 300) recent.delete(recent.keys().next().value);
  } catch { /* never block a message */ }
}

async function learn(who, r) {
  const ai = require('./ai');
  const known = list(who).slice(-30).join('; ') || 'nothing yet';
  const raw = await ai.ai(
    `Messages from ${who === 'boss' ? 'the owner' : (r.name || 'a person')}:\n${r.lines.map((l) => '- ' + l).join('\n')}\n\nAlready known: ${known}\n\nList NEW lasting facts they stated about themselves or their life (name, job, school, city, family, likes/dislikes, plans, promises, important dates, what they want from the owner). Skip small talk, questions, moods of the moment and anything already known. Reply ONLY with a JSON array of short strings, e.g. ["Works as a nurse in Lagos"]. If there is nothing new reply [].`,
    { system: 'You extract durable personal facts. Output only valid JSON.', maxTokens: 300, temperature: 0.1, fast: true, profile: 'jarvis' });
  const m = String(raw || '').match(/\[[\s\S]*\]/); if (!m) return;
  let arr; try { arr = JSON.parse(m[0]); } catch { return; }
  for (const f of (Array.isArray(arr) ? arr : []).slice(0, 5)) if (typeof f === 'string') add(who, f, r.name);
}

module.exports = { add, forget, list, block, note };
