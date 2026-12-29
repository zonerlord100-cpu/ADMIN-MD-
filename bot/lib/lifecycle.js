// lib/lifecycle.js — one way to stop / restart the bot SAFELY.
// exitBot(0)  → shut down for good        (supervisor stays down)
// exitBot(42) → restart                   (supervisor starts a fresh copy)
// Before exiting it finishes saving the WhatsApp login and the database,
// so a restart can never leave a half-written session behind.
'use strict';
let impl = null;
function setExitHandler(fn) { impl = fn; }
function exitBot(code = 0) { return impl ? impl(code) : process.exit(code); }
module.exports = { setExitHandler, exitBot };
