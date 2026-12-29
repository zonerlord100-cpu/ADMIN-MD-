// lib/msgstore.js — remembers the messages the bot SENT, on disk, so WhatsApp can always ask for them again.
//
// WHY: when your phone (or the other person's phone) cannot decrypt a message the bot sent, WhatsApp asks the bot to send it
// again (a "retry request"). The bot answers from this store (Baileys calls getMessage). Before, the store lived only in memory,
// so after any restart / reconnect the bot could not answer, and the chat kept showing "Waiting for this message. This may
// take a while" in DMs. Now it is saved to data/sent_messages.json (last 600 messages) and survives restarts.
// Also: retryCounter() — a small cache that stops a message from being retried forever.
'use strict';
const fs = require('fs');
const path = require('path');

const instances = new Map();       // one store per file: a reconnect reuses it instead of piling up listeners
function create({ file, proto, max = 600 }) {
  if (instances.has(file)) return instances.get(file);
  const map = new Map();                     // id -> base64 of the encoded message
  let dirty = false, timer = null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [id, b64] of Object.entries(raw)) map.set(id, b64);
  } catch { /* first run */ }

  const save = () => {
    timer = null;
    if (!dirty) return;
    dirty = false;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(map)));
      fs.renameSync(tmp, file);
    } catch { /* the next change saves again */ }
  };
  const later = () => { dirty = true; if (!timer) { timer = setTimeout(save, 5000); timer.unref && timer.unref(); } };
  process.on('exit', save);

  const store = {
    set(id, message) {
      if (!id || !message) return;
      try {
        const b64 = Buffer.from(proto.Message.encode(proto.Message.fromObject(message)).finish()).toString('base64');
        map.delete(id); map.set(id, b64);
        while (map.size > max) map.delete(map.keys().next().value);
        later();
      } catch { /* a message that cannot be saved is simply not remembered */ }
    },
    get(id) {
      const b64 = id && map.get(id);
      if (!b64) return undefined;
      try { return proto.Message.decode(Buffer.from(b64, 'base64')); } catch { return undefined; }
    },
    get size() { return map.size; },
    flush: save,
  };
  instances.set(file, store);
  return store;
}

// retry counter used by Baileys (get / set / del) — entries disappear after 10 minutes
function retryCounter(ttlMs = 10 * 60 * 1000) {
  const m = new Map();
  const live = (k) => { const e = m.get(k); if (!e) return null; if (e.until < Date.now()) { m.delete(k); return null; } return e; };
  return {
    get: (k) => { const e = live(k); return e ? e.v : undefined; },
    set: (k, v) => { m.set(k, { v, until: Date.now() + ttlMs }); if (m.size > 2000) m.delete(m.keys().next().value); },
    del: (k) => { m.delete(k); },
    flushAll: () => { m.clear(); },
  };
}

module.exports = { create, retryCounter };
