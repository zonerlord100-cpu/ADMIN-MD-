// lib/sage/extras.js — two SAGE abilities that sit beside the strategy engine:
//   1) PRICE ALERTS   "Sage, alert me when gold reaches 2350"   (checked every minute, one message when it happens)
'use strict';
const fs = require('fs');
const path = require('path');
const tv = require('./tv');

const FILE = path.join(__dirname, '../../data/sage_alerts.json');
const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return []; } };
const save = (a) => { try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(a)); } catch (e) { console.log('[SAGE] alerts not saved:', e.message); } };

const WANTS_ALERT = /\b(alert|notify|remind|ping|tell|message|let)\b.{0,12}\bme\b.{0,40}\b(when|if|once)\b/i;
const LIST_ALERTS = /\b(my|list|show)\b.{0,12}\balerts?\b/i;
const CLEAR_ALERTS = /\b(clear|delete|remove|cancel)\b.{0,12}\b(all\s+)?(my\s+)?alerts?\b/i;

// "alert me when gold reaches 2350" → { ins, target }
function parseAlert(plain, pairs) {
  if (!WANTS_ALERT.test(plain) || !pairs.length) return null;
  const nums = (plain.replace(/,/g, '').match(/\d+(?:\.\d+)?/g) || []).map(Number).filter((n) => n > 0);
  if (!nums.length) return null;
  return { ins: pairs[0], target: nums[nums.length - 1] };
}

async function addAlert(ins, target, jid) {
  const px = await require('./feed').getPrice(ins);
  const snap = Number.isFinite(px) ? { price: px } : null;
  if (!snap) return { error: 'I cannot read the live price right now, so I did not set it.' };
  const dir = target >= snap.price ? 'up' : 'down';
  const list = load();
  list.push({ id: Date.now().toString(36), key: ins.key, name: ins.name, tv: ins.tv, target, dir, jid, at: Date.now() });
  save(list);
  return { price: snap.price, dir };
}

const mine = (jid) => load().filter((a) => a.jid === jid);
const clearFor = (jid) => { const all = load(); save(all.filter((a) => a.jid !== jid)); return all.filter((a) => a.jid === jid).length; };

let timer = null;
function start(getSock) {
  if (timer) return;
  let busy = false;
  timer = setInterval(async () => {
    if (busy) return; busy = true;
    try {
    const sock = getSock && getSock();
    const list = load();
    if (!sock || !list.length) return;
    const bySym = new Map();
    for (const a of list) bySym.set(a.tv, null);
    for (const sym of bySym.keys()) { const s = await tv.fetchSnapshot(sym).catch(() => null); bySym.set(sym, s && s.price); }
    const keep = [];
    for (const a of list) {
      const p = bySym.get(a.tv);
      const hit = Number.isFinite(p) && (a.dir === 'up' ? p >= a.target : p <= a.target);
      if (!hit) { keep.push(a); continue; }
      await sock.sendMessage(a.jid, { text: `🔔 ${a.name} reached ${a.target} (now ${p}).` }).catch(() => keep.push(a));
    }
    if (keep.length !== list.length) save(keep);
    } catch (e) { console.log('[SAGE] alert check failed:', e && e.message); } finally { busy = false; }
  }, 60000);
  if (timer.unref) timer.unref();
}

module.exports = { parseAlert, addAlert, mine, clearFor, start, WANTS_ALERT, LIST_ALERTS, CLEAR_ALERTS };
