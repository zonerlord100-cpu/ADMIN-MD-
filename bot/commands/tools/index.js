// commands/tools/index.js
'use strict';

const axios = require('axios');
const os    = require('os');
const fs    = require('fs');
const path  = require('path');
const { frame, TOP } = require('../../lib/style');
const { LIST: FONT_LIST, setFont, clearFont } = require('../../lib/fonts');
const { renderChat } = require('../../lib/fakechat');

const downloadMediaMessage = async (...a) => {
  const mod = await import('@whiskeysockets/baileys');
  const fn  = mod.downloadMediaMessage || (mod.default && mod.default.downloadMediaMessage);
  return fn(...a);
};

const MENU_IMG_PATH = path.join(__dirname, '../../assets/bot_image.jpg');
const MENU_IMG_DEFAULT = path.join(__dirname, '../../assets/bot_image_default.jpg');

// Safe math evaluator — only allows numbers and math operators
function safeMath(expr) {
  const sanitized = expr.replace(/[^0-9+\-*/.() %]/g, '').trim();
  if (!sanitized) throw new Error('Empty expression');
  // Guard against property access or execution
  if (/[a-zA-Z_$]/.test(sanitized)) throw new Error('Invalid');
  // eslint-disable-next-line no-new-func
  const result = new Function(`'use strict'; return (${sanitized})`)();
  if (typeof result !== 'number' || !isFinite(result)) throw new Error('Non-numeric result');
  return { sanitized, result };
}


// ── translate helpers ──────────────────────────────────────────
const LANGS = {
  english:'en', french:'fr', spanish:'es', arabic:'ar', yoruba:'yo', hausa:'ha', igbo:'ig', portuguese:'pt', german:'de', chinese:'zh-CN',
  japanese:'ja', russian:'ru', italian:'it', hindi:'hi', urdu:'ur', turkish:'tr', korean:'ko', dutch:'nl', swahili:'sw', indonesian:'id',
  malay:'ms', bengali:'bn', persian:'fa', greek:'el', polish:'pl', ukrainian:'uk', thai:'th', vietnamese:'vi', swedish:'sv', hebrew:'iw',
  amharic:'am', somali:'so', zulu:'zu', xhosa:'xh', shona:'sn', afrikaans:'af', tagalog:'tl', filipino:'tl', romanian:'ro', czech:'cs',
  hungarian:'hu', danish:'da', norwegian:'no', finnish:'fi', pidgin:'en',
  en:'en', fr:'fr', es:'es', ar:'ar', yo:'yo', ha:'ha', ig:'ig', pt:'pt', de:'de', zh:'zh-CN', ja:'ja', ru:'ru', it:'it', hi:'hi', tr:'tr', ko:'ko', nl:'nl', sw:'sw', id:'id',
};
const TR_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36', Accept: '*/*' };

// → { text, from } or null (null = every translator failed)
async function translateText(text, target) {
  const chunks = [];
  for (let rest = text; rest.length;) {                    // long text goes in pieces, cut at a line / sentence end
    if (rest.length <= 1400) { chunks.push(rest); break; }
    let cut = Math.max(rest.lastIndexOf('\n', 1400), rest.lastIndexOf('. ', 1400) + 1);
    if (cut < 400) cut = 1400;
    chunks.push(rest.slice(0, cut)); rest = rest.slice(cut);
  }
  const engines = [
    async (t) => {                                          // 1. Google (gtx)
      const r = await axios.get('https://translate.googleapis.com/translate_a/single', { params: { client: 'gtx', sl: 'auto', tl: target, dt: 't', q: t }, headers: TR_HEADERS, timeout: 12000 });
      return { text: r.data[0].map(p => p[0]).join(''), from: r.data[2] };
    },
    async (t) => {                                          // 2. Google (browser-extension address)
      const r = await axios.get('https://clients5.google.com/translate_a/t', { params: { client: 'dict-chrome-ex', sl: 'auto', tl: target, q: t }, headers: TR_HEADERS, timeout: 12000 });
      const d = r.data; const x = Array.isArray(d) ? d[0] : d;
      return { text: Array.isArray(x) ? x[0] : String(x), from: Array.isArray(x) ? x[1] : 'auto' };
    },
    async (t) => {                                          // 3. MyMemory
      const r = await axios.get('https://api.mymemory.translated.net/get', { params: { q: t.slice(0, 480), langpair: `Autodetect|${target}` }, headers: TR_HEADERS, timeout: 12000 });
      const out = r.data && r.data.responseData && r.data.responseData.translatedText;
      if (!out || /INVALID|QUERY LENGTH|MYMEMORY WARNING/i.test(out)) throw new Error('mymemory refused');
      return { text: out, from: 'auto' };
    },
    async (t) => {                                          // 4. the bot's own AI
      const out = await require('../../lib/ai').ai(`Translate the text below into ${Object.keys(LANGS).find(k => LANGS[k] === target && k.length > 3) || target}. Reply with ONLY the translation, nothing else.\n\n${t}`, { maxTokens: 1200, temperature: 0.2, fast: true });
      return { text: out, from: 'auto' };
    },
  ];
  for (const engine of engines) {
    try {
      const parts = []; let from = 'auto';
      for (const c of chunks) { const r = await engine(c); if (!r || !r.text) throw new Error('empty'); parts.push(r.text); if (r.from) from = r.from; }
      return { text: parts.join(' ').trim(), from };
    } catch (e) { console.log('[TRANSLATE] one translator failed:', (e && e.message) || e); }
  }
  return null;
}

async function handleToolCommand(sock, msg, from, command, args, senderJid) {
  const { isOwner } = require('../../lib/roles');
  senderJid = senderJid || msg.key.participant || msg.key.remoteJid;
  const text = args.join(' ');

  switch (command) {

    // FIX — improved sanitization, blocks any letters/identifiers before eval
    case 'calc': {
      if (!text) return await sock.sendMessage(from, { text: '🧮 Example: *.calc 5 + 3 * 2*' });
      try {
        const { sanitized, result } = safeMath(text);
        await sock.sendMessage(from, { text: `🧮 *Calculator*\n\n${sanitized} = *${result}*` });
      } catch {
        await sock.sendMessage(from, { text: '❌ Invalid expression. Only numbers and operators ( + - * / % ) are allowed.' });
      }
      break;
    }

    // ── .translate <text> to <language> — or reply to a message ──
    //   .translate how are you doing to French     → translates the text to French
    //   .translate I want to go home to Spanish    → the LAST "to <language>" is the language
    //   .translate to french      (reply)          → translates the replied message to French
    //   .translate                (reply)          → detects the language, translates to English
    //   .translate hello there                     → no "to <language>": translates to English
    // Tries four free translators one after the other (and the AI last), so one of them being down never breaks it.
    case 'translate': {
      const q = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedText = (q && (q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption || q.videoMessage?.caption || q.documentMessage?.caption)) || '';

      const word = (w) => String(w || '').toLowerCase().replace(/[^a-z-]/g, '');
      let target = 'en', words = args.slice();
      // the LAST "to <language>" at the end of the message names the language
      const n = words.length;
      if (n >= 2 && word(words[n - 2]) === 'to' && LANGS[word(words[n - 1])]) {
        target = LANGS[word(words[n - 1])];
        words = words.slice(0, n - 2);
      }
      if (quotedText && words.length === 1 && LANGS[word(words[0])]) { target = LANGS[word(words[0])]; words = []; }     // reply + just a language: .translate french
      const wanted = (words.join(' ').trim() || quotedText).trim();
      if (!wanted)
        return await sock.sendMessage(from, { text: `${frame('🌍 TRANSLATE')}\n ➤ .translate how are you to French\n ➤ .translate good morning to Hausa\n ➤ Reply to a message:\n    .translate to French\n ➤ No language = English\n${TOP}` });

      const r = await translateText(wanted.slice(0, 4000), target);
      if (!r) return await sock.sendMessage(from, { text: '❌ Translation failed. Check your internet and try again in a moment.' });
      const langName = Object.keys(LANGS).find(k => LANGS[k] === target && k.length > 3) || target;
      await sock.sendMessage(from, { text: `${frame('🌍 TRANSLATE')}\n ➤ ${r.from || 'auto'} → ${langName}\n${TOP}\n${r.text}` }, { quoted: msg });
      break;
    }

    // ── .time — the time and date now ──
    case 'time': {
      const tz = process.env.BOT_TIMEZONE || 'Africa/Lagos';
      const now = new Date();
      const t = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz }).format(now);
      const d = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: tz }).format(now);
      await sock.sendMessage(from, { text: `${frame('🕒 TIME')}\n ➤ ${t}\n ➤ ${d}\n ➤ ${tz}\n${TOP}` });
      break;
    }

    case 'weather': {
      if (!text) return await sock.sendMessage(from, { text: '🌤️ Example: *.weather Lagos*' });
      try {
        const owm = String(process.env.OPENWEATHER_API_KEY || process.env.OPENWEATHERMAP_API_KEY || '').split(',')[0].trim();
        if (owm) {                                                                 // OpenWeatherMap first, wttr.in is the backup
          try {
            const w = (await axios.get('https://api.openweathermap.org/data/2.5/weather', { params: { q: text, units: 'metric', appid: owm }, timeout: 15000 })).data;
            const d = (w.weather && w.weather[0] && w.weather[0].description) || '';
            const lines = [`📍 ${w.name}${w.sys && w.sys.country ? ', ' + w.sys.country : ''}`, `🌡️ ${Math.round(w.main.temp)}°C (feels ${Math.round(w.main.feels_like)}°C)`, d && `☁️ ${d[0].toUpperCase() + d.slice(1)}`, `💧 Humidity ${w.main.humidity}%`, w.wind && `💨 Wind ${Math.round(w.wind.speed * 3.6)} km/h`].filter(Boolean);
            return await sock.sendMessage(from, { text: `🌤️ *Weather:*\n\n${lines.join('\n')}` });
          } catch (e) { console.log('[WEATHER] openweathermap failed:', e.message); }
        }
        const res = await axios.get(`https://wttr.in/${encodeURIComponent(text)}?format=3`, { timeout: 15000 });
        await sock.sendMessage(from, { text: `🌤️ *Weather:*\n\n${res.data}` });
      } catch {
        await sock.sendMessage(from, { text: '❌ Could not get weather.' });
      }
      break;
    }

    case 'dictionary': {
      if (!text) return await sock.sendMessage(from, { text: '📚 Example: *.dictionary ephemeral*' });
      try {
        const res     = await axios.get(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(text)}`);
        const entry   = res.data[0];
        const meaning = entry.meanings[0];
        const def     = meaning.definitions[0].definition;
        const example = meaning.definitions[0].example || 'No example.';
        await sock.sendMessage(from, {
          text: `📚 *${entry.word}* ${entry.phonetic || ''}\n\n*Type:* ${meaning.partOfSpeech}\n*Definition:* ${def}\n*Example:* _${example}_`,
        });
      } catch {
        await sock.sendMessage(from, { text: '❌ Word not found.' });
      }
      break;
    }

    case 'qr': {
      if (!text) return await sock.sendMessage(from, { text: '📱 Example: *.qr https://google.com*' });
      const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(text)}`;
      await sock.sendMessage(from, { image: { url: qrUrl }, caption: `📱 *QR Code:*\n${text}` });
      break;
    }


    // FIX — uses NEWS_API_KEY from .env instead of dead 'demo' key
    case 'news': {
      const apiKey = process.env.NEWS_API_KEY;
      if (!apiKey) {
        return await sock.sendMessage(from, {
          text: `❌ News is not set up.\nAdd your GNews key to .env:\nNEWS_API_KEY=\nthe_key_from_gnews.io`,
        });
      }
      try {
        const res      = await axios.get(`https://gnews.io/api/v4/top-headlines?lang=en&max=3&apikey=${apiKey}`);
        const articles = res.data.articles?.slice(0, 3);
        if (!articles?.length) throw new Error();
        const newsText = `📰 *TOP NEWS*\n\n` +
          articles.map((a, i) => `${i + 1}. *${a.title}*\n_${a.source?.name}_`).join('\n\n');
        await sock.sendMessage(from, { text: newsText });
      } catch {
        await sock.sendMessage(from, { text: '❌ Could not fetch news. Check your NEWS_API_KEY.' });
      }
      break;
    }

    case 'getdevice': {
      // Reply to someone's message with .getdevice to see what they use
      const ctx = msg.message?.extendedTextMessage?.contextInfo;
      const id  = ctx?.stanzaId || msg.key.id;
      const who = ctx?.participant || msg.key.participant || msg.key.remoteJid || '';
      const kind =
        /^3A.{18}$/.test(id) ? ['iPhone 🍎', 'iOS (an iPhone)'] :
        /^3E.{20}$/.test(id) ? ['WhatsApp Web 💻', 'a browser'] :
        /^(.{21}|.{32})$/.test(id) ? ['Android 🤖', 'an Android phone'] :
        /^(3F|.{18}$)/.test(id) ? ['WhatsApp Desktop 🖥️', 'a computer'] :
        ['Unknown', 'unknown'];
      await sock.sendMessage(from, {
        text:
`◤━━━━━━━━━━━━━━━━━━◥
     📱 DEVICE INFO
◣━━━━━━━━━━━━━━━━━━◢
 ➤ Number: +${who.split('@')[0].split(':')[0]}
 ➤ Using: ${kind[0]}
 ➤ Meaning: sent from ${kind[1]}
 ➤ Exact phone model: WhatsApp
    does not share this.
◤━━━━━━━━━━━━━━━━━━◥
 ➤ Bot phone: ${os.platform()} · ${os.arch()}
 ➤ RAM free: ${Math.round(os.freemem() / 1024 / 1024)}MB
 ➤ Uptime: ${Math.floor(os.uptime() / 3600)}h ${Math.floor((os.uptime() % 3600) / 60)}m
◤━━━━━━━━━━━━━━━━━━◥`,
      });
      break;
    }

    // ── .setfont <style> — change how the bot's text looks, just for you ──
    case 'setfont': {
      const name = (args[0] || '').toLowerCase();
      if (!FONT_LIST.includes(name))
        return await sock.sendMessage(from, { text: `${frame('🔤 FONTS')}\n ➤ .setfont <style>\n ➤ See all: .listfont\n${TOP}` });
      setFont(senderJid, name);
      await sock.sendMessage(from, { text: `${frame('🔤 FONT SET')}\n ➤ ${name}\n${TOP}` });
      break;
    }

    case 'listfont': {
      const { applyMap } = require('../../lib/fonts');
      const lines = FONT_LIST.map(f => ` ➤ ${f}: ${applyMap('ADMIN 123', f)}`).join('\n');
      await sock.sendMessage(from, { text: `${frame('🔤 FONT STYLES')}\n${lines}\n${TOP}\n ➤ Use: .setfont <style>` });
      break;
    }

    case 'defaultfont': {
      clearFont(senderJid);
      await sock.sendMessage(from, { text: `${frame('🔤 FONT RESET')}\n ➤ Back to normal text.\n${TOP}` });
      break;
    }

    // ── .setmenuimg — reply to a photo to make it the .allmenu image ──
    case 'setmenuimg': {
      if (!isOwner(senderJid)) return;
      // works two ways: reply to an existing photo with .setmenuimg,
      // OR send a new photo with .setmenuimg as its caption
      const ctx = msg.message?.extendedTextMessage?.contextInfo;
      const repliedPhoto = ctx?.quotedMessage?.imageMessage;
      const captionPhoto = msg.message?.imageMessage;
      const quoted = repliedPhoto || captionPhoto;
      if (!quoted)
        return await sock.sendMessage(from, { text: `${frame('🖼️ MENU IMAGE')}\n ➤ Reply to a photo with .setmenuimg\n ➤ Or send a photo with\n    .setmenuimg as the caption\n${TOP}` });
      try {
        const sourceKey = repliedPhoto ? { ...msg.key, id: ctx.stanzaId } : msg.key;
        const buffer = await downloadMediaMessage(
          { key: sourceKey, message: { imageMessage: quoted } },
          'buffer', {}, { reuploadRequest: sock.updateMediaMessage }
        );
        if (fs.existsSync(MENU_IMG_PATH) && !fs.existsSync(MENU_IMG_DEFAULT)) fs.copyFileSync(MENU_IMG_PATH, MENU_IMG_DEFAULT);
        fs.writeFileSync(MENU_IMG_PATH, buffer);
        await sock.sendMessage(from, { text: `${frame('🖼️ MENU IMAGE · SET')}\n ➤ .allmenu will now use this photo.\n ➤ Reset: .delmenuimg\n${TOP}` });
      } catch { await sock.sendMessage(from, { text: '❌ Could not save that photo.' }); }
      break;
    }

    case 'delmenuimg': {
      if (!isOwner(senderJid)) return;
      if (fs.existsSync(MENU_IMG_DEFAULT)) fs.copyFileSync(MENU_IMG_DEFAULT, MENU_IMG_PATH);
      await sock.sendMessage(from, { text: `${frame('🖼️ MENU IMAGE · RESET')}\n ➤ Back to the default image.\n${TOP}` });
      break;
    }

    // ── .fakechat Name | msg1 | msg2 | msg3... ──
    // messages alternate starting with the named contact; @mention or reply → their real profile pic
    case 'fakechat': {
      const ctx = msg.message?.extendedTextMessage?.contextInfo;
      const taggedJid = ctx?.mentionedJid?.[0] || ctx?.participant || null;
      const raw = text.replace(/@\d+/g, '').trim();
      const parts = raw.split('|').map(s => s.trim()).filter(Boolean);
      if (parts.length < 2)
        return await sock.sendMessage(from, { text: `${frame('💬 FAKE CHAT')}\n ➤ .fakechat Name | msg1 | msg2\n ➤ @mention or reply for their\n    real profile picture.\n${TOP}` });
      const [name, ...lines] = parts;
      const messages = lines.map((t, i) => ({ from: i % 2 === 0 ? 'them' : 'me', text: t }));

      // who the picture is for: tagged/replied person, else — in a DM — whoever you're chatting with
      const picJid = taggedJid || (!from.endsWith('@g.us') ? from : null);
      let photoBuffer = null;
      if (picJid) {
        try {
          const url = await sock.profilePictureUrl(picJid, 'image');
          const res = await axios.get(url, { responseType: 'arraybuffer' });
          photoBuffer = Buffer.from(res.data);
        } catch {}
      }

      await sock.sendMessage(from, { react: { text: '💬', key: msg.key } });
      try {
        const png = await renderChat({ name, messages, photoBuffer });
        await sock.sendMessage(from, { image: png, caption: `${frame('💬 FAKE CHAT')}\n ➤ For jokes only — not a real\n    conversation.\n${TOP}` });
      } catch (e) {
        await sock.sendMessage(from, { text: '❌ Could not build that image. Run: npm install sharp' });
      }
      break;
    }

    default: break;
  }
}

module.exports = { handleToolCommand, translateText, LANGS };
