'use strict';
// /reconnect: saved server + proxy par wapas join, /leave / retry khatam ke baad bhi, sync, aur "SYNC ON" tag.
// Run: node test/reconnect_flow.js   (no token / network needed)
const assert = require('assert');
const unbox = require('./unbox');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), `bsb-reconnect-${process.pid}`);
process.env.AUTH_DIR = DIR; process.env.DISCORD_TOKEN = 'x';
fs.mkdirSync(DIR, { recursive: true });
const proxies = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'proxies.json'), 'utf8'));
const idOf = (p) => p.link.split('@')[1].split('#')[0];
const [PX1, PX2] = [idOf(proxies[0]), idOf(proxies[1])];
const season = (channelId, server = null) => ({ channelId, server, online: false, account: null });
fs.writeFileSync(path.join(DIR, 'sessions.json'), JSON.stringify({
  logChannelId: null, guiLog: { channelId: null, enabled: true, seasons: {} },
  sessions: {
    bot1: season('C1', { address: 'play.one.net', port: 19132, proxy: PX1 }),
    bot2: season('C2', { address: 'play.two.net', port: 25565, proxy: PX2 }),
    bot3: season('C3', { address: 'play.three.net', port: 19133, proxy: null }),
    bot4: season('C4'),
    bot5: season('C5', { address: 'play.five.net', port: 19132, proxy: 'ghost.proxy:1' }),
  },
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
let calls = []; const online = new Set();
const inst = {};
Bot.prototype.isOnline = function () { inst[this.name] = this; return online.has(this.name); };
Object.defineProperty(Bot.prototype, 'connected', { get() { return online.has(this.name); }, set() {}, configurable: true });
Bot.prototype.send = function (t) { calls.push(['send', this.name, t]); };
const joinCycles = [];
Bot.prototype.join = async function (address, port, proxy, opts) { joinCycles.push([this.name, opts?.cycles]); calls.push(['join', this.name, `${address}:${port}`, proxy ? idOf({ link: proxy }) : null]); };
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
const SY = require('./syncui')(() => handlers);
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


/** Slash command; returns every payload (raw) the bot replied with. */
async function raw(commandName, channelId, opts = {}, sub = null) {
  const outs = [];
  const set = async (x) => { outs.push(x); };
  const i = { isAutocomplete: () => false, isChatInputCommand: () => true, commandName, channelId, channel: { id: channelId }, member: null,
    replied: false, deferred: false,
    options: { getString: require('./strictopts')(opts), getInteger: require('./strictopts')(opts), getChannel: () => null, getSubcommand: () => sub },
    reply: set, editReply: set, followUp: set, deferReply: async () => {} };
  for (const f of handlers.interactionCreate) await f(i);
  await sleep(20);
  return outs;
}
const footers = (outs) => outs.flatMap((x) => (x.embeds || []).map((e) => e.footer?.text)).filter(Boolean);
const joins = () => calls.filter((c) => c[0] === 'join');

(async () => {
  quiet(true);
  await boot();

  const def = commands.find((c) => c.name === 'reconnect');
  assert.ok(def && def.options.map((o) => o.name).join() === 'session', '/reconnect has only the optional session option');
  ok('/reconnect registered (only `session`)');

  // 1) saved server + proxy, shown in the reply
  clear();
  let out = await cmd('reconnect', 'C1');
  assert.ok(/bot1/.test(out) && /play\.one\.net:19132/.test(out) && /proxy/.test(out) && new RegExp(PX1.replace(/\./g, '\\.')).test(out), out);
  await sleep(60);
  assert.deepStrictEqual(joins(), [['join', 'bot1', 'play.one.net:19132', PX1]], 'same server, same proxy');
  assert.deepStrictEqual(joinCycles.at(-1), ['bot1', 1], '/reconnect = single try (cycles: 1)');
  assert.ok(/sirf ek try/.test(out), 'reply says it is one try only');
  await cmd('join', 'C3', { address: 'play.three.net', port: 19133 }); await sleep(60);
  assert.deepStrictEqual(joinCycles.at(-1), ['bot3', undefined], 'normal /join keeps the full cycles');
  ok('/reconnect: same server + same proxy, reply shows bot / server / proxy; one try only (normal /join unchanged)');

  // 2) /leave ke baad bhi
  clear(); online.add('bot1');
  await cmd('leave', 'C1'); online.delete('bot1');
  clear();
  out = await cmd('reconnect', 'C1'); await sleep(60);
  assert.deepStrictEqual(joins(), [['join', 'bot1', 'play.one.net:19132', PX1]]);
  ok('works after /leave');

  // 3) bina proxy wala bot -> direct likha
  clear(); out = await cmd('reconnect', 'C3'); await sleep(60);
  assert.ok(/play\.three\.net:19133/.test(out) && /direct/.test(out) && !/via proxy/.test(out), out);
  assert.deepStrictEqual(joins(), [['join', 'bot3', 'play.three.net:19133', null]]);
  ok('no proxy saved -> "direct" shown, joins direct');

  // 4) errors: no saved server, already online, saved proxy gone
  clear();
  assert.ok(/koi saved server nahi/.test(await cmd('reconnect', 'C4')));
  assert.ok(/proxies\.json me nahi/.test(await cmd('reconnect', 'C5')), 'saved proxy gone -> refuse, never join direct');
  online.add('bot2');
  assert.ok(/already online/.test(await cmd('reconnect', 'C2')));
  online.delete('bot2');
  await sleep(60);
  assert.deepStrictEqual(joins(), [], 'errors never join');
  ok('errors: no saved server / saved proxy gone / already online -> clear message, nothing joined');

  // 5) retry khatam hone par message /reconnect batata hai
  clear();
  const realJoin = Bot.prototype.join;
  Bot.prototype.join = async function () { throw Object.assign(new Error('All 3 cycles failed'), { code: 'ALL_CYCLES_FAILED', errors: { raknet: 'timeout', nethernet: 'timeout' } }); };
  await cmd('join', 'C4', { address: 'x.y.z', port: 1 }); await flushed();
  assert.ok(/saare cycles khatam/.test(text('C4')) && /\/reconnect/.test(text('C4')), text('C4'));
  Bot.prototype.join = realJoin;
  ok('join fail after all cycles -> message points to /reconnect');

  // 6) sync: har bot apne saved server + proxy par; online wala skip; session: = sirf ek
  await SY.pick(['bot1', 'bot2', 'bot3']);
  online.delete('bot1'); online.delete('bot2'); online.delete('bot3');
  clear();
  out = await cmd('reconnect', 'C1');
  assert.ok(/bot2, bot3 par bhi chalaya/.test(out), out);
  await sleep(7200);
  assert.deepStrictEqual(joins().map((c) => c.slice(1)).sort(), [['bot1', 'play.one.net:19132', PX1], ['bot2', 'play.two.net:25565', PX2], ['bot3', 'play.three.net:19133', null]]);
  assert.ok(joinCycles.filter(([, c]) => c === 1).length >= 4, 'synced reconnects are single-try too');
  assert.ok(/reconnect.*play\.two\.net:25565.*proxy/s.test(text('C2')) && /SYNC — bot1 se aaya/.test(text('C2')), 'peer channel shows where it reconnects');
  clear(); online.add('bot3');
  out = await cmd('reconnect', 'C1');
  assert.ok(/skip: bot3 \(already online\)/.test(out), out);
  await sleep(4000);
  assert.deepStrictEqual(joins().map((c) => c[1]).sort(), ['bot1', 'bot2']);
  clear(); online.delete('bot3');
  await cmd('reconnect', 'C1', { session: 'bot1' }); await sleep(3500);
  assert.deepStrictEqual(joins().map((c) => c[1]), ['bot1'], 'session: -> only that bot');
  ok('sync: every bot reconnects to its OWN saved server+proxy; online ones skipped; session: = one bot');

  // 7) "SYNC ON" tag: kaun-kaun se bot par chalega
  online.add('bot1'); online.add('bot2'); online.add('bot3');
  let f = footers(await raw('leave', 'C1'));
  assert.ok(f.length === 1 && /SYNC ON/.test(f[0]) && /bot1, bot2, bot3 sab par chalega/.test(f[0]), String(f));
  f = footers(await raw('refresh', 'C2'));
  assert.ok(/SYNC ON · bot2, bot1, bot3 sab par chalega/.test(f[0]), String(f));
  f = footers(await raw('refresh', 'C2', { session: 'bot2' }));
  assert.ok(/SYNC ON hai - par session: diya, isliye sirf bot2/.test(f[0]), String(f));
  assert.ok(!footers(await raw('seasons', 'C1')).some((t) => /SYNC ON/.test(t)), 'non-sync command: no tag');
  assert.deepStrictEqual(footers(await raw('refresh', 'C4')), [], 'bot not in the group: no tag');
  const m = await raw('macro', 'C1', {}, 'run');
  assert.ok(/SYNC ON/.test(footers(m)[0] || ''), 'macro menu tagged too');
  ok('replies of synced commands carry "SYNC ON · bots"; session: says only one; others untagged');

  // 8) channel message + log footer
  const r = await say('hello', 'C1');
  assert.ok(r.reacts.includes('✅') && r.reacts.includes('🔗'), String(r.reacts));
  const r2 = await say('hello', 'C4');
  assert.ok(!r2.reacts.includes('🔗'), 'unsynced channel: no link reaction');
  clear();
  await SY.off();
  assert.deepStrictEqual(footers(await raw('refresh', 'C1')), [], 'sync off -> no tag');
  ok('chat message in a synced channel gets a 🔗 reaction; sync off -> no tag');

  quiet(false);
  console.log(`reconnect_flow: ${passed} checks passed`);
  process.exit(0);
})().catch((e) => { quiet(false); console.error(e); process.exit(1); });
