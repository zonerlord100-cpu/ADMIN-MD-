// lib/scheduler.js — "Jarvis, in 20 minutes send a reminder" / "at 6pm trigger .alive": one-off scheduled commands.
// Survives a restart: due jobs are checked every 15 seconds and run as if the owner typed the command themselves.
'use strict';
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../data/scheduled.json');
let jobs = [];
let getSock = null;

function load() { try { jobs = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { jobs = []; } }
function save() { try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(jobs)); } catch { /* best effort */ } }
load();

// text = the command to run (e.g. ".alive" or plain text to just send), runAt = ms epoch
function add({ text, from, senderJid, runAt, kind = 'command' }) {
  const job = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, from, senderJid, runAt, kind, createdAt: Date.now() };
  jobs.push(job); save();
  return job;
}
function cancel(id) { const before = jobs.length; jobs = jobs.filter((j) => j.id !== id); save(); return before !== jobs.length; }
function listFor(from) { return jobs.filter((j) => j.from === from).sort((a, b) => a.runAt - b.runAt); }

async function runDue() {
  const now = Date.now();
  const due = jobs.filter((j) => j.runAt <= now);
  if (!due.length) return;
  jobs = jobs.filter((j) => j.runAt > now); save();
  const sock = getSock && getSock();
  if (!sock) { jobs.push(...due); save(); return; }    // no connection yet — try again next tick
  for (const j of due) {
    try {
      if (j.kind === 'text') { await sock.sendMessage(j.from, { text: j.text }); continue; }
      const { processMessage } = require('./router');
      const fake = {
        key: { remoteJid: j.from, fromMe: false, id: 'SCHED-' + j.id, participant: j.from.endsWith('@g.us') ? j.senderJid : undefined },
        message: { conversation: j.text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Scheduled',
      };
      await processMessage(sock, fake, { as: j.senderJid, viaJarvis: true });
    } catch (e) { console.log('[SCHEDULER] job failed:', e.message); }
  }
}
function start(sockGetter) { getSock = sockGetter; setInterval(() => runDue().catch(() => {}), 15000).unref(); }

// "in 20 minutes" / "in 2 hours" / "at 18:30" / "at 6pm" → ms epoch, or null
function parseWhen(a) {
  const now = Date.now();
  if (a.in_minutes != null && Number.isFinite(Number(a.in_minutes))) return now + Math.max(1, Number(a.in_minutes)) * 60000;
  if (a.in_seconds != null && Number.isFinite(Number(a.in_seconds))) return now + Math.max(5, Number(a.in_seconds)) * 1000;
  if (a.at) {
    const m = String(a.at).match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
    if (m) {
      let h = parseInt(m[1], 10); const min = parseInt(m[2], 10); const ap = (m[3] || '').toLowerCase();
      if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
      const d = new Date(); d.setSeconds(0, 0); d.setHours(h, min);
      if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
  }
  return null;
}

module.exports = { add, cancel, listFor, start, parseWhen };
