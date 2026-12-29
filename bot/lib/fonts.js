// lib/fonts.js — Unicode text styles for .setfont, saved per person.
'use strict';
const fs   = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '../data/fonts.json');

const MAPS = {
  bold:      ['𝐚𝐛𝐜𝐝𝐞𝐟𝐠𝐡𝐢𝐣𝐤𝐥𝐦𝐧𝐨𝐩𝐪𝐫𝐬𝐭𝐮𝐯𝐰𝐱𝐲𝐳','𝐀𝐁𝐂𝐃𝐄𝐅𝐆𝐇𝐈𝐉𝐊𝐋𝐌𝐍𝐎𝐏𝐐𝐑𝐒𝐓𝐔𝐕𝐖𝐗𝐘𝐙','𝟎𝟏𝟐𝟑𝟒𝟓𝟔𝟕𝟖𝟗'],
  italic:    ['𝘢𝘣𝘤𝘥𝘦𝘧𝘨𝘩𝘪𝘫𝘬𝘭𝘮𝘯𝘰𝘱𝘲𝘳𝘴𝘵𝘶𝘷𝘸𝘹𝘺𝘻','𝘈𝘉𝘊𝘋𝘌𝘍𝘎𝘏𝘐𝘑𝘒𝘓𝘔𝘕𝘖𝘗𝘘𝘙𝘚𝘛𝘜𝘝𝘞𝘟𝘠𝘡',null],
  bolditalic:['𝙖𝙗𝙘𝙙𝙚𝙛𝙜𝙝𝙞𝙟𝙠𝙡𝙢𝙣𝙤𝙥𝙦𝙧𝙨𝙩𝙪𝙫𝙬𝙭𝙮𝙯','𝘼𝘽𝘾𝘿𝙀𝙁𝙂𝙃𝙄𝙅𝙆𝙇𝙈𝙉𝙊𝙋𝙌𝙍𝙎𝙏𝙐𝙑𝙒𝙓𝙔𝙕',null],
  smallcaps: ['ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡxʏᴢ','ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡxʏᴢ',null],
  script:    ['𝒶𝒷𝒸𝒹𝑒𝒻𝑔𝒽𝒾𝒿𝓀𝓁𝓂𝓃𝑜𝓅𝓆𝓇𝓈𝓉𝓊𝓋𝓌𝓍𝓎𝓏','𝒜𝐵𝒞𝒟𝐸𝐹𝒢𝐻𝐼𝒥𝒦𝐿𝑀𝒩𝒪𝒫𝒬𝑅𝒮𝒯𝒰𝒱𝒲𝒳𝒴𝒵',null],
  doublestruck:['𝕒𝕓𝕔𝕕𝕖𝕗𝕘𝕙𝕚𝕛𝕜𝕝𝕞𝕟𝕠𝕡𝕢𝕣𝕤𝕥𝕦𝕧𝕨𝕩𝕪𝕫','𝔸𝔹ℂ𝔻𝔼𝔽𝔾ℍ𝕀𝕁𝕂𝕃𝕄ℕ𝕆ℙℚℝ𝕊𝕋𝕌𝕍𝕎𝕏𝕐ℤ','𝟘𝟙𝟚𝟛𝟜𝟝𝟞𝟟𝟠𝟡'],
  gothic:    ['𝔞𝔟𝔠𝔡𝔢𝔣𝔤𝔥𝔦𝔧𝔨𝔩𝔪𝔫𝔬𝔭𝔮𝔯𝔰𝔱𝔲𝔳𝔴𝔵𝔶𝔷','𝔄𝔅ℭ𝔇𝔈𝔉𝔊ℌℑ𝔍𝔎𝔏𝔐𝔑𝔒𝔓𝔔ℜ𝔖𝔗𝔘𝔙𝔚𝔛𝔜ℨ',null],
  circled:   ['ⓐⓑⓒⓓⓔⓕⓖⓗⓘⓙⓚⓛⓜⓝⓞⓟⓠⓡⓢⓣⓤⓥⓦⓧⓨⓩ','ⒶⒷⒸⒹⒺⒻⒼⒽⒾⒿⓀⓁⓂⓃⓄⓅⓆⓇⓈⓉⓊⓋⓌⓍⓎⓏ',null],
  squared:   ['🄰🄱🄲🄳🄴🄵🄶🄷🄸🄹🄺🄻🄼🄽🄾🄿🅀🅁🅂🅃🅄🅅🅆🅇🅈🅉','🄰🄱🄲🄳🄴🄵🄶🄷🄸🄹🄺🄻🄼🄽🄾🄿🅀🅁🅂🅃🅄🅅🅆🅇🅈🅉',null],
  fullwidth: ['ａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ','ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺ','０１２３４５６７８９'],
  strikethrough: 'STRIKE', underline: 'UNDER', glitch: 'GLITCH',
};
const LIST = Object.keys(MAPS);

const a_z = 'abcdefghijklmnopqrstuvwxyz', A_Z = a_z.toUpperCase(), zero9 = '0123456789';
const ZALGO = ['\u0301','\u0302','\u0303','\u0304','\u0305','\u0306','\u0307','\u0308'];

function applyMap(text, name) {
  const m = MAPS[name];
  if (m === 'STRIKE')   return [...text].map(c => c + '\u0336').join('');
  if (m === 'UNDER')    return [...text].map(c => c + '\u0332').join('');
  if (m === 'GLITCH')   return [...text].map(c => c + ZALGO[Math.floor(Math.random() * ZALGO.length)]).join('');
  if (!m) return text;
  const [lo, up, num] = m;
  return [...text].map(c => {
    const li = a_z.indexOf(c); if (li > -1) return [...lo][li] || c;
    const ui = A_Z.indexOf(c); if (ui > -1) return [...up][ui] || c;
    if (num) { const ni = zero9.indexOf(c); if (ni > -1) return [...num][ni] || c; }
    return c;
  }).join('');
}

function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } }
function save(o) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(o));
  fs.renameSync(tmp, FILE);
}
// same person = same key, whether WhatsApp shows them by number or by @lid
const key = (jid) => String(require('./identity').canon(jid) || '').split('@')[0].split(':')[0];

function setFont(jid, name) { const o = load(); o[key(jid)] = name; save(o); }
function clearFont(jid)    { const o = load(); delete o[key(jid)]; save(o); }
function getFont(jid)      { return load()[key(jid)] || null; }
// @mentions and links must stay untouched — styled digits would break the tag
const KEEP = /(@\d{5,}|https?:\/\/\S+|www\.\S+)/g;
function styleFor(jid, text) {
  const f = getFont(jid);
  if (!f) return text;
  return String(text).split(KEEP).map((part, i) => (i % 2 === 1 ? part : applyMap(part, f))).join('');
}

module.exports = { LIST, applyMap, setFont, clearFont, getFont, styleFor };
