// lib/plugins.js — add a command without touching any other file:
// put a .js file in commands/plugins/ and restart. It answers by itself (also through .spam)
// and shows up in .menu / .allmenu. See ADMIN.md → "Add your own command".
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '../commands/plugins');
const table = new Map();

try {
  for (const f of fs.readdirSync(DIR).filter(x => x.endsWith('.js'))) {
    try {
      const mod = require(path.join(DIR, f));
      for (const c of [].concat(mod)) {
        if (!c || typeof c.run !== 'function' || !/^[a-z0-9]+$/.test(String(c.name || ''))) { console.log('[PLUGIN] skipped', f, '— needs a lowercase name and a run function'); continue; }
        table.set(c.name, { name: c.name, group: c.group || 'tools', desc: c.desc || 'Custom command', ownerOnly: !!c.ownerOnly, run: c.run });
      }
    } catch (e) { console.log('[PLUGIN] could not load', f, '-', e.message); }
  }
} catch { /* no plugins folder: nothing to load */ }

module.exports = { get: (name) => table.get(name), list: () => [...table.values()] };
