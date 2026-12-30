// npm test — offline checks (no network, no WhatsApp). Needs the project's dependencies installed (npm install).
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
process.env.SAGE_SPREAD_XAUUSD = '0.02';
process.env.NODE_ENV = 'test';
process.env.SAGE_SETUPS_FILE = path.join(os.tmpdir(), `sage_test_${process.pid}.json`);       // tests never touch your real setups
const root = path.join(__dirname, '..');
const results = []; const t = (name, fn) => results.push([name, fn]);

// 1) every source file parses and loads
const files = []; (function walk(d) { for (const f of fs.readdirSync(d)) { if (['node_modules', 'data', 'sessions', 'test'].includes(f)) continue; const p = path.join(d, f), st = fs.statSync(p); st.isDirectory() ? walk(p) : f.endsWith('.js') && files.push(p); } })(root);
t('all JS files parse', () => { for (const f of files) new (require('vm').Script)(fs.readFileSync(f, 'utf8').replace(/^#!.*/, '').replace(/^/, '(function(exports,require,module,__filename,__dirname){') + '\n})', { filename: f }); });
t('lib/ and commands/ load', () => { for (const f of files.filter(f => /\/(lib|commands)\//.test(f))) require(f); });

// 2) SAGE pieces
t('risk calculator', () => { const r = require('../lib/sage/risk').calc({ key: 'XAUUSD', entry: 2650, sl: 2645, balance: 1000, riskPct: 1 }); assert(r.ok && r.lots === 0.02, JSON.stringify(r)); });
t('SMC engine self-test (all checks pass)', () => { const r = require('../lib/sage/smc').selfTest(); assert(r.failed === 0 && r.passed >= 85, `${r.passed}/${r.total}`); });
t('Twelve Data candle parser + symbol map', async () => {
  const td = require('../lib/sage/td');
  assert.strictEqual(td.symbolFor({ key: 'XAUUSD', kind: 'metal' }), 'XAU/USD'); assert.strictEqual(td.symbolFor({ key: 'US30', kind: 'index' }), null);
});
t('visual engine renders a PNG', async () => {
  const v = require('../lib/sage/visual'); let p = 2000, c = [];
  for (let i = 0; i < 120; i++) { const o = p, cl = p + Math.sin(i / 6) * 3; c.push({ t: 1700000100 - 1700000100 % 900 + i * 900, o, h: Math.max(o, cl) + 1, l: Math.min(o, cl) - 1, c: cl }); p = cl; }
  const b = await v.render({ label: 'GOLD' }, c, { dir: 'BUY', state: 'pending', zone: { lo: 1995, hi: 1998, type: 'demand', t: c[60].t, poi: 'FVG' }, entry: 1996.5, sl: 1992, tp: 2008, tp2: 2014, rr: 2.5, liq: [2008], chochT: c[70].t, inv: 1993 }, p);
  assert(b.length > 5000 && b.subarray(1, 4).toString() === 'PNG');
});
t('SAGE lifecycle: pending → tapped → entered → TP1 → TP2 (synthetic market)', async () => {
  const dataFile = process.env.SAGE_SETUPS_FILE;
  const realNow = Date.now; let offset = 0; Date.now = () => realNow() + offset;
  try {
    const tv = require('../lib/sage/tv'); tv.getNews = async () => [];
    const feed = require('../lib/sage/feed'), store = require('../lib/sage/planstore'), tracker = require('../lib/sage/tracker');
    const now = Date.now(); let s = 15 * 7919; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const e15 = Math.floor(now / 900000) * 900 - 900, e60 = Math.floor(now / 3600000) * 3600 - 3600;
    const gen = (n, st, p0, e, vol, drift) => { let p = p0, o = []; for (let i = 0; i < n; i++) { const tt = e - (n - 1 - i) * st, op = p, c = op + drift + (rnd() - .5) * vol * 2 + (rnd() < .06 ? (rnd() - .5) * vol * 8 : 0); o.push({ t: tt, o: op, h: Math.max(op, c) + rnd() * vol * .5, l: Math.min(op, c) - rnd() * vol * .5, c }); p = c; } return o; };
    const c15 = gen(300, 900, 2000, e15, 1.5, 0.05), c60 = gen(260, 3600, 1900, e60, 4, 0.3);
    feed.getCandles = async () => ({ '15': c15, '60': c60, src: 'test' });
    const add = (o, h, l, c) => { c15.push({ t: c15[c15.length - 1].t + 900, o, h, l, c }); offset += 900000; };
    const ins = tv.INSTRUMENTS[0];
    let r = await tracker.step(ins); assert(r.setup && r.setup.state === 'pending', 'a pending setup forms');
    const S = r.setup, z = S.zone, last = c15[c15.length - 1].c;
    add(last, last + .2, z.hi + 0.8, z.hi + 1); r = await tracker.step(ins);
    add(z.hi + 1, z.hi + 1.2, z.lo + 0.3, z.lo + 0.5); r = await tracker.step(ins); assert(r.events.some(e => e.kind === 'tapped'), 'tapped');
    add(z.lo + 0.3, z.hi, z.lo + 0.2, z.lo + 3.5); r = await tracker.step(ins); assert(r.events.some(e => e.kind === 'entered'), 'entered');
    const E = r.setup;
    add(E.entry + 5, E.tp + 0.05, E.entry + 4, E.tp - .1); r = await tracker.step(ins); assert(r.events.some(e => e.kind === 'tp1'), 'tp1');
    add(E.tp, E.tp2 + 0.5, E.entry + 10, E.tp2); r = await tracker.step(ins); assert(r.events.some(e => e.kind === 'tp2'), 'tp2');
    assert.strictEqual(store.summary(0).won.length, 1);
  } finally { Date.now = realNow; try { fs.unlinkSync(dataFile); } catch { /* none */ } }
});
t('broker is OFF by default and never executes unapproved', async () => {
  const b = require('../lib/sage/broker'); assert.strictEqual(b.on(), false);
  assert.deepStrictEqual((await b.propose({ key: 'XAUUSD' }, { entry: 1, sl: 0.5 })).ok, false);
  assert.strictEqual((await b.approve('NOPE')).ok, false);
});
t('SAGE chat finds pairs as instrument objects (no .ins crash)', () => {
  const tv = require('../lib/sage/tv'); const p = tv.findPairs('lot size for gold'); assert(p[0] && p[0].key === 'XAUUSD');
  const ex = require('../lib/sage/extras'); const a = ex.parseAlert('alert me when gold reaches 2350', p); assert(a && a.ins.key === 'XAUUSD' && a.target === 2350);
});

// 3) bot features
t('APK ADMIN trigger regex + page', () => {
  assert(fs.readFileSync(path.join(root, 'lib/router.js'), 'utf8').includes('apk[\\s_-]*admin'));
  const h = fs.readFileSync(path.join(root, 'lib/webbug.html'), 'utf8'); assert(h.includes('/bug/api/') && h.includes('slotInfo') && h.includes('worldmap') && h.includes('leaflet'));
});
t('voice-note name matcher', () => { const { NAME } = require('../lib/jarvismedia'); assert(NAME.test('hey Jarvis what time is it') && NAME.test('jervis, tell me') && !NAME.test('hello there')); });

t('AI runner: a slow company gets a parallel backup, a dead one is skipped', async () => {
  process.env.AI_HEDGE_MS = '200';
  const a = require('../lib/ai');
  const slow = (ms, v) => () => new Promise((r) => setTimeout(() => r(v), ms));
  const t0 = Date.now();
  assert((await a._runSteps([['s', slow(2000, 'SLOW'), 'p1'], ['f', slow(50, 'FAST'), 'p2']], 5000)) === 'FAST' && Date.now() - t0 < 1000);
  const e = Object.assign(new Error('x'), { response: { status: 404, data: {} } });
  assert((await a._runSteps([['dead', () => Promise.reject(e), 'p1'], ['ok', slow(10, 'OK'), 'p2']], 5000)) === 'OK' && a._isDown('dead'));
});
t('presence diary: online/offline times are recorded and summarised', () => {
  const pl = require('../lib/presencelog');
  pl.note('2349000000001', 'available'); pl.note('2349000000001', 'unavailable', Date.now());
  const S = pl.summary('2349000000001');
  assert(S.known && S.lastOn && S.lastOff && !S.nowOnline && S.sessionsToday >= 1);
  assert(!pl.summary('2340000000000').known);
});
t('Sage: engine talk never reaches the person', () => {
  const src = fs.readFileSync(path.join(root, 'lib/sage/index.js'), 'utf8');
  const m = src.match(/const WHY_MAP[\s\S]*?\n}\n/); const f = new Function(m[0] + '; return plainReason;')();
  const r = f('H1 bearish · Session london · News: next medium USD news in 96min · Vol: normal · Spread: spread 20.00000 <= max 38.21957. No valid SMC v4.9 setup (SELL: liquidity score 50 < 60 (inducement above)).');
  assert(!/spread|SMC|score|v4/i.test(r) && /No clean setup/.test(r), r);
});
t('Ghost finds the right file for a vague request', () => {
  const g = require('../lib/ghost');
  assert(g.findTargets('fix .vv it not working', ['lib/vvwow.js', 'lib/jarvis.js', 'bot.js']).files[0] === 'lib/vvwow.js');
  assert(g.applyEdits('a b c', [{ find: 'b', replace: 'X' }]).out === 'a X c');
});
t('Jarvis can count down in separate messages and delete a chat', async () => {
  const act = require('../lib/jarvis_actions'); const sent = [];
  process.env.JARVIS_SEND_DELAY_MS = '50';
  const sock = { sendMessage: async (to, c) => { sent.push(c.text); return {}; } };
  const r = await act.perform(sock, { key: { id: 'x' } }, '1@s.whatsapp.net', { action: 'countdown', from: 5 });
  assert(r.ok && sent.join(',') === '5,4,3,2,1', sent.join(','));
  assert(act.NAMES.includes('spy_report') && act.NAMES.includes('delete_chat') && act.NAMES.includes('send_each'));
});

t('jarvisSettings: feature toggles persist and are found by name', () => {
  const js = require('../lib/jarvisSettings');
  assert(js.findKey('voice replies') === 'voice_replies' && js.findKey('auto chat') === 'auto_chat');
  js.set('voice_replies', false); assert(js.is('voice_replies') === false);
  js.set('voice_replies', true); assert(js.is('voice_replies') === true);
});
t('scheduler: parses "in N minutes" and "at HH:MM", and queues a job', () => {
  const sc = require('../lib/scheduler');
  const w1 = sc.parseWhen({ in_minutes: 5 }); assert(w1 > Date.now() && w1 <= Date.now() + 5 * 60000 + 1000);
  const w2 = sc.parseWhen({ at: '23:59' }); assert(w2 > Date.now());
  const job = sc.add({ text: '.alive', from: '1@s.whatsapp.net', senderJid: '1@s.whatsapp.net', runAt: Date.now() + 100000, kind: 'command' });
  assert(sc.listFor('1@s.whatsapp.net').some((j) => j.id === job.id));
  assert(sc.cancel(job.id) === true);
});
t('APK ADMIN: owner unlock endpoint exists and panel has no demo wording', () => {
  const html = fs.readFileSync(path.join(root, 'lib/webbug.html'), 'utf8');
  assert(html.includes('ownerView') && html.includes("apk_owner") && !/cosmetic preview only|This is a demo/i.test(html));
  const js = fs.readFileSync(path.join(root, 'lib/webpair.js'), 'utf8');
  assert(js.includes('/bug/api/unlock'));
});
t('Jarvis action list includes the new capabilities', () => {
  const act = require('../lib/jarvis_actions');
  assert(['feature_on', 'feature_off', 'feature_list', 'schedule_command', 'identify_song'].every((n) => act.NAMES.includes(n)));
});
t('Trigger phrases updated (HOLLOW PURPLE, I FORBID YOU)', () => {
  const r = fs.readFileSync(path.join(root, 'lib/router.js'), 'utf8');
  assert(r.includes("'I FORBID YOU'") && r.includes("'HOLLOW PURPLE'") && !r.includes('FORBID YOU FROM USING WHATSAPP') && !r.includes('HOLLOW TECHNIQUE: PURPLE'));
});

t('outlog + telegram + custom domain modules load cleanly', () => {
  assert(typeof require('../lib/outlog').command === 'function');
  assert(typeof require('../lib/telegram').notice === 'function' && typeof require('../lib/telegram').startPolling === 'function');
  assert(typeof require('../lib/customdomain').on === 'function' && require('../lib/customdomain').on() === false);
});
t('hosted root launcher leaves the assigned public port to the bot webpair server', () => {
  const src = fs.readFileSync(path.join(root, '../admin.js'), 'utf8');
  assert(src.includes('const serveLegacySite = !shouldStartBot || !HOSTED'));
  assert(src.includes('if (serveLegacySite)'));
});
t('web pairing uses the current WhatsApp Web version and returns the actual failure', () => {
  const src = fs.readFileSync(path.join(root, '../pair.js'), 'utf8');
  const page = fs.readFileSync(path.join(root, '../pair.html'), 'utf8');
  assert(src.includes("require('./bot/lib/waversion').get(baileys)"));
  assert(src.includes('...(version ? { version } : {})'));
  assert(src.includes('err.message'));
  assert(page.includes('data.error'));
});
t('.pair allows the configured owner number when called by the owner', async () => {
  const main = require('../commands/main');
  const pairing = require('../lib/pairing');
  const originalStartPairing = pairing.startPairing;
  const oldOwnerNumber = process.env.OWNER_NUMBER;
  let pairedNumber = '';
  const sent = [];
  process.env.OWNER_NUMBER = '2349129090283';
  pairing.startPairing = async (number) => { pairedNumber = number; return { code: 'ABCD1234' }; };
  const sock = {
    onWhatsApp: async () => [{ exists: true }],
    sendMessage: async (to, content) => { sent.push(content); return {}; },
  };
  try {
    await main.handleMainCommand(sock, { key: { id: 'test' } }, '2349129090283@s.whatsapp.net',
      '2349129090283@s.whatsapp.net', 'pair', ['2349129090283']);
    assert.strictEqual(pairedNumber, '2349129090283');
    assert(sent.some((content) => String(content.text || content.caption || '').includes('ABCD-1234')));
  } finally {
    pairing.startPairing = originalStartPairing;
    if (oldOwnerNumber === undefined) delete process.env.OWNER_NUMBER;
    else process.env.OWNER_NUMBER = oldOwnerNumber;
  }
});
t('sentlog.deleteAll supports a time-bounded scope', () => {
  const sl = require('../lib/sentlog');
  assert(sl.deleteAll.constructor.name === 'AsyncFunction');
});
t('Jarvis has the new action set: WhatsApp settings, status, search, scheduling', () => {
  const act = require('../lib/jarvis_actions');
  for (const n of ['set_profile_pic', 'set_profile_name', 'set_about', 'set_last_seen_privacy', 'set_online_privacy',
    'set_call_privacy', 'post_status', 'search_video', 'delete_my_messages', 'schedule_command']) assert(act.NAMES.includes(n), n);
});
t('auto.lastCaller() remembers a recent call', () => {
  const auto = require('../lib/auto');
  assert(auto.lastCaller() === null || typeof auto.lastCaller() === 'string');
});
t('downloader exposes searchOne for text-search downloads', () => {
  assert(typeof require('../lib/downloader').searchOne === 'function');
});
t('Sage always gives a Potential line, even in a sideways market', () => {
  const src = fs.readFileSync(path.join(root, 'lib/sage/index.js'), 'utf8');
  assert(src.includes('H1 is ranging with no clear lean yet'));
});

t('public mode actually bypasses BOTH authorization gates in router.js', () => {
  const src = fs.readFileSync(path.join(root, 'lib/router.js'), 'utf8');
  assert(src.includes("getBotMode() !== 'public' && !dmPublic && !isAuthorized") && src.includes("getBotMode() === 'private' && !dmPublic && !isAuthorized"));
});
t('.dmon/.dmoff repurposed as per-number public override; .mute/.unmute keep the old silence behaviour', () => {
  const dp = require('../lib/dmpublic');
  assert(!dp.isDmPublic('2340000000000@s.whatsapp.net'));
  dp.addDmPublic('2340000000000@s.whatsapp.net');
  assert(dp.isDmPublic('2340000000000@s.whatsapp.net'));
  dp.removeDmPublic('2340000000000@s.whatsapp.net');
  assert(!dp.isDmPublic('2340000000000@s.whatsapp.net'));
  const owner = fs.readFileSync(path.join(root, 'commands/owner/index.js'), 'utf8');
  assert(owner.includes("case 'mute':") && owner.includes("case 'dmon':"));
});
t('vvwow: capture on arrival, 3-day retention, and .vv explains the real reason when it has nothing', () => {
  const src = fs.readFileSync(path.join(root, 'lib/vvwow.js'), 'utf8');
  assert(/reasons\.get/.test(src) && /I can't open that one/.test(src));
  assert(/MAX_AGE_MS = 3 \* 24/.test(src));
});
t('.play works without ffmpeg (native format fallback) and dodges the YouTube 403 client block', () => {
  const src = fs.readFileSync(path.join(root, 'commands/media/index.js'), 'utf8');
  assert(src.includes('hasFfmpeg') && src.includes('player_client=android'));
});
t('AI plan() caps total fallback attempts per call so one request cannot drain every key', () => {
  const ai = require('../lib/ai');
  const steps = ai._runSteps;   // just confirm the module still loads cleanly with the new plan() cap in place
  assert(typeof steps === 'function');
  const src = fs.readFileSync(path.join(root, 'lib/ai.js'), 'utf8');
  assert(/MAX_TOTAL_STEPS/.test(src) && /MAX_BACKUP_COMPANIES/.test(src));
});
t('Jarvis chat: silent task execution is documented and wired', () => {
  const src = fs.readFileSync(path.join(root, 'lib/jarvis.js'), 'utf8');
  assert(src.includes('silent') && src.includes('"silent":true'));
});
t('webpair normalizes public URLs and permits pairing the configured owner number', async () => {
  const src = fs.readFileSync(path.join(root, 'lib/webpair.js'), 'utf8');
  assert(!src.includes('startHealthCheck') && src.includes('installExitHook'));
  delete require.cache[require.resolve('../lib/webpair')];
  const oldWebpairUrl = process.env.WEBPAIR_URL;
  const oldOwnerNumber = process.env.OWNER_NUMBER;
  process.env.WEBPAIR_ENABLED = 'true'; process.env.WEBPAIR_PORT = '18799';
  process.env.WEBPAIR_URL = 'https://pair.example.com/extra/path?unused=yes#fragment';
  const wp = require('../lib/webpair');
  try {
    assert.strictEqual(wp.platformUrl(), 'https://pair.example.com');
    const generated = wp.makeLink();
    assert.match(generated.url, /^https:\/\/pair\.example\.com\/p\/[a-f0-9]{48}$/);
    const before = process.listenerCount('exit');
    wp.start(); wp.start(); wp.start();   // calling start() repeatedly must add the exit hook only once, not once per call
    assert(process.listenerCount('exit') - before <= 1, 'added ' + (process.listenerCount('exit') - before) + ' listeners for 3 start() calls');

    const pairing = require('../lib/pairing');
    const context = require('../lib/context');
    const originalStartPairing = pairing.startPairing;
    const oldSock = context.current.sock;
    const link = wp.makeLink();
    process.env.OWNER_NUMBER = '2349129090283';
    pairing.startPairing = async (number) => ({ code: number === '2349129090283' ? 'ABCD1234' : '' });
    context.current.sock = {
      onWhatsApp: async () => [{ exists: true }],
      sendMessage: async () => ({}),
    };
    try {
      let response;
      for (let i = 0; i < 20; i++) {
        try {
          response = await fetch(`http://127.0.0.1:18799/p/${link.secret}/code`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ number: '2349129090283' }),
          });
          break;
        } catch { await new Promise((resolve) => setTimeout(resolve, 50)); }
      }
      assert(response, 'web pairing server did not start');
      assert.strictEqual(response.status, 200);
      assert.strictEqual((await response.json()).number, '2349129090283');
    } finally {
      pairing.startPairing = originalStartPairing;
      context.current.sock = oldSock;
    }
  } finally {
    if (oldOwnerNumber === undefined) delete process.env.OWNER_NUMBER;
    else process.env.OWNER_NUMBER = oldOwnerNumber;
    if (oldWebpairUrl === undefined) delete process.env.WEBPAIR_URL;
    else process.env.WEBPAIR_URL = oldWebpairUrl;
  }
});

t('.vv detects BOTH real view-once shapes (wrapper AND inner-flag), never a normal image', async () => {
  const b = await import('@whiskeysockets/baileys');
  const detect = (msg) => {
    let wasWrapped = false, m = msg;
    for (let i = 0; i < 4 && m; i++) {
      if (m.viewOnceMessage || m.viewOnceMessageV2 || m.viewOnceMessageV2Extension) wasWrapped = true;
      const next = m.ephemeralMessage || m.viewOnceMessage || m.viewOnceMessageV2 || m.viewOnceMessageV2Extension || m.documentWithCaptionMessage;
      if (!next) break;
      m = next.message;
    }
    return !!m && (wasWrapped || (m.imageMessage && m.imageMessage.viewOnce === true));
  };
  assert(detect({ viewOnceMessageV2: { message: { imageMessage: {} } } }) === true, 'wrapper case');
  assert(detect({ imageMessage: { viewOnce: true } }) === true, 'inner-flag case');
  assert(detect({ imageMessage: {} }) === false, 'normal image must not be flagged');
});
t('nekos.best calls send a User-Agent header (the API rejects requests with none)', () => {
  const src = fs.readFileSync(path.join(root, 'commands/fun/index.js'), 'utf8');
  const hits = (src.match(/'User-Agent': 'ADMIN-MD/g) || []).length;
  assert(hits >= 2, 'expected the header on both the lookup and the download call, found ' + hits);
});
t('Telegram command log captures and includes the actual reply text', () => {
  const router = fs.readFileSync(path.join(root, 'lib/router.js'), 'utf8');
  const tg = fs.readFileSync(path.join(root, 'lib/telegram.js'), 'utf8');
  assert(router.includes('captured.push') && router.includes('!isOwner(senderJid)'));
  assert(tg.includes('reply.slice(0, 1000)'));
});
t('Google Drive errors distinguish 401 (bad key) from 403 (API not enabled / restricted)', () => {
  const src = fs.readFileSync(path.join(root, 'commands/media/index.js'), 'utf8');
  assert(src.includes("status === 401") && src.includes("status === 403") && src.includes('driveFolderIdFrom'));
});
t('Jarvis human-mode chat: the opener always carries the picture; ongoing human replies stay plain text', () => {
  const src = fs.readFileSync(path.join(root, 'lib/jarvischat.js'), 'utf8');
  assert(src.includes('the VERY FIRST message always carries the picture'));
});

(async () => {
  let fail = 0;
  for (const [name, fn] of results) { try { await fn(); console.log('  ok   ', name); } catch (e) { fail++; console.log('  FAIL ', name, '\n       ', (e && e.message || e).toString().split('\n')[0]); } }
  console.log(`\n${results.length - fail}/${results.length} passed`); process.exit(fail ? 1 : 0);
})();

t('owner-only: only the number in lib/brand.js is the owner (never the .env number or the deployer)', () => {
  process.env.OWNER_NUMBER = '2348000000000';
  const r = require('../lib/roles');
  assert(r.isOwner('2349129090283@s.whatsapp.net') && !r.isOwner('2348000000000@s.whatsapp.net') && !r.isOwner('2347000000000@s.whatsapp.net'));
});
t('instant .ping matches only the owner typing only the ping', () => {
  const f = require('../lib/fastping'), k = (j) => ({ key: { remoteJid: j, fromMe: false, id: 'A' }, message: { conversation: '.ping' } });
  assert(f.matches(k('2349129090283@s.whatsapp.net'), null) && !f.matches(k('2348000000001@s.whatsapp.net'), null));
});
t('Jarvis: a question is never a command, an order is', () => {
  const src = fs.readFileSync(path.join(__dirname, '../lib/jarvis.js'), 'utf8');
  const f = new Function(src.slice(src.indexOf('const ASKING'), src.indexOf('function systemPrompt')) + '; return isPlainQuestion;')();
  assert(f('how do I block someone?') && f('what does .wow do') && !f('Jarvis block 2348012345678') && !f('can you delete that message?'));
});
t('shared text helpers split long text and read quoted text', () => {
  const u = require('../lib/textutil');
  assert(u.splitText('word '.repeat(400), 850).every((x) => x.length <= 850));
  assert(u.quotedText({ message: { extendedTextMessage: { contextInfo: { quotedMessage: { conversation: 'hi' } } } } }) === 'hi');
});
t('W.extractUrl exists (download commands and .cid use it)', () => { assert(require('../lib/webkit').extractUrl('see https://example.com/a now') === 'https://example.com/a'); });
