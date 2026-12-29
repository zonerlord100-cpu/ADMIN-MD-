// lib/sage/broker.js — OPTIONAL trade execution for SAGE. OFF unless you switch it on. NOTHING is ever executed without YOUR approval.
//
// Exness has no public trading API and Termux cannot run MT5, so SAGE talks to your Exness MT5 account through a REST bridge
// (MetaApi-style: you add your Exness MT5 login/server once in the bridge's dashboard; the password never touches this bot's chat).
//   SAGE_TRADING=on                      master switch (default off)
//   BROKER_API_URL=https://mt-client-api-v1.<region>.agiliumtrade.ai/users/current/accounts/<ACCOUNT_ID>
//   BROKER_API_TOKEN=<token>             sent as the auth-token header, never printed
//   BROKER_SYMBOL_SUFFIX=                e.g. "m" if your Exness symbols are XAUUSDm
//   SAGE_RISK_PCT=0.5   SAGE_MAX_LOT=0.1   SAGE_BALANCE=<fallback balance>   SAGE_APPROVAL_MIN=10
// Flow: a setup ENTERS → SAGE proposes lots (from your risk %, sized by the entry/SL distance) → you say "Sage, approve ABC1" or "reject ABC1"
//       → only then the order goes out (two parts: TP1 and TP2). A proposal expires; a price that ran away is refused.
'use strict';
const axios = require('axios');
const risk = require('./risk');

const on = () => String(process.env.SAGE_TRADING || 'off').toLowerCase() === 'on' && !!process.env.BROKER_API_URL && !!process.env.BROKER_API_TOKEN;
const num = (v, d) => { const n = parseFloat(v); return n > 0 ? n : d; };
const RISK_PCT = () => num(process.env.SAGE_RISK_PCT, 0.5), MAX_LOT = () => num(process.env.SAGE_MAX_LOT, 0.1), TTL = () => num(process.env.SAGE_APPROVAL_MIN, 10) * 60000;
const sym = (ins) => `${ins.key}${process.env.BROKER_SYMBOL_SUFFIX || ''}`;
const api = (method, path, data) => axios({ method, url: String(process.env.BROKER_API_URL).replace(/\/$/, '') + path, data, headers: { 'auth-token': process.env.BROKER_API_TOKEN }, timeout: 15000 }).then(r => r.data);

async function quote(ins) {                       // → { bid, ask, spread } | null
  if (!on()) return null;
  const d = await api('get', `/symbols/${encodeURIComponent(sym(ins))}/current-price`);
  return Number.isFinite(d.ask) && Number.isFinite(d.bid) ? { bid: d.bid, ask: d.ask, spread: d.ask - d.bid } : null;
}
async function balance() {
  if (on()) { try { const d = await api('get', '/account-information'); if (d && d.balance > 0) return d.balance; } catch { /* use the fallback */ } }
  return num(process.env.SAGE_BALANCE, 0);
}

const proposals = new Map();                      // id -> { setup, ins, lots, expires, state }
const newId = () => Math.random().toString(36).slice(2, 6).toUpperCase();

// → { ok, id, lots, riskUsd } | { ok:false, why }
async function propose(ins, s) {
  if (!on()) return { ok: false, why: 'off' };
  const bal = await balance();
  if (!(bal > 0)) return { ok: false, why: 'no balance (set SAGE_BALANCE or connect the bridge)' };
  const r = risk.calc({ key: ins.key, entry: s.entry, sl: s.sl, balance: bal, riskPct: RISK_PCT() });
  if (!r.ok) return { ok: false, why: `lot size: ${r.why}` };
  let lots = Math.min(r.lots, MAX_LOT());
  if (lots < 0.02) return { ok: false, why: `lot would be ${lots.toFixed(2)} (< 0.02, cannot split into TP1/TP2) at this risk and stop distance` };
  const id = newId();
  proposals.set(id, { id, ins, setup: { dir: s.dir, entry: s.entry, sl: s.sl, tp: s.tp, tp2: s.tp2, pair: s.pair }, lots, balance: bal, riskUsd: r.realRisk, expires: Date.now() + TTL(), state: 'waiting' });
  return { ok: true, id, lots, riskUsd: r.realRisk, balance: bal, approx: r.approx, capped: r.lots > MAX_LOT() };
}
const pendingList = () => [...proposals.values()].filter(p => p.state === 'waiting' && p.expires > Date.now());

async function approve(id) {
  const p = proposals.get(String(id || '').toUpperCase());
  if (!p) return { ok: false, why: 'no such proposal' };
  if (p.state !== 'waiting') return { ok: false, why: `already ${p.state}` };
  if (p.expires < Date.now()) { p.state = 'expired'; return { ok: false, why: 'the approval time ran out' }; }
  const q = await quote(p.ins).catch(() => null);
  if (!q) return { ok: false, why: 'cannot read the live price from the broker' };
  const buy = p.setup.dir === 'BUY', px = buy ? q.ask : q.bid, riskDist = Math.abs(p.setup.entry - p.setup.sl);
  if (Math.abs(px - p.setup.entry) > riskDist * 0.25) { p.state = 'refused'; return { ok: false, why: `price ${px} ran away from the plan ${p.setup.entry}; not executed` }; }
  const each = Math.floor((p.lots / 2) * 100) / 100, ids = [];
  try {
    for (const tp of [p.setup.tp, p.setup.tp2]) {
      const d = await api('post', '/trade', { actionType: buy ? 'ORDER_TYPE_BUY' : 'ORDER_TYPE_SELL', symbol: sym(p.ins), volume: each, stopLoss: p.setup.sl, takeProfit: tp, comment: 'SAGE ' + p.id });
      ids.push(d.positionId || d.orderId || '?');
    }
  } catch (e) { p.state = 'failed'; return { ok: false, why: `broker refused: ${(e.response && e.response.data && e.response.data.message) || e.message}`, partial: ids }; }
  p.state = 'executed'; p.positions = ids;
  return { ok: true, lots: each * 2, ids, price: px };
}
function reject(id) { const p = proposals.get(String(id || '').toUpperCase()); if (!p || p.state !== 'waiting') return false; p.state = 'rejected'; return true; }

// after TP1: move the stop of the remaining part to breakeven (best effort)
async function moveToBreakeven(pair) {
  if (!on()) return;
  for (const p of proposals.values()) if (p.state === 'executed' && p.setup.pair === pair && p.positions && p.positions[1]) {
    try { await api('post', '/trade', { actionType: 'POSITION_MODIFY', positionId: p.positions[1], stopLoss: p.setup.entry, takeProfit: p.setup.tp2 }); }
    catch (e) { console.log('[SAGE] breakeven move failed:', e.message); }
  }
}
module.exports = { on, quote, propose, approve, reject, pendingList, moveToBreakeven, balance };
