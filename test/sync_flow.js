'use strict';
// /sync: group on/off/status, synced commands + channel messages, offline skip, proxy safety, save na hona.
// Run: node test/sync_flow.js   (no token / network needed)
const assert = require('assert');
const unbox = require('./unbox');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), `bsb-sync-${process.pid}`);
process.env.AUTH_DIR = DIR; process.env.DISCORD_TOKEN = 'x';
fs.mkdirSync(DIR, { recursive: true });
const proxies = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'proxies.json'), 'utf8'));
const idOf = (p) => p.link.split('@')[1].split('#')[0];
const [PX1, PX2] = [idOf(proxies[0]), idOf(proxies[1])];
const season = (channelId) => ({ channelId, server: null, online: false, account: null });
fs.writeFileSync(path.join(DIR, 'sessions.json'), JSON.stringify({
  logChannelId: null, guiLog: { channelId: null, enabled: true, seasons: {} },
  sessions: { bot1: season('C1'), bot2: season('C2'), bot3: season('C3'), bot4: season('C4') },
}));

const real = require('discord.js');
let handlers = {}; const sent = []; let commands = [];
const channel = (id) => ({ id, send: async (m) => { sent.push({ id, m }); return {}; } });
class FakeClient {
  constructor() { this.user = { tag: 't' }; this.application = { id: '1' }; this.guilds = { cache: new Map() }; this.channels = { cache: new Map(), fetch: async (id) => channel(id) }; }
  on(e, f) { (handlers[e] ||= []).push(f); return this; }
  once(e, f) { return this.on(e, f); }
  async login() {}
}
class FakeREST { setToken() { return this; } async put(_r, { body }) { commands = body; } }
const key = require.resolve('discord.js');
require.cache[key] = { id: key, filename: key, loaded: true, exports: { ...real, Client: FakeClient, REST: FakeREST } };

// ---- fake bots + GUI ----
const { Bot } = require('../src/bot');
const gui = require('../src/gui');
const sc = require('../src/sc');
let calls = []; const online = new Set(['bot1', 'bot2', 'bot3', 'bot4']);
const inst = {};
Bot.prototype.isOnline = function () { inst[this.name] = this; return online.has(this.name); };
Object.defineProperty(Bot.prototype, 'connected', { get() { return online.has(this.name); }, set() {}, configurable: true });
Bot.prototype.send = function (t) { calls.push(['send', this.name, t]); };
Bot.prototype.join = async function (address, port, proxy) { calls.push(['join', this.name, `${address}:${port}`, proxy ? idOf({ link: proxy }) : null]); };
Bot.prototype.leave = async function () { calls.push(['leave', this.name]); };
Bot.prototype.refresh = async function () { calls.push(['refresh', this.name]); return { respawned: false, closedGui: true }; };
gui.dumpOpenContainer = () => ({ open: false });
gui.useInventorySlot = async (bot, slot) => { calls.push(['inv', bot.name, slot]); return { ok: true, label: `Item of ${bot.name}`, count: 1 }; };
sc.runAction = async (bot, cfg) => { calls.push(['sc', bot.name, cfg.x]); return { ok: false, error: `test ${bot.name}` }; };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const flat = (m) => [m.content, ...(m.embeds || []).map((e) => `${e.title}\n${e.description}`)].filter(Boolean).join('\n');
const text = (id) => sent.filter((s) => s.id === id).map((s) => flat(s.m)).join('\n');
const flushed = () => sleep(1700);
const clear = () => { sent.length = 0; calls = []; };
const of = (kind) => calls.filter((c) => c[0] === kind).map((c) => c[1]).sort();

async function boot() {
  handlers = {};
  delete require.cache[require.resolve('../src/discord')];
  await require('../src/discord').startDiscord();
  for (const f of handlers.clientReady) await f();
}
/** Slash command; returns the text of the direct reply. */
async function cmd(commandName, channelId, opts = {}, sub = null) {
  let out = '';
  const set = async (x) => { out += typeof x === 'string' ? x : unbox(x).content || ''; };
  const i = { isAutocomplete: () => false, isChatInputCommand: () => true, commandName, channelId, channel: { id: channelId }, member: null,
    replied: false, deferred: false,
    options: { getString: require('./strictopts')(opts), getInteger: require('./strictopts')(opts), getChannel: () => null, getSubcommand: () => sub },
    reply: set, editReply: set, followUp: set, deferReply: async () => {} };
  for (const f of handlers.interactionCreate) await f(i);
  await sleep(20);
  return out;
}
async function complete(sub, value) {
  let out = null;
  const i = { isAutocomplete: () => true, commandName: 'sync', channelId: 'C1', options: { getFocused: () => ({ name: 'bots', value }), getSubcommand: () => sub }, respond: async (c) => { out = c; } };
  for (const f of handlers.interactionCreate) await f(i);
  return out.map((c) => c.value);
}
async function say(content, channelId) {
  const out = { reacts: [], replies: [] };
  const msg = { author: { bot: false }, content, channelId, member: null, react: async (e) => out.reacts.push(e), reply: async (x) => out.replies.push(unbox(x).content) };
  for (const f of handlers.messageCreate) await f(msg);
  return out;
}
let passed = 0; const ok = (n) => { passed++; console.log(`  ✓ ${n}`); };
const log = console.log; const quiet = (on) => { console.log = on ? (...a) => { if (String(a[0]).startsWith('  ✓')) log(...a); } : log; };

(async () => {
  quiet(true);
  await boot();

  const def = commands.find((c) => c.name === 'sync');
  assert.deepStrictEqual(def.options.map((o) => o.name), ['on', 'off', 'status']);
  ok('/sync on|off|status registered');

  assert.ok(/OFF/.test(await cmd('sync', 'C1', {}, 'status')));
  assert.ok(/nahi mila: botx/.test(await cmd('sync', 'C1', { bots: 'bot1,botx' }, 'on')));
  assert.ok(/tick karo/.test(await cmd('sync', 'C1', { bots: 'bot1' }, 'on')), 'one name -> dropdown');
  assert.ok(/OFF/.test(await cmd('sync', 'C1', {}, 'status')), 'rejected input changes nothing');
  assert.ok(/bot1.*bot2/.test(await cmd('sync', 'LOG', { bots: 'BOT1, bot2' }, 'on')));
  assert.ok(/bot1.*bot2.*bot3/.test(await cmd('sync', 'C1', { bots: 'bot3' }, 'on')), 'on again adds');
  ok('/sync on: select bots (case/space tolerant), add more, bad input rejected');

  // dropdown: bina naam ke /sync on -> multi-select
  const openMenu = async (opts = {}) => {
    let shown = null;
    const i = { isAutocomplete: () => false, isChatInputCommand: () => true, commandName: 'sync', channelId: 'C1', member: null,
      options: { getString: (n) => opts[n] ?? null, getSubcommand: () => 'on' }, reply: async (x) => { shown = unbox(x); } };
    for (const f of handlers.interactionCreate) await f(i);
    return { x: shown, menu: shown.components[0].toJSON().components[0] };
  };
  const pick = async (menu, values) => {
    let out = null;
    const i = { isAutocomplete: () => false, isStringSelectMenu: () => true, isChatInputCommand: () => false, customId: 'sync:pick', channelId: 'C1', member: null,
      values, component: { options: menu.options }, update: async (x) => { out = unbox(x); }, reply: async (x) => { out = unbox(x); } };
    for (const f of handlers.interactionCreate) await f(i);
    return out;
  };
  await cmd('sync', 'C1', {}, 'off');
  let { x, menu } = await openMenu({ bots: 'bot2' });
  assert.ok(x.flags && menu.min_values === 1 && menu.max_values === 4);
  assert.deepStrictEqual(menu.options.filter((o) => o.default).map((o) => o.value), ['bot2']);
  ({ menu } = await openMenu());
  assert.deepStrictEqual(menu.options.map((o) => o.value), ['bot1', 'bot2', 'bot3', 'bot4']);
  let done = await pick(menu, ['bot1']);
  assert.ok(/kam se kam/.test(done.content) && done.components === undefined, 'one tick -> error, menu stays');
  done = await pick(menu, ['bot1', 'bot2', 'bot4']);
  assert.ok(/bot1.*bot2.*bot4/.test(done.content) && !/bot3/.test(done.content) && !done.components.length, done.content);
  ({ menu } = await openMenu());
  assert.deepStrictEqual(menu.options.filter((o) => o.default).map((o) => o.value).sort(), ['bot1', 'bot2', 'bot4']);
  done = await pick(menu, ['bot1', 'bot2', 'bot3']);                       // untick bot4, tick bot3
  const status = await cmd('sync', 'C1', {}, 'status');
  assert.ok(/bot1.*bot2.*bot3/.test(status) && !/bot4/.test(status), status);
  clear(); await say('menu', 'C3');
  assert.deepStrictEqual(of('send'), ['bot1', 'bot2', 'bot3']);
  ok('/sync on dropdown: tick several bots at once; ticked = group');

  assert.deepStrictEqual((await complete('on', '')).slice(0, 2), ['all', 'bot1']);
  assert.deepStrictEqual(await complete('on', 'bot1,bo'), ['bot1,bot2', 'bot1,bot3', 'bot1,bot4']);
  assert.deepStrictEqual(await complete('off', ''), ['all', 'bot1', 'bot2', 'bot3']);
  ok('autocomplete: comma list; off suggests only synced bots');

  // channel messages: bot1..3 synced, bot4 not
  await flushed(); clear();   // /sync on ke notices nikal jayein
  let r = await say('/home\nhello', 'C2');
  assert.deepStrictEqual(calls.filter((c) => c[2] === '/home').map((c) => c[1]).sort(), ['bot1', 'bot2', 'bot3']);
  assert.strictEqual(calls.length, 6);
  assert.deepStrictEqual(r.reacts, ['✅']);
  await flushed();
  assert.ok(/🔗 SYNC — bot2 se aaya\n`\/home`/.test(text('C1')) && !text('C2') && !text('C4'));
  clear(); await say('solo', 'C4');
  assert.deepStrictEqual(of('send'), ['bot4']);
  ok('channel message goes to every synced bot (with "se aaya" line); unsynced bot stays alone');

  clear(); online.delete('bot2');
  r = await say('hi', 'C1');
  assert.deepStrictEqual(of('send'), ['bot1', 'bot3']);
  assert.ok(r.reacts[0] === '⚠️' && /bot2 \(offline\)/.test(r.replies[0]));
  clear(); r = await say('hi', 'C2');
  assert.deepStrictEqual(of('send'), ['bot1', 'bot3'], 'offline origin: others still get it');
  online.clear(); clear(); r = await say('hi', 'C1');
  assert.ok(!calls.length && r.reacts[0] === '❌');
  ['bot1', 'bot2', 'bot3', 'bot4'].forEach((n) => online.add(n));
  ok('offline bot skipped and reported; all offline -> ❌');

  clear();
  let out = await cmd('guiclick', 'C1', { action: 'inv', slot: 4 });
  await flushed();
  assert.deepStrictEqual(of('inv'), ['bot1', 'bot2', 'bot3']);
  assert.ok(/✅ \*\*bot1\*\*/.test(out) && /bot2, bot3 par bhi chalaya/.test(out), out);
  assert.ok(/Item of bot2/.test(text('C2')) && /Item of bot3/.test(text('C3')) && !text('C4'));
  clear(); await cmd('guiclick', 'C1', { action: 'inv', slot: 4, session: 'bot2' });
  assert.deepStrictEqual(of('inv'), ['bot2']);
  clear(); online.delete('bot1');
  out = await cmd('guiclick', 'C1', { action: 'inv', slot: 1 });
  assert.deepStrictEqual(of('inv'), ['bot2', 'bot3']);
  assert.ok(/bot1\*\* online nahi/.test(out) && /bot2, bot3/.test(out), out);
  online.add('bot1');
  ok('/guiclick runs on all synced, result in own channel; session: targets one bot only');

  clear(); online.delete('bot3');
  out = await cmd('refresh', 'C1');
  assert.deepStrictEqual(of('refresh'), ['bot1', 'bot2']);
  assert.ok(/skip: bot3 \(offline\)/.test(out), out);
  online.add('bot3');
  clear();
  out = await cmd('sc', 'C1', { action: 'click', x: 1, y: 2, z: 3 }, 'run');
  await flushed();
  assert.deepStrictEqual(of('sc'), ['bot1', 'bot2', 'bot3']);
  assert.ok(/test bot2/.test(text('C2')) && /test bot3/.test(text('C3')), 'each result in its own channel');
  ok('/refresh and /sc run are synced; offline skipped');

  // /sc set|del season-wise hai -> sync me har saathi ki apni copy
  const stored = () => sc.loadAll().map((c) => `${c.season}:${c.cmd}`).sort();
  clear(); online.delete('bot3');
  out = await cmd('sc', 'C1', { user: 'Steve', cmd: 'pull', action: 'click', x: 1, y: 2, z: 3 }, 'set');
  assert.deepStrictEqual(stored(), ['bot1:pull', 'bot2:pull', 'bot3:pull'], out);
  assert.ok(/bot1, bot2, bot3/.test(out), out);
  online.add('bot3');
  await cmd('sc', 'C1', { user: 'Steve', cmd: 'aim', action: 'click' }, 'set');          // bina coordinates
  assert.strictEqual(sc.loadAll().filter((c) => c.cmd === 'aim' && c.x === undefined).length, 3);
  await cmd('sc', 'C4', { user: 'Steve', cmd: 'pull', action: 'click' }, 'set');          // unsynced season
  clear();
  for (const n of ['bot1', 'bot2', 'bot3']) inst[n].emit('chat', { type: 'chat', sender: 'Steve', message: 'pull' });
  await sleep(50);
  assert.deepStrictEqual(of('sc'), ['bot1', 'bot2', 'bot3'], 'every synced bot reacts to the in-game command');
  ok('/sc set is copied to every synced season (offline too, with or without x y z) and each bot acts on it');

  clear();
  out = await cmd('sc', 'C2', { action: 'click' }, 'run');                                 // aim-click run
  assert.ok(/aim-click/.test(out) && of('sc').join() === 'bot1,bot2,bot3', out);
  ok('/sc run without x y z runs on every synced bot');

  const idFor = (season, c) => sc.idOf(sc.loadAll().find((x) => x.season === season && x.cmd === c));
  out = await cmd('sc', 'C1', { sc: idFor('bot1', 'pull') }, 'del');
  assert.deepStrictEqual(stored(), ['bot1:aim', 'bot2:aim', 'bot3:aim', 'bot4:pull'], out);
  assert.ok(/bot2, bot3 se bhi delete/.test(out), out);
  await cmd('sc', 'C1', { user: 'Alex', cmd: 'own', action: 'click', session: null }, 'set');
  await cmd('sc', 'C1', { sc: '*' }, 'del');
  assert.deepStrictEqual(stored(), ['bot4:pull'], 'Sabhi = every synced season, unsynced untouched');
  ok('/sc del removes the same sc (or all) from synced seasons only');

  // /join: gap between bots, leave cancels queued joins
  clear();
  out = await cmd('join', 'C1', { address: 'a.example', port: 19132 });
  assert.deepStrictEqual(of('join'), ['bot1'], 'peers are staggered');
  assert.ok(/bot2, bot3 par bhi/.test(out), out);
  await sleep(3200);
  assert.deepStrictEqual(of('join'), ['bot1', 'bot2']);
  await sleep(3200);
  assert.deepStrictEqual(of('join'), ['bot1', 'bot2', 'bot3']);
  assert.ok(calls.every((c) => c[0] !== 'join' || c[3] === null), 'no proxy chosen, none saved -> direct');
  clear();
  await cmd('join', 'C1', { address: 'b.example' });
  await cmd('leave', 'C2');
  await sleep(6500);
  assert.deepStrictEqual(of('join'), ['bot1'], 'queued joins cancelled by /leave');
  assert.deepStrictEqual(of('leave'), ['bot1', 'bot2', 'bot3']);
  const saved = JSON.parse(fs.readFileSync(path.join(DIR, 'sessions.json'), 'utf8')).sessions;
  assert.ok(!saved.bot1.online && !saved.bot2.online && !saved.bot3.online);
  ok('/join staggered 3s apart; /leave stops all synced bots and cancels queued joins');

  // proxy safety: bot2 has its own saved proxy, then /join without and with a proxy
  await cmd('join', 'C2', { address: 'p.example', proxy: PX2, session: 'bot2' });
  clear();
  await cmd('join', 'C1', { address: 'c.example' });
  await sleep(6500);
  let via = Object.fromEntries(calls.filter((c) => c[0] === 'join').map((c) => [c[1], c[3]]));
  assert.deepStrictEqual(via, { bot1: null, bot2: PX2, bot3: null });
  clear();
  await cmd('join', 'C1', { address: 'd.example', proxy: PX1 });
  await sleep(6500);
  via = Object.fromEntries(calls.filter((c) => c[0] === 'join').map((c) => [c[1], c[3]]));
  assert.deepStrictEqual(via, { bot1: PX1, bot2: PX2, bot3: PX1 });
  ok('synced /join: saved proxy is kept (never falls back to direct), others use the chosen proxy');

  // off
  assert.ok(/bot2/.test(await cmd('sync', 'C1', { bots: 'bot2' }, 'off')));
  clear(); await say('x', 'C1');
  assert.deepStrictEqual(of('send'), ['bot1', 'bot3']);
  assert.ok(/ab \*\*OFF\*\*/.test(await cmd('sync', 'C1', { bots: 'bot3' }, 'off')), 'one bot left -> group gone');
  await cmd('sync', 'C1', { bots: 'all' }, 'on');
  await cmd('sync', 'C1', {}, 'off');
  clear(); await say('y', 'C1');
  assert.deepStrictEqual(of('send'), ['bot1']);
  assert.ok(/OFF/.test(await cmd('sync', 'C1', {}, 'status')));
  ok('/sync off (all or selected) really stops fan-out');

  await cmd('sync', 'C1', { bots: 'all' }, 'on');
  await cmd('removeseason', 'C1', { session: 'bot4' });
  assert.ok(!/bot4/.test(await cmd('sync', 'C1', {}, 'status')));
  assert.ok(!/sync|bot2.*bot3/i.test(fs.readFileSync(path.join(DIR, 'sessions.json'), 'utf8').replace(/bsb-sync/g, '')));
  await boot();                                             // restart
  assert.ok(/OFF/.test(await cmd('sync', 'C1', {}, 'status')));
  ok('/removeseason leaves the group; sync is never saved - restart = OFF');

  quiet(false);
  console.log(`\n${passed} checks passed`);
  fs.rmSync(DIR, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { quiet(false); console.error('\nFAILED:', e); process.exit(1); });
