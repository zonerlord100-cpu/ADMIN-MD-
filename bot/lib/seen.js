'use strict';
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../data/seen.json');
const TTL = 2 * 24 * 3600 * 1000;
const MAX = 8000;
const ids = new Map();
try {
  const now = Date.now();
  for (const [k, t] of Object.entries(JSON.parse(fs.readFileSync(FILE, 'utf8')))) if (now - t < TTL) ids.set(k, t);
} catch {}

let dirty = false;
function save() {
  if (!dirty) return;
  dirty = false;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(ids)));
    fs.renameSync(tmp, FILE);
  } catch {}
}
setInterval(save, 20000).unref();
process.on('exit', save);

function seen(key) {
  if (ids.has(key)) return true;
  ids.set(key, Date.now());
  dirty = true;
  if (ids.size > MAX) ids.delete(ids.keys().next().value);
  return false;
}
function clear() {
  ids.clear();
  dirty = true;
  save();
}

module.exports = { seen, clear };
