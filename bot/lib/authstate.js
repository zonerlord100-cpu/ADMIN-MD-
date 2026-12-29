// lib/authstate.js — the WhatsApp login (./session), but crash-proof.
//
// WHY THIS EXISTS
// Baileys' own useMultiFileAuthState writes creds.json in place. If Termux is
// closed / killed / the phone dies in the middle of that write, creds.json is
// left half-written. On the next start Baileys can't read it, silently starts
// a BRAND NEW login — and you have to pair again. That was the "I must clear
// session and re-pair every time I restart" problem.
//
// This version:
//  • writes to a temp file, flushes it to disk, then renames it (atomic — the
//    file is always either the old complete one or the new complete one)
//  • keeps the previous good creds as creds.json.bak and falls back to it
//  • writes one file at a time (no two saves fighting each other)
//  • uses the SAME file names as Baileys, so your existing ./session still works
'use strict';
const fs   = require('fs');
const path = require('path');

const fix = (f) => String(f).replace(/\//g, '__').replace(/:/g, '-');

async function useAtomicAuthState(folder, B) {
  const { BufferJSON, initAuthCreds, proto } = B;
  fs.mkdirSync(folder, { recursive: true });
  const full = (f) => path.join(folder, fix(f));

  // all writes go through one queue
  let chain = Promise.resolve();
  const queued = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

  async function atomicWrite(file, json) {
    const target = full(file), tmp = target + '.tmp';
    const fh = await fs.promises.open(tmp, 'w');
    try { await fh.writeFile(json); await fh.sync(); } finally { await fh.close(); }
    if (file === 'creds.json') {
      // keep the last good login before replacing it
      try { JSON.parse(await fs.promises.readFile(target, 'utf8')); await fs.promises.copyFile(target, target + '.bak'); } catch { /* nothing good to keep */ }
    }
    await fs.promises.rename(tmp, target);
  }

  const writeData = (data, file) => queued(() => atomicWrite(file, JSON.stringify(data, BufferJSON.replacer)));
  const removeData = (file) => queued(async () => { try { await fs.promises.unlink(full(file)); } catch {} });

  async function readFile(file) {
    try { return JSON.parse(await fs.promises.readFile(full(file), 'utf8'), BufferJSON.reviver); }
    catch { return null; }
  }

  // creds: main file → backup → brand new
  let creds = await readFile('creds.json');
  if (!creds) {
    const bak = await readFile('creds.json.bak');
    if (bak) {
      console.log('[SESSION] creds.json was damaged — recovered your login from creds.json.bak ✅');
      creds = bak;
      await writeData(creds, 'creds.json');
    }
  }
  if (!creds) creds = initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(ids.map(async (id) => {
            let value = await readFile(`${type}-${id}.json`);
            if (type === 'app-state-sync-key' && value) value = proto.Message.AppStateSyncKeyData.fromObject(value);
            data[id] = value;
          }));
          return data;
        },
        set: async (data) => {
          const tasks = [];
          for (const category of Object.keys(data)) {
            for (const id of Object.keys(data[category])) {
              const value = data[category][id];
              const file = `${category}-${id}.json`;
              tasks.push(value ? writeData(value, file) : removeData(file));
            }
          }
          await Promise.all(tasks);
        },
      },
    },
    saveCreds: () => writeData(creds, 'creds.json'),
    // resolves when every pending write has reached the disk (used before exit)
    flush: () => chain.catch(() => {}),
  };
}

module.exports = { useAtomicAuthState };
