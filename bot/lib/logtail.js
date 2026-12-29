// lib/logtail.js — remembers the last lines the bot printed, so GHOST can read what is going wrong ("fix .vv, it is not working")
// without being told. Memory only (nothing is written to disk). Installed once, at the very top of bot.js.
'use strict';
const util = require('util');
const MAX = 400;
const lines = [];
let installed = false;

function push(level, args) {
  try {
    const text = args.map((a) => (typeof a === 'string' ? a : util.inspect(a, { depth: 2, breakLength: 160 }))).join(' ');
    for (const l of text.split('\n')) { lines.push(`${level}${l.slice(0, 300)}`); }
    if (lines.length > MAX) lines.splice(0, lines.length - MAX);
  } catch { /* never break logging */ }
}
function install() {
  if (installed) return; installed = true;
  for (const [name, tag] of [['log', ''], ['info', ''], ['warn', '⚠ '], ['error', '✖ ']]) {
    const orig = console[name].bind(console);
    console[name] = (...a) => { push(tag, a); orig(...a); };
  }
}
// the last `n` lines; with `words` only the lines that mention one of them (plus every error line)
function tail(n = 60, words = []) {
  const w = words.map((x) => String(x).toLowerCase()).filter(Boolean);
  const pick = w.length ? lines.filter((l) => /^✖|error|fail|cannot|undefined|refused/i.test(l) || w.some((x) => l.toLowerCase().includes(x))) : lines;
  return pick.slice(-n);
}
module.exports = { install, tail };
