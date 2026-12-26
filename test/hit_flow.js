'use strict';
// /hit: mob tracking + left click (swing, aim, attack packet), the 1.5s loop, Discord card + buttons + log channel.
// Run: node test/hit_flow.js   (no token / network needed)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const DIR = path.join(os.tmpdir(), `bsb-hit-${process.pid}`);
process.env.AUTH_DIR = DIR; process.env.DISCORD_TOKEN = 'x';
process.env.HIT_INTERVAL_MS = '250';                     // test speed; the default is 1500
fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(path.join(DIR, 'sessions.json'), JSON.stringify({
  logChannelId: 'LOG', guiLog: { channelId: null, enabled: true, seasons: {} },
  sessions: { bot1: { channelId: 'C1', server: null, online: false } },
}));

const real = require('discord.js');
const handlers = {}; const channels = new Map(); const sent = [];
const mkChannel = (id) => { channels.set(id, { id, send: async (m) => { sent.push({ id, m }); return {}; } }); };
class FakeClient {
  constructor() { this.user = { tag: 't' }; this.application = { id: '1' }; this.guilds = { cache: new Map() }; this.channels = { cache: new Map(), fetch: async (id) => channels.get(id) }; }
  on(e, f) { (handlers[e] ||= []).push(f); return this; }
  once(e, f) { return this.on(e, f); }
  async login() {}
}
let commands = [];
class FakeREST { setToken() { return this; } async put(_r, { body }) { commands = body; } }
const key = require.resolve('discord.js');
require.cache[key] = { id: key, filename: key, loaded: true, exports: { ...real, Client: FakeClient, REST: FakeREST } };

const { Bot, HIT } = require('../src/bot');
const { createSerializer } = require('bedrock-protocol/src/transforms/serializer');
const inst = {};
const origReset = Bot.prototype._resetPlayState;
Bot.prototype._resetPlayState = function () { inst[this.name] = this; return origReset.call(this); };
const { startDiscord } = require('../src/discord');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timeout'); await sleep(20); } };
let passed = 0; const ok = (n) => { passed++; console.log(`  ✓ ${n}`); };
const embedsTo = (id) => sent.filter((s) => s.id === id).flatMap((s) => s.m.embeds || []);
const saved = () => JSON.parse(fs.readFileSync(path.join(DIR, 'sessions.json'), 'utf8')).sessions;

/** A connected bot on a fake client whose packets are recorded; the real _wireEvents handlers are attached. */
function online(b) {
  const c = new EventEmitter();
  c.packets = [];
  c.queue = (name, params) => c.packets.push({ name, params });
  c.write = c.queue; c.close = () => {};
  b.client = c; b.connected = true; b.activeVersion = '1.26.60'; b.runtimeId = 7n;
  b._wireEvents();
  b.pos = { x: 0, y: 64, z: 0 };
  return c;
}

(async () => {
  // ── 1. left click: nearest mob in reach, never a player / item / armor stand, aim, packets encode ──
  const b0 = new Bot('solo', DIR);
  const c0 = online(b0);
  c0.emit('add_entity', { unique_id: 101n, runtime_id: 11n, entity_type: 'minecraft:zombie', position: { x: 2.5, y: 64, z: 0 } });
  c0.emit('add_entity', { unique_id: 102n, runtime_id: 12n, entity_type: 'minecraft:skeleton', position: { x: 0, y: 64, z: 1.5 } });
  c0.emit('add_entity', { unique_id: 103n, runtime_id: 13n, entity_type: 'minecraft:armor_stand', position: { x: 0.5, y: 64, z: 0 } });
  c0.emit('add_entity', { unique_id: 104n, runtime_id: 14n, entity_type: 'minecraft:item', position: { x: 0, y: 64, z: 0.2 } });
  c0.emit('add_player', { runtime_id: 15n, username: 'Steve', position: { x: 0, y: 65.62, z: 0.3 } });
  assert.strictEqual(b0.hit(), 'skeleton', 'nearest real mob');
  const names = c0.packets.map((p) => p.name);
  assert.deepStrictEqual(names.slice(-3), ['player_auth_input', 'animate', 'inventory_transaction'], names.join(','));
  const atk = c0.packets.at(-1).params.transaction;
  assert.strictEqual(atk.transaction_type, 'item_use_on_entity');
  assert.strictEqual(atk.transaction_data.action_type, 'attack');
  assert.strictEqual(atk.transaction_data.entity_runtime_id, 12n);
  assert.ok(Math.abs(b0.rot.yaw) < 1 && b0.rot.pitch > 0, `faces +z and down a little: ${JSON.stringify(b0.rot)}`);
  for (const v of ['1.26.60', '1.21.80']) {
    const ser = createSerializer(v);
    for (const p of c0.packets.slice(-2)) ser.createPacketBuffer(p);     // throws if a field is wrong
  }
  ok('hit: nearest mob (skeleton), not the armor stand / item / player; turns to it; swing + attack packets encode (1.26.60, 1.21.80)');

  c0.emit('move_entity_delta', { runtime_entity_id: 12n, z: 9 });          // skeleton walks off (only z changes)
  assert.strictEqual(b0.entities.get('12').pos.x, 0);
  assert.strictEqual(b0.hit(), 'zombie');
  c0.emit('remove_entity', { entity_id_self: 101n });                      // zombie despawns (unique id)
  c0.emit('move_entity', { runtime_entity_id: 12n, position: { x: 10, y: 64, z: 10 } });
  c0.packets.length = 0;
  assert.strictEqual(b0.hit(), null, 'nothing in reach');
  assert.deepStrictEqual(c0.packets.map((p) => p.name), ['animate'], 'swing at the air only');
  c0.emit('change_dimension', {});
  assert.strictEqual(b0.entities.size, 0);
  ok('moves (delta and absolute), despawn by unique id, out of reach = swing only, dimension change forgets mobs');

  // ── 2. Discord: /hit toggles, card + buttons, log channel, saved, loop runs ──
  mkChannel('C1'); mkChannel('LOG');
  await startDiscord();
  for (const f of handlers.clientReady) await f();
  assert.ok(commands.some((c) => c.name === 'hit'), '/hit registered');
  const b = inst.bot1;
  const c = online(b);
  c.emit('add_entity', { unique_id: 1n, runtime_id: 21n, entity_type: 'minecraft:zombie', position: { x: 1, y: 64, z: 0 } });

  let last = null;
  const cmd = async (opts = {}) => {
    const i = { isAutocomplete: () => false, isChatInputCommand: () => true, commandName: 'hit', channelId: 'C1', channel: { id: 'C1' }, member: null,
      options: { getString: require('./strictopts')(opts) }, reply: async (x) => { last = x; } };
    for (const f of handlers.interactionCreate) await f(i);
    return last;
  };
  const press = async (customId) => {
    const i = { isAutocomplete: () => false, isChatInputCommand: () => false, isButton: () => true, customId, channelId: 'C1', channel: { id: 'C1' }, member: null,
      update: async (x) => { last = x; }, reply: async (x) => { last = x; } };
    for (const f of handlers.interactionCreate) await f(i);
    return last;
  };
  const button = (r, k) => r.components[0].components[k].data;

  let r = await cmd();
  assert.ok(/Auto-hit — bot1/.test(r.embeds[0].title) && /ON/.test(r.embeds[0].description), JSON.stringify(r.embeds[0]));
  assert.strictEqual(button(r, 0).custom_id, 'hit:off:bot1');
  assert.strictEqual(button(r, 0).label, 'Stop');
  assert.strictEqual(saved().bot1.hit, true);
  await until(() => b.autoHit.hits >= 2);
  assert.strictEqual(b.autoHit.last, 'zombie');
  await sleep(1700);                                                        // outbox flush
  assert.ok(embedsTo('LOG').some((e) => /Auto-hit ON/.test(e.title)), 'ON in log channel');
  ok(`/hit (no option) turns it on: card with Stop button, saved, hits every ${HIT.everyMs}ms, ON box in the log channel`);

  b.openContainer = { windowId: 1 };                                        // GUI open: no clicking
  const before = b.autoHit.swings;
  await sleep(600);
  assert.strictEqual(b.autoHit.swings, before, 'paused while a GUI is open');
  b.openContainer = null;
  b.connected = false;
  await sleep(600);
  assert.strictEqual(b.autoHit.swings, before, 'paused while offline');
  b.connected = true;
  await until(() => b.autoHit.swings > before);
  ok('pauses while a GUI is open or the bot is offline, goes on by itself afterwards');

  r = await cmd();
  assert.ok(/OFF/.test(r.embeds[0].description) && button(r, 0).label === 'Start');
  const swings = b.autoHit.swings;
  await sleep(600);
  assert.strictEqual(b.autoHit.swings, swings, 'stopped');
  assert.strictEqual(saved().bot1.hit, false);
  await sleep(1700);
  const off = embedsTo('LOG').find((e) => /Auto-hit OFF/.test(e.title));
  assert.ok(off && /hits/.test(off.description), 'OFF in log channel with totals');
  ok('/hit again turns it off: card shows totals + Start button, OFF box (hits, swings, time) in the log channel');

  r = await press('hit:on:bot1');
  assert.ok(b.autoHit.on && /ON/.test(r.embeds[0].description));
  r = await press('hit:show:bot1');
  assert.ok(b.autoHit.on, 'refresh changes nothing');
  r = await press('hit:off:bot1');
  assert.ok(!b.autoHit.on && button(r, 0).custom_id === 'hit:on:bot1');
  r = await cmd({ mode: 'off' });
  assert.ok(!b.autoHit.on, 'mode:off when already off stays off');
  ok('Start / Refresh / Stop buttons update the same card; mode:on|off sets instead of toggling');

  await cmd({ mode: 'on' });
  b.setAutoHit(false); b.autoHit = undefined;                               // like a restart: a new Bot for the saved season
  const fresh = new Bot('bot1', DIR);
  if (saved().bot1.hit) fresh.setAutoHit(true);
  assert.ok(fresh.autoHit.on, 'saved hit:true comes back');
  fresh.setAutoHit(false);
  ok('saved in sessions.json, so a restart keeps hitting');

  console.log(`\nhit_flow: ${passed} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
