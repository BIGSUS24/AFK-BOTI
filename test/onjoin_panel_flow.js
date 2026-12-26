'use strict';
// /onjoin panel: kaunsa saved onjoin chalega (buttons: chuna = green, baaki red), Onjoin OFF, OFF for all bots.
// Purana tarika (kuchh chuna nahi) = saare saved kaam chalte hain - wo bhi yahan check hota hai.
// Run: node test/onjoin_panel_flow.js   (no token / network needed)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.ONJOIN_GAP_MS = '40';                  // baar-baar rejoin guard test me bahut chhota
const DIR = path.join(os.tmpdir(), `bsb-ojpanel-${process.pid}`);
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
let calls = []; const inst = {}; const online = new Set(['bot1', 'bot2']);
const origOn = Bot.prototype.on;
Bot.prototype.on = function (...a) { inst[this.name] = this; return origOn.apply(this, a); };
Bot.prototype.isOnline = function () { return online.has(this.name); };
Object.defineProperty(Bot.prototype, 'connected', { get() { return online.has(this.name); }, set() {}, configurable: true });
Bot.prototype.send = function (t) { calls.push([this.name, t]); };
Bot.prototype.leave = async function () {};
Bot.prototype.join = async function () {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stored = () => { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'onjoin.json'), 'utf8')); } catch { return []; } };
const stateOnDisk = () => { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'onjoin_state.json'), 'utf8')); } catch { return {}; } };
let passed = 0; const ok = (n) => { passed++; console.log(`  ✓ ${n}`); };
const log = console.log;

async function boot() {
  handlers = {};
  delete require.cache[require.resolve('../src/discord')];
  await require('../src/discord').startDiscord();
  for (const f of handlers.clientReady) await f();
}
async function cmd(commandName, channelId, opts = {}, sub = null) {
  let out = null;
  const set = async (x) => { out = x; };
  const i = { isAutocomplete: () => false, isChatInputCommand: () => true, commandName, channelId, channel: { id: channelId }, member: null,
    options: { getString: require('./strictopts')(opts), getInteger: require('./strictopts')(opts), getChannel: () => null, getSubcommand: () => sub },
    reply: set, editReply: set, followUp: set, deferReply: async () => {} };
  for (const f of handlers.interactionCreate) await f(i);
  await sleep(20);
  return out;
}
const plain = (p) => (p.embeds || []).map((e) => `${e.title}\n${e.description}`).join('\n');
const comp = (m) => (m.components || []).map((r) => (r.toJSON ? r.toJSON() : r)).flatMap((r) => r.components);
const stepBtns = (p) => comp(p).filter((b) => b.custom_id.startsWith('oj:pick:'));
const style = (p) => stepBtns(p).map((b) => b.style);                       // 3 = Success (green), 4 = Danger (red)
const GREEN = 3; const RED = 4;
/** Button press -> the panel the bot put into i.update. */
async function press(customId, { channelId = 'C1' } = {}) {
  let out = null;
  const i = { isAutocomplete: () => false, isChatInputCommand: () => false, isButton: () => true, isStringSelectMenu: () => false, isModalSubmit: () => false,
    customId, channelId, channel: { id: channelId }, member: null, replied: false, deferred: false,
    reply: async (x) => { out = { kind: 'reply', ...x }; }, update: async (x) => { out = { kind: 'update', ...x }; }, editReply: async (x) => { out = { kind: 'edit', ...x }; }, followUp: async () => {} };
  for (const f of handlers.interactionCreate) await f(i);
  await sleep(20);
  return out;
}
/** Spawn -> which saved kaam were sent in game. */
async function joinAndCollect(name, ms = 600) {
  calls = [];
  inst[name].emit('spawn');
  await sleep(ms);
  return calls.filter((c) => c[0] === name).map((c) => c[1]);
}
const idOf = (cmdText, season2 = 'bot1') => stored().find((s) => s.season === season2 && s.cmd === cmdText).id;
const status = async (name) => { const r = await cmd('status', name === 'bot1' ? 'C1' : 'C2', {}); return `${r.embeds[0].description}\n${r.embeds[0].fields.map((f) => f.value).join('\n')}`; };

(async () => {
  console.log = () => {};
  await boot();

  // 0) registered
  assert.deepStrictEqual(commands.find((c) => c.name === 'onjoin').options.map((o) => o.name), ['add', 'list', 'panel', 'del']);
  ok('/onjoin panel registered');

  // 1) nothing saved: panel has no step buttons, only the 3 control buttons
  let r = await cmd('onjoin', 'C1', {}, 'panel');
  assert.ok(/Koi onjoin saved nahi/.test(plain(r)), plain(r));
  assert.deepStrictEqual(comp(r).map((b) => b.custom_id), ['oj:off:bot1', 'oj:alloff:-', 'oj:show:bot1']);
  assert.deepStrictEqual(comp(r).map((b) => b.label), ['Onjoin OFF', 'OFF — all bots', 'Refresh']);
  ok('empty season: panel with Onjoin OFF / OFF — all bots / Refresh only');

  // 2) old behaviour untouched: with nothing chosen every saved step runs
  for (const [c, t] of [['/a', '0.1s'], ['/b', '0.1s'], ['/c', '0.1s']]) await cmd('onjoin', 'C1', { cmd: c, time: t }, 'add');
  assert.strictEqual(stored().length, 3);
  assert.deepStrictEqual(stateOnDisk(), {}, 'no state file until the panel is used');
  assert.deepStrictEqual(await joinAndCollect('bot1'), ['/a', '/b', '/c']);
  r = await cmd('onjoin', 'C1', {}, 'panel');
  assert.deepStrictEqual(style(r), [GREEN, GREEN, GREEN], 'legacy "all": every step shown green');
  assert.deepStrictEqual(stepBtns(r).map((b) => b.label), ['1. /a · 0.1s', '2. /b · 0.1s', '3. /c · 0.1s']);
  assert.ok(/Sab ON/.test(plain(r)));
  ok('nothing chosen: all steps run exactly as before, panel shows all green');

  // 3) pick step 2 -> only it is green; join runs only it
  const [A, B, C] = [idOf('/a'), idOf('/b'), idOf('/c')];
  r = await press(`oj:pick:bot1:${B}`);
  assert.strictEqual(r.kind, 'update', 'panel is refreshed in place');
  assert.deepStrictEqual(style(r), [RED, GREEN, RED]);
  assert.ok(/ON kiya/.test(plain(r)) && /Ek onjoin ON/.test(plain(r)), plain(r));
  assert.deepStrictEqual(stateOnDisk(), { bot1: { mode: 'one', id: B } });
  assert.deepStrictEqual(await joinAndCollect('bot1'), ['/b']);
  ok('pick 2: only 2 green (others red), join runs only step 2, state saved');

  // 4) pick the same again: refresh only; pick another: switches
  r = await press(`oj:pick:bot1:${B}`);
  assert.ok(/pehle se ON/.test(plain(r)) && JSON.stringify(style(r)) === JSON.stringify([RED, GREEN, RED]));
  r = await press(`oj:pick:bot1:${C}`);
  assert.deepStrictEqual(style(r), [RED, RED, GREEN], 'only ONE can be on');
  assert.deepStrictEqual(await joinAndCollect('bot1'), ['/c']);
  ok('same click = no change; another click moves the ON to it (one at a time)');

  // 5) /status + /onjoin list reflect it; bot2 is untouched (per bot)
  assert.ok(/✅ \*\*OnJoin\*\* — 1 step \(chuna hua, 3 saved\)/.test(await status('bot1')), await status('bot1'));
  assert.ok(/🔴 \*\*1\.\*\*[\s\S]*🔴 \*\*2\.\*\*[\s\S]*🟢 \*\*3\.\*\*/.test(plain(await cmd('onjoin', 'C1', {}, 'list'))));
  ok('/status + /onjoin list show which one is on');

  // 6) Onjoin OFF -> all red; join runs nothing; saved steps stay
  r = await press('oj:off:bot1');
  assert.deepStrictEqual(style(r), [RED, RED, RED]);
  assert.ok(/Onjoin OFF/.test(plain(r)));
  assert.deepStrictEqual(await joinAndCollect('bot1'), []);
  assert.strictEqual(stored().length, 3, 'steps stay saved');
  assert.ok(/❌ \*\*OnJoin\*\* — OFF \(3 saved\)/.test(await status('bot1')), await status('bot1'));
  ok('Onjoin OFF: all red, nothing runs, steps remain saved, /status shows OFF');

  // 7) new /onjoin add while OFF -> the new one becomes the active one, stays until turned off
  await cmd('onjoin', 'C1', { cmd: '/new', time: '0.1s' }, 'add');
  const N = idOf('/new');
  assert.deepStrictEqual(stateOnDisk(), { bot1: { mode: 'one', id: N } });
  assert.deepStrictEqual(await joinAndCollect('bot1'), ['/new']);
  r = await cmd('onjoin', 'C1', {}, 'panel');
  assert.deepStrictEqual(style(r), [RED, RED, RED, GREEN]);
  await cmd('onjoin', 'C1', { cmd: '/later', time: '0.1s' }, 'add');          // ON hai to naya add ON ko nahi badalta
  assert.deepStrictEqual(await joinAndCollect('bot1'), ['/new']);
  ok('OFF + new add: the new step is used; adding while one is ON changes nothing');

  // 8) deleting the chosen step -> off (the rest stay red, not suddenly all running)
  let del = await cmd('onjoin', 'C1', { step: N }, 'del');
  assert.ok(/delete hua/.test(plain(del)));
  assert.deepStrictEqual(await joinAndCollect('bot1'), []);
  assert.deepStrictEqual(style(await cmd('onjoin', 'C1', {}, 'panel')), [RED, RED, RED, RED]);
  await cmd('onjoin', 'C1', { cmd: '/after', time: '0.1s' }, 'add');           // chuna hua gaya = off tha -> naya add use me aaye
  assert.deepStrictEqual(await joinAndCollect('bot1'), ['/after']);
  await cmd('onjoin', 'C1', { step: idOf('/after') }, 'del');
  // deleting everything -> back to the old way, a new step then simply runs
  await cmd('onjoin', 'C1', { step: '*' }, 'del');
  assert.deepStrictEqual(stateOnDisk(), {}, 'state cleaned');
  await cmd('onjoin', 'C1', { cmd: '/fresh', time: '0.1s' }, 'add');
  assert.deepStrictEqual(await joinAndCollect('bot1'), ['/fresh']);
  ok('delete chosen -> off; delete all -> clean state; new add runs');

  // 9) stale button (step deleted meanwhile) -> notice, nothing breaks
  const F = idOf('/fresh');
  await cmd('onjoin', 'C1', { step: F }, 'del');
  r = await press(`oj:pick:bot1:${F}`);
  assert.ok(/ab saved nahi/.test(plain(r)), plain(r));
  assert.deepStrictEqual(stateOnDisk(), {}, 'stale click changes nothing');
  ok('stale button: warning, no state change');

  // 10) OFF for all bots (bot1 + bot2) + a running onjoin is cancelled by a click
  for (const c of ['C1', 'C2']) { await cmd('onjoin', c, { cmd: '/x', time: '0.1s' }, 'add'); await cmd('onjoin', c, { cmd: '/y', time: '1.2s' }, 'add'); }
  const X1 = idOf('/x'); const X2 = idOf('/x', 'bot2');
  await press(`oj:pick:bot1:${X1}`); await press(`oj:pick:bot2:${X2}`, { channelId: 'C2' });
  assert.deepStrictEqual(await joinAndCollect('bot2'), ['/x']);
  r = await press('oj:alloff:-', { channelId: 'C1' });
  assert.ok(/Sab bots/.test(plain(r)) && JSON.stringify(style(r)) === JSON.stringify([RED, RED]), plain(r));
  assert.deepStrictEqual(await joinAndCollect('bot1'), []);
  assert.deepStrictEqual(await joinAndCollect('bot2'), []);
  assert.deepStrictEqual(stateOnDisk(), { bot1: { mode: 'off' }, bot2: { mode: 'off' } });
  ok('OFF — all bots: every bot off, panel refreshed');

  // 11) a click during a running onjoin stops the remaining steps
  await press(`oj:pick:bot1:${idOf('/x')}`);                                   // bot1: only /x
  await press('oj:off:bot1'); await press(`oj:pick:bot1:${idOf('/y')}`);
  await press('oj:show:bot1');
  fs.rmSync(path.join(DIR, 'onjoin_state.json'), { force: true });             // legacy again -> /x then /y(1.2s)
  await boot(); for (const n of ['bot1', 'bot2']) online.add(n);
  calls = []; inst.bot1.emit('spawn'); await sleep(500);
  assert.deepStrictEqual(calls.map((c) => c[1]), ['/x'], '/x ran, /y still waiting');
  await press('oj:off:bot1'); await sleep(1400);
  assert.deepStrictEqual(calls.map((c) => c[1]), ['/x'], 'OFF click cancelled the waiting step');
  fs.rmSync(path.join(DIR, 'onjoin_state.json'), { force: true });
  calls = []; inst.bot1.emit('spawn'); await sleep(500);
  await press(`oj:pick:bot1:${idOf('/x')}`); await sleep(1400);              // beech me doosra kaam chuna: /y ruk jaye
  assert.deepStrictEqual(calls.map((c) => c[1]), ['/x'], 'a pick click cancelled the waiting step');
  ok('OFF click cancels the steps still waiting in a running onjoin');

  // 12) survives a restart; removeseason cleans the state
  await press(`oj:pick:bot1:${idOf('/y')}`);
  await boot(); for (const n of ['bot1', 'bot2']) online.add(n);
  assert.deepStrictEqual(await joinAndCollect('bot1', 1700), ['/y']);
  assert.ok(stateOnDisk().bot1);
  await cmd('removeseason', 'C1', {});
  assert.ok(!stateOnDisk().bot1, 'removeseason clears state');
  await cmd('onjoin', 'C2', { step: '*' }, 'del');                              // bot2: koi kaam nahi + OFF state
  await press('oj:off:bot2', { channelId: 'C2' });
  assert.deepStrictEqual(stateOnDisk(), { bot2: { mode: 'off' } });
  await cmd('removeseason', 'C2', {});
  assert.deepStrictEqual(stateOnDisk(), {}, 'removeseason clears a leftover OFF state too');
  ok('selection survives restart; /removeseason clears it');

  log(`\n${passed} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
