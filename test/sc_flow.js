'use strict';
// /sc: command shape, JSON save, strict chat matching, click-block / place-block actions, block suggestions, /sc del, reload after a REAL restart
// (phase 2 runs in a child process on the same AUTH_DIR). Packets are encoded with the real 1.26.60 serializer.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { spawnSync } = require('child_process');

const PHASE2 = process.argv[2] === 'phase2';
const DIR = process.env.AUTH_DIR || path.join(os.tmpdir(), `bsb-sc-${process.pid}`);
process.env.AUTH_DIR = DIR;
process.env.DISCORD_TOKEN = 'x';
fs.mkdirSync(DIR, { recursive: true });

const real = require('discord.js');
const handlers = {}; const channels = new Map(); const sent = []; const putBodies = [];
const mkChannel = (id) => { const c = { id, send: async (m) => { sent.push({ id, m }); return {}; } }; channels.set(id, c); return c; };
class FakeClient {
  constructor() { this.user = { tag: 't' }; this.application = { id: '1' }; this.guilds = { cache: new Map() }; this.channels = { cache: new Map(), fetch: async (id) => channels.get(id) }; }
  on(e, f) { (handlers[e] ||= []).push(f); return this; }
  once(e, f) { return this.on(e, f); }
  async login() {}
}
class FakeREST { setToken() { return this; } async put(_r, { body }) { putBodies.push(body); } }
const key = require.resolve('discord.js');
require.cache[key] = { id: key, filename: key, loaded: true, exports: { ...real, Client: FakeClient, REST: FakeREST } };

const { Bot } = require('../src/bot');
const inst = {};
const origReset = Bot.prototype._resetPlayState;
Bot.prototype._resetPlayState = function () { inst[this.name] = this; return origReset.call(this); };
const { startDiscord } = require('../src/discord');
const { createSerializer } = require('bedrock-protocol/src/transforms/serializer');
const ser = createSerializer('1.26.60');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Poll until cond() (never throws; the assertion after it reports the detail). Fixed sleeps were flaky under CPU load. */
const until = async (cond, ms = 9000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (cond()) return true; await sleep(25); } return false; };
const flat = (m) => (typeof m === 'string' ? m : [m.content, ...(m.embeds || []).map((e) => [e.title, e.description].filter(Boolean).join('\n'))].filter(Boolean).join('\n'));
const text = (id) => sent.filter((s) => s.id === id).map((s) => flat(s.m)).join('\n');
let passed = 0; const ok = (n) => { passed++; console.log(`  ✓ ${n}`); };

const replies = [];
const interaction = (commandName, channelId, sub, opts = {}) => {
  const i = {
    isAutocomplete: () => false, isChatInputCommand: () => true, commandName, channelId, channel: { id: channelId }, member: null,
    replied: false, deferred: false,
    options: { getSubcommand: () => sub, getString: require('./strictopts')(opts), getInteger: require('./strictopts')(opts), getChannel: () => null },
    reply: async (x) => { i.replied = true; replies.push(typeof x === 'string' ? x : require('./unbox')(x).content); },
  };
  return i;
};
const run = async (i) => { for (const f of handlers.interactionCreate) await f(i); await sleep(30); };
const auto = async (channelId, focused, typed = '') => {
  let out = null;
  const i = { isAutocomplete: () => true, commandName: 'sc', channelId, options: { getFocused: () => ({ name: focused, value: typed }), getString: () => null }, respond: async (c) => { out = c; } };
  for (const f of handlers.interactionCreate) await f(i);
  return out;
};
const autoBlock = (channelId, typed = '') => auto(channelId, 'block', typed);
const gui = require('../src/gui');

const item = (nid, name) => ({
  network_id: nid, count: 1, metadata: 0, has_stack_id: 1, stack_id: 7, block_runtime_id: 0,
  extra: { has_nbt: 1, nbt: { version: 1, nbt: { type: 'compound', name: '', value: { display: { type: 'compound', value: { Name: { type: 'string', value: name } } } } } }, can_place_on: [], can_destroy: [] },
});
const EMPTY = { network_id: 0 };

/** Wire a fake connected client into bot `name` through the REAL event handlers. */
function connect(bot, { held = true } = {}) {
  const fake = new EventEmitter();
  const queued = []; const encErrors = []; const hooks = { onQueue: () => {} };
  fake.username = 'bot1';
  fake.queue = (n, params) => { queued.push({ name: n, params, t: Date.now() }); try { ser.createPacketBuffer({ name: n, params }); } catch (e) { encErrors.push(`${n}: ${e.message.slice(0, 160)}`); } hooks.onQueue(n, params); };
  fake.close = () => {}; fake.write = () => {};
  bot.client = fake; bot.connected = true; bot.activeVersion = '1.26.60'; bot.runtimeId = 1n; bot.profile = { name: 'BotAccount' }; bot.pos = { x: 10.5, y: 64, z: 10.5 };
  bot._wireEvents();
  const inv = Array.from({ length: 36 }, () => EMPTY);
  if (held) inv[0] = item(7, '§bEnder Pearl');
  inv[12] = item(9, '§7Cobble Block');
  fake.emit('inventory_content', { window_id: 'inventory', input: inv, container: { container_id: 'hotbar_and_inventory' } });
  const uses = () => queued.filter((q) => q.name === 'inventory_transaction' && q.params.transaction.transaction_type === 'item_use').length;
  return { fake, queued, encErrors, uses, hooks, inv };
}
/** player_auth_input frames sent before the LAST click + ms between the first frame that already looks at the target and the click. */
const aimInfo = (queued, want) => {
  const ci = queued.map((q) => q.name).lastIndexOf('inventory_transaction');
  const frames = queued.slice(0, ci).filter((q) => q.name === 'player_auth_input' && Math.abs(q.params.pitch - want.pitch) < 0.6 && Math.abs(q.params.yaw - want.yaw) < 0.6);
  return { frames, gap: frames.length ? queued[ci].t - frames[0].t : null, last: frames.at(-1), click: queued[ci] };
};
const chat = (fake, o) => fake.emit('text', { type: 'chat', needs_translation: false, source_name: '', message: '', parameters: [], ...o });

(async () => {
  mkChannel('C1');
  await startDiscord(); await sleep(20);
  for (const f of handlers.clientReady) await f();

  // ───────────────── PHASE 2: fresh process, config must come back from disk ─────────────────
  if (PHASE2) {
    assert.ok(inst.bot1, 'season restored from sessions.json');
    const { fake, uses, encErrors, queued } = connect(inst.bot1);
    chat(fake, { source_name: 'skSky', message: 'pull' });
    await until(() => uses() === 1);
    assert.strictEqual(uses(), 1, 'configured player triggers after restart without running /sc again');
    const td = queued.find((q) => q.name === 'inventory_transaction').params.transaction.transaction_data;
    assert.deepStrictEqual(td.block_position, { x: 10, y: 64, z: 12 });
    assert.deepStrictEqual(encErrors, []);
    console.log('  ✓ after restart: config (action + coordinates) reloaded from JSON, trigger works without /sc');
    return;
  }

  const set = (o) => run(interaction('sc', 'C1', 'set', { user: 'skSky', cmd: 'pull', action: 'click', x: 10, y: 64, z: 12, ...o }));
  const scFile = path.join(DIR, 'sc.json');

  // 1) command shape
  const cmd = putBodies[0].find((c) => c.name === 'sc');
  assert.ok(cmd, '/sc registered');
  const subs = Object.fromEntries(cmd.options.map((o) => [o.name, o]));
  assert.deepStrictEqual(Object.keys(subs).sort(), ['del', 'run', 'set']);
  const opts = Object.fromEntries(subs.set.options.map((o) => [o.name, o]));
  assert.deepStrictEqual(subs.set.options.map((o) => o.name), ['user', 'cmd', 'action', 'x', 'y', 'z', 'block']);
  assert.ok(['user', 'cmd', 'action'].every((n) => opts[n].required) && ['x', 'y', 'z', 'block'].every((n) => !opts[n].required), 'x y z optional (aim-click)');
  assert.deepStrictEqual(opts.action.choices.map((c) => c.value), ['click', 'place']);
  assert.strictEqual(opts.block.autocomplete, true);
  assert.deepStrictEqual(subs.run.options.map((o) => o.name), ['action', 'x', 'y', 'z', 'block'], 'run has no user/cmd');
  assert.ok(subs.run.options[0].required && subs.run.options.slice(1).every((o) => !o.required) && subs.run.options[4].autocomplete === true);
  assert.deepStrictEqual(subs.del.options.map((o) => [o.name, !!o.required, o.autocomplete]), [['sc', false, true]]);
  ok('/sc registered: set = user, cmd, action(click|place), x, y, z, block; run = action, [x, y, z, block] (nothing saved); del = optional sc with suggestions');

  await run(interaction('newseason', 'C1', null, { name: 'bot1' }));
  const { fake, queued, encErrors, uses, hooks, inv } = connect(inst.bot1);
  const clicks = () => queued.filter((q) => q.name === 'inventory_transaction').map((q) => q.params.transaction.transaction_data);

  // 2) nothing saved -> nothing happens; del says so
  chat(fake, { source_name: 'skSky', message: 'pull' });
  await sleep(40);
  assert.strictEqual(uses(), 0);
  await run(interaction('sc', 'C1', 'del'));
  assert.ok(/saved nahi/.test(replies.at(-1)), replies.at(-1));
  ok('no config: chat does nothing, /sc del says nothing is saved');

  // 3) validation
  await set({ cmd: '/pull' });
  assert.ok(/"\/" se shuru nahi/.test(replies.at(-1)), replies.at(-1));
  await set({ user: '   ' });
  assert.ok(/`user`/.test(replies.at(-1)));
  await set({ action: 'place' });                                   // place without block
  assert.ok(/`block` chahiye/.test(replies.at(-1)), replies.at(-1));
  await set({ action: 'fly' });
  assert.ok(/click ya place/.test(replies.at(-1)));
  await set({ x: 10, y: null, z: null });
  assert.ok(/teeno do, ya teeno khali/.test(replies.at(-1)), replies.at(-1));
  await set({ action: 'place', block: 'cobblestone', x: null, y: null, z: null });
  assert.ok(/place` ke liye `x` `y` `z` chahiye/.test(replies.at(-1)), replies.at(-1));
  assert.ok(!fs.existsSync(scFile));
  ok('invalid user / "/cmd" / place without block / unknown action / partial x y z / place without x y z rejected, nothing written');

  // 4) block suggestions come from the bot's inventory
  const ch = await autoBlock('C1');
  const cobble = gui.itemName(inv[12]);
  assert.ok(ch.some((c) => c.value === cobble && /Cobble Block/.test(c.name)), JSON.stringify(ch));
  assert.ok(ch.some((c) => /Ender Pearl/.test(c.name)));
  const f2 = await autoBlock('C1', 'cobble');
  assert.strictEqual(f2.length, 1);
  ok('/sc block suggestions = real inventory items (label + item name), filterable by typing');

  // 5) save click config -> JSON
  await set({ user: ' skSky ', cmd: ' pull ' });
  assert.ok(/saved \(season \*\*bot1\*\*\): \*\*skSky\*\* → `pull` → right-click @ 10 64 12/.test(replies.at(-1)), replies.at(-1));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(scFile, 'utf8')), [{ season: 'bot1', name: 'skSky', cmd: 'pull', action: 'click', x: 10, y: 64, z: 12 }]);
  ok('/sc set saves [ { season, name, cmd, action, x, y, z } ] to sc.json (season = channel ka season)');

  // 6) exact player + exact command -> right-click on the block, packet valid, bot looks at it
  chat(fake, { source_name: 'skSky', message: 'pull' });
  await sleep(60);
  assert.strictEqual(uses(), 0, 'click waits ~150ms for the aim to reach the server');
  await until(() => uses() === 1);
  assert.strictEqual(uses(), 1);
  const d = clicks()[0];
  assert.strictEqual(d.action_type, 'click_block');
  assert.deepStrictEqual(d.block_position, { x: 10, y: 64, z: 12 });
  assert.strictEqual(d.face, 2, 'block is at +z of the bot -> its -z (north) face faces the bot');
  assert.deepStrictEqual(encErrors, [], 'packet must encode with the real serializer');
  // aim: eye (10.5, 65.62, 10.5) -> block centre (10.5, 64.5, 12.5): yaw 0, pitch = asin(1.12/2.2923) = 29.25 deg
  const want1 = { yaw: 0, pitch: (Math.asin(1.12 / Math.hypot(1.12, 2)) * 180) / Math.PI };
  const ai = aimInfo(queued, want1);
  assert.ok(ai.frames.length >= 2, 'aim frame(s) sent before the click');
  assert.ok(Math.abs(ai.last.params.head_yaw - ai.last.params.yaw) < 1e-6, 'head yaw follows');
  assert.ok(ai.gap >= 120, `first aim frame must reach the server >=120ms before the click (was ${ai.gap}ms)`);
  assert.deepStrictEqual({ x: d.player_pos.x, y: +d.player_pos.y.toFixed(2), z: d.player_pos.z }, { x: 10.5, y: 65.62, z: 10.5 }, 'click carries the EYE position');
  assert.ok(ai.last.t >= ai.click.t - 20 && ai.last.t <= ai.click.t, `a fresh aim frame goes out right before the click (frame->click ms: ${ai.click.t - ai.last.t}; frames: ${ai.frames.length})`);
  // 7) duplicates inside the window (sent right after the real one)
  chat(fake, { source_name: 'skSky', message: 'pull' });
  fake.emit('text', { type: 'translation', message: 'chat.type.text', parameters: ['skSky', 'pull'] });
  await sleep(60);
  assert.strictEqual(uses(), 1, 'duplicates within the window must not fire again');
  // server answers: block update next to the target + a lever click sound nearby (and an unrelated far sound / block that must NOT count)
  fake.emit('update_block', { position: { x: 10, y: 64, z: 12 }, block_runtime_id: 5, flags: 3, layer: 0 });
  fake.emit('update_block', { position: { x: 50, y: 64, z: 50 }, block_runtime_id: 5, flags: 3, layer: 0 });
  fake.emit('level_sound_event', { sound_id: 1, position: { x: 10.5, y: 64.5, z: 12.5 } });
  fake.emit('level_sound_event', { sound_id: 1, position: { x: 80, y: 64, z: 80 } });
  await until(() => /sound ×1/.test(text('C1')));
  const t6 = text('C1');
  assert.ok(/⚡ \/sc — bot1/.test(t6) && /right-click kiya @ 10 64 12/.test(t6), t6);
  assert.ok(/block update ×1 ✅/.test(t6) && /sound ×1/.test(t6), t6);
  ok('skSky + "pull" -> click_block on 10 64 12 (valid packet, face toward bot, bot turns to the block); duplicates ignored; confirmation lists server response (only events NEAR the block count)');

  // 8) must NOT trigger
  await sleep(2100);
  const before = uses();
  chat(fake, { source_name: 'Griefer', message: 'pull' });
  chat(fake, { source_name: 'skSky', message: 'pull now' });
  chat(fake, { source_name: 'skSky', message: 'Pull' });
  chat(fake, { source_name: 'Griefer', message: 'skSky: pull' });
  chat(fake, { source_name: 'Griefer', message: '<skSky> pull' });
  chat(fake, { source_name: '', message: 'skSky: pull' });
  chat(fake, { type: 'raw', message: 'skSky: pull' });
  chat(fake, { type: 'system', message: 'skSky: pull' });
  chat(fake, { type: 'whisper', source_name: 'skSky', message: 'pull' });
  chat(fake, { source_name: 'BotAccount', message: 'pull' });
  chat(fake, { source_name: 'bot1', message: 'pull' });
  fake.emit('text', { type: 'translation', message: 'chat.type.emote', parameters: ['skSky', 'pull'] });
  fake.emit('text', { type: 'translation', message: 'death.attack.player', parameters: ['skSky', 'pull'] });
  await sleep(80);
  assert.strictEqual(uses(), before);
  ok('ignored: other players, wrong/inexact command, name only inside text, no/other packet types, whisper, bot itself');

  // 9) other packet shape + colour codes + case; fires again after the window
  queued.length = 0;
  chat(fake, { source_name: '§aSKSKY', message: '§7pull' });
  await until(() => uses() === 1);
  assert.strictEqual(uses(), 1, 'already aimed at this block -> no extra wait, click goes out at once');
  assert.ok(aimInfo(queued, want1).gap < 140);
  await sleep(0);
  await sleep(2100);
  fake.emit('text', { type: 'translation', message: '%chat.type.text', parameters: ['skSky', 'pull'] });
  await until(() => uses() === 2);
  assert.strictEqual(uses(), 2);
  ok('works for "chat" and "chat.type.text" packets (colour codes stripped, name case-insensitive); fires again after the window');

  // 9b) server-formatted chat lines (screenshot): "MEMBER name [🍪 COOKIE]» message" - rank + tag filtered, sender still anchored
  {
    const scm = require('../src/sc');
    const cfg = { name: 'skSky', cmd: 'pull' };
    let n = 0;
    const hit = (o, self = ['BotAccount']) => !!scm.match(cfg, `u${n++}`, { type: 'chat', sender: '', parameters: [], ...o }, self);
    // must trigger
    assert.ok(hit({ message: 'MEMBER skSky » pull' }), 'rank + name');
    assert.ok(hit({ message: 'MEMBER skSky [🍪 COOKIE]» pull' }), 'rank + name + emoji tag, no space before »');
    assert.ok(hit({ message: '§7MEMBER §fskSky §6[🐺 SIGMA]§r» §apull' }), 'colour codes');
    assert.ok(hit({ message: '✦ SKSKY » pull' }), 'icon rank, case-insensitive');
    assert.ok(hit({ message: 'skSky » pull' }), 'no rank');
    assert.ok(hit({ type: 'raw', message: 'MEMBER skSky » pull' }), 'raw packet');
    assert.ok(hit({ type: 'system', message: 'MEMBER skSky [x]» pull' }), 'system packet');
    assert.ok(hit({ type: 'translation', message: '%s » %s', parameters: ['MEMBER skSky [🍪 COOKIE]', 'pull'] }), 'translation with parameters');
    // must NOT trigger
    assert.ok(!hit({ message: 'MEMBER Griefer » pull' }), 'other player');
    assert.ok(!hit({ message: 'MEMBER Griefer » skSky » pull' }), 'name inside the message part');
    assert.ok(!hit({ message: 'MEMBER Griefer » skSky: pull' }));
    assert.ok(!hit({ message: 'MEMBER Griefer [skSky]» pull' }), 'name only inside a tag of someone else - tag is dropped, prefix = Griefer');
    assert.ok(!hit({ message: 'MEMBER Evil skSky » pull' }), 'different player whose name merely ends with it');
    assert.ok(!hit({ message: 'MEMBER xskSky » pull' }));
    assert.ok(!hit({ message: 'MEMBER skSky » pull now' }), 'inexact command');
    assert.ok(!hit({ message: 'MEMBER skSky » Pull' }));
    assert.ok(!hit({ message: 'AFK » skSky pull' }), 'system line with »');
    assert.ok(!hit({ message: 'skSky has ordered pull' }), 'no » at all');
    assert.ok(!hit({ message: '» skSky » pull' }), 'empty prefix');
    assert.ok(!hit({ message: 'MEMBER BotAccount » pull' }, ['BotAccount']), 'bot itself');
    assert.ok(!hit({ type: 'whisper', message: 'MEMBER skSky » pull' }), 'whisper');
    assert.ok(!hit({ type: 'popup', message: 'MEMBER skSky » pull' }), 'popup');
    ok('formatted lines ("MEMBER name [tag]» msg"): rank + [tag] + colours filtered; other player / name in message or tag / inexact cmd / system lines / bot / whisper ignored');
  }

  // 9c) feet-vs-eye: bot.pos may already be eye level (Bedrock servers send eye position) - detect it, never add 1.62 twice
  {
    const scm = require('../src/sc');
    assert.deepStrictEqual([scm.eyeOf({ pos: { x: 1, y: 70, z: 2 } }).y, scm.eyeOf({ pos: { x: 1, y: 70, z: 2 } }).detected], [71.62, 'feet']);
    assert.deepStrictEqual([+scm.eyeOf({ pos: { x: 1, y: 71.62, z: 2 } }).y.toFixed(2), scm.eyeOf({ pos: { x: 1, y: 71.62, z: 2 } }).detected], [71.62, 'eye']);
    assert.strictEqual(scm.eyeOf({ pos: { x: 1, y: -59.38, z: 2 } }).detected, 'eye', 'negative y (-64 world) too');
    assert.strictEqual(scm.eyeOf({ pos: { x: 1, y: 70.5, z: 2 } }).detected, 'feet', 'slab');
    await sleep(2100);
    inst.bot1.pos = { x: 10.5, y: 65.62, z: 10.5 };                           // same bot, eye-level coordinates
    queued.length = 0;
    chat(fake, { source_name: 'skSky', message: 'pull' });
    await until(() => uses() === 1);
    assert.strictEqual(uses(), 1);
    const ai2 = aimInfo(queued, want1);
    assert.ok(ai2.frames.length >= 1, 'same aim (pitch 29.25) when pos is already eye level');
    assert.strictEqual(+clicks()[0].player_pos.y.toFixed(2), 65.62, 'player_pos = pos, not pos + 1.62');
    inst.bot1.pos = { x: 10.5, y: 64, z: 10.5 };
    ok('feet/eye detected from bot.pos: same aim + player_pos whether the server gave feet or eye coordinates');
  }

  // 9d) servers older than 1.21.80 have no player_auth_input -> aim goes out as legacy move_player (shape checked with the 1.21.50 serializer)
  {
    const scm = require('../src/sc');
    const sent2 = [];
    const old = { _isAtLeast: () => false, runtimeId: 7n, pos: { x: 1.5, y: 71.62, z: 2.5 }, rot: { pitch: 20, yaw: 90 }, client: { queue: (n, p) => sent2.push({ n, p }) } };
    scm.sendLook(old);
    assert.strictEqual(sent2.length, 1);
    assert.strictEqual(sent2[0].n, 'move_player');
    const ser50 = createSerializer('1.21.50');
    ser50.createPacketBuffer({ name: 'move_player', params: sent2[0].p });              // throws if the shape is wrong
    assert.deepStrictEqual([sent2[0].p.pitch, sent2[0].p.yaw, sent2[0].p.head_yaw, sent2[0].p.mode], [20, 90, 90, 'normal']);
    const modern = [];
    scm.sendLook({ _isAtLeast: () => true, _sendAuthInput: () => modern.push(1) });
    assert.strictEqual(modern.length, 1);
    ok('aim packet: modern servers -> player_auth_input; older than 1.21.80 -> valid legacy move_player');
  }

  // 10) too far -> honest error, no packet
  await sleep(2100);
  await set({ x: 100, y: 64, z: 100 });
  sent.length = 0;
  const b1 = uses();
  chat(fake, { source_name: 'skSky', message: 'pull' });
  await until(() => /bahut door/.test(text('C1')));
  assert.strictEqual(uses(), b1);
  assert.ok(/❌ \/sc — bot1/.test(text('C1')) && /bahut door/.test(text('C1')), text('C1'));
  ok('block out of reach (>6) -> no packet, clear error in the season channel');

  // 11) place: block is in the MAIN inventory (slot 12) -> moved to hotbar, selected, then placed against the block
  await sleep(2100);
  await set({ action: 'place', block: cobble });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(scFile, 'utf8')), [{ season: 'bot1', name: 'skSky', cmd: 'pull', action: 'place', x: 10, y: 64, z: 12, block: cobble }]);
  hooks.onQueue = (n, params) => {
    if (n === 'player_auth_input' && params.item_stack_request) {
      const rid = params.item_stack_request.request_id;
      setTimeout(() => {
        fake.emit('inventory_slot', { window_id: 'inventory', slot: 1, item: inv[12] });
        fake.emit('inventory_slot', { window_id: 'inventory', slot: 12, item: EMPTY });
        fake.emit('item_stack_response', { responses: [{ status: 'ok', request_id: rid }] });
      }, 30);
    }
  };
  queued.length = 0; sent.length = 0;
  chat(fake, { source_name: 'skSky', message: 'pull' });
  await until(() => uses() === 1);
  const names = queued.map((q) => q.name);
  assert.ok(queued.some((q) => q.name === 'player_auth_input' && q.params.item_stack_request), 'move to hotbar');
  assert.ok(names.includes('mob_equipment') && names.includes('player_hotbar'), names.join());
  const pd = clicks()[0];
  assert.strictEqual(pd.action_type, 'click_block');
  assert.deepStrictEqual(pd.block_position, { x: 10, y: 64, z: 12 });
  assert.strictEqual(pd.held_item.network_id, 9, 'the block is in the hand when placing');
  assert.ok(names.indexOf('mob_equipment') < names.indexOf('inventory_transaction'), 'equip BEFORE the click');
  assert.deepStrictEqual(encErrors, []);
  await until(() => /koi response nahi aaya/.test(text('C1')));
  assert.ok(/Cobble Block.* place kiya @ 10 64 12/.test(text('C1')), text('C1'));
  assert.ok(/koi response nahi aaya/.test(text('C1')) && /Targeted Block/.test(text('C1')), 'silent server -> explicit hint');
  ok('action:place -> block moved to hotbar, equipped, then click_block with that block in hand; confirmation names the block');

  // 12) place when the block is not in the inventory -> error, no click
  await sleep(2100);
  await set({ action: 'place', block: 'diamond_block' });
  queued.length = 0; sent.length = 0;
  chat(fake, { source_name: 'skSky', message: 'pull' });
  await until(() => /diamond_block.*nahi mila/.test(text('C1')));
  assert.strictEqual(clicks().length, 0);
  assert.ok(/❌ \/sc — bot1/.test(text('C1')) && /diamond_block.*nahi mila/.test(text('C1')), text('C1'));
  ok('place: block missing from inventory -> error, nothing sent');

  // 13) restart (REAL new process, same AUTH_DIR): back to the click config
  await sleep(2100);
  await set({});
  const child = spawnSync(process.execPath, [__filename, 'phase2'], { env: { ...process.env, AUTH_DIR: DIR }, encoding: 'utf8', timeout: 60000 });
  assert.strictEqual(child.status, 0, `${child.stdout}\n${child.stderr}`);
  console.log(child.stdout.split('\n').filter((l) => /✓/.test(l)).join('\n'));
  passed++;

  // 13b) several saved sc at once: user+cmd = one sc (same pair again = update), each fires on its own
  await set({ user: 'Bob', cmd: 'push', action: 'place', block: cobble });
  assert.ok(/saved \(season \*\*bot1\*\*\): \*\*Bob\*\* → `push`/.test(replies.at(-1)) && /Is season ke saved: 2/.test(replies.at(-1)), replies.at(-1));
  await set({ user: 'bob', cmd: 'push', action: 'click', x: 11, y: 64, z: 12 });
  assert.ok(/updated \(season \*\*bot1\*\*\): \*\*bob\*\*/.test(replies.at(-1)) && /Is season ke saved: 2/.test(replies.at(-1)), replies.at(-1));
  const saved2 = JSON.parse(fs.readFileSync(scFile, 'utf8'));
  assert.strictEqual(saved2.length, 2);
  assert.deepStrictEqual(saved2[1], { season: 'bot1', name: 'bob', cmd: 'push', action: 'click', x: 11, y: 64, z: 12 });
  const u0 = uses(); queued.length = 0;
  chat(fake, { source_name: 'skSky', message: 'pull' });
  chat(fake, { source_name: 'Bob', message: 'push' });
  await until(() => uses() === u0 + 2);
  assert.strictEqual(uses(), u0 + 2, 'both sc fire (different user+cmd do not block each other)');
  assert.deepStrictEqual(clicks().map((c) => c.block_position.x).sort(), [10, 11]);
  ok('multiple sc: same user+cmd updates instead of duplicating; each sc triggers its own action');

  // 13c) /sc del suggestions + delete by suggestion / ambiguity / all
  const dch = await auto('C1', 'sc');
  assert.ok(dch.some((c) => /skSky → pull · click @ 10 64 12/.test(c.name)) && dch.some((c) => /bob → push · click @ 11 64 12/.test(c.name)), JSON.stringify(dch));
  assert.ok(dch.some((c) => c.value === '*' && /Sabhi 2/.test(c.name)));
  assert.ok(dch.every((c) => c.value.length <= 100 && c.name.length <= 100));
  assert.strictEqual((await auto('C1', 'sc', 'BOB')).length, 1);
  await run(interaction('sc', 'C1', 'del'));
  assert.ok(/suggestion se chuno/.test(replies.at(-1)) && JSON.parse(fs.readFileSync(scFile, 'utf8')).length === 2, replies.at(-1));
  await run(interaction('sc', 'C1', 'del', { sc: 'nonsense' }));
  assert.ok(/sc nahi mila/.test(replies.at(-1)));
  const bobId = dch.find((c) => /bob → push/.test(c.name)).value;
  await run(interaction('sc', 'C1', 'del', { sc: bobId }));
  assert.ok(/delete ho gaya \(\*\*bob\*\* → `push` · click\)\. Is season me baaki 1 saved/.test(replies.at(-1)), replies.at(-1));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(scFile, 'utf8')).map((c) => c.name), ['skSky']);
  await sleep(2100);
  const u1 = uses();
  chat(fake, { source_name: 'Bob', message: 'push' });
  await sleep(60);
  assert.strictEqual(uses(), u1, 'deleted sc no longer fires');
  await set({ user: 'Bob', cmd: 'push' });
  await run(interaction('sc', 'C1', 'del', { sc: 'bob' }));                         // typed player name works when it is unique
  assert.ok(/delete ho gaya \(\*\*Bob\*\*/.test(replies.at(-1)), replies.at(-1));
  await set({ user: 'Bob', cmd: 'push' });
  await run(interaction('sc', 'C1', 'del', { sc: '*' }));
  assert.ok(/delete ho gaya/.test(replies.at(-1)) && !fs.existsSync(scFile), replies.at(-1));
  ok('/sc del: names suggested ("user → cmd · action @ xyz", + "Sabhi"), delete by suggestion / unique player name / all, asks to choose when several, deleted sc stops firing');

  // 13d) /sc run: same action ONCE, nothing saved (chest / spawner access)
  await set({});
  const fileBefore = fs.readFileSync(scFile, 'utf8');
  queued.length = 0; sent.length = 0;
  const u2 = uses();
  await run(interaction('sc', 'C1', 'run', { action: 'click', x: 12, y: 64, z: 12 }));
  assert.ok(/▶️ \*\*bot1\*\* — right-click @ 12 64 12 \(ek baar, save nahi hoga\)/.test(replies.at(-1)), replies.at(-1));
  await until(() => uses() === u2 + 1);
  assert.strictEqual(uses(), u2 + 1);
  assert.strictEqual(clicks()[0].action_type, 'click_block');
  assert.deepStrictEqual(clicks()[0].block_position, { x: 12, y: 64, z: 12 });
  inst.bot1.emit('containerOpen', { windowType: 'chest', windowId: 3 });           // server opened the chest
  await until(() => /GUI khula/.test(text('C1')));
  assert.ok(/⚡ \/sc run — bot1/.test(text('C1')) && /GUI khula \(`chest`\)/.test(text('C1')) && /\*\*\/sc run\*\* → right-click kiya @ 12 64 12/.test(text('C1')), text('C1'));
  assert.strictEqual(fs.readFileSync(scFile, 'utf8'), fileBefore, 'run must not touch sc.json');
  await run(interaction('sc', 'C1', 'run', { action: 'place', x: 12, y: 64, z: 12 }));
  assert.ok(/`block` chahiye/.test(replies.at(-1)));
  inst.bot1.connected = false;
  await run(interaction('sc', 'C1', 'run', { action: 'click', x: 12, y: 64, z: 12 }));
  assert.ok(/abhi online nahi/.test(replies.at(-1)));
  inst.bot1.connected = true;
  ok('/sc run: one-time click_block, container-open reported, sc.json untouched; invalid / offline rejected');
  await run(interaction('sc', 'C1', 'del', { sc: '*' }));

  // 13e) SEASON-WISE: an sc saved in bot1's channel must never fire on bot2 (and vice versa)
  mkChannel('C2');
  await run(interaction('newseason', 'C2', null, { name: 'bot2' }));
  const b2 = connect(inst.bot2);
  const setIn = (ch, o) => run(interaction('sc', ch, 'set', { user: 'skSky', cmd: 'pull', action: 'click', x: 10, y: 64, z: 12, ...o }));
  await setIn('C1', {});
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(scFile, 'utf8')).map((c) => c.season), ['bot1']);
  queued.length = 0; b2.queued.length = 0; sent.length = 0;
  chat(fake, { source_name: 'skSky', message: 'pull' });          // the same game chat line reaches BOTH bots
  chat(b2.fake, { source_name: 'skSky', message: 'pull' });
  await until(() => /⚡ \/sc — bot1/.test(text('C1')));
  await sleep(400);
  assert.strictEqual(uses(), 1, 'bot1 runs its own sc');
  assert.strictEqual(b2.uses(), 0, 'bot2 must NOT run bot1\'s sc');
  assert.ok(/⚡ \/sc — bot1/.test(text('C1')) && !/\/sc/.test(text('C2')), `C2 must stay silent: ${text('C2')}`);
  await setIn('C2', { x: 11 });                                    // same user+cmd in bot2's channel = a separate sc
  assert.ok(/saved \(season \*\*bot2\*\*\)/.test(replies.at(-1)) && /Sirf \*\*bot2\*\* bot/.test(replies.at(-1)), replies.at(-1));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(scFile, 'utf8')).map((c) => `${c.season}:${c.x}`), ['bot1:10', 'bot2:11']);
  await sleep(2100);
  queued.length = 0; b2.queued.length = 0;
  chat(fake, { source_name: 'skSky', message: 'pull' });
  chat(b2.fake, { source_name: 'skSky', message: 'pull' });
  await until(() => uses() >= 1 && b2.uses() >= 1);
  const click1 = queued.filter((q) => q.name === 'inventory_transaction').map((q) => q.params.transaction.transaction_data.block_position.x);
  const click2 = b2.queued.filter((q) => q.name === 'inventory_transaction').map((q) => q.params.transaction.transaction_data.block_position.x);
  assert.deepStrictEqual([click1, click2], [[10], [11]], 'each bot clicks its own coordinates');
  const d1 = await auto('C1', 'sc'); const d2 = await auto('C2', 'sc');
  assert.deepStrictEqual([d1.length, d2.length], [1, 1], 'del suggestions: only this season\'s sc (no "Sabhi" for a single one)');
  assert.ok(/@ 10 64 12/.test(d1[0].name) && /@ 11 64 12/.test(d2[0].name));
  await run(interaction('sc', 'C1', 'del', { sc: '*' }));                                // bot1's only
  assert.ok(/\*\*bot1\*\*: `\/sc` delete ho gaya/.test(replies.at(-1)), replies.at(-1));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(scFile, 'utf8')).map((c) => c.season), ['bot2'], 'bot2\'s sc untouched');
  await run(interaction('sc', 'C1', 'del'));
  assert.ok(/\*\*bot1\*\* me koi `\/sc` saved nahi/.test(replies.at(-1)) && /Doosre seasons me 1 saved/.test(replies.at(-1)), replies.at(-1));
  await sleep(2100);
  queued.length = 0; b2.queued.length = 0;
  chat(fake, { source_name: 'skSky', message: 'pull' });
  chat(b2.fake, { source_name: 'skSky', message: 'pull' });
  await until(() => b2.uses() >= 1);
  await sleep(300);
  assert.deepStrictEqual([uses(), b2.uses()], [0, 1], 'after deleting bot1\'s sc only bot2 still fires');
  await run(interaction('sc', 'C9', 'set', { user: 'x', cmd: 'y', action: 'click', x: 1, y: 2, z: 3 }));      // channel without a season, 2 bots exist
  assert.ok(/season ke channel me chalao/.test(replies.at(-1)), replies.at(-1));
  await run(interaction('sc', 'C2', 'del', { sc: '*' }));
  assert.ok(!fs.existsSync(scFile));
  ok('season-wise sc: saved in bot1\'s channel -> only bot1 fires (bot2 silent, own coordinates for the same user+cmd), suggestions/delete limited to the channel\'s season, set from a non-season channel rejected');

  // 13f) AIM-CLICK: x y z empty -> click the block the bot is looking at (probe along the look ray with an EMPTY hand)
  {
    const scm = require('../src/sc');
    // ray maths: eye (10.5, 65.62, 10.5)
    const eye0 = { x: 10.5, y: 65.62, z: 10.5 };
    const rz = scm.rayVoxels(eye0, 0, 0);                                         // yaw 0 = looking +z
    assert.deepStrictEqual(rz.map((v) => [v.x, v.y, v.z, v.face]), [[10, 65, 11, 2], [10, 65, 12, 2], [10, 65, 13, 2], [10, 65, 14, 2], [10, 65, 15, 2]]);
    assert.deepStrictEqual(rz[0].click, { x: 0.5 + 0 * 0, y: rz[0].click.y, z: 0 }, 'entry face snapped (z=0)');
    assert.deepStrictEqual(scm.rayVoxels(eye0, 90, 0).slice(0, 2).map((v) => [v.x, v.y, v.z, v.face]), [[9, 65, 10, 5], [8, 65, 10, 5]], 'yaw 90 = looking -x, enters through the east face');
    assert.deepStrictEqual(scm.rayVoxels(eye0, 0, 90).slice(0, 2).map((v) => [v.x, v.y, v.z, v.face]), [[10, 64, 10, 1], [10, 63, 10, 1]], 'pitch 90 = looking down, enters through the top face');
    assert.deepStrictEqual(scm.rayVoxels(eye0, 0, 0, 2).length, 2, 'maxDist respected');

    await sleep(2100);
    await setIn('C1', { x: null, y: null, z: null });
    assert.ok(/saved \(season \*\*bot1\*\*\).*jahan bot dekh raha hai/.test(replies.at(-1)), replies.at(-1));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(scFile, 'utf8')), [{ season: 'bot1', name: 'skSky', cmd: 'pull', action: 'click' }], 'no x y z in the JSON');
    const dch2 = await auto('C1', 'sc');
    assert.ok(/skSky → pull · click @ aim/.test(dch2[0].name), dch2[0].name);

    const hotbarInv = (n) => Array.from({ length: 36 }, (_, i) => (i < n ? item(7 + i, `§bItem${i}`) : EMPTY));
    const reset = () => {
      fake.emit('inventory_content', { window_id: 'inventory', input: hotbarInv(1), container: { container_id: 'hotbar_and_inventory' } });   // only slot 0 filled
      inst.bot1.inventory.heldSlot = 0; inst.bot1.pos = { x: 10.5, y: 64, z: 10.5 }; inst.bot1.rot = { yaw: 0, pitch: 0 };
      queued.length = 0; sent.length = 0;
    };
    const probes = () => clicks().map((c) => c.block_position.z);

    // (a) the 3rd block responds -> stops there; hand was emptied (slot 1) and restored (slot 0)
    reset();
    hooks.onQueue = (n, params) => {
      if (n === 'inventory_transaction' && params.transaction.transaction_data.action_type === 'click_block' && params.transaction.transaction_data.block_position.z === 13) {
        setTimeout(() => fake.emit('update_block', { position: { x: 10, y: 65, z: 13 }, block_runtime_id: 5, flags: 3, layer: 0 }), 30);
      }
    };
    chat(fake, { source_name: 'skSky', message: 'pull' });
    await until(() => probes().length >= 3 && inst.bot1.inventory.heldSlot === 0 && queued.filter((q) => q.name === 'mob_equipment').length >= 2);
    assert.deepStrictEqual(probes(), [11, 12, 13], 'probes front to back and stops at the first block that answers');
    assert.ok(clicks().every((c) => c.held_item.network_id === 0), 'empty hand for every probe');
    assert.strictEqual(clicks()[0].face, 2);
    assert.deepStrictEqual(queued.filter((q) => q.name === 'mob_equipment').map((q) => q.params.selected_slot), [1, 0], 'empty slot 1 selected, then slot 0 restored');
    assert.strictEqual(inst.bot1.inventory.heldSlot, 0);
    assert.deepStrictEqual(encErrors, []);
    await until(() => /aim se mila, 3 try/.test(text('C1')));
    assert.ok(/right-click kiya @ 10 65 13 \(aim se mila, 3 try\)/.test(text('C1')) && /block update ×1 ✅/.test(text('C1')), text('C1'));

    // (b) nothing answers -> every block in reach tried (5), clear error, hand restored
    await sleep(2100);
    reset(); hooks.onQueue = () => {};
    chat(fake, { source_name: 'skSky', message: 'pull' });
    await until(() => probes().length >= 5 && inst.bot1.inventory.heldSlot === 0);
    assert.deepStrictEqual(probes(), [11, 12, 13, 14, 15]);
    assert.strictEqual(inst.bot1.inventory.heldSlot, 0);
    await until(() => /5 blocks try kiye/.test(text('C1')));
    assert.ok(/❌ \/sc — bot1/.test(text('C1')) && /5 blocks try kiye\) kisi ne response nahi diya/.test(text('C1')) && /tpahere/.test(text('C1')), text('C1'));

    // (c) hotbar completely full -> refuse (never click with an item in hand)
    await sleep(2100);
    reset();
    fake.emit('inventory_content', { window_id: 'inventory', input: Array.from({ length: 36 }, (_, i) => item(20 + i, `§bX${i}`)), container: { container_id: 'hotbar_and_inventory' } });
    chat(fake, { source_name: 'skSky', message: 'pull' });
    await until(() => /hotbar me ek slot khali rakho/.test(text('C1')));
    assert.strictEqual(clicks().length, 0);
    assert.ok(/hotbar me ek slot khali rakho/.test(text('C1')), text('C1'));

    // (d) /sc run with no coordinates = same aim-click, once, nothing saved
    reset();
    const before2 = fs.readFileSync(scFile, 'utf8');
    hooks.onQueue = (n, params) => {
      if (n === 'inventory_transaction' && params.transaction.transaction_data.block_position.z === 12) {
        setTimeout(() => fake.emit('level_sound_event', { sound_id: 1, position: { x: 10.5, y: 65.5, z: 12.5 } }), 30);
      }
    };
    await run(interaction('sc', 'C1', 'run', { action: 'click' }));
    assert.ok(/jahan bot dekh raha hai/.test(replies.at(-1)), replies.at(-1));
    await until(() => probes().length >= 2);
    assert.deepStrictEqual(probes(), [11, 12]);
    await until(() => /aim se mila, 2 try/.test(text('C1')));
    assert.ok(/\/sc run — bot1/.test(text('C1')) && /right-click kiya @ 10 65 12 \(aim se mila, 2 try\)/.test(text('C1')) && /sound ×1/.test(text('C1')), text('C1'));
    assert.strictEqual(fs.readFileSync(scFile, 'utf8'), before2);
    // (e) REAL server: khali hawa pe bhi "block update" (resync, layer 0+1, padosi ke saath) aata hai.
    //     Hawa ko target nahi maanna - asli block (alag id) tak jana, chahe sound na aaye.
    const AIR = 100; const SOLID = 777;
    const upd = (x, y, z, id, layer = 0) => fake.emit('update_block', { position: { x, y, z }, block_runtime_id: id, flags: 3, layer });
    const resyncServer = (solidZ, { sound = false, solidId = SOLID } = {}) => {
      hooks.onQueue = (n, params) => {
        const d = params.transaction?.transaction_data;
        if (n !== 'inventory_transaction' || d?.action_type !== 'click_block') return;
        const z = d.block_position.z;
        setTimeout(() => {
          const id = solidZ !== null && z >= solidZ ? solidId : AIR;
          upd(10, 65, z, id, 0); upd(10, 65, z, AIR, 1); upd(10, 65, z - 1, AIR, 0);          // clicked (2 layers) + pichla voxel
          if (sound && z === solidZ) fake.emit('level_sound_event', { sound_id: 1, position: { x: 10.5, y: 65.5, z: z + 0.5 } });
        }, 20);
      };
    };
    await sleep(2100);
    reset(); resyncServer(13);
    chat(fake, { source_name: 'skSky', message: 'pull' });
    await until(() => /aim se mila/.test(text('C1')) && inst.bot1.inventory.heldSlot === 0);
    assert.deepStrictEqual(probes(), [11, 12, 13], 'air resyncs (block update x2) are skipped; stops at the first real block');
    assert.ok(/right-click kiya @ 10 65 13 \(aim se mila, 3 try\)/.test(text('C1')) && /block update ×2 ✅/.test(text('C1')), text('C1'));

    await sleep(2100);                                                         // (f) hawa hi hawa -> jhootha success nahi, saaf error
    reset(); resyncServer(null);
    chat(fake, { source_name: 'skSky', message: 'pull' });
    await until(() => probes().length >= 5 && /koi asli block nahi mila/.test(text('C1')));
    assert.deepStrictEqual(probes(), [11, 12, 13, 14, 15]);
    assert.ok(/❌ \/sc — bot1/.test(text('C1')) && !/right-click kiya @ 10 65 11/.test(text('C1')), text('C1'));

    await sleep(2100);                                                         // (g) bot deewar se chipka: pehla voxel hi block
    reset(); resyncServer(11);
    chat(fake, { source_name: 'skSky', message: 'pull' });
    await until(() => /aim se mila, 1 try/.test(text('C1')));
    assert.deepStrictEqual(probes(), [11], 'first voxel is solid (its id differs from the air behind it) -> accepted at once');

    await sleep(2100);                                                         // (h) sound = pakka saboot (lever/button)
    reset(); resyncServer(13, { sound: true, solidId: AIR });                  // id same, par awaaz aayi
    chat(fake, { source_name: 'skSky', message: 'pull' });
    await until(() => /aim se mila, 3 try/.test(text('C1')));
    assert.deepStrictEqual(probes(), [11, 12, 13]);
    assert.ok(/sound ×1/.test(text('C1')), text('C1'));

    hooks.onQueue = () => {};
    await run(interaction('sc', 'C1', 'del', { sc: '*' }));
    ok('aim-click (x y z empty): probes along the look ray with an empty hand, skips air resync (block update on empty space), stops at the first real block / sound, restores the hand slot; no response / all air / full hotbar -> clear errors; /sc run works the same and saves nothing');
  }

  // 14) old-format sc.json (name+cmd only) is ignored, not crashed on; /sc del still removes it
  fs.writeFileSync(scFile, JSON.stringify({ name: 'skSky', cmd: 'pull' }));
  assert.deepStrictEqual(require('../src/sc').loadAll(), []);
  await run(interaction('sc', 'C1', 'del'));
  assert.ok(/kharab `\/sc` file hata di/.test(replies.at(-1)) && !fs.existsSync(scFile), replies.at(-1));
  await set({});

  // 15) /sc del -> file gone, confirmation, trigger dead; second del says nothing saved
  await run(interaction('sc', 'C1', 'del'));
  assert.ok(/delete ho gaya \(\*\*skSky\*\* → `pull` · click\)/.test(replies.at(-1)), replies.at(-1));
  assert.ok(!fs.existsSync(scFile));
  const b3 = uses();
  await sleep(2100);
  chat(fake, { source_name: 'skSky', message: 'pull' });
  await sleep(60);
  assert.strictEqual(uses(), b3);
  await run(interaction('sc', 'C1', 'del'));
  assert.ok(/saved nahi/.test(replies.at(-1)));
  ok('old-format file ignored safely; /sc del: JSON deleted + confirmation, trigger stops, second del says nothing is saved');

  console.log(`\n${passed} checks passed`);
  fs.rmSync(DIR, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
