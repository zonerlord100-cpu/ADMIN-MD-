// lib/phone.js — turns whatever the owner types into the EXACT international number.
//   +234 906 330 7323   → 2349063307323
//   09063307323         → 2349063307323   (local format with leading 0)
//   9063307323          → 2349063307323   (Nigerian number typed without the 0)
// Change DEFAULT_COUNTRY_CODE in .env if your country is not Nigeria.
'use strict';

const CC = (process.env.DEFAULT_COUNTRY_CODE || '234').replace(/\D/g, '');

function normalizePhone(input) {
  let d = String(input || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);                                   // 00234...
  else if (d.startsWith('0') && d.length >= 9 && d.length <= 12) d = CC + d.slice(1);  // 0906...
  else if (CC === '234' && d.length === 10 && /^[789]/.test(d)) d = CC + d;             // 906...
  return d.length >= 7 && d.length <= 15 ? d : '';
}

const NUMERIC_TOKEN = /^\+?[\d()\-.]+$/;

// Reads a phone number from the START of an args list. Numbers that WhatsApp
// split into words ("+234 906 330 7323") are joined back together.
// Returns { number: '2349063307323' | '', rest: [remaining words] }
function takeNumber(args) {
  const list = [...args];
  if (!list.length || !NUMERIC_TOKEN.test(list[0])) return { number: '', rest: list };
  let acc = list.shift();
  let digits = acc.replace(/\D/g, '').length;
  while (list.length && digits < 11 && NUMERIC_TOKEN.test(list[0])) {
    const next = list[0].replace(/\D/g, '').length;
    if (digits + next > 15) break;
    acc += list.shift();
    digits += next;
  }
  return { number: normalizePhone(acc), rest: list };
}

// Finds a number anywhere in the args (used by .spy / .autodel which also
// have on/off/list keywords mixed in).
function findNumber(args, keywords = []) {
  const kw = keywords.map(k => k.toLowerCase());
  const words = args.filter(a => !kw.includes(String(a).toLowerCase()));
  return takeNumber(words).number;
}

module.exports = { normalizePhone, takeNumber, findNumber };
