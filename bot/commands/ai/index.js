// commands/ai/index.js — v17 (Pollinations AI — Free, no key needed)
'use strict';

const axios = require('axios');

const S = '═════════ ✦༒✦ ═════════';

const { ai, aiVision, generateImage, forget } = require('../../lib/ai');
const { downloadMedia } = require('../../lib/mediautil');
const limiter = require('../../lib/limiter');
const { frame, TOP } = require('../../lib/style');
const { textToVoice, LANGS } = require('../../lib/speech');
const roles = require('../../lib/roles');
const chatlog = require('../../lib/chatlog');
const { als } = require('../../lib/context');


// "draw a lion", "imagine a castle", "generate an image of …"  → the picture idea; anything else → null
function drawIdea(text) {
  const t = String(text || '').trim();
  let m = t.match(/^(?:draw|paint|sketch|imagine|illustrate|render)\b\s*(?:me\s+)?(.*)$/is);
  if (m) return m[1].replace(/^(?:an?|the)\s+(?=(?:image|picture|photo|pic|drawing)\s+of\b)/i, '').replace(/^(?:image|picture|photo|pic|drawing)\s+of\s+/i, '').trim();
  m = t.match(/^(?:generate|create|make|design)\s+(?:me\s+)?(?:an?\s+|the\s+|some\s+)?(?:image|picture|photo|pic|drawing|illustration|artwork|wallpaper)s?\s*(?:of\s+)?(.*)$/is);
  if (m) return m[1].trim();
  return null;
}

// the text of the message being replied to (so .summarize / .grammar / .tts / .spell work on a reply)
function quotedTextOf(msg) {
  const q = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  return (q?.conversation || q?.extendedTextMessage?.text || q?.imageMessage?.caption || q?.videoMessage?.caption || '').trim();
}

// Every AI command goes through lib/ai.js (date-aware, stronger model first).
async function askPollinations(prompt, system) {
  return ai(prompt, { system });
}

// ── Handler ───────────────────────────────────────────────────
async function handleAICommand(sock, msg, from, command, args, senderJid, groupMetadata) {
  const text = args.join(' ');

  switch (command) {

    // ── .ai — the ONE AI command: chat, live questions, photos, pictures, reset ──
    //   .ai what is dark matter          → answer (live questions search the web first)
    //   (reply to a photo) .ai explain   → looks at the photo
    //   .ai draw a lion with a crown     → draws a picture
    //   .ai reset                        → forget the conversation
    // Behind it: OpenAI → DeepSeek → Pollinations. If one fails or cannot do the job, the next takes over.
    case 'ai': {
      const q = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedText = q?.conversation || q?.extendedTextMessage?.text || '';
      if (/^(reset|clear|new|newchat)$/i.test(text.trim())) {
        forget(`${from}|${senderJid}`);
        return await sock.sendMessage(from, { text: `${frame('🧹 AI RESET')}\n ➤ Conversation memory cleared.\n${TOP}` });
      }
      const photo = await downloadMedia(sock, msg, ['image']).catch(() => null);
      const draw = !photo ? drawIdea(text) : null;
      if (!text && !quotedText && !photo)
        return await sock.sendMessage(from, { text: `${frame('🤖 ADMIN AI')}\n ➤ .ai <your question>\n ➤ .ai draw <picture idea>\n ➤ Reply to a photo with .ai\n ➤ .ai reset  (new chat)\n${TOP}` });
      sock.sendPresenceUpdate('composing', from).catch(() => {});

      const busy = () => sock.sendMessage(from, { text: '⏳ I am busy with other jobs. Try again in a minute.' }).catch(() => {});

      // picture
      if (draw !== null) {
        if (!draw) return await sock.sendMessage(from, { text: `${frame('🎨 AI DRAW')}\n ➤ .ai draw a lion wearing a crown\n${TOP}` });
        sock.sendMessage(from, { react: { text: '🎨', key: msg.key } }).catch(() => {});
        try {
          await limiter.heavy(async () => {
            try {
              const img = await generateImage(draw);
              await sock.sendMessage(from, { image: img, caption: `${frame('🎨 AI DRAW')}\n_${draw.slice(0, 200)}_\n${TOP}` }, { quoted: msg });
            } catch {
              const reply = await ai(`Describe this scene in vivid, dramatic cinematic detail as if you can see it: ${draw}`).catch(() => '❌ I could not draw that right now.');
              await sock.sendMessage(from, { text: `${frame('🎨 AI DRAW')}\n_(picture service busy — here is the scene in words)_\n\n${reply}\n${TOP}` });
            }
          });
        } catch (e) { if (e && e.busy) await busy(); else throw e; }
        break;
      }

      // photo
      if (photo) {
        let reply;
        try {
          reply = await limiter.heavy(() => aiVision(text || 'Look at this image carefully. Describe what is in it and read out any text you can see.', photo.buffer, photo.mediaMsg?.mimetype || 'image/jpeg'));
        } catch (e) {
          if (e && e.busy) return await busy();
          reply = '❌ I could not look at that picture right now. Try again in a moment.';
        }
        return await sock.sendMessage(from, { text: `${frame('🤖 ADMIN AI')}\n\n${reply}\n\n${TOP}` });
      }

      // normal question
      const prompt = quotedText ? `${text || 'Explain this'}\n\nMessage being asked about:\n"${quotedText}"` : text;
      const reply = await ai(prompt, { memoryKey: `${from}|${senderJid}`, search: true, maxTokens: 1800 })
        .catch(e => e.rateLimited ? `⏳ ${e.message}` : '❌ AI unavailable. Try again in a moment.');
      await sock.sendMessage(from, { text: `${frame('🤖 ADMIN AI')}\n\n${reply}\n\n${TOP}` });
      break;
    }

    case 'summarize': {
      const body = text || quotedTextOf(msg);
      if (!body) return await sock.sendMessage(from, { text: '📝 Give me text to summarize (or reply to a message with .summarize).' });
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const reply = await askPollinations(`Summarize this clearly in 3-6 short bullet points. Keep the key facts, names and numbers:\n${body}`).catch(() => '❌ Failed.');
      await sock.sendMessage(from, { text: `${S}\n📝 *SUMMARY*\n${S}\n\n${reply}\n\n${S}` });
      break;
    }

    case 'grammar': {
      const body = text || quotedTextOf(msg);
      if (!body) return await sock.sendMessage(from, { text: '✏️ Give me text to fix (or reply to a message with .grammar).' });
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const reply = await askPollinations(`Fix the grammar and make it read naturally without changing the meaning or language. Return ONLY the corrected version:\n${body}`).catch(() => '❌ Failed.');
      await sock.sendMessage(from, { text: `${S}\n✏️ *FIXED*\n${S}\n\n${reply}\n\n${S}` });
      break;
    }

    case 'spell': {
      const body = text || quotedTextOf(msg);
      if (!body) return await sock.sendMessage(from, { text: '🔤 Give me text to spellcheck (or reply to a message with .spell).' });
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const reply = await askPollinations(`Fix spelling only. Return ONLY the corrected version:\n${body}`).catch(() => '❌ Failed.');
      await sock.sendMessage(from, { text: `${S}\n🔤 *FIXED*\n${S}\n\n${reply}\n\n${S}` });
      break;
    }

    case 'story': {
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const reply = await askPollinations(`Write a short engaging story (max 200 words) about: ${text || 'a mysterious hooded hacker'}`).catch(() => '❌ Failed.');
      await sock.sendMessage(from, { text: `${S}\n📖 *STORY*\n${S}\n\n${reply}\n\n${S}` });
      break;
    }

    case 'vibe': {
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const reply = await askPollinations('Give a short dramatic poetic vibe check of the universe right now. Max 3 sentences. Be cinematic.').catch(() => '❌ Failed.');
      await sock.sendMessage(from, { text: `${S}\n*VIBE CHECK*\n${S}\n\n${reply}\n\n${S}` });
      break;
    }

    case 'joke': {
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const reply = await askPollinations('Tell one funny joke. Short and punchy.').catch(() => '❌ Failed.');
      await sock.sendMessage(from, { text: `${S}\n😂 *JOKE*\n${S}\n\n${reply}\n\n${S}` });
      break;
    }

    case 'quote': {
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const reply = await askPollinations(
        'Generate one powerful, original truth quote. Raw solid truth about life, power, or human nature — not a cliché. Do NOT include an author. Just the quote. Max 2 sentences.',
        'You are a philosopher-poet who speaks raw, unflinching truths. No clichés. Every line must hit like a verdict.'
      ).catch(() => '❌ Failed.');
      await sock.sendMessage(from, { text: `${S}\n💬 *TRUTH*\n${S}\n\n_"${reply}"_\n\n${S}\n— ADMIN` });
      break;
    }

    case 'fact': {
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const reply = await askPollinations('Give one mind-blowing, specific fact. Keep it under 2 sentences.').catch(() => '❌ Failed.');
      await sock.sendMessage(from, { text: `${S}\n🧠 *FACT*\n${S}\n\n${reply}\n\n${S}` });
      break;
    }

    case 'advice': {
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const reply = await askPollinations(`Give one powerful piece of advice about: ${text || 'life'}. Short and impactful. No filler.`).catch(() => '❌ Failed.');
      await sock.sendMessage(from, { text: `${S}\n💡 *ADVICE*\n${S}\n\n${reply}\n\n${S}` });
      break;
    }

    case 'motivation': {
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const reply = await askPollinations('Give a short powerful motivational message. Max 3 sentences. Be dramatic and cinematic.').catch(() => '❌ Failed.');
      await sock.sendMessage(from, { text: `${S}\n⚡ *MOTIVATION*\n${S}\n\n${reply}\n\n${S}` });
      break;
    }

    case 'pickup': {
      // .pickup  → general line   |   .pickup @someone  (or a name) → aimed at them
      const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const name      = mentioned ? mentioned.split('@')[0] : text;
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const prompt = name
        ? `Generate a smooth, creative, charming pickup line aimed at someone. Address them as "${name}". Make it clever and memorable. Not creepy.`
        : 'Give one smooth, creative, charming pickup line. Not creepy. Clever.';
      const reply = await askPollinations(prompt).catch(() => '❌ Failed.');
      await sock.sendMessage(from, {
        text: `${S}\n💘 *PICKUP LINE*\n${S}\n\n${reply}\n\n${S}`,
        mentions: mentioned ? [mentioned] : [],
      });
      break;
    }

    // ── .persona <bot|owner> <text>  — write a text in the voice of the BOT or of the OWNER (owner / co-owner only) ──
    //   .persona owner tell him I will pay on Friday     →  a message in the owner's own voice, sent as a normal message
    //   .persona bot  the shop is closed today          →  the same message in the bot's voice
    //   reply to a message with .persona owner  → that message is rewritten in the owner's voice
    case 'persona': case 'personalise': case 'personalize': {
      if (!(roles.isOwner(senderJid) || roles.isCoOwner(senderJid))) return await sock.sendMessage(from, { text: '🎭 *.persona* is for the owner only.' });
      const w = String(args[0] || '').toLowerCase();
      const voice = w === 'bot' ? 'bot' : ['owner', 'me', 'boss'].includes(w) ? 'owner' : null;
      const body = (voice ? args.slice(1).join(' ') : '').trim() || (voice ? quotedTextOf(msg) : '');
      if (!voice || !body) return await sock.sendMessage(from, { text: `${frame('🎭 PERSONA')}\n ➤ .persona owner <text>\n    your own voice\n ➤ .persona bot <text>\n    the bot's voice\n ➤ Or reply to a message\n    with .persona owner\n${TOP}` });
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      let samples = '';
      if (voice === 'owner') {                                                    // how the owner really writes: his own recent messages in this chat
        try { const st = als.getStore(); const key = (st && st.session && st.session.number) || 'main'; samples = chatlog.get(key, from, 80).filter(e => e.me && e.text.length > 3 && !/^[◤◣]/.test(e.text)).slice(-12).map(e => `- ${e.text.slice(0, 160)}`).join('\n'); } catch { /* no samples */ }
      }
      const system = voice === 'owner'
        ? `You write WhatsApp messages in the OWNER's own voice, as if he typed them himself: first person, natural, the way he writes.${samples ? `\nHere are some of his real messages, copy his tone, length, spelling and slang:\n${samples}` : ''}\nKeep the meaning of what you are given. Do not add facts, promises, prices or names. Keep the same language (English, Hausa or Pidgin). Do not mention AI or the bot. Reply with ONLY the final message text.`
        : `You write messages in the voice of ADMIN, a calm, polite and professional WhatsApp bot assistant. Clear and friendly, first person as the bot ("I"), never pretending to be a human or the owner. Keep the meaning of what you are given. Do not add facts, promises, prices or names. Keep the same language. Reply with ONLY the final message text.`;
      let out;
      try { out = String(await ai(body.slice(0, 1500), { system, maxTokens: 500, temperature: 0.6 })).replace(/^["“]|["”]$/g, '').trim(); }
      catch (e) { return await sock.sendMessage(from, { text: e.rateLimited ? `⏳ ${e.message}` : '❌ AI unavailable. Try again in a moment.' }); }
      if (!out) return await sock.sendMessage(from, { text: '❌ I could not write that. Try again.' });
      if (voice === 'owner') { try { await sock.sendMessage(from, { text: '\u200e', edit: msg.key }); } catch { /* the command stays */ } await sock.sendMessage(from, { text: out }); }
      else await sock.sendMessage(from, { text: `${frame('🤖 ADMIN BOT')}\n${out}\n${TOP}` }, { quoted: msg });
      break;
    }

    // ── .tts [-ha] <text>  — text → real WhatsApp voice note ──
    //   .tts hello there          English
    //   .tts -ha Sannu da zuwa    Hausa   (also -yo -ig -fr -ar -sw -es -pt -de -hi …)
    //   reply to a message with .tts to read that message out loud
    case 'tts': {
      const words = [...args];
      let lang = 'en';
      const m0 = (words[0] || '').toLowerCase().match(/^(?:-|lang=)([a-z]{2})$|^([a-z]{2}):$/);
      if (m0 && LANGS[m0[1] || m0[2]]) { lang = m0[1] || m0[2]; words.shift(); }
      const say = (words.join(' ') || quotedTextOf(msg)).trim();
      if (!say) return await sock.sendMessage(from, { text: '🔊 *.tts your text*\n🔊 *.tts -ha Sannu* (Hausa)\n_Reply to a message with .tts to hear it._' });
      sock.sendMessage(from, { react: { text: '🔊', key: msg.key } }).catch(() => {});
      sock.sendPresenceUpdate('recording', from).catch(() => {});
      try {
        const v = await textToVoice(say, { lang });
        await sock.sendMessage(from, { audio: v.buffer, mimetype: v.mimetype, ptt: v.ptt });
      } catch (e) {
        console.log('[TTS] failed:', e && e.message);
        await sock.sendMessage(from, { text: `🔊 *TTS*\n_"${say.slice(0, 300)}"_\n\n_Voice is unavailable right now — check that ffmpeg is installed (pkg install ffmpeg) and the internet is on._` });
      }
      break;
    }

    case 'quotefromimage': {
      const photo = await downloadMedia(sock, msg, ['image']).catch(() => null);
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      let reply;
      if (photo) {
        reply = await aiVision('Look at this image. Write ONE powerful, original truth quote inspired by what you see. Just the quote — no author, no extra text, max 2 sentences.', photo.buffer, photo.mediaMsg?.mimetype || 'image/jpeg', { system: 'You are a philosopher-poet. Generate raw, powerful quotes from visual scenes.' })
          .catch(() => '❌ Failed to look at that image.');
      } else if (text) {
        reply = await askPollinations(`I'm looking at an image: "${text}". Generate one powerful, original truth quote inspired by this scene. Just the quote — no author, no extra text.`, 'You are a philosopher-poet. Generate raw, powerful quotes from visual scenes.').catch(() => '❌ Failed.');
      } else {
        return await sock.sendMessage(from, {
          text: `${S}\n🖼️ *QUOTE FROM IMAGE*\n${S}\n\n_How to use:_\n• Reply to an image with *.quotefromimage*\n• OR: *.quotefromimage [describe the image]*\n\n${S}`,
        });
      }
      await sock.sendMessage(from, { text: `${S}\n🖼️ *IMAGE QUOTE*\n${S}\n\n_"${reply}"_\n\n${S}\n— ADMIN` });
      break;
    }

    case 'app': {
      if (!text) return await sock.sendMessage(from, { text: '❌ Format: *.app <app name>*\nExample: .app spotify' });
      const query = encodeURIComponent(text);
      const link  = `https://play.google.com/store/search?q=${query}&c=apps`;
      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const desc = await askPollinations(
        `In 1-2 sentences, describe what the app "${text}" does on Android. Be concise and factual.`,
        'You are a knowledgeable app assistant.'
      ).catch(() => '');
      await sock.sendMessage(from, {
        text:
`${S}
📲 *APP SEARCH*
${S}

🔎 *App:* ${text}
${desc ? `\n📖 ${desc}\n` : ''}
🔗 *Play Store:*
${decodeURIComponent(link)}

${S}`,
      });
      break;
    }

    case 'marry': {
      const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      if (!mentioned) return await sock.sendMessage(from, { text: '❌ Format: *.marry @user*' });

      const proposerName = require('../../lib/identity').num(require('../../lib/identity').canon(senderJid));
      const targetName   = mentioned.split('@')[0];

      sock.sendPresenceUpdate('composing', from).catch(() => {});
      const invitation = await askPollinations(
        `Write a formal, heartfelt, slightly dramatic wedding proposal from ${proposerName} to ${targetName}. Poetic and cinematic. End with "Will you accept?" Max 5 sentences.`,
        'You are a romantic poet who writes eloquent wedding invitations.'
      ).catch(() => `${proposerName} has proposed to ${targetName}. Will you accept?`);

      await sock.sendMessage(from, {
        text:
`${S}
💍 *MARRIAGE PROPOSAL*
${S}

@${proposerName} has sent a proposal to @${targetName}:

_"${invitation}"_

${S}

📜 @${targetName} — type *accept* or *decline* to respond.

${S}`,
        mentions: [senderJid, mentioned],
      });

      if (!global.pendingProposals) global.pendingProposals = new Map();

      // use compound key "chatId:targetJid" so multiple proposals to
      // the same person in different chats don't overwrite each other, and a
      // new proposal to the same target in the same chat cleanly replaces the old one.
      const proposalKey = `${from}:${require('../../lib/identity').canon(mentioned)}`;
      const existing    = global.pendingProposals.get(proposalKey);
      if (existing?.timeout) clearTimeout(existing.timeout);

      global.pendingProposals.set(proposalKey, {
        proposer: senderJid,
        target:   mentioned,
        chatId:   from,
        timeout:  setTimeout(async () => {
          global.pendingProposals?.delete(proposalKey);
          try {
            await (require('../../lib/context').current.sock || sock).sendMessage(from, {
              text: `${S}\n💔 Proposal expired.\n@${targetName} did not respond in time.\n${S}`,
              mentions: [mentioned],
            });
          } catch {}
        }, 5 * 60 * 1000),
      });
      break;
    }

    default: break;
  }
}

// ── Marriage acceptance handler ────────────────────────────────
async function checkMarriageResponse(sock, msg, from, senderJid, body) {
  if (!global.pendingProposals) return false;

  // look up by compound key to match the correct chat + target
  const proposalKey = `${from}:${require('../../lib/identity').canon(senderJid)}`;
  const proposal    = global.pendingProposals.get(proposalKey);
  if (!proposal) return false;

  const response     = body.toLowerCase();
  const proposer     = proposal.proposer;
  const targetName   = require('../../lib/identity').num(require('../../lib/identity').canon(senderJid));
  const proposerName = proposer.split('@')[0];

  if (response === 'accept') {
    clearTimeout(proposal.timeout);
    global.pendingProposals.delete(proposalKey);

    const cert = await askPollinations(
      `Write a short, beautiful, dramatic marriage announcement. Partner 1: ${proposerName}, Partner 2: ${targetName}. Announce they are now united. Max 5 sentences.`,
      'You are a ceremonial announcer. Be dramatic and elegant.'
    ).catch(() => `By the power vested in ADMIN, ${proposerName} and ${targetName} are now united! 💍`);

    let mentions = [proposer, senderJid];
    if (from.endsWith('@g.us')) {
      try {
        const meta = await sock.groupMetadata(from);
        mentions   = meta.participants.map(p => p.id);
      } catch {}
    }

    await sock.sendMessage(from, {
      text:
`${S}
💍 *MARRIAGE ANNOUNCEMENT*
${S}

${cert}

${S}

@${proposerName} 💑 @${targetName}

_— ADMIN_

${S}`,
      mentions,
    });

  } else if (response === 'decline') {
    clearTimeout(proposal.timeout);
    global.pendingProposals.delete(proposalKey);
    await sock.sendMessage(from, {
      text: `${S}\n💔 *DECLINED*\n${S}\n\n@${targetName} has declined the proposal.\n\n${S}`,
      mentions: [proposer, senderJid],
    });
  } else {
    return false;
  }
  return true;
}

module.exports = { handleAICommand, checkMarriageResponse, drawIdea };
