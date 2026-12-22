'use strict';
// /onjoin (add/list/del, join ke baad chalna, cancel, loop guard, sync) + rang wale box.
// Run: node test/onjoin_flow.js   (no token / network needed)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), `bsb-onjoin-${process.pid}`);
process.env.AUTH_DIR = DIR; process.env.DISCORD_TOKEN = 'x';
fs.mkdirSync(DIR, { recursive: true });
const season = (channelId) => ({ channelId, server: null, online: false, account: null });
fs.writeFileSync(path.join(DIR, 'sessions.json'), JSON.stringify({
  logChannelId: null, guiLog: { channelId: null, enabled: true, seasons: {} },
  sessions: { bot1: season('C1'), bot2: season('C2') },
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

const { Bot } = require('../src/bot');
const gui = require('../src/gui');
const ui = require('../src/ui');
let calls = []; const inst = {}; const online = new Set(['bot1', 'bot2']); const open = {};
let guiOpens = true;
const origOn = Bot.prototype.on;
Bot.prototype.on = function (...a) { inst[this.name] = this; return origOn.apply(this, a); };
Bot.prototype.isOnline = function () { return online.has(this.name); };
Object.defineProperty(Bot.prototype, 'connected', { get() { return online.has(this.name); }, set() {}, configurable: true });
Bot.prototype.send = function (t) { calls.push(['send', this.name, t, Date.now()]); };
Bot.prototype.leave = async function () {};
Bot.prototype.join = async function () {};
Bot.prototype.getOpenContainer = function () { return open[this.name] || null; };
Bot.prototype.closeContainer = async function () { delete open[this.name]; };
gui.useInventorySlot = async (bot, slot) => {
  calls.push(['inv', bot.name, slot, Date.now()]);
  if (guiOpens) setTimeout(() => { const slots = []; slots[13] = { network_id: 5 }; open[bot.name] = { windowId: 3, slots }; }, 300);
  return { ok: true, label: 'Compass', count: 1 };
};
gui.clickSlotOnce = async (bot, slot) => { calls.push(['click', bot.name, slot, Date.now()]); return { ok: true, label: 'Survival' }; };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const embeds = (id) => sent.filter((s) => s.id === id).flatMap((s) => s.m.embeds || []);
const text = (id) => embeds(id).map((e) => `${e.title}\n${e.description}`).join('\n');
const flushed = () => sleep(1700);
const clear = () => { sent.length = 0; calls = []; };
const kinds = (name = 'bot1') => calls.filter((c) => c[1] === name).map((c) => `${c[0]}:${c[2]}`);

async function boot() {
  handlers = {};
  delete require.cache[require.resolve('../src/discord')];
  await require('../src/discord').startDiscord();
  for (const f of handlers.clientReady) await f();
  for (const b of Object.values(inst)) b.inventory = { slots: [{ network_id: 9 }] };
}
/** Slash command; returns the raw reply payload. */
async function cmd(commandName, channelId, opts = {}, sub = null) {
  let out = null;
  const set = async (x) => { out = x; };
  const i = { isAutocomplete: () => false, isChatInputCommand: () => true, commandName, channelId, channel: { id: channelId }, member: null,
    options: { getString: (n) => opts[n] ?? null, getInteger: (n) => opts[n] ?? null, getChannel: () => null, getSubcommand: () => sub },
    reply: set, editReply: set, followUp: set, deferReply: async () => {} };
  for (const f of handlers.interactionCreate) await f(i);
  await sleep(20);
  return out;
}
const body = (p) => (p.embeds || []).map((e) => `${e.title}\n${e.description}`).join('\n');
const oj = async (channelId, sub, opts) => body(await cmd('onjoin', channelId, opts, sub));
async function complete(name, value = '') {
  let out = null;
  const i = { isAutocomplete: () => true, commandName: 'onjoin', channelId: 'C1', options: { getFocused: () => ({ name, value }) }, respond: async (c) => { out = c; } };
  for (const f of handlers.interactionCreate) await f(i);
  return out;
}
const stored = () => { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'onjoin.json'), 'utf8')); } catch { return []; } };
let passed = 0; const ok = (n) => { passed++; log(`  ✓ ${n}`); };
const log = console.log;

(async () => {
  console.log = () => {};
  await boot();
  for (const b of Object.values(inst)) b.inventory = { slots: [{ network_id: 9 }] };

  assert.deepStrictEqual(commands.find((c) => c.name === 'onjoin').options.map((o) => o.name), ['add', 'list', 'del']);
  assert.ok(/kam se kam ek/.test(await oj('C1', 'add', {})));
  assert.ok(/ek saath nahi/.test(await oj('C1', 'add', { cmd: '/x', inv: 0 })));
  assert.ok(/time/.test(await oj('C1', 'add', { cmd: '/x', time: 'abc' })));
  assert.ok(/season ke channel/.test(await oj('ZZ', 'add', { cmd: '/x' })));
  assert.strictEqual(stored().length, 0);
  ok('/onjoin add|list|del registered; bad input saves nothing');

  await oj('C1', 'add', { cmd: '/server survival', time: '1s' });
  await oj('C1', 'add', { inv: 0, gui: 13, time: '0.5' });
  assert.ok(/server survival · 1s[\s\S]*inv 0 → gui 13 · 0\.5s/.test(await oj('C1', 'list', {})));
  assert.deepStrictEqual((await complete('step')).map((c) => c.name), ['1 · /server survival · 1s', '2 · inv 0 → gui 13 · 0.5s', '🗑️ Sabhi 2 kaam delete karo']);
  clear();
  const t0 = Date.now();
  inst.bot1.emit('spawn');
  await sleep(600);
  assert.deepStrictEqual(kinds(), [], 'nothing before time is up');
  await sleep(3000);
  assert.deepStrictEqual(kinds(), ['send:/server survival', 'inv:0', 'click:13']);
  assert.ok(calls[0][3] - t0 >= 950 && calls[1][3] - calls[0][3] >= 450 && calls[2][3] - calls[1][3] >= 300, 'waits for time and for the GUI');
  assert.deepStrictEqual(kinds('bot2'), [], 'season-wise');
  assert.ok(/onjoin 1\/2 — bot1[\s\S]*onjoin 2\/2 — bot1[\s\S]*GUI slot \*\*13\*\*/.test(text('C1')), text('C1'));
  ok('after join: command, then inventory item -> waits for GUI -> clicks slot, in order');

  // GUI na khule -> fail, aage ke kaam roke
  await oj('C1', 'add', { cmd: '/after', time: '0' });
  delete open.bot1; guiOpens = false; clear();
  await cmd('join', 'C1', { address: 'a.example' });              // loop guard reset
  inst.bot1.emit('spawn');
  await sleep(9000);
  assert.deepStrictEqual(kinds(), ['send:/server survival', 'inv:0']);
  assert.ok(/GUI 5s me nahi khula[\s\S]*Baaki 1 kaam roke/.test(text('C1')), text('C1'));
  guiOpens = true;
  ok('GUI never opens -> reported, remaining steps stopped');

  // disconnect / leave pe band
  clear(); inst.bot1.emit('spawn'); await sleep(300); inst.bot1.emit('down', 'x'); await sleep(1500);
  assert.deepStrictEqual(kinds(), []);
  await cmd('join', 'C1', { address: 'a.example' });
  clear(); inst.bot1.emit('spawn'); await sleep(300); await cmd('leave', 'C1'); await sleep(1500);
  assert.deepStrictEqual(kinds(), []);
  ok('disconnect or /leave cancels pending steps');

  await oj('C1', 'del', { step: '*' });
  await oj('C1', 'add', { cmd: '/loop', time: '0' });
  await cmd('join', 'C1', { address: 'a.example' });
  clear();
  for (let k = 0; k < 5; k++) { inst.bot1.emit('spawn'); await sleep(150); }
  await flushed();
  assert.strictEqual(kinds().length, 3, 'max 3 runs in 5 min');
  assert.ok(/roka — bot1/.test(text('C1')));
  clear(); await cmd('join', 'C1', { address: 'a.example' }); inst.bot1.emit('spawn'); await sleep(200);
  assert.strictEqual(kinds().length, 1, '/join resets the guard');
  ok('reconnect loop guard');

  await boot();
  await sleep(4000);                                        // restart wala auto-rejoin nikal jaye
  clear(); inst.bot1.emit('spawn'); await sleep(200);
  assert.deepStrictEqual(kinds(), ['send:/loop']);
  ok('saved steps survive a restart');

  await cmd('sync', 'C1', { bots: 'all' }, 'on');
  const added = await cmd('onjoin', 'C1', { cmd: '/both', time: '0' }, 'add');
  assert.deepStrictEqual(stored().map((s) => `${s.season}:${s.cmd}`).sort(), ['bot1:/both', 'bot1:/loop', 'bot2:/both']);
  assert.strictEqual(added.embeds.length, 2);
  assert.strictEqual(added.embeds[1].color, ui.COLORS.sync);
  await oj('C1', 'del', { step: stored().find((s) => s.season === 'bot1' && s.cmd === '/both').id });
  assert.deepStrictEqual(stored().map((s) => `${s.season}:${s.cmd}`), ['bot1:/loop']);
  await oj('C1', 'add', { cmd: '/both', time: '0' });
  await oj('C1', 'del', { step: '*' });
  assert.deepStrictEqual(stored(), []);
  await cmd('sync', 'C1', {}, 'off');
  await oj('C2', 'add', { cmd: '/gone' });
  await cmd('removeseason', 'C1', { session: 'bot2' });
  assert.deepStrictEqual(stored(), []);
  ok('synced add/del; /removeseason also removes its steps');

  // ── boxes ──
  const bad = await cmd('guiclick', 'ZZ', { slot: 1 });
  assert.ok(bad.flags && bad.content === '' && bad.embeds[0].color === ui.COLORS.error && bad.embeds[0].title === '❌ /guiclick');
  const good = await cmd('sync', 'C1', {}, 'status');
  assert.ok(good.embeds[0].title === '🔗 SYNC' && good.embeds[0].color === ui.COLORS.sync);
  clear(); inst.bot1.emit('chat', { type: 'chat', sender: 'Steve', message: 'hi' }); await flushed();
  assert.ok(sent.some((s) => s.m.content === '**Steve**: hi' && !s.m.embeds), 'game chat stays plain');
  const big = Array.from({ length: 12 }, () => ({ title: 't', description: 'x'.repeat(1500) }));
  const groups = ui.batches(big);
  assert.ok(groups.flat().length === 12 && groups.every((g) => g.length <= 10 && g.reduce((n, e) => n + 1 + e.description.length, 0) <= 6000));
  ok('replies are coloured boxes, game chat plain, batches stay within Discord limits');

  log(`\n${passed} checks passed`);
  fs.rmSync(DIR, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { log('\nFAILED:', e); process.exit(1); });
