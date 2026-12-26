'use strict';
// GUI open -> slot-name buttons in the bot channel (click = /guiclick). Fake client; every packet the bot queues is
// encoded with the REAL bedrock-protocol 1.26.60 serializer, so a wrong packet shape fails here.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

process.env.AUTH_DIR = path.join(os.tmpdir(), `bsb-guipanel-${process.pid}`);
process.env.DISCORD_TOKEN = 'x';
fs.mkdirSync(process.env.AUTH_DIR, { recursive: true });

const real = require('discord.js');
const handlers = {}; const channels = new Map(); const sent = [];
const mkChannel = (id) => { const c = { id, send: async (m) => { sent.push({ id, m }); return {}; } }; channels.set(id, c); return c; };
class FakeClient {
  constructor() { this.user = { tag: 't' }; this.application = { id: '1' }; this.guilds = { cache: new Map() }; this.channels = { cache: new Map(), fetch: async (id) => channels.get(id) }; }
  on(e, f) { (handlers[e] ||= []).push(f); return this; }
  once(e, f) { return this.on(e, f); }
  async login() {}
}
class FakeREST { setToken() { return this; } async put() {} }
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
const flat = (m) => (typeof m === 'string' ? m : [m.content, ...(m.embeds || []).map((e) => [e.title, e.description, ...(e.fields || []).map((f) => `${f.name}: ${f.value}`)].filter(Boolean).join('\n'))].filter(Boolean).join('\n'));
const text = (id) => sent.filter((s) => s.id === id).map((s) => flat(s.m)).join('\n');
let passed = 0; const ok = (n) => { passed++; console.log(`  ✓ ${n}`); };

// ── items (schema-valid, decoded shape) ──
const item = (nid, name, count = 1, stack = 7) => ({
  network_id: nid, count, metadata: 0, has_stack_id: 1, stack_id: stack, block_runtime_id: 0,
  extra: { has_nbt: name ? 1 : 0, nbt: name ? { version: 1, nbt: { type: 'compound', name: '', value: { display: { type: 'compound', value: { Name: { type: 'string', value: name } } } } } } : undefined, can_place_on: [], can_destroy: [] },
});
const EMPTY = { network_id: 0 };

// ── discord fakes ──
const replies = []; const followUps = [];
const interaction = (commandName, channelId, opts = {}) => {
  const i = {
    isAutocomplete: () => false, isChatInputCommand: () => true, commandName, channelId, channel: { id: channelId }, member: null,
    replied: false, deferred: false,
    options: { getString: require('./strictopts')(opts), getInteger: require('./strictopts')(opts), getBoolean: (n) => opts[n] ?? null, getChannel: () => null },
    reply: async (x) => { i.replied = true; replies.push(require('./unbox')(x)); },
    deferReply: async () => { i.deferred = true; },
    editReply: async (x) => { replies.push(require('./unbox')(x)); },
    followUp: async (x) => { followUps.push(require('./unbox')(x)); },
  };
  return i;
};
const auto = (commandName, channelId, focusedValue, opts = {}) => {
  let out = null;
  return {
    isAutocomplete: () => true, commandName, channelId, options: { getFocused: () => ({ name: 'slot', value: focusedValue }), getString: (n) => opts[n] ?? null },
    respond: async (c) => { out = c; }, get out() { return out; },
  };
};
const run = async (i) => { for (const f of handlers.interactionCreate) await f(i); await sleep(30); };

const comp = (m) => (m.components || []).map((r) => (r.toJSON ? r.toJSON() : r)).flatMap((r) => r.components);
const panels = (id) => sent.filter((s) => s.id === id && s.m.components?.length);
const boxText = (m) => (m.embeds || []).map((e) => `${e.title}\n${e.description}`).join('\n');
/** A button / select interaction. */
const press = async (customId, { values = null, channelId = 'C1', role = true } = {}) => {
  const out = [];
  const i = {
    isAutocomplete: () => false, isChatInputCommand: () => false, isButton: () => !values, isStringSelectMenu: () => !!values, isModalSubmit: () => false,
    customId, values, channelId, channel: { id: channelId }, member: null, replied: false, deferred: false,
    reply: async (x) => { out.push(['reply', require('./unbox')(x), x.flags]); }, deferReply: async () => { out.push(['defer']); },
    editReply: async (x) => { out.push(['edit', require('./unbox')(x), x]); }, followUp: async (x) => { out.push(['follow', require('./unbox')(x)]); }, update: async (x) => { out.push(['update', x]); },
  };
  for (const f of handlers.interactionCreate) await f(i);
  await sleep(60);
  return out;
};

(async () => {
  mkChannel('C1'); mkChannel('GL');
  await startDiscord(); await sleep(20);
  for (const f of handlers.clientReady) await f();
  await run(interaction('newseason', 'C1', { name: 'bot1' }));
  await run(interaction('setguilog', 'GL'));

  const bot = inst.bot1;
  const fake = new EventEmitter();
  const queued = []; const encErrors = []; let onQueue = () => {};
  fake.username = 'bot1';
  fake.queue = (name, params) => {
    queued.push({ name, params });
    try { ser.createPacketBuffer({ name, params }); } catch (e) { encErrors.push(`${name}: ${e.message.slice(0, 160)}`); }
    onQueue(name, params);
  };
  fake.close = () => {}; fake.write = () => {};
  bot.client = fake; bot.connected = true; bot.activeVersion = '1.26.60'; bot.runtimeId = 1n;
  bot._wireEvents();
  fake.emit('inventory_content', { window_id: 'inventory', input: Array.from({ length: 36 }, () => EMPTY), container: { container_id: 'hotbar_and_inventory' } });
  onQueue = (name, params) => {
    if (name === 'item_stack_request') setTimeout(() => fake.emit('item_stack_response', { responses: [{ status: 'ok', request_id: params.requests[0].request_id }] }), 20);
  };

  const layout = (named, win = 3) => {
    const g = Array.from({ length: 54 }, () => EMPTY);
    named.forEach(([slot, nm, id]) => { g[slot] = item(id, nm, 1, 100 + slot); });
    return g;
  };
  const open = (named, win = 3) => {
    fake.emit('container_open', { window_id: win, window_type: 'container', runtime_entity_id: 0n, coordinates: { x: 0, y: 0, z: 0 } });
    fake.emit('inventory_content', { window_id: win, input: layout(named), container: { container_id: 'container' } });
  };
  const close = (win = 3) => fake.emit('container_close', { window_id: win, window_type: 'container', server: true });

  // 1) GUI open -> bot channel gets the old line + a button panel; the GUI log box is untouched (no buttons)
  open([[13, '§a✨ Sell All', 21], [22, '§c❌ Close', 22], [4, '§r ', 31]]);
  await sleep(1800);
  const p1 = panels('C1');
  assert.strictEqual(p1.length, 1, 'one panel in the bot channel');
  const b1 = comp(p1[0].m);
  assert.deepStrictEqual(b1.map((b) => [b.label, b.custom_id]), [['13: Sell All', 'gc:bot1:3:13'], ['22: Close', 'gc:bot1:3:22']], 'one button per NAMED slot, label = slot + clean name');
  assert.strictEqual(p1[0].m.embeds[0].title, '🪟 GUI', 'buttons are on the blue GUI box itself');
  assert.ok(/GUI opened — slots <#GL> me dekho/.test(boxText(p1[0].m)) && /bot1/.test(boxText(p1[0].m)) && /click karo/.test(boxText(p1[0].m)), boxText(p1[0].m));
  assert.strictEqual(p1[0].m.embeds[0].color, 0x5865F2, 'blue');
  assert.strictEqual(sent.filter((x) => x.id === 'C1' && /GUI opened/.test(JSON.stringify(x.m))).length, 1, 'ONE message: no separate line + panel');
  assert.strictEqual(panels('GL').length, 0, 'GUI log message has no buttons (untouched)');
  assert.ok(/Slot \*\*13\*\*: Sell All/.test(text('GL')));
  ok('GUI open: ONE blue box ("GUI opened — slots <#log> me dekho") carries the buttons; GUI log box unchanged');

  // 2) press a button -> that slot is clicked (take -> cursor), result in the channel
  queued.length = 0;
  let out = await press('gc:bot1:3:13');
  const req = queued.find((q) => q.name === 'item_stack_request')?.params.requests[0];
  assert.ok(req && req.actions[0].type_id === 'take' && req.actions[0].source.slot === 13 && req.actions[0].source.stack_id === 113, 'slot 13 clicked');
  assert.ok(out.some((o) => o[0] === 'edit' && /✅ \*\*bot1\*\*: clicked slot \*\*13\*\* \("Sell All"\)/.test(o[1])), JSON.stringify(out));
  assert.deepStrictEqual(encErrors, [], 'packets encode');
  const rawEdit = out.find((o) => o[0] === 'edit')[2];
  assert.strictEqual(rawEdit.embeds[0].title, '✅ /guiclick', 'result box is titled /guiclick, not /sync');
  ok('button press = /guiclick on that slot (same click code), reply shows the slot name');

  // 3) stale: GUI closed / different window
  close();
  out = await press('gc:bot1:3:13');
  assert.ok(out[0][0] === 'reply' && /ye GUI ab khula nahi/.test(out[0][1]) && out[0][2] !== undefined, JSON.stringify(out));
  open([[13, 'Sell All', 21]], 7);
  queued.length = 0;
  out = await press('gc:bot1:3:13');
  assert.ok(/ye GUI ab khula nahi/.test(out[0][1]) && !queued.some((q) => q.name === 'item_stack_request'), 'old window buttons do nothing');
  ok('old buttons (GUI closed or a different window) never click - private "GUI ab khula nahi"');
  close(7);

  // 5) GUI changes after a click -> new card + new button panel
  sent.length = 0;
  open([[1, 'Page One', 41], [2, 'Next', 42]], 9);
  await sleep(1800);
  sent.length = 0;
  queued.length = 0;
  onQueue = (name, params) => {
    if (name === 'item_stack_request') setTimeout(() => {
      fake.emit('item_stack_response', { responses: [{ status: 'ok', request_id: params.requests[0].request_id }] });
      fake.emit('inventory_content', { window_id: 9, input: layout([[5, 'Page Two', 51], [6, 'Back', 52]]), container: { container_id: 'container' } });
    }, 20);
  };
  out = await press('gc:bot1:9:2');
  await sleep(2200);
  const p2 = panels('C1');
  assert.ok(p2.length === 1 && comp(p2[0].m).map((b) => b.custom_id).join() === 'gc:bot1:9:5,gc:bot1:9:6', JSON.stringify(sent.map((s) => [s.id, s.m.content])));
  assert.ok(/GUI badla/.test(boxText(p2[0].m)) && p2[0].m.embeds[0].title === '🪟 GUI');
  ok('click that changes the GUI -> fresh buttons for the new page');
  close(9);

  // 6) more than 25 named slots -> select menus (25 options each), same click
  const many = Array.from({ length: 30 }, (_, k) => [k, `Item ${k}`, 60 + k]);
  sent.length = 0;
  open(many, 11);
  await sleep(1800);
  const p3 = panels('C1');
  const sel = comp(p3[0].m);
  assert.ok(sel.length === 2 && sel.every((c) => /^gcs:bot1:11:/.test(c.custom_id)), JSON.stringify(sel.map((c) => c.custom_id)));
  assert.deepStrictEqual(sel.map((c) => c.options.length), [25, 5]);
  assert.strictEqual(sel[1].options[0].value, '25');
  queued.length = 0;
  onQueue = (name, params) => { if (name === 'item_stack_request') setTimeout(() => fake.emit('item_stack_response', { responses: [{ status: 'ok', request_id: params.requests[0].request_id }] }), 20); };
  out = await press('gcs:bot1:11:1', { values: ['27'] });
  assert.ok(queued.find((q) => q.name === 'item_stack_request').params.requests[0].actions[0].source.slot === 27);
  ok('> 25 named slots: select menus (25 per menu), picking one clicks that slot');
  close(11);

  // 7) offline / season gone
  open([[13, 'Sell All', 21]], 12);
  await sleep(100);
  bot.connected = false;
  out = await press('gc:bot1:12:13');
  assert.ok(/online nahi/.test(out[0][1]), JSON.stringify(out));
  bot.connected = true;
  out = await press('gc:nope:12:13');
  assert.ok(/ab nahi hai/.test(out[0][1]));
  ok('offline bot / removed season -> clear private message');

  // 7b) /onjoin (or macro) running -> no buttons on the GUI box, clicks refused; old behaviour (plain line) stays
  const oj = require('../src/onjoin');
  oj.add('bot1', { cmd: '/x', time: 3 });
  close(12); await sleep(1800);                                    // earlier outbox flushed
  bot.emit('spawn');                                              // /onjoin starts (waits 3s before its step)
  await sleep(150);
  sent.length = 0;
  open([[13, 'Sell All', 21]], 14);
  await sleep(1800);
  assert.strictEqual(panels('C1').length, 0, 'no buttons while /onjoin runs');
  assert.ok(/GUI opened — slots <#GL> me dekho/.test(text('C1')), 'plain blue line still shown');
  queued.length = 0;
  out = await press('gc:bot1:14:13');
  assert.ok(/onjoin.*chal raha/.test(out[0][1]) && !queued.some((q) => q.name === 'item_stack_request'), JSON.stringify(out));
  await sleep(3300);                                              // /onjoin step finishes
  oj.remove('bot1', '*');
  close(14); sent.length = 0;
  open([[13, 'Sell All', 21]], 15);
  await sleep(1800);
  assert.strictEqual(panels('C1').length, 1, 'buttons are back once /onjoin is done');
  ok('/onjoin running: no buttons, click refused (no clash); after it finishes buttons work again');
  close(15);


  console.log(`\nguipanel_flow: ${passed} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
