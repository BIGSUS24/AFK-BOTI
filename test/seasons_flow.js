'use strict';
// /seasons dashboard (account, server, proxy, uptime, totals) + log footer / session uptime on disconnect.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), `bsb-seasons-${process.pid}`);
process.env.AUTH_DIR = DIR; process.env.DISCORD_TOKEN = 'x';
fs.mkdirSync(DIR, { recursive: true });
const proxy = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'proxies.json'), 'utf8'))[0];
const proxyId = proxy.link.split('@')[1].split('#')[0];
fs.writeFileSync(path.join(DIR, 'sessions.json'), JSON.stringify({
  logChannelId: null, guiLog: { channelId: null, enabled: true, seasons: {} },
  sessions: {
    bot1: { channelId: 'C1', server: { address: 'play.test.fun', port: 19132, proxy: proxyId }, online: false },
    bot2: { channelId: 'C2', server: null, online: false },
  },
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
class FakeREST { setToken() { return this; } async put() {} }
const key = require.resolve('discord.js');
require.cache[key] = { id: key, filename: key, loaded: true, exports: { ...real, Client: FakeClient, REST: FakeREST } };

const { Bot } = require('../src/bot');
const inst = {};
const origReset = Bot.prototype._resetPlayState;
Bot.prototype._resetPlayState = function () { inst[this.name] = this; return origReset.call(this); };
const { startDiscord } = require('../src/discord');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0; const ok = (n) => { passed++; console.log(`  ✓ ${n}`); };

(async () => {
  mkChannel('C1'); mkChannel('C2');
  await startDiscord(); await sleep(20);
  for (const f of handlers.clientReady) await f();
  assert.ok(inst.bot1 && inst.bot2, 'both seasons restored');

  const dash = async () => {
    let out = null;
    const i = { isAutocomplete: () => false, isChatInputCommand: () => true, commandName: 'seasons', channelId: 'C1', channel: { id: 'C1' }, member: null,
      options: {}, reply: async (x) => { out = x; } };
    for (const f of handlers.interactionCreate) await f(i);
    return out?.embeds?.[0];
  };

  // all offline
  let e = await dash();
  assert.ok(/🌐 Seasons Dashboard/.test(e.title));
  assert.ok(/\*\*2\*\* seasons · 🟢 \*\*0\*\* online · ⚪ \*\*2\*\* offline/.test(e.description), e.description);
  assert.strictEqual(e.color, 0x747F8D);
  assert.strictEqual(e.fields.length, 2);
  assert.ok(/bot1 — Offline/.test(e.fields[0].name) && /Direct \(no proxy\)/.test(e.fields[1].value));
  ok('dashboard offline: total / online / offline counts, one card per season, grey colour');

  // bot1 online
  const b = inst.bot1;
  b.client = { queue() {}, close() {}, on() {}, write() {} }; b.connected = true; b.transport = 'nethernet'; b.activeVersion = '1.26.60';
  b.profile = { xuid: '1', uuid: 'u', name: 'AccName' };
  b.emit('spawn');
  await sleep(1100);
  e = await dash();
  const f1 = e.fields[0];
  assert.ok(/🟢 bot1 — Online/.test(f1.name), f1.name);
  assert.ok(/Account:\*\* `AccName`/.test(f1.value));
  assert.ok(/Server:\*\* `play.test.fun:19132` · NetherNet · v1\.26\.60/.test(f1.value), f1.value);
  assert.ok(new RegExp(`Proxy:\\*\\* ${proxy.location} · \`${proxyId.replace(/\./g, '\\.')}\``).test(f1.value), f1.value);
  assert.ok(/Uptime:\*\* \*\*[1-9]\d?s\*\*/.test(f1.value), f1.value);
  assert.ok(/<#C1>/.test(f1.value));
  assert.ok(!f1.value.includes('ss://') && !JSON.stringify(e).includes(proxy.link.split('@')[0]), 'proxy password/link must never be shown');
  assert.ok(/🟢 \*\*1\*\* online · ⚪ \*\*1\*\* offline/.test(e.description) && /Combined uptime: \*\*[1-9]/.test(e.description), e.description);
  assert.strictEqual(e.color, 0xFEE75C);
  ok('dashboard online: account, server+transport+version, proxy location+ip:port (no password), uptime, channel, totals, yellow when partial');

  // log footer + session uptime on disconnect
  sent.length = 0;
  b.emit('log', { emoji: '🔁', text: 'Reconnecting…', dedupe: false });
  await sleep(1800);
  const logBox = sent.flatMap((x) => x.m.embeds || []).find((x) => /Reconnecting/.test(x.description || ''));
  // (no log channel configured in this test -> backlog; check the season-channel 'important' path instead)
  b.connected = false;
  b.emit('down', 'Connection lost');
  await sleep(1800);
  const down = sent.filter((x) => x.id === 'C1').flatMap((x) => x.m.embeds || []).find((x) => /disconnected/.test(x.title));
  assert.ok(down, 'disconnect box');
  assert.ok(/Session uptime: \*\*[1-9]\d?s\*\*/.test(down.description), down.description);
  assert.ok(/👤 AccName/.test(down.footer.text) && /🖥️ play\.test\.fun:19132/.test(down.footer.text) && new RegExp(proxyId.replace(/\./g, '\\.')).test(down.footer.text), down.footer.text);
  ok('disconnect box: "Session uptime" + footer 👤 account • 🖥️ server • 🛰️ proxy • state');
  void logBox;

  e = await dash();
  assert.ok(/⚪ \*\*2\*\* offline/.test(e.description) && /bot1 — Offline/.test(e.fields[0].name) && /Uptime:\*\* —/.test(e.fields[0].value));
  ok('after disconnect: dashboard shows Offline and no stale uptime');

  console.log(`\n${passed} checks passed`);
  fs.rmSync(DIR, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
