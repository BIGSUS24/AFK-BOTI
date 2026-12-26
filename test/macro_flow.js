'use strict';
// /macro: set/add/show/del/list, run (once / every / full / chat), GUI wait + restart from step 1, stop, status, sync, putinv.
// Run: node test/macro_flow.js   (no token / network needed)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

Object.assign(process.env, {
  MACRO_GAP_MS: '300', MACRO_MIN_GAP_MS: '50', MACRO_JITTER: '0', MACRO_PUT_GAP_MS: '60', MACRO_ITEM_WAIT_MS: '200',
  MACRO_GUI_NOTICE_MS: '300', MACRO_GUI_REMIND_MS: '500', MACRO_GUI_LIMIT_MS: '1500', MACRO_POLL_MS: '100',
  MACRO_MAX_RESTARTS: '3', MACRO_SUMMARY_EVERY: '3', ONJOIN_GAP_MS: '1000',
});
const DIR = path.join(os.tmpdir(), `bsb-macro-${process.pid}`);
process.env.AUTH_DIR = DIR; process.env.DISCORD_TOKEN = 'x';
fs.rmSync(DIR, { recursive: true, force: true });                    // pid reuse se purani run ki files na bachen
fs.mkdirSync(DIR, { recursive: true });
const season = (channelId) => ({ channelId, server: null, online: false, account: null });
fs.writeFileSync(path.join(DIR, 'sessions.json'), JSON.stringify({
  logChannelId: null, guiLog: { channelId: null, enabled: true, seasons: {} },
  sessions: { bot1: season('C1'), bot2: season('C2'), bot3: season('C3') },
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
const sc = require('../src/sc');
const macro = require('../src/macro');
let calls = []; const inst = {}; const online = new Set(['bot1', 'bot2', 'bot3']); const open = {};
let guiOpens = true; let putFails = false; let rcFail = false;
const origOn = Bot.prototype.on;
Bot.prototype.on = function (...a) { inst[this.name] = this; return origOn.apply(this, a); };
Bot.prototype.isOnline = function () { return online.has(this.name); };
Object.defineProperty(Bot.prototype, 'connected', { get() { return online.has(this.name); }, set() {}, configurable: true });
Bot.prototype.send = function (t) { calls.push(['send', this.name, t, Date.now()]); };
Bot.prototype.leave = async function () {};
Bot.prototype.join = async function () {};
Bot.prototype.getOpenContainer = function () { return open[this.name] || null; };
Bot.prototype.closeContainer = async function () { calls.push(['close', this.name, '', Date.now()]); delete open[this.name]; return true; };
const openGui = (name, n = 27) => { const slots = Array.from({ length: n }, () => null); if (n > 2) slots[2] = { network_id: 5 }; if (n > 13) slots[13] = { network_id: 6 }; open[name] = { windowId: 3, slots }; };
gui.useInventorySlot = async (bot, slot) => {
  calls.push(['inv', bot.name, String(slot), Date.now()]);
  if (guiOpens) setTimeout(() => openGui(bot.name), 100);
  return { ok: true, label: 'Compass', count: 1 };
};
gui.clickSlotOnce = async (bot, slot) => { calls.push(['click', bot.name, String(slot), Date.now()]); return { ok: true, label: 'Item' }; };
gui.putInvSlot = async (bot, src, dest) => {
  calls.push(['put', bot.name, `${src}>${dest}`, Date.now()]);
  if (putFails) return { ok: false, error: 'server ne item nahi rakha (cancelled)' };
  open[bot.name].slots[dest] = { network_id: 77 };
  return { ok: true, label: 'x', count: 1 };
};
sc.runAction = async (bot, cfg) => { if (rcFail) return { ok: false, error: 'koi block nahi mila' }; calls.push(['rclick', bot.name, cfg.x === undefined ? 'aim' : `${cfg.x} ${cfg.y} ${cfg.z}`, Date.now()]); return { ok: true, feedback: Promise.resolve({ block: 2, sound: 0, gui: null }), ...(cfg.x === undefined ? { target: { x: 1, y: 2, z: 3 }, tried: 2 } : {}) }; };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const embeds = (id) => sent.filter((s) => s.id === id).flatMap((s) => s.m.embeds || []);
const text = (id) => embeds(id).map((e) => `${e.title}\n${e.description}`).join('\n');
const flushed = () => sleep(1700);
const clear = () => { sent.length = 0; calls = []; };
const kinds = (name = 'bot1') => calls.filter((c) => c[1] === name).map((c) => `${c[0]}:${c[2]}`.replace(/:$/, ''));
const until = async (f, ms = 6000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await sleep(50); return f(); };

const fullInv = (n = 36, from = 0) => Array.from({ length: 36 }, (_, i) => (i >= from && i < from + n ? { network_id: 100 + i, name: 'stone' } : null));
async function boot() {
  handlers = {};
  delete require.cache[require.resolve('../src/discord')];
  await require('../src/discord').startDiscord();
  for (const f of handlers.clientReady) await f();
  for (const b of Object.values(inst)) b.inventory = { slots: fullInv(0), heldSlot: 0 };
}
const SY = require('./syncui')(() => handlers);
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
const body = (p) => (p?.embeds || []).map((e) => `${e.title}\n${e.description}`).join('\n');
const base = (channelId, extra) => ({ isAutocomplete: () => false, isChatInputCommand: () => false, isStringSelectMenu: () => false, isModalSubmit: () => false, channelId, channel: { id: channelId }, member: null, ...extra });
async function fire(i) { for (const f of handlers.interactionCreate) await f(i); await sleep(20); }
/** Dropdown choose karna. @returns {{out, modal}} */
async function pick(customId, channelId, values) {
  const r = { out: null, modal: null }; const set = async (x) => { r.out = x; };
  await fire(base(channelId, { customId, values, isStringSelectMenu: () => true, reply: set, update: set, editReply: set, followUp: set, showModal: async (m) => { r.modal = m.toJSON(); } }));
  return r;
}
/** Pop-up form bharna. */
async function submit(customId, channelId, fields) {
  let out = null; const set = async (x) => { out = x; };
  await fire(base(channelId, { customId, isModalSubmit: () => true, fields: { getTextInputValue: (k) => fields[k] ?? '' }, reply: set, update: set, editReply: set, followUp: set }));
  return out;
}
const comps = (p) => (p?.components || []).map((r) => (r.toJSON ? r.toJSON() : r)).flatMap((r) => r.components);
/** /macro run -> macro chuno -> trigger chuno (-> pop-up). `when`: '' | 'every 5s' | 'full' | 'chat user cmd'. @returns reply body */
async function runUi(channelId, name, when = '') {
  const p0 = await cmd('macro', channelId, {}, 'run');
  const first = comps(p0).find((c) => c.custom_id === 'macro:name');
  if (!first) return body(p0);
  if (!first.options.some((o) => o.value === name)) return `❌ ${name} nahi mila (menu me nahi)`;
  const p1 = (await pick('macro:name', channelId, [name])).out;
  const w = String(when).trim();
  const [kind, ...rest] = w.split(/\s+/);
  const mode = !w ? 'once' : kind === 'every' ? 'loop' : kind;
  const r = await pick(`macro:when:${name}`, channelId, [mode]);
  if (!r.modal) return body(r.out);
  if (mode === 'loop') return body(await submit(`macro:loop:${name}`, channelId, { delay: rest.join(' ') }));
  return body(await submit(`macro:chat:${name}`, channelId, { user: rest[0], cmd: rest.slice(1).join(' ') }));
}
const mac = async (channelId, sub, opts = {}) => (sub === 'run' ? runUi(channelId, opts.name, opts.when || '') : body(await cmd('macro', channelId, opts, sub)));
async function complete(name, value = '', extra = {}, sub = 'add', channelId = 'C1') {
  let out = null;
  const i = { isAutocomplete: () => true, commandName: 'macro', channelId, options: { getFocused: () => ({ name, value }), getString: (n) => extra[n] ?? null, getSubcommand: () => sub }, respond: async (c) => { out = c; } };
  for (const f of handlers.interactionCreate) await f(i);
  return out;
}
const stored = () => { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'macros.json'), 'utf8')); } catch { return {}; } };
const idle = async () => { for (let k = 0; k < 100; k++) { if (/Abhi koi macro nahi chal raha/.test(await mac('C1', 'status'))) return true; await sleep(100); } return false; };
const chat = (name, sender, message) => inst[name].emit('chat', { type: 'chat', sender, message });
let passed = 0; const log = console.log; const ok = (n) => { passed++; log(`  ✓ ${n}`); };

(async () => {
  console.log = () => {}; console.warn = () => {};
  await boot();
  await cmd('setlogchannel', 'LOG');                                            // macro ke auto-messages yahan aate hain

  // ── 1. registration + validation ──────────────────────────────────────────────
  const def = commands.find((c) => c.name === 'macro');
  assert.deepStrictEqual(def.options.map((o) => o.name), ['set', 'add', 'show', 'list', 'del', 'run', 'status', 'stop']);
  assert.deepStrictEqual(def.options.find((o) => o.name === 'add').options.find((o) => o.name === 'action').choices.map((c) => c.value), ['gui', 'inv', 'putinv', 'rclick', 'cmd', 'wait', 'close']);
  assert.ok(/season ke channel/.test(await mac('ZZ', 'list')));
  assert.ok(/nahi mila/.test(await mac('C1', 'add', { name: 'nope', action: 'gui', value: '2' })), 'add needs set first');
  assert.ok(/a-z/.test(await mac('C1', 'set', { name: 'Bad Name!' })));
  await mac('C1', 'set', { name: 'try' });
  for (const bad of [{ action: 'gui', value: 'x' }, { action: 'gui' }, { action: 'gui', value: '999' }, { action: 'inv', value: '40' }, { action: 'cmd' }, { action: 'wait', value: 'abc' },
    { action: 'rclick', value: '1 2' }, { action: 'putinv', value: '40-50' }, { action: 'gui', value: '2', time: 'abc' }]) {
    const r = await mac('C1', 'add', { name: 'try', ...bad });
    assert.ok(/❌/.test(r), `${JSON.stringify(bad)} -> ${r}`);
  }
  assert.deepStrictEqual(stored().bot1.try.steps, [], 'bad input saves nothing');
  ok('/macro registered (8 subcommands, 7 actions); bad input rejected, nothing saved');

  // ── 2. set / add / show / list / del + suggestions ───────────────────────────
  for (const a of [{ action: 'gui', value: '2' }, { action: 'putinv', value: 'all' }, { action: 'inv', value: '0' }, { action: 'rclick', value: '10 64 12' }, { action: 'rclick', value: 'aim' },
    { action: 'cmd', value: '/home' }, { action: 'wait', value: '10s' }, { action: 'close', value: '-' }, { action: 'putinv', value: 'Diamond', time: '5s' }]) {
    assert.ok(/saved/.test(await mac('C1', 'add', { name: 'try', ...a })), JSON.stringify(a));
  }
  const shown = await mac('C1', 'show', { name: 'try' });
  assert.ok(/gui slot 2[\s\S]*putinv all[\s\S]*inv slot 0[\s\S]*rclick 10 64 12[\s\S]*rclick \(jahan dekh raha\)[\s\S]*cmd \/home[\s\S]*wait 10s[\s\S]*close GUI[\s\S]*putinv diamond · 5s pehle/.test(shown), shown);
  assert.ok(/\*\*try\*\* — 9 step/.test(await mac('C1', 'list')));
  assert.deepStrictEqual(stored().bot1.try.steps.map((s) => s.action), ['gui', 'putinv', 'inv', 'rclick', 'rclick', 'cmd', 'wait', 'close', 'putinv']);
  assert.strictEqual(stored().bot2, undefined, 'season-wise');
  const dc = await complete('step', '', { name: 'try' }, 'del');
  assert.ok(dc.length === 10 && /^1 · gui slot 2/.test(dc[0].name) && /Poora macro/.test(dc[9].name) && dc[9].value === '*', JSON.stringify(dc.map((c) => c.name)));
  const first = stored().bot1.try.steps[0].id;
  assert.ok(/step `gui slot 2` delete hua/.test(await mac('C1', 'del', { name: 'try', step: first })));
  assert.strictEqual(stored().bot1.try.steps.length, 8);
  assert.ok(/nahi mila/.test(await mac('C1', 'del', { name: 'try', step: 'zzz' })));
  assert.ok(/poora macro \*\*try\*\* delete hua/.test(await mac('C1', 'del', { name: 'try', step: '*' })));
  assert.deepStrictEqual(stored(), {}, 'file removed when nothing is left');
  ok('set/add/show/list/del: steps in order, persisted per season, del step / whole macro, file cleaned');

  // value suggestions follow the action
  inst.bot1.inventory.slots = fullInv(0); inst.bot1.inventory.slots[3] = { network_id: 9, name: 'diamond' }; inst.bot1.inventory.slots[12] = { network_id: 10, name: 'iron_ingot' };
  assert.ok((await complete('value', '', { action: 'inv' })).some((c) => c.value === '3' && typeof c.value === 'string'), 'inv slots (string values)');
  const pc = await complete('value', '', { action: 'putinv' });
  assert.ok(pc[0].value === 'all' && pc.some((c) => c.value === 'diamond') && pc.some((c) => c.value === 'iron_ingot'), JSON.stringify(pc));
  openGui('bot1'); inst.bot1.getOpenContainer().slots[2] = { network_id: 5, name: 'chest', extra: { nbt: { nbt: { value: { display: { value: { Name: { value: 'Shop' } } } } } } } };
  assert.ok((await complete('value', '', { action: 'gui' })).some((c) => c.value === '2' && /Shop/.test(c.name)), 'gui slots (string values)');
  delete open.bot1;
  ok('value suggestions: inv slots, putinv (all / items in inventory), gui slots');

  // ── 3. run once: order, 2s (here 300ms) automatic gap, first step at once, result in LOG ────
  await mac('C1', 'set', { name: 't1' });
  await mac('C1', 'add', { name: 't1', action: 'cmd', value: '/a' });
  await mac('C1', 'add', { name: 't1', action: 'inv', value: '0' });
  await mac('C1', 'add', { name: 't1', action: 'gui', value: '13' });
  await mac('C1', 'add', { name: 't1', action: 'cmd', value: '/b', time: '1s' });
  inst.bot1.inventory.slots = fullInv(0); inst.bot1.inventory.slots[0] = { network_id: 9, name: 'compass' };
  clear(); delete open.bot1;
  const t0 = Date.now();
  const reply1 = await mac('C1', 'run', { name: 't1' });
  assert.ok(/shuru \(ek baar\)[\s\S]*log channel/.test(reply1), reply1);
  assert.ok(/pehle `\/macro stop`/.test(await mac('C1', 'run', { name: 't1' })), 'only one macro at a time');
  await until(() => calls.some((c) => c[2] === '/b'));
  assert.deepStrictEqual(kinds(), ['send:/a', 'inv:0', 'click:13', 'send:/b']);
  assert.ok(calls[0][3] - t0 < 250, 'first step starts at once');
  assert.ok(calls[1][3] - calls[0][3] >= 280, 'automatic gap between steps');
  assert.ok(calls[3][3] - calls[2][3] >= 950, 'explicit time overrides the gap');
  await flushed();
  assert.ok(/⚙️ \/macro t1 — bot1[\s\S]*1\. `\/a` bheja[\s\S]*2\. inventory slot \*\*0\*\*[\s\S]*3\. GUI slot \*\*13\*\*[\s\S]*4\. `\/b` bheja/.test(text('LOG')), text('LOG'));
  assert.ok(!/macro t1/.test(text('C1').replace(/shuru[\s\S]*/, '')) || !/⚙️ \/macro t1/.test(text('C1')), 'result goes to the log channel, not the season channel');
  assert.ok(/Abhi koi macro nahi chal raha/.test(await mac('C1', 'status')), 'finished -> idle');
  ok('run once: steps in order, first at once, automatic gap between steps, `time` overrides, GUI waited for, result in log channel, one macro at a time');

  // ── 4. GUI late: notice at 5s(300ms) + reminder, keeps waiting, clicks when it opens ──
  await mac('C1', 'set', { name: 't2' });
  await mac('C1', 'add', { name: 't2', action: 'inv', value: '0' });
  await mac('C1', 'add', { name: 't2', action: 'gui', value: '2' });
  await mac('C1', 'add', { name: 't2', action: 'cmd', value: '/done' });
  guiOpens = false; delete open.bot1; clear();
  await mac('C1', 'run', { name: 't2' });
  await sleep(1100);                                                              // inv at 0, gui step at ~300ms, notice 300ms later, reminder 500ms after
  assert.deepStrictEqual(kinds(), ['inv:0'], 'waiting, no click yet');
  openGui('bot1');
  await until(() => calls.some((c) => c[2] === '/done'));
  assert.deepStrictEqual(kinds(), ['inv:0', 'click:2', 'send:/done'], 'click the moment the GUI opens, then the rest');
  await flushed();
  assert.ok(/⏳ \/macro t2 — bot1\nstep 2\/3: GUI 0s me nahi khula - intezaar kar raha hoon \(max 2s\), khulte hi slot \*\*2\*\* click karunga/.test(text('LOG')) || /step 2\/3: GUI \d+s me nahi khula/.test(text('LOG')), text('LOG'));
  assert.ok(/GUI abhi bhi nahi khula/.test(text('LOG')), 'reminder while waiting');
  assert.ok(!/Fail|❌/.test(text('LOG')), 'waiting is not a failure');
  ok('GUI not open: message after the notice time, reminder, no failure; click goes out as soon as it opens and the macro continues');

  // ── 5. GUI never opens: wait limit -> restart from step 1 (N times) -> stop with message ──
  clear(); delete open.bot1; guiOpens = false;
  await mac('C1', 'run', { name: 't2' });
  await until(() => calls.filter((c) => c[0] === 'inv').length >= 3, 12000);
  assert.ok(await idle(), 'macro stopped by itself');
  await flushed();
  assert.strictEqual(calls.filter((c) => c[0] === 'inv').length, 3, 'step 1 ran again after each GUI timeout (3 tries)');
  assert.ok(!calls.some((c) => c[0] === 'click' || c[2] === '/done'), 'never clicked, never continued');
  assert.ok(/🔁 \/macro t2 — bot1\nGUI 1s tak nahi khula[\s\S]*step 1 se dobara\*\* \(1\/3\)/.test(text('LOG')) || /step 1 se dobara\*\* \(1\/3\)/.test(text('LOG')), text('LOG'));
  assert.ok(/step 1 se dobara\*\* \(2\/3\)/.test(text('LOG')) && /lagatar \*\*3\*\* baar step 1 se try kiya, ab macro band/.test(text('LOG')), text('LOG'));
  assert.ok(/Abhi koi macro nahi chal raha/.test(await mac('C1', 'status')));
  ok('GUI never opens: waits the limit, restarts from step 1 (message each time), stops after the max restarts with a message');

  // ── 6. loop: sirf `every`; first-round message, summary every N, status, stop ──
  guiOpens = true;
  await mac('C1', 'set', { name: 't3' });
  await mac('C1', 'add', { name: 't3', action: 'cmd', value: '/tick' });
  assert.ok(/kam se kam 2s/.test(await mac('C1', 'run', { name: 't3', when: 'every 1s' })));
  assert.ok(/kam se kam 2s|aise likho/.test(await mac('C1', 'run', { name: 't3', when: 'every abc' })));
  clear();
  const r3 = await mac('C1', 'run', { name: 't3', when: 'every 2s' });
  assert.ok(/har 2s par/.test(r3) && !/round\)/.test(r3), r3);
  await sleep(500);
  const stat = await mac('C1', 'status');
  assert.ok(/▶️ \*\*t3\*\* \(har 2s\) — round \*\*1\*\*/.test(stat) && /agla round/.test(stat), stat);
  await until(() => calls.filter((c) => c[2] === '/tick').length >= 4, 12000);
  await flushed();
  await mac('C1', 'stop');
  const ticks = calls.filter((c) => c[2] === '/tick');
  const gaps = ticks.map((c) => c[3]).slice(1).map((t, k) => t - ticks[k][3]);
  assert.ok(gaps.every((g) => g >= 1900 && g < 2700), `every 2s: ${gaps}`);
  const lg = text('LOG');
  assert.ok(/⚙️ \/macro t3 — bot1/.test(lg) && /📊 \/macro t3 — bot1\nRound \*\*3\*\* ho gaye - ok \*\*3\*\*/.test(lg), lg);
  assert.strictEqual((lg.match(/⚙️ \/macro t3/g) || []).length, 1, 'round 2 is silent (no spam)');
  assert.ok(!/Round \*\*[24]\*\*/.test(lg), 'no summary on other rounds');
  ok('loop: runs every N after a round, first round + every-Nth summary go to the log channel, other rounds silent, status shows round/next');

  // stop = sab kuchh
  clear();
  await mac('C1', 'run', { name: 't3', when: 'every 2s' });
  await mac('C1', 'run', { name: 't2', when: 'chat skSky x' });
  await sleep(300);
  const stopped = await mac('C1', 'stop');
  assert.ok(/macro \*\*t3\*\* roka[\s\S]*1 chat trigger pause/.test(stopped), stopped);
  const n1 = calls.length; await sleep(2600);
  assert.strictEqual(calls.length, n1, 'nothing runs after /macro stop');
  assert.ok(/Abhi koi macro nahi/.test(await mac('C1', 'status')) && /paused/.test(await mac('C1', 'status')));
  assert.ok(/kuchh chal nahi raha/.test(await mac('C1', 'stop')));
  ok('/macro stop: loop and chat triggers all stop, nothing fires afterwards, status shows paused');

  // ── 7. chat trigger ─────────────────────────────────────────────────────────
  await mac('C1', 'set', { name: 'dump' });
  await mac('C1', 'add', { name: 'dump', action: 'cmd', value: '/dumped' });
  assert.ok(/Chat trigger saved[\s\S]*skSky[\s\S]*`go`/.test(await mac('C1', 'run', { name: 'dump', when: 'chat skSky go' })));
  assert.deepStrictEqual(stored().bot1.dump.trigger, { user: 'skSky', cmd: 'go', paused: false }, 'trigger persisted');
  clear();
  chat('bot1', 'someoneElse', 'go'); chat('bot1', 'skSky', 'go now'); chat('bot1', 'skSky', 'GO');
  await sleep(500);
  assert.deepStrictEqual(kinds(), [], 'other player / other text -> nothing');
  chat('bot1', 'skSky', 'go');
  await until(() => calls.some((c) => c[2] === '/dumped'));
  assert.deepStrictEqual(kinds(), ['send:/dumped']);
  chat('bot1', 'skSky', 'go'); await sleep(400);
  assert.strictEqual(calls.filter((c) => c[2] === '/dumped').length, 1, 'duplicate chat event inside 2s ignored');
  await flushed();
  assert.ok(/▶️ \/macro dump — bot1\n\*\*skSky\*\* ne `go` bheja/.test(text('LOG')) && /⚙️ \/macro dump — bot1 \(skSky: go\)/.test(text('LOG')), text('LOG'));
  assert.deepStrictEqual(kinds('bot2'), [], 'season-wise');
  await mac('C1', 'stop');
  clear(); await sleep(2100); chat('bot1', 'skSky', 'go'); await sleep(500);
  assert.deepStrictEqual(kinds(), [], 'paused by /macro stop');
  await mac('C1', 'run', { name: 'dump', when: 'chat skSky go' });                 // dobara chalu
  await sleep(2100); chat('bot1', 'skSky', 'go');
  await until(() => calls.some((c) => c[2] === '/dumped'));
  assert.ok(calls.some((c) => c[2] === '/dumped'), 're-enabled');
  assert.ok(/🔔 `dump` ← \*\*skSky\*\*: `go` \(active\)/.test(await mac('C1', 'status')));
  assert.ok(/chat trigger \(skSky: go\) delete hua/.test(await mac('C1', 'del', { name: 'dump', step: 'trigger' })));
  assert.strictEqual(stored().bot1.dump.trigger, undefined);
  ok('chat trigger: saved + persisted, exact user + text only, dedupe, paused by /macro stop, re-enabled by run, removable');

  // ── 8. inventory full ───────────────────────────────────────────────────────
  await mac('C1', 'set', { name: 'dumpfull' });
  await mac('C1', 'add', { name: 'dumpfull', action: 'cmd', value: '/sell' });
  inst.bot1.inventory.slots = fullInv(35); clear();                                            // ek slot khali
  await mac('C1', 'run', { name: 'dumpfull', when: 'full' });
  await sleep(700);
  assert.deepStrictEqual(kinds(), [], 'not full -> nothing');
  assert.ok(/inventory full hone ka intezaar/.test(await mac('C1', 'status')));
  inst.bot1.inventory.slots = fullInv(36);                                                    // full
  await until(() => calls.some((c) => c[2] === '/sell'));
  await sleep(700);
  assert.strictEqual(calls.filter((c) => c[2] === '/sell').length, 1, 'runs once while it stays full');
  inst.bot1.inventory.slots = fullInv(35); await sleep(400);                                    // khali hua -> re-arm
  inst.bot1.inventory.slots = fullInv(36);
  await until(() => calls.filter((c) => c[2] === '/sell').length >= 2);
  assert.strictEqual(calls.filter((c) => c[2] === '/sell').length, 2, 'full again -> runs again');
  await mac('C1', 'stop');
  ok('when:full: waits while the inventory has space, runs once when full, again only after it was emptied and filled again');

  // ── 9. putinv (engine) + rclick ────────────────────────────────────────────
  const ctx = { alive: () => true, locked: (fn) => fn(), notify() {} };
  const b = inst.bot1;
  const mkInv = () => { const x = fullInv(0); x[0] = { network_id: 1, name: 'compass' }; x[8] = { network_id: 2, name: 'diamond' }; x[9] = { network_id: 3, name: 'diamond' }; x[10] = { network_id: 4, name: 'stone' }; x[20] = { network_id: 5, name: 'diamond_sword' }; x[35] = { network_id: 6, name: 'dirt' }; return x; };
  const putSrc = () => calls.filter((c) => c[0] === 'put').map((c) => Number(c[2].split('>')[0]));
  b.inventory.slots = mkInv(); openGui('bot1'); clear();
  let r = await macro.runStep(b, { action: 'putinv', value: 'all' }, ctx);
  assert.ok(r.ok && /\*\*4\*\* item GUI me daale/.test(r.done[0]), JSON.stringify(r));
  assert.deepStrictEqual(putSrc(), [9, 10, 20, 35], 'all = inventory slots 9-35 (hotbar stays)');
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'put').map((c) => Number(c[2].split('>')[1])), [0, 1, 3, 4], 'each into a free GUI slot (2 is taken)');
  clear(); openGui('bot1');
  r = await macro.runStep(b, { action: 'putinv', value: 'diamond' }, ctx);
  assert.deepStrictEqual(putSrc(), [8, 9, 20], 'item name = every match (also hotbar), diamond_sword too');
  clear(); openGui('bot1');
  await macro.runStep(b, { action: 'putinv', value: '9-10' }, ctx);
  assert.deepStrictEqual(putSrc(), [9, 10], 'slot range');
  clear(); openGui('bot1', 4);                                                            // GUI me sirf 3 khali jagah (slot 2 bhara)
  r = await macro.runStep(b, { action: 'putinv', value: 'all' }, ctx);
  assert.ok(r.ok && /\*\*3\*\* item GUI me daale \(GUI full ho gaya\)/.test(r.done[0]), JSON.stringify(r));
  clear(); openGui('bot1', 3); open.bot1.slots[0] = { network_id: 8 }; open.bot1.slots[1] = { network_id: 8 };
  r = await macro.runStep(b, { action: 'putinv', value: 'all' }, ctx);
  assert.ok(!r.ok && /GUI me jagah nahi/.test(r.error), JSON.stringify(r));
  clear(); openGui('bot1'); putFails = true;
  r = await macro.runStep(b, { action: 'putinv', value: 'all' }, ctx);
  putFails = false;
  assert.ok(!r.ok && /koi item nahi rakha - server ne item nahi rakha \(cancelled\)/.test(r.error), JSON.stringify(r));
  clear(); openGui('bot1'); b.inventory.slots = fullInv(0);
  r = await macro.runStep(b, { action: 'putinv', value: 'all' }, ctx);
  assert.ok(r.ok && /kuch nahi daala/.test(r.done[0]) && !putSrc().length, 'nothing to put is not an error');
  const gaps2 = (() => { b.inventory.slots = mkInv(); openGui('bot1'); return null; })();
  clear(); await macro.runStep(b, { action: 'putinv', value: 'all' }, ctx);
  const pt = calls.filter((c) => c[0] === 'put').map((c) => c[3]);
  assert.ok(pt.slice(1).every((t, k) => t - pt[k] >= 55), `delay between item moves: ${pt.slice(1).map((t, k) => t - pt[k])}`);
  assert.strictEqual(gaps2, null);
  clear(); open.bot1 = undefined; delete open.bot1;
  r = await macro.runStep(b, { action: 'rclick', value: '10 64 12' }, ctx);
  assert.ok(r.ok && /right-click kiya @ 10 64 12 → block update ×2/.test(r.done[0]), JSON.stringify(r));
  r = await macro.runStep(b, { action: 'rclick' }, ctx);
  assert.ok(r.ok && /right-click kiya @ 1 2 3 \(aim se mila, 2 try\)/.test(r.done[0]), JSON.stringify(r));
  assert.deepStrictEqual(kinds(), ['rclick:10 64 12', 'rclick:aim'], 'x y z -> coordinates, empty -> aim-click');
  clear(); openGui('bot1');
  await macro.runStep(b, { action: 'inv', value: 0 }, ctx);
  assert.deepStrictEqual(kinds().slice(0, 2), ['close', 'inv:0'].map((x) => x.replace('close', 'close')), 'inv closes an open GUI first');
  ok('putinv: all (9-35) / item name / slot range, free GUI slots, GUI full, nothing to put, server refuses, delay between moves; rclick x y z or aim; inv closes a stale GUI');

  // ── 10. timing helpers: default gap vs explicit time, jitter, min gap ──────
  assert.strictEqual(macro.delayMs({ action: 'cmd' }, 0), 0);
  assert.strictEqual(macro.delayMs({ action: 'cmd' }, 1), 300);
  assert.strictEqual(macro.delayMs({ action: 'cmd', time: 0 }, 1), 50, 'min gap between actions');
  assert.strictEqual(macro.delayMs({ action: 'cmd', time: 1.5 }, 0), 1500);
  assert.strictEqual(macro.delayMs({ action: 'wait', value: 5 }, 2), 0, 'wait step has no extra gap');
  process.env.MACRO_JITTER = '20'; process.env.MACRO_GAP_MS = '2000';
  const ds = Array.from({ length: 300 }, () => macro.delayMs({ action: 'cmd' }, 1));
  assert.ok(Math.min(...ds) >= 1600 && Math.max(...ds) <= 2400 && new Set(ds).size > 50, `2s +-20% random: ${Math.min(...ds)}..${Math.max(...ds)}`);
  process.env.MACRO_JITTER = '0'; process.env.MACRO_GAP_MS = '300';
  ok('timing: first step at once, default gap between steps (2s in production, +-20% random), explicit time wins, min gap');

  // ── 11. /onjoin pehle, macro uske baad ─────────────────────────────────────
  await cmd('onjoin', 'C1', { cmd: '/onjoin-first', time: '1s' }, 'add');
  await mac('C1', 'set', { name: 'after' });
  await mac('C1', 'add', { name: 'after', action: 'cmd', value: '/macro-second' });
  clear();
  inst.bot1.emit('spawn');
  await mac('C1', 'run', { name: 'after' });
  await until(() => calls.some((c) => c[2] === '/macro-second'));
  assert.deepStrictEqual(kinds(), ['send:/onjoin-first', 'send:/macro-second'], 'macro waits until /onjoin is done');
  await cmd('onjoin', 'C1', { step: '*' }, 'del');
  ok('macro starts only after a running /onjoin has finished');

  // ── 12. disconnect = macro band (rejoin par wapas nahi chalta) ───────────────
  await mac('C1', 'set', { name: 'loop' });
  await mac('C1', 'add', { name: 'loop', action: 'cmd', value: '/l' });
  clear(); sent.length = 0;
  await mac('C1', 'run', { name: 'loop', when: 'every 2s' });
  await until(() => calls.some((c) => c[2] === '/l'));
  online.delete('bot1'); inst.bot1.emit('down', 'Connection lost');                          // asli disconnect: 'down' event
  await flushed();
  assert.ok(/⏹️ \/macro loop — bot1\nBot disconnect ho gaya - macro roka gaya\. Rejoin ke baad apne aap nahi chalega/.test(text('LOG')), text('LOG'));
  assert.strictEqual((text('LOG').match(/macro roka gaya/g) || []).length, 1, 'one message, not two');
  assert.ok(/Abhi koi macro nahi chal raha/.test(await mac('C1', 'status')), 'macro is gone');
  clear(); online.add('bot1'); inst.bot1.emit('spawn');                                       // rejoin
  await sleep(2800);
  assert.deepStrictEqual(kinds(), [], 'after rejoin the macro does NOT come back');
  assert.ok(/Abhi koi macro nahi chal raha/.test(await mac('C1', 'status')));
  // beech round me (step ke beech) disconnect
  await mac('C1', 'set', { name: 'slow' });
  await mac('C1', 'add', { name: 'slow', action: 'cmd', value: '/s1' });
  await mac('C1', 'add', { name: 'slow', action: 'cmd', value: '/s2', time: '1s' });
  clear(); sent.length = 0;
  await mac('C1', 'run', { name: 'slow' });
  await until(() => calls.some((c) => c[2] === '/s1'));
  online.delete('bot1');                                                                      // 'down' abhi nahi aaya, bas connection gayi
  await flushed(); await sleep(300);
  assert.ok(!calls.some((c) => c[2] === '/s2'), 'second step never sent while offline');
  assert.ok(/Bot disconnect ho gaya - macro roka gaya/.test(text('LOG')), text('LOG'));
  online.add('bot1');
  assert.ok(await idle(), 'one-shot is over after the disconnect');
  const offReply = (online.delete('bot1'), await mac('C1', 'run', { name: 'slow' }));
  online.add('bot1');
  assert.ok(/online nahi hai/.test(offReply), offReply);
  ok('disconnect: loop / running macro stops with one log message and does not come back after rejoin; run while offline is refused');

  // ── 12b. macro chal raha ho to /guiclick nahi chalta (pehle /macro stop) ──────
  clear(); sent.length = 0; openGui('bot1');
  await mac('C1', 'run', { name: 'loop', when: 'every 2s' });
  const gc = body(await cmd('guiclick', 'C1', { action: 'gui', slot: 2 }));
  assert.ok(/⛔ \/guiclick\n\*\*bot1\*\*: macro \*\*loop\*\* chal raha hai - pehle `\/macro stop`, phir `\/guiclick`/.test(gc), gc);
  assert.ok(!calls.some((c) => c[0] === 'click'), 'no click happened');
  await mac('C1', 'stop');
  const gc2 = body(await cmd('guiclick', 'C1', { action: 'gui', slot: 2 }));
  assert.ok(!/macro \*\*loop\*\* chal raha/.test(gc2), gc2);
  assert.ok(calls.some((c) => c[0] === 'click' && c[2] === '2'), '/guiclick works again after /macro stop');
  // chat-trigger "armed" hai par chal nahi raha -> /guiclick allowed
  await mac('C1', 'run', { name: 'loop', when: 'chat skSky zz' });
  assert.ok(!/macro \*\*loop\*\* chal raha/.test(body(await cmd('guiclick', 'C1', { action: 'gui', slot: 2 }))), 'idle trigger does not block /guiclick');
  await mac('C1', 'stop');
  ok('/guiclick while a macro runs: refused with "pehle /macro stop"; works again after stop; idle chat trigger does not block it');

  // synced /guiclick: jis saathi par macro chal raha use skip (note ke saath), baaki par chale
  await mac('C2', 'set', { name: 'solo2' }); await mac('C2', 'add', { name: 'solo2', action: 'cmd', value: '/solo2' });
  await mac('C2', 'run', { name: 'solo2', when: 'every 2s' });
  await SY.pick(['bot1', 'bot2']);
  clear(); sent.length = 0; openGui('bot1'); openGui('bot2');
  const sgc = body(await cmd('guiclick', 'C1', { action: 'gui', slot: 2 }));
  await flushed();
  assert.ok(/skip: bot2 \(macro \*\*solo2\*\* chal raha - `\/macro stop`\)/.test(sgc + text('C1')), sgc);
  assert.ok(calls.some((c) => c[0] === 'click' && c[1] === 'bot1') && !calls.some((c) => c[0] === 'click' && c[1] === 'bot2'), 'bot1 clicked, bot2 (macro running) did not');
  await mac('C1', 'stop');
  await SY.off();
  ok('synced /guiclick: a bot whose macro is running is skipped (with a note), the others click');

  // ── 13. /sync: set/add/run/del/stop sab synced bots par ───────────────────
  await SY.pick(['bot1', 'bot2']);
  await mac('C1', 'set', { name: 'sy' });
  assert.ok(stored().bot2?.sy, 'macro created on the synced bot too');
  await mac('C1', 'add', { name: 'sy', action: 'cmd', value: '/sy' });
  await mac('C1', 'add', { name: 'sy', action: 'gui', value: '2' });
  assert.deepStrictEqual(stored().bot2.sy.steps.map((x) => `${x.action}:${x.value}`), ['cmd:/sy', 'gui:2']);
  assert.strictEqual(stored().bot3, undefined, 'bot3 not synced');
  await mac('C2', 'set', { name: 'only2' });                                              // bot2 ke channel se: bot1 par bhi
  assert.ok(stored().bot1.only2);
  await flushed();
  assert.ok(/🔗 SYNC[\s\S]*`\/macro add sy` - cmd \/sy/.test(text('C2')), text('C2'));
  await mac('C1', 'add', { name: 'sy', action: 'cmd', value: '/last' });
  clear(); openGui('bot1'); openGui('bot2');
  const sr = await mac('C1', 'run', { name: 'sy' });
  assert.ok(/🔗 SYNC[\s\S]*bot2 par bhi chalaya/.test(sr) || /bot2 par bhi chalaya/.test(sr), sr);
  await until(() => calls.some((c) => c[1] === 'bot2' && c[2] === '/last') && calls.some((c) => c[1] === 'bot1' && c[2] === '/last'));
  assert.deepStrictEqual(kinds('bot1'), ['send:/sy', 'click:2', 'send:/last']);
  assert.deepStrictEqual(kinds('bot2'), ['send:/sy', 'click:2', 'send:/last'], 'same macro ran on the synced bot (its own copy)');
  assert.deepStrictEqual(kinds('bot3'), []);
  const st2 = await mac('C1', 'status');
  assert.ok(/__\*\*bot1\*\*__[\s\S]*__\*\*bot2\*\*__/.test(st2), st2);
  const stepId = stored().bot1.sy.steps[1].id;
  await mac('C1', 'del', { name: 'sy', step: stepId });
  assert.deepStrictEqual(stored().bot2.sy.steps.map((x) => x.action), ['cmd', 'cmd'], 'step deleted on the synced bot as well');
  await mac('C1', 'run', { name: 'sy', when: 'every 2s' });
  await sleep(300);
  const sstop = await mac('C1', 'stop');
  assert.ok(/\*\*bot1\*\*[\s\S]*\*\*bot2\*\*/.test(sstop), sstop);
  const n2 = calls.length; await sleep(2300);
  assert.strictEqual(calls.length, n2, 'stop reached the synced bot too');
  await mac('C1', 'del', { name: 'sy', step: '*' });
  assert.ok(!stored().bot1?.sy && !stored().bot2?.sy, 'whole macro deleted on both');
  await SY.off();
  ok('/sync: set / add / run / del / stop reach every synced bot (each with its own copy); other bots untouched');

  // ── 14. /removeseason macro bhi hata deta hai; /leave chalta macro roko ────────
  await mac('C3', 'set', { name: 'rm' });
  await mac('C3', 'add', { name: 'rm', action: 'cmd', value: '/rm' });
  await mac('C3', 'run', { name: 'rm', when: 'every 2s' });
  await sleep(300);
  await cmd('leave', 'C3', {});
  clear(); await sleep(2400);
  assert.deepStrictEqual(kinds('bot3'), [], '/leave stops a running macro');
  assert.ok(stored().bot3.rm, 'macro itself is kept');
  await cmd('removeseason', 'C3', {});
  assert.strictEqual(stored().bot3, undefined, '/removeseason deletes its macros');
  ok('/leave stops the running macro (macro kept); /removeseason deletes the season\'s macros');

  // ── 15. /macro run = menu: macro chuno -> trigger chuno (one time / full / loop / chat) ──
  const sub = (n) => def.options.find((o) => o.name === n);
  const optNames = (n) => (sub(n).options || []).map((o) => `${o.name}${o.required ? '*' : ''}`);
  assert.deepStrictEqual(optNames('run'), [], '/macro run has no options - everything is in the menu');
  assert.deepStrictEqual(optNames('add'), ['name*', 'action*', 'value*', 'time'], 'value is required -> Discord jumps to it after action');
  assert.ok(!['loop', 'full', 'chat'].some((n) => sub(n)), 'no extra loop/full/chat commands');
  assert.ok(!JSON.stringify(def).includes('"times"') && !JSON.stringify(def).includes('"every"'), 'no leftover every/times options');
  await mac('C1', 'set', { name: 'mm' }); await mac('C1', 'add', { name: 'mm', action: 'gui', value: '2' }); await mac('C1', 'add', { name: 'mm', action: 'cmd', value: '/mm' });
  const row1 = await cmd('macro', 'C1', {}, 'run');
  assert.strictEqual(row1.flags, require('discord.js').MessageFlags.Ephemeral, 'menu is private');
  const c1 = comps(row1);
  assert.strictEqual(c1.length, 1, 'first only the macro dropdown');
  assert.strictEqual(c1[0].custom_id, 'macro:name');
  const mnames = c1[0].options.map((o) => o.value);
  assert.ok(mnames.includes('mm') && mnames.includes('dump') && !mnames.includes('rm'), `only this season's macros: ${mnames}`);
  assert.ok(/2 step/.test(c1[0].options.find((o) => o.value === 'mm').description), 'dropdown shows step count');
  assert.strictEqual(row1.embeds[0].color, 0x9B59B6, 'menu is purple');
  const sel = await pick('macro:name', 'C1', ['mm']);
  const c2 = comps(sel.out);
  assert.deepStrictEqual(c2.map((c) => c.custom_id), ['macro:name', 'macro:when:mm'], 'after selecting: trigger menu appears below');
  assert.ok(c2[0].options.find((o) => o.value === 'mm').default, 'selected macro stays selected');
  assert.deepStrictEqual(c2[1].options.map((o) => o.value), ['once', 'full', 'loop', 'chat']);
  assert.deepStrictEqual(c2[1].options.map((o) => o.label), ['▶️ One time', '🎒 After full inventory', '🔁 Loop', '💬 In-game chat']);
  assert.ok(/gui slot 2[\s\S]*Ab neeche \*\*trigger\*\*/.test(body(sel.out)), 'macro steps shown with the trigger menu');
  assert.strictEqual(sel.out.embeds[0].color, 0x9B59B6, 'menu update (after selecting) stays purple, not the sync colour');
  const lp = await pick('macro:when:mm', 'C1', ['loop']);
  assert.ok(lp.modal && lp.modal.custom_id === 'macro:loop:mm' && lp.modal.components.length === 1 && lp.modal.components[0].components[0].custom_id === 'delay', 'loop -> asks only the delay');
  assert.ok(lp.modal.components[0].components[0].label.length <= 45 && lp.modal.title.length <= 45, 'Discord label/title limits');
  const ct = await pick('macro:when:mm', 'C1', ['chat']);
  assert.deepStrictEqual(ct.modal.components.map((r) => r.components[0].custom_id), ['user', 'cmd'], 'chat -> asks player + command only');
  assert.ok(ct.modal.components.every((r) => r.components[0].label.length <= 45) && ct.modal.title.length <= 45);
  assert.strictEqual((await pick('macro:when:mm', 'C1', ['once'])).modal, null, 'one time / full need no form');
  await mac('C1', 'stop');
  // galat input
  for (const d of ['1s', 'abc', '0', '']) assert.ok(/kam se kam 2s/.test(body(await submit('macro:loop:t3', 'C1', { delay: d }))), `delay "${d}"`);
  assert.strictEqual((await submit('macro:chat:t3', 'C1', { user: '', cmd: '' })).embeds[0].color, 0x9B59B6, 'form replies are purple');
  assert.ok(/dono likho/.test(body(await submit('macro:chat:t3', 'C1', { user: 'skSky', cmd: '' }))));
  assert.ok(/bina space/.test(body(await submit('macro:chat:t3', 'C1', { user: 'sk Sky', cmd: 'x' }))));
  assert.ok(/max 100/.test(body(await submit('macro:chat:t3', 'C1', { user: 'skSky', cmd: 'x'.repeat(101) }))));
  assert.ok(/nahi mila/.test(body(await submit('macro:loop:ghost', 'C1', { delay: '5s' }))), 'macro deleted meanwhile');
  assert.ok(/ab nahi hai/.test(body((await pick('macro:name', 'C1', ['ghost'])).out)), 'stale dropdown choice');
  assert.ok(/season ke channel/.test(body((await pick('macro:name', 'ZZ', ['mm'])).out)), 'menu outside season channel');
  assert.deepStrictEqual(stored().bot1.t3.trigger, undefined, 'bad form input saves no trigger');
  for (const n of Object.keys(stored().bot2 || {})) await mac('C2', 'del', { name: n, step: '*' });
  const none = await cmd('macro', 'C2', {}, 'run');
  assert.ok(/koi macro nahi/.test(body(none)) && !none.components, 'season without macros -> clear message instead of an empty menu');
  ok('/macro run: no options; private purple menu -> macro dropdown (step counts) -> trigger menu (One time / After full inventory / Loop / In-game chat); loop asks delay, chat asks player+cmd; bad input rejected');

  // ── 16. value suggestions: har action ke liye, slot ke saath ───────────────
  inst.bot1.inventory.slots = fullInv(0); inst.bot1.inventory.slots[3] = { network_id: 9, name: 'diamond', count: 3 }; inst.bot1.inventory.slots[12] = { network_id: 10, name: 'iron_ingot' }; inst.bot1.inventory.slots[30] = { network_id: 11, name: 'diamond' };
  const sugg = async (action, typed = '') => (await complete('value', typed, { action })).map((c) => `${c.name}=>${c.value}`);
  const pu = await sugg('putinv');
  assert.ok(/=>all$/.test(pu[0]) && pu.some((x) => /slot 3 · diamond ×3 \(hotbar\)=>3$/.test(x)) && pu.some((x) => /slot 12 · iron_ingot \(inventory\)=>12$/.test(x)) && pu.some((x) => /slot 30 · diamond.*=>30$/.test(x)) && pu.some((x) => /diamond.*sab stacks=>diamond$/.test(x)), JSON.stringify(pu));
  assert.deepStrictEqual((await sugg('putinv', '12')).filter((x) => /=>12$/.test(x)).length, 1, 'typing a slot narrows the list');
  assert.ok((await sugg('putinv', '7-9'))[0].endsWith('=>7-9'), 'typed range is offered back');
  assert.ok((await sugg('inv')).some((x) => /3 · diamond/.test(x) && x.endsWith('=>3')));
  inst.bot1.inventory.slots = fullInv(0);
  assert.ok(/ℹ️ inventory khali ya load nahi hua[\s\S]*=>0/.test((await sugg('inv'))[0]), 'empty inventory -> a hint, not a dead end');
  assert.deepStrictEqual(await sugg('inv', '5'), ['slot 5=>5']);
  assert.ok((await sugg('putinv'))[0].endsWith('=>all'), 'all is always offered');
  assert.deepStrictEqual(await sugg('close'), ['✅ is step ko value nahi chahiye - ye chuno (-)=>-']);
  assert.ok((await sugg('rclick'))[0].endsWith('=>aim'));
  assert.ok((await sugg('rclick', '10 64 12'))[0].endsWith('=>10 64 12'));
  assert.deepStrictEqual(await sugg('wait', '1'), ['⏱️ 10s=>10s', '⏱️ 1m=>1m']);
  assert.deepStrictEqual(await sugg('cmd'), []);
  delete open.bot1;
  assert.ok((await sugg('gui'))[0].includes('ℹ️ GUI khula nahi'), 'no GUI: hint instead of nothing');
  assert.deepStrictEqual(await sugg('gui', '7'), ['GUI slot 7=>7']);
  ok('value suggestions: putinv = all / 0-35 / each slot with its item / item names; inv = slots (hint when empty); rclick aim; close -; wait times; gui');

  // ── 17. macro ke saare box purple (log + command reply); sync wala pink ────
  const PURPLE = 0x9B59B6;
  sent.length = 0; clear();
  await mac('C1', 'set', { name: 'pq' }); await mac('C1', 'add', { name: 'pq', action: 'cmd', value: '/pq' });
  await mac('C1', 'run', { name: 'pq' });                                              // ok box
  await until(() => calls.some((c) => c[2] === '/pq')); await sleep(300);
  await mac('C1', 'set', { name: 'pe' }); await mac('C1', 'add', { name: 'pe', action: 'rclick', value: 'aim' });
  rcFail = true; await mac('C1', 'run', { name: 'pe' }); await sleep(600); rcFail = false;   // error box
  await flushed();
  assert.ok(/✅|⚙️/.test(text('LOG')) && /❌ \/macro pe/.test(text('LOG')), text('LOG'));
  const macroBoxes = embeds('LOG').filter((e) => /\/macro/.test(e.title));
  assert.ok(macroBoxes.length >= 2 && macroBoxes.every((e) => e.color === PURPLE), `log boxes: ${[...new Set(macroBoxes.map((e) => e.color))]}`);
  const rp = await cmd('macro', 'C1', { name: 'zzz' }, 'show');                       // error reply
  assert.strictEqual(rp.embeds[0].color, PURPLE, 'macro command reply (even an error) is purple');
  const rp2 = await cmd('macro', 'C1', {}, 'list');
  assert.strictEqual(rp2.embeds[0].color, PURPLE);
  const other = await cmd('onjoin', 'C1', {}, 'list');
  assert.notStrictEqual(other.embeds[0].color, PURPLE, 'other commands keep their own colours');
  await SY.pick(['bot1', 'bot2']);
  const rp3 = await cmd('macro', 'C1', { name: 'purp' }, 'set');
  assert.ok(rp3.embeds[0].color === PURPLE && rp3.embeds.some((e) => e.title === '🔗 SYNC' && e.color === 0xEB459E), 'sync note stays pink');
  await SY.off();
  ok('macro logs and command replies are purple; /sync note stays pink; other commands unchanged');

  // halka: game chat ke har message par macros.json dobara nahi padhi jati
  await mac('C1', 'set', { name: 'light' });
  let reads = 0; const realRead = fs.readFileSync;
  fs.readFileSync = function (f, ...a) { if (String(f).endsWith('macros.json')) reads++; return realRead.call(this, f, ...a); };
  for (let k = 0; k < 300; k++) chat('bot1', 'Steve', `hello ${k}`);
  fs.readFileSync = realRead;
  assert.ok(reads <= 1, `macros.json read ${reads}x for 300 chat messages`);
  await mac('C1', 'add', { name: 'light', action: 'cmd', value: '/x' });
  assert.ok(/1 step/.test(await mac('C1', 'list')), 'cache sees changes made by /macro add');
  ok('light: 300 game-chat messages do not re-read macros.json; changes are still picked up');

  // restart ke baad saved macro + trigger wapas
  await boot();
  assert.ok(/\*\*dump\*\*|\*\*loop\*\*|\*\*slow\*\*/.test(await mac('C1', 'list')), 'macros survive a restart');
  ok('macros (and chat triggers) survive a restart');

  console.log = log; console.log(`macro_flow: ${passed} checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
