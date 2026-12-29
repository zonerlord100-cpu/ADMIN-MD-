// lib/sage/exness.js — the HOLDER for your trading-account login. NOT tied to one broker any more (the file keeps its old name so
// nothing that requires it breaks): Exness, XM, IC Markets, Pepperstone, FBS, any MT4/MT5 broker.
//
// Put your login in .env (the old EXNESS_* names still work):
//   BROKER_NAME=            optional — otherwise it is worked out from the server name (e.g. "Exness-MT5Real" → Exness)
//   BROKER_ACCOUNT_TYPE=Live
//   BROKER_MT5_LOGIN= · BROKER_MT5_PASSWORD= · BROKER_MT5_SERVER=
// You can also pick the broker from WhatsApp:  "Sage, broker XM"  (kept in data/sage_broker.json; the password is never typed in chat).
//
// IMPORTANT — what this file does and does NOT do:
//   ✔ it keeps the details in one safe place and tells SAGE (and you) whether they are filled in. The password is never printed.
//   ✘ it does NOT connect to MT5 (MT5 only runs on Windows / MetaTrader servers, not inside Termux on Android).
//     SAGE's live prices come from TradingView, and SAGE never opens a trade without your approval.
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '../../data/sage_broker.json');

const clean = (v) => String(v || '').trim().replace(/^["']+|["']+$/g, '');
const placeholder = (v) => !v || /^(your|put|paste|\[|<)/i.test(v) || /here\]?$/i.test(v);
const env = (a, b) => clean(process.env[a]) || clean(process.env[b]);

function saved() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { return {}; } }
function setBroker(name) {
  const n = clean(name).replace(/\s+/g, ' ').slice(0, 30);
  if (!n) return false;
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify({ ...saved(), name: n })); return n; } catch { return false; }
}

function holder() {
  const login = env('BROKER_MT5_LOGIN', 'EXNESS_MT5_LOGIN'), password = env('BROKER_MT5_PASSWORD', 'EXNESS_MT5_PASSWORD'), server = env('BROKER_MT5_SERVER', 'EXNESS_MT5_SERVER');
  const fromServer = placeholder(server) ? '' : server.split(/[-_ .]/)[0];
  const name = saved().name || clean(process.env.BROKER_NAME) || fromServer || '';
  return {
    name,
    type: env('BROKER_ACCOUNT_TYPE', 'EXNESS_ACCOUNT_TYPE') || 'Live',
    login: placeholder(login) ? '' : login,
    server: placeholder(server) ? '' : server,
    hasPassword: !placeholder(password),
    get(what) { return what === 'password' ? (placeholder(password) ? '' : password) : this[what]; },     // only a future MT5 bridge should ask for the password
  };
}
const filled = () => { const h = holder(); return !!(h.login && h.hasPassword && h.server); };

function lines() {
  const h = holder();
  return [
    `Broker: ${h.name || 'not chosen — say "Sage, broker <name>"'}`,
    `Account: ${h.type}`,
    `MT5 login: ${h.login ? `${h.login.slice(0, 2)}••••${h.login.slice(-2)}` : 'not filled in'}`,
    `MT5 password: ${h.hasPassword ? 'saved' : 'not filled in'}`,
    `MT5 server: ${h.server || 'not filled in'}`,
    filled() ? 'Your details are saved in .env.' : 'Open .env and fill in BROKER_MT5_LOGIN, BROKER_MT5_PASSWORD and BROKER_MT5_SERVER.',
    `Trading bridge: ${require('./broker').on() ? 'ON — every order needs your approval' : 'off (set SAGE_TRADING=on, BROKER_API_URL, BROKER_API_TOKEN)'}`,
  ];
}

module.exports = { holder, filled, lines, setBroker };
