// commands/games/index.js — v17 (Pollinations AI)
'use strict';

const axios = require('axios');
const { frame, TOP } = require('../../lib/style');

const tttBoards = new Map();

function emptyBoard() { return Array.from({ length: 9 }, (_, i) => String(i + 1)); }

function renderBoard(cells) {
  const r = (a, b, c) => ` ${cells[a]} | ${cells[b]} | ${cells[c]} `;
  return `\`\`\`\n${r(0,1,2)}\n-----------\n${r(3,4,5)}\n-----------\n${r(6,7,8)}\n\`\`\``;
}

function checkWinner(cells) {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (const [a,b,c] of lines) {
    if (cells[a] === cells[b] && cells[b] === cells[c] && (cells[a] === 'X' || cells[a] === 'O'))
      return cells[a];
  }
  if (cells.every(c => c === 'X' || c === 'O')) return 'draw';
  return null;
}

const { ai } = require('../../lib/ai');
async function askPollinations(prompt) { return ai(prompt, { maxTokens: 500 }); }

async function handleGameCommand(sock, msg, from, senderJid, command, args) {

  switch (command) {

    case 'roastme': {
      const name  = args[0] || msg.pushName || 'this person';
      const roast = await askPollinations(`Roast "${name}" in a funny savage but not harmful way. Max 3 sentences.`).catch(() => `${name} is so basic even WiFi disconnects when you enter.`);
      await sock.sendMessage(from, { text: `🔥 *ROAST:*\n\n${roast}` });
      break;
    }

    case 'oracle': {
      const question = args.join(' ') || 'my future';
      const reply    = await askPollinations(`You are a mystic oracle. Answer dramatically and cryptically: "${question}". Max 3 sentences.`).catch(() => 'The stars remain silent...');
      await sock.sendMessage(from, { text: `🔮 *The Oracle Speaks:*\n\n${reply}` });
      break;
    }

    case 'cursed': {
      const topic = args.join(' ') || 'life';
      const reply = await askPollinations(`Give a cursed unhinged opinion about: "${topic}". Be weird and funny. Max 2 sentences.`).catch(() => 'Something cursed this way comes...');
      await sock.sendMessage(from, { text: `😈 *Cursed Opinion:*\n\n${reply}` });
      break;
    }

    case 'drama': {
      const names = args.join(' ') || 'two group members';
      const reply = await askPollinations(`Write a short dramatic group chat drama story involving: ${names}. Max 5 lines. Funny.`).catch(() => 'The drama is loading...');
      await sock.sendMessage(from, { text: `🎭 *Group Drama:*\n\n${reply}` });
      break;
    }

    case '8ball': {
      const question = args.join(' ');
      if (!question) return await sock.sendMessage(from, { text: '🎱 Ask me a yes/no question!' });
      const answers = [
        '✅ It is certain.', '✅ Without a doubt.', '✅ Yes definitely.',
        '⚠️ Ask again later.', '⚠️ Cannot predict now.',
        '❌ Don\'t count on it.', '❌ My reply is no.', '❌ Very doubtful.',
      ];
      const answer = answers[Math.floor(Math.random() * answers.length)];
      await sock.sendMessage(from, { text: `🎱 *Magic 8-Ball*\n\n❓ ${question}\n\n${answer}` });
      break;
    }

    case 'ship': {
      const names = args.join(' ').split(/\s+and\s+|\s*&\s*/i).map(n => n.trim());
      if (names.length < 2 || !names[1]) return await sock.sendMessage(from, { text: '💘 Format: *.ship [name1] and [name2]*' });
      const pct = Math.floor(Math.random() * 101);
      const bar = '❤️'.repeat(Math.floor(pct / 10)) + '🖤'.repeat(10 - Math.floor(pct / 10));
      await sock.sendMessage(from, {
        text: `💘 *SHIP METER*\n\n${names[0]} 💕 ${names[1]}\n\n${bar}\n\n*${pct}% compatible*\n\n${pct > 70 ? '🔥 Perfect match!' : pct > 40 ? '✨ There\'s potential.' : '💔 Maybe not...'}`,
      });
      break;
    }

    case 'truth': {
      const TRUTHS = [
        "Who is your secret crush right now? 👀",
        "What's the most embarrassing thing you've done in front of your crush?",
        "Have you ever sent a text to the wrong person? What was it? 😭",
        "What's the last lie you told?",
        "Who in this group would you date if you had to pick one?",
        "What's your most embarrassing nickname?",
        "Have you ever pretended to be sick to skip school? How many times?",
        "What's the cringiest thing in your gallery right now?",
        "Who was your first crush, and do they know?",
        "What's the longest you've gone without replying to someone just to look busy?",
        "What's the weirdest thing you've googled this week?",
        "Have you ever stalked someone's page for over an hour? Whose? 😂",
        "What's a song you secretly love but would never admit to?",
        "What's the most embarrassing thing your parents have caught you doing?",
        "Who in this group do you think talks the most but says the least?",
        "Have you ever left someone on read on purpose? Who?",
        "What's the dumbest reason you've ever argued with a friend?",
        "If you could swap lives with someone in this group for a day, who would it be?",
        "What's the most 'toxic' thing you've done in a relationship or situationship?",
        "What's a rule you always break at home?",
        "Have you ever cheated in an exam? What happened?",
        "What's the worst haircut or outfit you've ever worn out?",
        "Which friend of yours would you never trust with a secret?",
        "What's your biggest red flag? 🚩",
        "Have you ever liked someone who was already taken?",
        "What's the most money you've wasted on something stupid?",
        "What's the last thing you cried over?",
        "Who was the last person you stalked on Instagram?",
        "What's your most unpopular opinion?",
        "Have you ever blocked someone and then unblocked them? Who? 😅",
        "What's the biggest secret you're hiding from your parents?",
        "If your phone's screen time was exposed to the group, what would shock us most?",
        "Who in this group would survive the longest in a zombie apocalypse, and who'd be gone first?",
        "What's the most awkward date or hangout you've ever been on?",
        "What's the one text you wish you could unsend?",
        "Have you ever had a crush on a teacher or an older person?",
        "What's the pettiest thing you've ever done?",
        "What's your guilty pleasure show or anime?",
        "Who do you text the most, and what do you talk about?",
        "If you had to delete one app forever, which one hurts the most?",
      ];
      const q = TRUTHS[Math.floor(Math.random() * TRUTHS.length)];
      await sock.sendMessage(from, { text: `◤━━━━━━━━━━━━━━━━━━◥\n       💭 TRUTH\n◣━━━━━━━━━━━━━━━━━━◢\n${q}\n◤━━━━━━━━━━━━━━━━━━◥\n Answer honestly 😏` });
      break;
    }

    case 'dare': {
      const reply = await askPollinations('Give one fun appropriate dare for a group chat truth-or-dare game.').catch(() => 'Send a voice note singing the first song that comes to mind.');
      await sock.sendMessage(from, { text: `⚡ *Dare:*\n\n${reply}` });
      break;
    }

    case 'wyr': {
      const reply = await askPollinations('Give one interesting "Would You Rather" question. Creative and fun.').catch(() => 'Would you rather have super speed or super strength?');
      await sock.sendMessage(from, { text: `🤔 *Would You Rather:*\n\n${reply}` });
      break;
    }

    case 'riddle': {
      const reply = await askPollinations('Give a riddle with the answer hidden at the bottom after "Answer:". Make it clever.').catch(() => 'I speak without a mouth. What am I?\n\nAnswer: An echo.');
      await sock.sendMessage(from, { text: `🧩 *Riddle:*\n\n${reply}` });
      break;
    }

    case 'roastbattle': {
      const names = args.join(' ').split(/\s+vs\.?\s+/i).map(n => n.trim());
      if (names.length < 2) return await sock.sendMessage(from, { text: '⚔️ Format: *.roastbattle [name1] vs [name2]*' });
      const reply = await askPollinations(`Write a short roast battle between "${names[0]}" and "${names[1]}". 3 rounds. Funny not harmful.`).catch(() => 'The roast battle was too hot to handle...');
      await sock.sendMessage(from, { text: `⚔️ *ROAST BATTLE*\n\n${reply}` });
      break;
    }

    case 'verdict': {
      const situation = args.join(' ');
      if (!situation) return await sock.sendMessage(from, { text: '⚖️ Describe the situation.' });
      const reply = await askPollinations(`You are Judge ADMIN. Give a dramatic final verdict on: "${situation}". Be decisive and funny.`).catch(() => 'GUILTY — of being indecisive.');
      await sock.sendMessage(from, { text: `⚖️ *VERDICT:*\n\n${reply}\n\n_— Judge ADMIN_` });
      break;
    }

    case 'flex': {
      const name  = args[0] || msg.pushName || 'this person';
      const reply = await askPollinations(`Write a funny over-the-top flex for "${name}" as if they are the greatest person alive. Max 4 sentences.`).catch(() => `${name} is so legendary, legends tell legends about them.`);
      await sock.sendMessage(from, { text: `💪 *FLEX:*\n\n${reply}` });
      break;
    }

    case 'certificate': {
      const name        = args[0] || msg.pushName || 'Unknown';
      const achievement = args.slice(1).join(' ') || 'being absolutely legendary';
      await sock.sendMessage(from, {
        text:
`◤━━━━━━━━━━━━━━━━━━◥
  🏆 CERTIFICATE
◣━━━━━━━━━━━━━━━━━━◢
 This certifies that

   ${name.slice(0, 24)}

 has been recognized for:
   ${achievement.slice(0, 40)}

 — Signed, ADMIN
◤━━━━━━━━━━━━━━━━━━◥`,
      });
      break;
    }

    // ── .wanted @person — poster for the person you TAG, sent as a hidden tag to the whole group ──
    case 'wanted': {
      const ctx = msg.message?.extendedTextMessage?.contextInfo;
      const tagged = ctx?.mentionedJid?.[0] || ctx?.participant || null;     // @tag, or reply
      const typed  = args.filter(a => !a.startsWith('@')).join(' ').trim();
      const label  = tagged ? `@${require('../../lib/identity').num(tagged)}` : (typed || `@${senderJid.split('@')[0]}`);
      const poster =
`◤━━━━━━━━━━━━━━━━━━◥
      W A N T E D
◣━━━━━━━━━━━━━━━━━━◢
 ${label}

 ⚠️ Wanted by ADMIN
 DEAD OR ALIVE
 Reward: 1,000,000
 Last seen: This group
 Danger level: EXTREME
◤━━━━━━━━━━━━━━━━━━◥`;
      let mentions = tagged ? [tagged] : [];
      if (from.endsWith('@g.us')) {                     // hidetag the whole group
        try {
          const meta = await sock.groupMetadata(from);
          mentions = [...new Set([...meta.participants.map(p => p.id), ...mentions])];
        } catch {}
      }
      await sock.sendMessage(from, { text: poster, mentions });
      break;
    }

    case 'tictactoe': {
      const board = emptyBoard();
      tttBoards.set(from, { board, turn: 'X', playerX: null, playerO: null });
      await sock.sendMessage(from, {
        text: `${frame('🎮 TIC TAC TOE')}\n\n${renderBoard(board)}\n\n ➤ First to move is X\n ➤ The second player is O\n ➤ Type .ttt [1-9] to play\n${TOP}`,
      });
      break;
    }

    // enforce strict player-lock so only the registered X or O player
    // can make their turn. Previously any group member could "steal" the O slot
    // or keep playing as X on O's turn.
    case 'ttt': {
      let game = tttBoards.get(from);
      if (!game) {
        game = { board: emptyBoard(), turn: 'X', playerX: null, playerO: null };
        tttBoards.set(from, game);
      }

      const pos = parseInt(args[0]);
      if (!pos || pos < 1 || pos > 9)
        return await sock.sendMessage(from, { text: '🎮 Pick a number 1-9. Example: *.ttt 5*' });

      // Register players on first two moves
      if (!game.playerX) {
        game.playerX = senderJid;
      } else if (!game.playerO && senderJid !== game.playerX) {
        game.playerO = senderJid;
      }

      // Enforce turn ownership
      const currentPlayer = game.turn === 'X' ? game.playerX : game.playerO;
      if (currentPlayer && senderJid !== currentPlayer) {
        const currentName = currentPlayer.split('@')[0];
        return await sock.sendMessage(from, {
          text: `⏳ It's *${game.turn}*'s turn (@${currentName}).\n\n${renderBoard(game.board)}`,
          mentions: [currentPlayer],
        });
      }

      const cell = game.board[pos - 1];
      if (cell === 'X' || cell === 'O')
        return await sock.sendMessage(from, { text: `❌ That spot is taken.\n\n${renderBoard(game.board)}` });

      game.board[pos - 1] = game.turn;
      const result = checkWinner(game.board);

      if (result === 'X' || result === 'O') {
        await sock.sendMessage(from, {
          text: `🎮 *Tic Tac Toe*\n\n${renderBoard(game.board)}\n\n🏆 *${result} wins!* @${senderJid.split('@')[0]} sealed the game.\n\n_Type *.tictactoe* to play again._`,
          mentions: [senderJid],
        });
        tttBoards.delete(from);
      } else if (result === 'draw') {
        await sock.sendMessage(from, {
          text: `🎮 *Tic Tac Toe*\n\n${renderBoard(game.board)}\n\n🤝 *It\'s a draw!*\n\n_Type *.tictactoe* to play again._`,
        });
        tttBoards.delete(from);
      } else {
        game.turn = game.turn === 'X' ? 'O' : 'X';
        const nextPlayer = game.turn === 'X' ? game.playerX : game.playerO;
        const nextMention = nextPlayer ? `@${nextPlayer.split('@')[0]}'s` : `*${game.turn}*'s`;
        await sock.sendMessage(from, {
          text: `🎮 *Tic Tac Toe*\n\n${renderBoard(game.board)}\n\nIt's ${nextMention} turn. Type *.ttt [1-9]*`,
          mentions: nextPlayer ? [nextPlayer] : [],
        });
      }
      break;
    }

    case 'roll': {
      const sides = parseInt(args[0]) || 6;
      if (sides < 2 || sides > 100)
        return await sock.sendMessage(from, { text: '🎲 Pick between 2 and 100. Example: *.roll 20*' });
      const rolled = Math.floor(Math.random() * sides) + 1;
      await sock.sendMessage(from, {
        text: `${frame('🎲 DICE ROLL')}\n ➤ d${sides}\n ➤ @${senderJid.split('@')[0]} rolled\n ➤ Result: *${rolled}* / ${sides}\n${TOP}`,
        mentions: [senderJid],
      });
      break;
    }

    default: break;
  }
}

function hasActiveGame(chatId) { return tttBoards.has(chatId); }

module.exports = { handleGameCommand, hasActiveGame };
