'use strict';
// /status: username, server, proxy, uptime, potion, alive/dead + mods on/off (tick / cross).
// Run: node test/status_flow.js   (no token / network needed)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const DIR = path.join(os.tmpdir(), `bsb-status-${process.pid}`);
process.env.AUTH_DIR = DIR; process.env.DISCORD_TOKEN = 'x';
fs.mkdirSync(DIR, { recursive: true });
const proxies = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'proxies.json'), 'utf8'));
const PX = proxies[0].link.split('@')[1].split('#')[0];
fs.writeFileSync(path.join(DIR, 'sessions.json'), JSON.stringify({
  logChannelId: 'LOG', guiLog: { channelId: null, enabled: true, seasons: {} },
  sessions: { bot1: { channelId: 'C1', server: { address: 'play.one.net', port: 19132, proxy: PX }, online: true }, bot2: { channelId: 'C2', server: null, online: false } },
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
Bot.prototype.join = async function () {};          // restore par asli network join nahi (play.one.net resolve na ho)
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
  mkChannel('C1'); mkChannel('C2'); mkChannel('LOG');
  await startDiscord();
  for (const f of handlers.clientReady) await f();
  const def = commands.find((c) => c.name === 'status');
  assert.ok(def && def.options.map((o) => o.name).join() === 'session', '/status registered (only optional session)');

  const run = async (channelId, opts = {}) => {
    let out = null;
    const i = { isAutocomplete: () => false, isChatInputCommand: () => true, commandName: 'status', channelId, channel: { id: channelId }, member: null,
      options: { getString: require('./strictopts')(opts) }, reply: async (x) => { out = x; } };
    for (const f of handlers.interactionCreate) await f(i);
    return out;
  };
  const text = (r) => `${r.embeds[0].description}\n${r.embeds[0].fields.map((f) => f.value).join('\n')}`;

  // 1) offline
  let r = await run('C2');
  assert.ok(/Offline/.test(text(r)) && /Direct \(no proxy\)/.test(text(r)) && /❌ \*\*Auto-hit/.test(text(r)) && /❌ \*\*Macro/.test(text(r)) && /❌ \*\*OnJoin/.test(text(r)) && /❌ \*\*Sync/.test(text(r)), text(r));
  ok('/status offline bot: Offline, no proxy, every mod ❌');

  // 2) online: username, server, proxy, uptime, potion, alive
  const b = inst.bot1; const c = online(b);
  b.profile = { name: 'skSky' };
  c.emit('update_attributes', { runtime_entity_id: 7n, attributes: [{ name: 'minecraft:health', current: 20 }] });
  c.emit('mob_effect', { runtime_entity_id: 7n, event_id: 'add', effect_id: 1, amplifier: 1, duration: 2500, particles: false });     // Speed II, 125 s
  c.emit('mob_effect', { runtime_entity_id: 7n, event_id: 'add', effect_id: 16, amplifier: 0, duration: 0 });                          // Night Vision, no end
  c.emit('mob_effect', { runtime_entity_id: 99n, event_id: 'add', effect_id: 5, amplifier: 0, duration: 200 });                        // someone else - ignored
  r = await run('C1');
  const t = text(r);
  assert.ok(/Username:\*\* `skSky`/.test(t), t);
  assert.ok(/play\.one\.net:19132/.test(t) && new RegExp(PX.replace(/\./g, '\\.')).test(t), 'server + proxy');
  assert.ok(/Uptime:\*\* \*\*/.test(t) || /Uptime:\*\* —/.test(t), 'uptime line');
  assert.ok(/Speed II \(2:0[45]\)/.test(t) && /Night Vision \(∞\)/.test(t) && !/Strength/.test(t), t);
  assert.ok(/🟢 \*\*Alive\*\* · ❤️ 20\/20/.test(t), t);
  ok('/status online: username, server, proxy, uptime, potions (Speed II + time, Night Vision ∞; other players ignored), Alive + hp');

  // 2b) inventory
  assert.ok(/Inventory:\*\* —/.test(t), 'inventory unknown until the server sends it');
  const item = (id, n, name) => ({ network_id: id, count: n, name });
  const inv = Array.from({ length: 36 }, () => ({ network_id: 0 }));
  inv[0] = item(5, 1, 'diamond_sword'); inv[1] = item(6, 64, 'cobblestone'); inv[12] = item(6, 64, 'cobblestone'); inv[20] = item(7, 12, 'diamond');
  b.inventory = { slots: inv, heldSlot: 0 };
  let ti = text(await run('C1'));
  assert.ok(/\*\*4\/36\*\* bhare · 32 khali/.test(ti) && !/FULL/.test(ti), ti);
  assert.ok(/Haath me:\*\* `diamond_sword`/.test(ti) && /`cobblestone` ×128 · `diamond` ×12 · `diamond_sword` ×1/.test(ti), ti);
  b.inventory.heldSlot = 3;
  assert.ok(/Haath me:\*\* khali/.test(text(await run('C1'))));
  for (let k = 0; k < 36; k++) if (inv[k].network_id === 0) inv[k] = item(9, 1, 'dirt');
  ti = text(await run('C1'));
  assert.ok(/\*\*36\/36\*\* bhare · 0 khali · 🔴 \*\*FULL\*\*/.test(ti), ti);
  b.inventory = { slots: [], heldSlot: 0 };
  ok('inventory: used/free of 36, FULL flag, held item, top items by count; unknown until the server sends it');

  // 3) potion removal, expiry, death
  c.emit('mob_effect', { runtime_entity_id: 7n, event_id: 'remove', effect_id: 16, amplifier: 0, duration: 0 });
  assert.ok(!/Night Vision/.test(text(await run('C1'))));
  b.effects.get(1).until = Date.now() - 1;
  assert.ok(/Potion:\*\* koi nahi/.test(text(await run('C1'))), 'expired potion dropped');
  c.emit('mob_effect', { runtime_entity_id: 7n, event_id: 'add', effect_id: 11, amplifier: 0, duration: 6000 });
  c.emit('update_attributes', { runtime_entity_id: 7n, attributes: [{ name: 'minecraft:health', current: 0 }] });
  r = await run('C1');
  assert.ok(/💀 \*\*Dead\*\*/.test(text(r)) && /Potion:\*\* koi nahi/.test(text(r)) && r.embeds[0].color === 0xED4245, 'dead: red, potions cleared');
  c.emit('update_attributes', { runtime_entity_id: 7n, attributes: [{ name: 'minecraft:health', current: 20 }] });
  ok('potion remove / expiry / death clears; Dead shown in red');

  // 4) mods tick / cross
  c.emit('add_entity', { unique_id: 1n, runtime_id: 21n, entity_type: 'minecraft:zombie', position: { x: 1, y: 64, z: 0 } });
  b.setAutoHit(true);
  require('../src/onjoin').add('bot1', { cmd: '/home', time: 2000 });
  const mc = require('../src/macro'); mc.create('bot1', 'm1'); mc.setTrigger('bot1', 'm1', { user: 'x', cmd: 'y', paused: false });
  r = await run('C1'); const t4 = text(r);
  assert.ok(/✅ \*\*Auto-hit\*\*/.test(t4) && /✅ \*\*Macro\*\* — 1 chat trigger/.test(t4) && /✅ \*\*OnJoin\*\* — 1 step/.test(t4) && /❌ \*\*Sync/.test(t4), t4);
  mc.setTrigger('bot1', 'm1', { user: 'x', cmd: 'y', paused: true });
  b.setAutoHit(false);
  const t5 = text(await run('C1'));
  assert.ok(/❌ \*\*Auto-hit/.test(t5) && /❌ \*\*Macro/.test(t5) && /✅ \*\*OnJoin/.test(t5), t5);
  ok('mods show ✅ / ❌: auto-hit, macro (running or active trigger), onjoin, sync');

  const SY = require('./syncui')(() => handlers);
  await SY.pick(['bot1', 'bot2']);
  assert.ok(/✅ \*\*Sync\*\* — bot1, bot2/.test(text(await run('C1'))), 'sync on -> ✅ with members');
  await SY.off();
  assert.ok(/❌ \*\*Sync/.test(text(await run('C1'))), 'sync off -> ❌');
  ok('sync tick shows the group when on');

  assert.strictEqual((await run('C9'))?.flags, require('discord.js').MessageFlags.Ephemeral, 'channel without a season');
  ok('channel without a season -> private error');

  console.log(`\nstatus_flow: ${passed} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
