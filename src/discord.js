'use strict';

/**
 * discord.js - ONE Discord bot controlling any number of Minecraft bots ("seasons").
 *
 *   /newseason name        create a bot and bind it to THIS channel
 *   /login [name]          Microsoft login only (no server) - links this channel to the season
 *   /join address [port]   join a server (RakNet <-> NetherNet smart switch, 3 cycles)
 *   /leave                 leave the server
 *   /setlogchannel         this channel gets logs (Microsoft login links, transport swaps, errors)
 *   /guiclick action slot   GUI slot click / inventory item use
 *   /setguilog             all seasons' GUI info -> this channel;  /guilog on|off  toggles it
 *   /refresh               bot mar gaya to respawn, GUI khula ho to close
 *   /removeseason name     delete a season (stops the bot)
 *   /seasons               dashboard: har season ka account, server, proxy, uptime + totals
 *   /sc set user cmd action x y z [block]   saved player jab game chat me exactly `cmd` bheje to bot block pe right-click
 *                          (lever/door/trapdoor) ya inventory ka block place kare (sc.js)
 *   /sc run action x y z [block]   wahi action ABHI ek baar (chest/spawner access) - JSON me save nahi
 *   /sc del [sc]           saved sc delete (naam suggest hote hain)
 *   /onjoin add|list|del   join / reconnect ke baad apne aap: command, inventory item, GUI click (onjoin.js)
 *   /sync on|off|status [bots]  seasons ko jodo: ek ke channel ka command sab par chale (sync.js, save nahi hota)
 *
 * Chat bridge: whatever is typed in a season's channel goes to Minecraft through that
 * season's bot ("/cmd" = command, anything else = chat). In-game chat is mirrored back.
 */

const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, Events, MessageFlags,
  ActionRowBuilder, StringSelectMenuBuilder,
} = require('discord.js');
const store = require('./store');
const { Bot } = require('./bot');
const authSync = require('./auth_cache_sync');
const { explain } = require('./explain');
const gui = require('./gui');
const sc = require('./sc');
const { createSync } = require('./sync');
const onjoin = require('./onjoin');
const ui = require('./ui');
const access = require('./access');
const fs = require('fs');
const path = require('path');

const NAME_RE = /^[a-zA-Z0-9_-]{1,32}$/;

// Shadowsocks proxies for /join (proxies.json: [{ "location", "link" }]).
// The choice shows location + address:port; its value is the address:port.
const PROXIES = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'proxies.json'), 'utf8'))
      .map((p) => ({ ...p, id: String(p.link).split('@')[1]?.split('#')[0] }))
      .filter((p) => p.id);
  } catch { return []; }
})();
const proxyLabel = (p) => `${p.location} · ${p.id}`;
const MAX_BUFFER = 300;               // lines kept per channel while waiting for the next flush
const FLUSH_MS = 1500;
const EPHEMERAL = MessageFlags.Ephemeral;
const WAIT_GUI_OPEN_MS = 3000;           // GUI khula hai par content abhi aa raha (slow network) - itna wait, phir click
const SYNC_JOIN_GAP_MS = 3000;           // /sync + /join: bots ek-ek karke judte hain (logins ek saath na ho)
const ONJOIN_MAX_RUNS = 3;               // 5 min me itni baar chal chuka (bot baar-baar rejoin kar raha) to ab dheema: har 2 min me ek baar
const ONJOIN_WINDOW_MS = 5 * 60 * 1000;
const ONJOIN_SLOW_GAP_MS = Number(process.env.ONJOIN_GAP_MS) || 2 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Embed "boxes" (GUI log, bot log, important messages) ─────────────────────────────────────
const COLORS = { gui: 0x5865F2, closed: 0x747F8D, ok: 0x57F287, warn: 0xFEE75C, error: 0xED4245, death: 0x992D22, login: 0xF1C40F, info: 0x5865F2 };
const fitText = (s, max = 3900) => { const t = String(s); return t.length > max ? `${t.slice(0, max - 14)}\n… (kat gaya)` : t; };
/** { embed } item for the outbox (rendered as a coloured box). */
function box({ color, title, description, fields, footer }) {
  return { embed: { title: String(title).slice(0, 250), description: description ? fitText(description) : undefined, color, fields, footer: footer ? { text: String(footer).slice(0, 2000) } : undefined, timestamp: new Date().toISOString() } };
}
/** 3725 -> "1h 2m", 59 -> "59s", 200000 -> "2d 7h 33m" */
function fmtDur(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(t / 86400); const h = Math.floor((t % 86400) / 3600); const m = Math.floor((t % 3600) / 60); const x = t % 60;
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${x}s`;
  return `${x}s`;
}
const EMOJI_LEVEL = [
  [['❌', '🔴', '🚫', '⛔', '💀'], COLORS.error],
  [['⚠', '📡', '🌐', '⏱', '🔌', '⏳', '🔢', '☁', '🛠', '🔁', '🟠', '🆕'], COLORS.warn],
  [['🔑'], COLORS.login],
  [['✅', '🟢'], COLORS.ok],
];
const colorOfEmoji = (emoji) => {
  const e = String(emoji || '').replace(/\uFE0F/g, '');
  return (EMOJI_LEVEL.find(([list]) => list.includes(e)) || [0, COLORS.info])[1];
};

const clean = (s) => String(s ?? '').replace(/§./g, '').trim();
const clip = (e, n = 300) => { const m = String(e?.message || e || ''); return m.length > n ? `${m.slice(0, n - 1)}…` : m; };

function chunk(text, size = 1900) {
  const out = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.length) out.push(rest);
  return out;
}

/** In-game text packet -> one Discord line (or null to skip). */
function formatChat({ type, sender, message, parameters }) {
  if (['popup', 'jukebox_popup', 'tip'].includes(type)) return null;          // action-bar spam
  if (type === 'translation') {
    const params = (parameters || []).map(clean);
    const key = String(message || '');
    if (/chat\.type\.(text|emote|announcement)/.test(key)) return `**${params[0] || '?'}**: ${params[1] || ''}`;
    let i = 0;
    const text = clean(key).replace(/^%/, '').replace(/%s|%\d\$s/g, () => params[i++] ?? '');
    const full = i === 0 && params.length ? `${text} ${params.join(' ')}` : text;
    return full.trim() || null;
  }
  const msg = clean(message);
  if (!msg) return null;
  const who = clean(sender);
  return who && who.toLowerCase() !== 'undefined' ? `**${who}**: ${msg}` : msg;
}

function buildCommands() {
  const session = (o) => o.setName('session').setDescription("Season name (default: this channel's)").setRequired(false).setAutocomplete(true);
  return [
    new SlashCommandBuilder().setName('newseason').setDescription('Create a bot and bind it to this channel')
      .addStringOption((o) => o.setName('name').setDescription('Short name, e.g. bot1').setRequired(true)),
    new SlashCommandBuilder().setName('login').setDescription('Microsoft login (bina server join kiye) - is channel ko bot se link karta hai')
      .addStringOption((o) => o.setName('name').setDescription('Naya season ka naam (sirf jab ye channel abhi kisi season se linked nahi)').setRequired(false)),
    new SlashCommandBuilder().setName('join').setDescription('Join a Bedrock server')
      .addStringOption((o) => o.setName('address').setDescription('Server IP or hostname').setRequired(true))
      .addIntegerOption((o) => o.setName('port').setDescription('Port (default 19132)').setRequired(false).setMinValue(1).setMaxValue(65535))
      .addStringOption((o) => {
        o.setName('proxy').setDescription('Join through a proxy (location · address:port) - NetherNet servers only').setRequired(false);
        if (PROXIES.length) o.addChoices(...PROXIES.slice(0, 25).map((p) => ({ name: proxyLabel(p).slice(0, 100), value: p.id })));
        return o;
      })
      .addStringOption(session),
    new SlashCommandBuilder().setName('leave').setDescription('Leave the server').addStringOption(session),
    new SlashCommandBuilder().setName('setlogchannel').setDescription('Send logs to this channel')
      .addChannelOption((o) => o.setName('channel').setDescription('Other channel (default: this one)').setRequired(false)),
    new SlashCommandBuilder().setName('guiclick')
      .setDescription('GUI ka slot click ya bot ke inventory ka item use (server selector etc.)')
      .addStringOption((o) => o.setName('action').setDescription('inv = apne inventory ka item use · gui = khule GUI ka slot click').setRequired(true)
        .addChoices({ name: 'inv - inventory item use (server selector etc.)', value: 'inv' }, { name: 'gui - khule GUI ka slot click', value: 'gui' }))
      .addIntegerOption((o) => o.setName('slot').setDescription('Slot - suggestions me asli item naam (inv: 0-8 hotbar, 9-35 inventory)').setRequired(true).setAutocomplete(true))
      .addStringOption(session),
    new SlashCommandBuilder().setName('setguilog').setDescription('Saare seasons ke bots ki GUI info is channel me aayegi')
      .addChannelOption((o) => o.setName('channel').setDescription('Other channel (default: this one)').setRequired(false)),
    new SlashCommandBuilder().setName('guilog').setDescription('GUI info printing on/off')
      .addStringOption((o) => o.setName('mode').setDescription('on / off').setRequired(true).addChoices({ name: 'on', value: 'on' }, { name: 'off', value: 'off' }))
      .addStringOption((o) => o.setName('session').setDescription('Sirf is season ke liye (khali = saare seasons)').setRequired(false).setAutocomplete(true)),
    new SlashCommandBuilder().setName('refresh').setDescription('Bot mar gaya ho to respawn karo, aur khula GUI ho to close karo').addStringOption(session),
    new SlashCommandBuilder().setName('removeseason').setDescription('Delete a season (the bot leaves first)').addStringOption(session),
    new SlashCommandBuilder().setName('seasons').setDescription('Dashboard: every season - account, server, proxy, uptime'),
    new SlashCommandBuilder().setName('sc').setDescription('Chat trigger: player + command save karo, game me bheje to bot action kare')
      .addSubcommand((s) => s.setName('set').setDescription('Save player + chat command + what the bot does')
        .addStringOption((o) => o.setName('user').setDescription('Minecraft username').setRequired(true))
        .addStringOption((o) => o.setName('cmd').setDescription('In-game chat trigger command, e.g. pull').setRequired(true))
        .addStringOption((o) => o.setName('action').setDescription('click = block pe right-click (lever/door/trapdoor) · place = inventory ka block place').setRequired(true)
          .addChoices({ name: 'click - right-click block (lever, trapdoor, door...)', value: 'click' }, { name: 'place - place a block from inventory', value: 'place' }))
        .addIntegerOption((o) => o.setName('x').setDescription('Block X (x y z khali = bot jahan dekh raha hai wahi click)').setRequired(false).setMinValue(-30000000).setMaxValue(30000000))
        .addIntegerOption((o) => o.setName('y').setDescription('Block Y').setRequired(false).setMinValue(-30000000).setMaxValue(30000000))
        .addIntegerOption((o) => o.setName('z').setDescription('Block Z').setRequired(false).setMinValue(-30000000).setMaxValue(30000000))
        .addStringOption((o) => o.setName('block').setDescription('action:place - bot ke inventory ka block (suggestions)').setRequired(false).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('run').setDescription('Run the action ONCE now (chest / spawner / lever...) - nothing is saved')
        .addStringOption((o) => o.setName('action').setDescription('click = block pe right-click · place = inventory ka block place').setRequired(true)
          .addChoices({ name: 'click - right-click block (chest, spawner, lever, trapdoor...)', value: 'click' }, { name: 'place - place a block from inventory', value: 'place' }))
        .addIntegerOption((o) => o.setName('x').setDescription('Block X (x y z khali = bot jahan dekh raha hai wahi click)').setRequired(false).setMinValue(-30000000).setMaxValue(30000000))
        .addIntegerOption((o) => o.setName('y').setDescription('Block Y').setRequired(false).setMinValue(-30000000).setMaxValue(30000000))
        .addIntegerOption((o) => o.setName('z').setDescription('Block Z').setRequired(false).setMinValue(-30000000).setMaxValue(30000000))
        .addStringOption((o) => o.setName('block').setDescription('action:place - bot ke inventory ka block (suggestions)').setRequired(false).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('del').setDescription('Delete a saved /sc (names are suggested)')
        .addStringOption((o) => o.setName('sc').setDescription('Which saved /sc to delete (suggestions)').setRequired(false).setAutocomplete(true))),
    new SlashCommandBuilder().setName('onjoin').setDescription('Server join / reconnect ke baad apne aap chalne wale kaam')
      .addSubcommand((s) => s.setName('add').setDescription('Naya kaam: command, ya inventory item + GUI slot')
        .addStringOption((o) => o.setName('cmd').setDescription('Command ya chat, jaise /server survival').setRequired(false))
        .addIntegerOption((o) => o.setName('inv').setDescription('Inventory slot ka item use karo (suggestions)').setRequired(false).setMinValue(0).setMaxValue(35).setAutocomplete(true))
        .addIntegerOption((o) => o.setName('gui').setDescription('GUI khulne ke baad is slot par click').setRequired(false).setMinValue(0).setMaxValue(255).setAutocomplete(true))
        .addStringOption((o) => o.setName('time').setDescription('Kitni der baad, jaise 3s (default 3s)').setRequired(false)))
      .addSubcommand((s) => s.setName('list').setDescription('Saved kaam dikhao'))
      .addSubcommand((s) => s.setName('del').setDescription('Saved kaam delete karo')
        .addStringOption((o) => o.setName('step').setDescription('Kaunsa (suggestions)').setRequired(true).setAutocomplete(true))),
    new SlashCommandBuilder().setName('sync').setDescription('Bots ko jodo: ek channel ka command sab synced bots par chale')
      .addSubcommand((s) => s.setName('on').setDescription('Seasons ko sync group me jodo')
        .addStringOption((o) => o.setName('bots').setDescription('Khali chhodo = list se tick karke chuno (ya all / bot1,bot2)').setRequired(false).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('off').setDescription('Sync band karo (saara ya kuch bots)')
        .addStringOption((o) => o.setName('bots').setDescription('Sirf inhe hatao (khali = sab)').setRequired(false).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('status').setDescription('Abhi kaun se bots synced hain')),
  ].map((c) => c.toJSON());
}

async function startDiscord() {
  const token = process.env.DISCORD_TOKEN;
  const guildId = String(process.env.DISCORD_GUILD_ID || '').trim().replace(/^["']|["']$/g, '') || null;
  const roleIds = access.parseRoleIds(process.env.DISCORD_CONTROL_ROLE_IDS || process.env.DISCORD_CONTROL_ROLE_ID);   // ek ya kai role ID

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    allowedMentions: { parse: [] },              // in-game text must never ping @everyone / roles
  });

  let data = store.load();
  const onlineSince = new Map();                 // season -> ms jab current connection spawn hui (uptime)
  const seasonOfChannel = (channelId) => store.sessionForChannel(data, channelId) || (bots.size === 1 ? [...bots.keys()][0] : null);   // /sc: channel -> season
  let scList = sc.loadAll();                     // saved /sc list - restart ke baad bhi wapas load hota hai
  const bots = new Map();                        // name -> Bot
  const sync = createSync();                     // /sync group - jaan-boojh kar save nahi hota
  const pendingJoins = new Map();                // season -> timer (synced /join apni baari ka wait kar raha)
  const outbox = new Map();                      // channelId -> lines waiting to be sent
  const logBacklog = [];                         // log lines before /setlogchannel was used
  const channelCache = new Map();

  const hasRole = (x) => access.allowed(roleIds, x);
  if (roleIds.length) console.log(`[Discord] 🔒 Sirf ${roleIds.length} role ID wale log bot chala sakte hain.`);
  else console.warn('[Discord] ⚠️ DISCORD_CONTROL_ROLE_ID set nahi hai - server ka koi bhi member bot chala sakta hai.');
  const persist = () => store.save(data);
  const sessionOf = (name) => data.sessions[name];

  // ── Outgoing messages (batched, so a busy chat cannot hit Discord's rate limit) ──
  /** Bot ke apne messages: string bhi box ban jata hai. Game chat ke liye seedha `push`. */
  function queueTo(channelId, item) {
    if (typeof item !== 'string') return push(channelId, item);
    for (const b of ui.boxes(item)) push(channelId, b);
  }
  function push(channelId, item) {                    // item: string (plain line) or box() embed
    if (!channelId || !item) return;
    if (!outbox.has(channelId)) outbox.set(channelId, []);
    const buf = outbox.get(channelId);
    if (buf.length >= MAX_BUFFER) buf.shift();
    buf.push(item);
  }

  function sendLog(item) {
    if (data.logChannelId) return queueTo(data.logChannelId, item);
    if (logBacklog.length >= 100) logBacklog.shift();
    logBacklog.push(item);
  }

  async function getChannel(id) {
    if (channelCache.has(id)) return channelCache.get(id);
    try {
      const ch = client.channels.cache.get(id) || await client.channels.fetch(id);
      if (ch) channelCache.set(id, ch);
      return ch;
    } catch { return null; }
  }

  let flushing = false;
  async function flush() {
    if (flushing) return;
    flushing = true;
    try {
      for (const [channelId, items] of outbox) {
        if (!items.length) continue;
        outbox.set(channelId, []);
        const ch = await getChannel(channelId);
        if (!ch?.send) { console.warn(`[Discord] channel ${channelId} unreachable - dropped ${items.length} message(s)`); continue; }
        const send = async (payload) => { try { await ch.send(payload); } catch (e) { console.warn(`[Discord] send failed: ${e.message}`); } };
        let lines = []; let embeds = [];
        const flushLines = async () => { if (lines.length) { for (const part of chunk(lines.join('\n'))) await send({ content: part }); lines = []; } };
        const flushEmbeds = async () => { for (const group of ui.batches(embeds.splice(0))) await send({ embeds: group }); };
        for (const it of items) {                       // order preserved: text lines and boxes never reorder
          if (typeof it === 'string') { await flushEmbeds(); lines.push(it); }
          else { await flushLines(); embeds.push(it.embed); }
        }
        await flushLines(); await flushEmbeds();
      }
    } finally { flushing = false; }
  }
  setInterval(flush, FLUSH_MS).unref?.();

  // ── Microsoft login -> env var blob (persistent disk na ho to) ──────────────────
  const authDumped = new Set();
  const lastDump = new Map();
  async function dumpAuth(name) {
    const d = authSync.dumpToEnvValue(name);
    if (!d || lastDump.get(name) === d.value) return;     // same blob already sent
    lastDump.set(name, d.value);
    console.log(`\n[AuthCacheSync:${name}] ${d.envVar} (host ke env var me daalo):\n${d.envVar}=${d.value}\n`);
    const ch = data.logChannelId && await getChannel(data.logChannelId);
    if (!ch?.send) return;
    try {
      await ch.send({
        content: `🔐 **${name}** login saved. File ki poori line host ke env var me paste karo (naam: \`${d.envVar}\`) taaki restart pe login na maange.\n⚠️ Ye tera Microsoft token hai - is channel ko private rakho.`,
        files: [{ attachment: Buffer.from(`${d.envVar}=${d.value}`, 'utf8'), name: `${d.envVar}.txt` }],
      });
    } catch (e) { console.warn(`[AuthCacheSync] log channel pe file nahi gayi: ${e.message}`); }
  }

  // ── Repeat-message filter: same error on every retry prints ONCE ──────────────────────────────
  const DEDUPE_MS = 30 * 60 * 1000;
  const dedupe = new Map();                 // `${season}|${channel}|${normalised text}` -> { at, hidden }
  const normKeyText = (t) => String(t).replace(/\d+(?:\.\d+)?/g, '#').replace(/\s+/g, ' ').trim().slice(0, 300);
  /** text to send, or null when an identical message was already printed recently. */
  function once(name, channelId, text) {
    const k = `${name}|${channelId}|${normKeyText(text)}`;
    const e = dedupe.get(k);
    const now = Date.now();
    if (!e) { dedupe.set(k, { at: now, hidden: 0 }); return text; }
    if (now - e.at > DEDUPE_MS) {
      const h = e.hidden; e.at = now; e.hidden = 0;
      return h ? `${text}\n🔕 (ye message pichle 30 min me ${h} baar aur aaya)` : text;
    }
    e.hidden++;
    return null;
  }
  function takeHidden(name) {               // success / reset: kitne repeats hide hue, aur memory saaf
    let n = 0;
    for (const [k, v] of dedupe) if (k.startsWith(`${name}|`)) { n += v.hidden; dedupe.delete(k); }
    return n;
  }
  /** Season ka uptime (ms) - sirf jab bot sach me connected ho. */
  const uptimeOf = (name) => (bots.get(name)?.connected && onlineSince.has(name) ? Date.now() - onlineSince.get(name) : null);
  /** Connection khatam: session ka uptime (ms, ya null) dedo aur reset karo - bot.connected tab tak false ho chuka hota hai. */
  function endSession(name) {
    const since = onlineSince.get(name);
    onlineSince.delete(name);
    return since ? Date.now() - since : null;
  }
  /** Har log box ka footer: 👤 account • 🖥️ server • 🛰️ proxy • ⏱️ uptime (ya state). */
  function ctxLine(name) {
    const b = bots.get(name);
    if (!b) return undefined;
    const st = b.status(); const sv = sessionOf(name)?.server; const up = uptimeOf(name);
    const parts = [`👤 ${st.account || 'login nahi'}`, `🖥️ ${sv ? `${sv.address}:${sv.port}` : 'server nahi'}`];
    if (sv?.proxy) parts.push(`🛰️ ${sv.proxy}`);
    parts.push(up !== null ? `⏱️ ${fmtDur(up)}` : `⚪ ${st.state}`);
    return parts.join('  •  ');
  }
  /** Bot-log box in the log channel; dedupe=true -> identical text prints once per retry storm. */
  function logBox(name, emoji, text, dedupe) {
    const out = dedupe ? once(name, data.logChannelId || 'LOG', text) : text;
    if (out) sendLog(box({ color: colorOfEmoji(emoji), title: `${emoji} ${name}`, description: out, footer: ctxLine(name) }));
  }
  /** Important message: highlighted box in the season channel (+ log channel when `alsoLog`). */
  function important(name, { color, title, description, once: dd = false, alsoLog = true }) {
    const ch = sessionOf(name)?.channelId;
    const mk = (d) => box({ color, title, description: d, footer: ctxLine(name) });
    const seasonOut = dd ? (ch && once(name, ch, description || title)) : description;
    if (ch && (seasonOut || !dd)) queueTo(ch, mk(seasonOut ?? description));
    if (alsoLog && ch !== data.logChannelId) {
      const logOut = dd ? once(name, data.logChannelId || 'LOG', description || title) : description;
      if (logOut || !dd) sendLog(mk(logOut ?? description));
    }
  }

  // ── GUI info (container tracking -> /setguilog channel) ────────────────────────
  const lastGui = new Map();             // season -> { open, windowType, windowId, totalSlots, slots, closedAt? }
  const lastGuiAnnouncedAt = new Map();  // season -> ms of last auto-printed GUI contents (dedupe vs /guiclick follow-up)

  const guiCfg = () => { data.guiLog ||= { channelId: null, enabled: true, seasons: {} }; data.guiLog.seasons ||= {}; return data.guiLog; };
  const guiOn = (name) => { const g = guiCfg(); return !!g.channelId && (g.seasons[name] ?? g.enabled); };
  function guiPrint(name, item) {
    if (!guiOn(name)) return false;
    queueTo(guiCfg().channelId, item);
    return true;
  }

  /** GUI info box - same layout everywhere (auto log + /guiclick follow-up): named slots, real slot numbers, window info. */
  function guiBox(name, title, dump) {
    const named = gui.namedSlots(dump.slots);
    const lines = named.map((x) => `Slot **${x.slot}**: ${x.text}${x.count > 1 ? ` x${x.count}` : ''}`);
    return box({
      color: COLORS.gui,
      title: `${title} — ${name}`,
      description: lines.length ? lines.join('\n') : '(koi named item nahi)',
      fields: [{ name: 'Window info', value: `Type: \`${dump.windowType ?? '?'}\` • Window ID: \`${dump.windowId ?? '?'}\` • Total slots: ${dump.totalSlots ?? (dump.slots || []).length}` }],
    });
  }

  /** /guiclick slot suggestions: khula GUI > last-seen GUI (inv: bot ka inventory). */
  function slotChoices(i, typed) {
    const name = i.options.getString('session') || store.sessionForChannel(data, i.channelId);
    const bot = name && bots.get(name);
    if (!bot) return [];
    if ((i.options.getString('action') || 'gui') === 'inv') return gui.invSlotChoices(bot, typed);
    const dump = gui.dumpOpenContainer(bot);
    if (dump.open) return gui.guiSlotChoices(dump.slots, typed);
    const last = lastGui.get(name);
    return last?.slots?.length ? gui.guiSlotChoices(last.slots, typed, ' (last seen)') : [];
  }

  // ── Same-account safety ─────────────────────────────────────────────────────────
  const realXuid = (x) => (x && String(x) !== '0' ? String(x) : null);
  const accountOwner = (xuid, except) =>
    Object.keys(data.sessions).find((n) => n !== except && realXuid(data.sessions[n].account?.xuid) === realXuid(xuid)) || null;

  /** Returns the season that already owns this account, or null (and links it to `name`). */
  function claimAccount(name, p) {
    if (!realXuid(p?.xuid)) return null;
    const owner = accountOwner(p.xuid, name);
    if (owner) return owner;
    const s = sessionOf(name);
    if (s && String(s.account?.xuid) !== String(p.xuid)) { s.account = { xuid: String(p.xuid), name: p.name }; persist(); }
    return null;
  }

  const wipeAuth = (name) => { try { fs.rmSync(path.join(store.ROOT, name), { recursive: true, force: true }); } catch { /* nothing to wipe */ } };

  function createSeason(name, channelId) {
    if (!NAME_RE.test(name)) return '❌ Name: letters, numbers, `_` or `-` only (max 32).';
    if (data.sessions[name]) return `❌ Season **${name}** already exists.`;
    const bound = store.sessionForChannel(data, channelId);
    if (bound) return `❌ This channel already belongs to season **${bound}**. Use another channel, or /removeseason first.`;
    data.sessions[name] = { channelId, server: null, online: false, account: null };
    persist();
    spawnBot(name);
    return null;
  }

  async function runLogin(name) {
    const bot = bots.get(name);
    try {
      const p = await bot.login();
      const owner = claimAccount(name, p);
      if (owner) {
        important(name, { color: COLORS.error, title: `⛔ ${name} - account conflict`,
          description: `Account **${p.name}** season **${owner}** se already linked hai. Ek account = ek season. Pehle \`/removeseason ${owner}\` karo ya doosra Microsoft account use karo. **${name}** ka login hata diya.` });
        bot.profile = null;
        wipeAuth(name);
        return;
      }
      const ch = sessionOf(name)?.channelId;
      queueTo(ch, box({ color: COLORS.ok, title: `✅ ${name} login ho gaya`, description: `Account: **${p.name}**\n➡️ Ab \`/join address port\` chalao - dobara login nahi maangega.` }));
      sendLog(box({ color: COLORS.ok, title: `✅ ${name}`, description: `login ok (${p.name}), token cache save ho gaya` }));
      await dumpAuth(name);
    } catch (e) {
      if (e.code === 'BUSY') { important(name, { color: COLORS.warn, title: `⚠️ ${name}`, description: clip(e), alsoLog: false }); return; }
      const x = explain(e);
      important(name, { color: COLORS.error, title: `${x.emoji} ${name} login fail`, description: `${x.title}\n💡 ${x.hint}\n🧾 ${clip(e, 200)}` });
    }
  }

  // ── /sc trigger ──────────────────────────────────────────────────────────────────────────────
  /** /sc result box (trigger + run). `who` = kisne chalaya; `title` = "/sc" ya "/sc run". */
  async function reportSc(name, title, who, cfg, r, tag) {
    const ch = sessionOf(name)?.channelId;
    if (!r.ok) {
      console.warn(`[SC:${name}] ${tag} -> failed: ${r.error}`);
      queueTo(ch, box({ color: COLORS.error, title: `❌ ${title} — ${name}`, description: `${who} par action fail: ${r.error}` }));
      return;
    }
    const fb = await r.feedback;                             // lock pehle hi chhoot chuka - sirf ye message ruka
    const heard = fb.block || fb.sound || fb.gui;
    const what = cfg.action === 'place' ? `**${r.label}** place kiya` : 'right-click kiya';
    const at = r.target || cfg;                                // aim-click: jo block mila
    const where = at.x === undefined || at.x === null ? '' : ` @ ${at.x} ${at.y} ${at.z}${r.target ? ` (aim se mila, ${r.tried} try)` : ''}`;
    const resp = heard
      ? `📨 Server response: ${[fb.gui ? `📦 GUI khula (\`${fb.gui}\`) - slots ke liye \`/guiclick\` / gui log` : '', fb.block ? `block update ×${fb.block} ✅` : '', fb.sound ? `sound ×${fb.sound} 🔊` : ''].filter(Boolean).join(' · ')}`
      : '⚠️ Server se koi response nahi aaya - click ignore hua ya wahan koi interactive block nahi. Coords check karo: Java F3 me **Targeted Block** (jis block pe crosshair ho) lo - "Block:" line tumhari apni position hoti hai.';
    console.log(`[SC:${name}] ${tag} -> ${cfg.action}${where} (response: block=${fb.block} sound=${fb.sound} gui=${fb.gui})`);
    queueTo(ch, box({ color: heard ? COLORS.ok : COLORS.warn, title: `⚡ ${title} — ${name}`, description: `${who} → ${what}${where}\n${resp}` }));
  }

  function handleSc(name, bot, chat) {
    const hit = sc.match(scList, name, chat, [bot.profile?.name, bot.client?.username]);
    if (!hit) return;
    const { cfg } = hit;
    bot.runExclusive(() => sc.runAction(bot, cfg))
      .then((r) => reportSc(name, '/sc', `**${hit.sender}** ne \`${hit.cmd}\` bheja`, cfg, r, `${hit.sender}: ${hit.cmd}`))
      .catch((e) => console.warn(`[SC:${name}] action error: ${e.message}`));
  }

  // ── /onjoin ──────────────────────────────────────────────────────────────────
  const onjoinRun = new Map();                   // season -> run number; badla = purana run band
  const onjoinHistory = new Map();               // season -> haal ke runs ka time (loop guard)
  const cancelOnjoin = (name) => onjoinRun.set(name, (onjoinRun.get(name) || 0) + 1);

  async function runOnjoin(name) {
    cancelOnjoin(name);
    const run = onjoinRun.get(name);
    const bot = bots.get(name);
    const steps = onjoin.forSeason(name);
    if (!steps.length) return;
    const ch = sessionOf(name)?.channelId;
    const alive = () => onjoinRun.get(name) === run && bots.get(name) === bot && bot.connected;
    const recent = (onjoinHistory.get(name) || []).filter((t) => Date.now() - t < ONJOIN_WINDOW_MS);
    if (recent.length >= ONJOIN_MAX_RUNS) {                     // baar-baar rejoin: roko nahi, pichhle run ke 2 min baad chalao
      const wait = recent[recent.length - 1] + ONJOIN_SLOW_GAP_MS - Date.now();
      if (wait > 0) {
        console.log(`[OnJoin:${name}] baar-baar rejoin - ${Math.ceil(wait / 1000)}s baad chalega`);
        await sleep(wait);
        if (!alive()) return;                                   // bot tab tak gaya / naya rejoin aaya -> wo apna run dekhega
      }
    }
    onjoinHistory.set(name, [...recent, Date.now()]);
    for (const [k, step] of steps.entries()) {
      await sleep(step.time * 1000);
      if (!alive()) return;
      const r = await onjoin.runStep(bot, step, {
        alive,
        locked: (fn) => bot.runExclusive(() => (alive() ? fn() : null)),
        notify: (t) => queueTo(ch, box({ color: COLORS.warn, title: `⏳ /onjoin ${k + 1}/${steps.length} — ${name}`, description: t })),
      });
      if (!r || r.cancelled || onjoinRun.get(name) !== run) return;
      const left = steps.length - k - 1;
      const lines = [...r.done.map((t) => `▸ ${t}`), r.ok ? '' : `**Fail:** ${r.error}${left ? `\nBaaki ${left} kaam roke.` : ''}`].filter(Boolean);
      queueTo(ch, box({ color: r.ok ? COLORS.ok : COLORS.error, title: `${r.ok ? '⚙️' : '❌'} /onjoin ${k + 1}/${steps.length} — ${name}`, description: lines.join('\n') }));
      if (!r.ok) return;
    }
  }

  const onjoinText = (name) => onjoin.forSeason(name).map((s, k) => `**${k + 1}.** \`${onjoin.describe(s).replace(/`/g, "'")}\``).join('\n') || '_koi kaam nahi_';

  function handleOnjoin(i) {
    const sn = seasonOfChannel(i.channelId);
    if (!sn || !bots.has(sn)) return reply(i, '❌ `/onjoin` kisi season ke channel me chalao.');
    const sub = i.options.getSubcommand();
    const peers = peersFor(i);
    if (sub === 'list') {
      const all = [sn, ...peers].map((n) => `__**${n}**__\n${onjoinText(n)}`).join('\n\n');
      return i.reply(`⚙️ Join ke baad (upar se neeche, \`time\` pichhle kaam ke baad):\n\n${all}`);
    }
    if (sub === 'del') {
      const id = String(i.options.getString('step', true)).trim();
      const removed = onjoin.remove(sn, id);
      if (!removed.length && id !== '*') return reply(i, '❌ Ye kaam nahi mila - `step` ke suggestions me se chuno.');
      const cleared = [];
      for (const n of peers) {
        const gone = id === '*' ? onjoin.remove(n, '*') : onjoin.removeSame(n, removed);
        if (!gone.length) continue;
        cancelOnjoin(n);
        cleared.push(n);
        syncLine(n, sn, `\`/onjoin del\` - ${gone.map(onjoin.describe).join(', ')}`);
      }
      if (removed.length) cancelOnjoin(sn);
      const note = cleared.length ? `\n🔗 sync: ${cleared.join(', ')} se bhi delete kiya` : '';
      if (!removed.length) return reply(i, `ℹ️ **${sn}** me koi kaam saved nahi tha.${note}`);
      return i.reply(`🗑️ **${sn}**: delete hua - ${removed.map(onjoin.describe).join(', ')}\n\n${onjoinText(sn)}${note}`);
    }
    const v = onjoin.validate({ cmd: i.options.getString('cmd'), inv: i.options.getInteger('inv'), gui: i.options.getInteger('gui'), time: i.options.getString('time') });
    if (!v.ok) return reply(i, v.error);
    const r = onjoin.add(sn, v.step);
    if (!r.ok) return reply(i, `❌ Save nahi hua: ${r.error}.`);
    const copied = []; const failed = [];
    for (const n of peers) {                                  // synced: har bot ki apni copy (offline ho tab bhi)
      const pr = onjoin.add(n, v.step);
      if (!pr.ok) { failed.push(`${n} (${pr.error})`); continue; }
      copied.push(n);
      syncLine(n, sn, `\`/onjoin add\` - ${onjoin.describe(v.step)} (saved)`);
    }
    return i.reply(`✅ **${sn}**: kaam **${r.count}** saved - \`${onjoin.describe(v.step).replace(/`/g, "'")}\`\nAgle join / reconnect se chalega.\n\n${onjoinText(sn)}${syncNote(copied, failed)}`);
  }

  // ── Bots ─────────────────────────────────────────────────────────────────────
  function spawnBot(name) {
    authSync.restoreFromEnv(name);                          // Microsoft login env var se wapas (agar set hai)
    const bot = new Bot(name, store.ROOT);
    bots.set(name, bot);
    const chan = () => sessionOf(name)?.channelId;

    bot.on('log', ({ emoji, text, dedupe: rep }) => logBox(name, emoji, text, rep));
    bot.on('msa', (t) => {                                  // Microsoft device-code link: logs channel AND the season's channel
      important(name, { color: COLORS.login, title: `🔑 ${name} - Microsoft login chahiye`, description: t });
    });
    bot.on('chat', (c) => push(chan(), formatChat(c)));       // game chat plain
    bot.on('chat', (c) => handleSc(name, bot, c));           // /sc: configured player + exact command -> action

    // GUI info: lastGui hamesha updated rehta hai (suggestions ke liye); print sirf /setguilog + /guilog on par
    let contentAnnounced = false;
    bot.on('containerOpen', (oc) => {
      contentAnnounced = false;
      lastGui.set(name, { open: true, windowType: oc.windowType ?? 'unknown', windowId: oc.windowId, totalSlots: 0, slots: [] });
    });
    bot.on('containerContent', ({ slots }) => {
      const items = gui.slotsOf(slots);
      const prev = lastGui.get(name) || { open: true, windowType: 'unknown' };
      lastGui.set(name, { ...prev, open: true, totalSlots: (slots || []).length, slots: items });
      if (contentAnnounced) return;                             // sirf pehla full dump; baad ke single-slot updates nahi
      contentAnnounced = true;
      if (guiOn(name)) lastGuiAnnouncedAt.set(name, Date.now());
      guiPrint(name, guiBox(name, 'GUI opened', lastGui.get(name)));
      if (guiOn(name) && chan() && chan() !== guiCfg().channelId) queueTo(chan(), `🪟 GUI opened — slots <#${guiCfg().channelId}> me dekho.`);
    });
    bot.on('containerClose', () => {
      const prev = lastGui.get(name);
      if (!prev || !prev.open) return;                          // server close + hamara ACK dono aate hain - ek hi baar print
      lastGui.set(name, { ...prev, open: false, closedAt: Date.now() });
      guiPrint(name, box({ color: COLORS.closed, title: `GUI closed — ${name}`, description: `Type: \`${prev.windowType ?? '?'}\` • Window ID: \`${prev.windowId ?? '?'}\`` }));
    });
    bot.on('spawn', () => {
      const hidden = takeHidden(name);                           // retries khatam: naya error aaye to phir print hoga
      if (hidden) sendLog(box({ color: COLORS.info, title: `🔕 ${name}`, description: `retries ke dauran ${hidden} repeat error messages hide kiye` }));
      if (!authDumped.has(name)) { authDumped.add(name); setTimeout(() => dumpAuth(name), 4000); }
      onlineSince.set(name, Date.now());
      const s = bot.status(); const sv = sessionOf(name)?.server;
      const px = sv?.proxy ? PROXIES.find((p) => p.id === sv.proxy) : null;
      queueTo(chan(), box({
        color: COLORS.ok, title: `🟢 ${name} connected`, description: `\`${s.server}\` over **${s.transport}** (v${s.version})`,
        fields: [
          { name: '👤 Account', value: s.account ? `\`${s.account}\`` : '—', inline: true },
          { name: '🛰️ Proxy', value: px ? `${px.location} · \`${px.id}\`` : sv?.proxy ? `\`${sv.proxy}\`` : 'Direct', inline: true },
          { name: '📡 Transport', value: `${s.transport} · v${s.version}`, inline: true },
        ],
      }));
    });
    bot.on('spawn', () => { runOnjoin(name).catch((e) => console.warn(`[OnJoin:${name}] ${e.message}`)); });
    bot.on('died', () => important(name, { color: COLORS.death, title: `💀 ${name} mar gaya`, description: 'Respawn handshake chal raha hai, na ho to `/refresh`.' }));
    bot.on('alive', () => queueTo(chan(), box({ color: COLORS.ok, title: `🟢 ${name} wapas zinda` })));
    bot.on('down', (r) => {
      cancelOnjoin(name);
      const up = endSession(name);
      important(name, { color: COLORS.warn, title: `🟠 ${name} disconnected`, description: `${clean(r)}${up !== null ? `\n⏱️ Session uptime: **${fmtDur(up)}**` : ''}`, once: true, alsoLog: false });
    });
    bot.on('gaveup', (r) => {
      if (sessionOf(name)) { sessionOf(name).online = false; persist(); }
      const up = endSession(name);
      important(name, { color: COLORS.error, title: `🔴 ${name} - band`, description: `${clean(r)}${up !== null ? `\n⏱️ Last session uptime: **${fmtDur(up)}**` : ''}` });
    });

    // Same-account safety: ek Microsoft account = ek season (live ya saved, dono check hote hain).
    bot.on('profile', (p) => {
      const owner = claimAccount(name, p);
      if (!owner) return;
      important(name, { color: COLORS.error, title: `⛔ ${name} - account conflict`,
        description: `Account **${p.name}** season **${owner}** se already linked hai. Ek account = ek season - **${name}** ko disconnect karke uska login hata diya. (Env var \`${authSync.envVarName(name)}\` set ho to use bhi hatao.)` });
      bot.leave().catch(() => {});
      wipeAuth(name);
      if (sessionOf(name)) { sessionOf(name).online = false; persist(); }
    });
    return bot;
  }

  const cancelPendingJoin = (name) => { clearTimeout(pendingJoins.get(name)); pendingJoins.delete(name); };

  async function joinSession(name, address, port, proxyId = null) {
    cancelPendingJoin(name);                                    // naya join purane queued join ko hata deta hai
    cancelOnjoin(name);
    onjoinHistory.delete(name);                                 // user ne khud join kiya - loop guard naya
    const bot = bots.get(name);
    const s = sessionOf(name);
    const proxy = proxyId ? PROXIES.find((p) => p.id === proxyId) : null;
    s.server = { address, port, proxy: proxy ? proxy.id : null };
    s.online = true;
    persist();
    try {
      await bot.join(address, port, proxy ? proxy.link : null);
    } catch (e) {
      if (e.code === 'CONNECT_ABORTED') return;                 // superseded by a newer /join or /leave
      s.online = false; persist();
      let body;
      if (e.code === 'ALL_CYCLES_FAILED' && e.errors) {
        body = Object.entries(e.errors).map(([t, er]) => {
          const x = explain(er);
          return `${x.emoji} **${t === 'nethernet' ? 'NetherNet' : 'RakNet'}** - ${x.title}\n   💡 ${x.hint}\n   🧾 ${clip(er, 140)}`;
        }).join('\n');
      } else {
        const x = explain(e);
        body = `${x.emoji} ${x.title}\n💡 ${x.hint}\n🧾 ${clip(e, 200)}`;
      }
      important(name, { color: COLORS.error, title: `❌ ${name} - join fail${e.code === 'ALL_CYCLES_FAILED' ? ' (saare cycles khatam)' : ''}`,
        description: `\`${address}:${port}\`\n${body}`, once: true });
    }
  }

  // ── /sync helpers ────────────────────────────────────────────────────────────
  const chanOf = (name) => sessionOf(name)?.channelId;
  const syncPeers = (name) => (name ? sync.peers(name).filter((n) => bots.has(n)) : []);
  /** Is command ke synced saathi. `session` option diya ho ya channel kisi season ka na ho to koi nahi. */
  const peersFor = (i) => (i.options.getString('session') ? [] : syncPeers(store.sessionForChannel(data, i.channelId)));
  /** Saathi ke channel me chhoti line: command kahan se aaya. */
  const syncLine = (name, origin, what) => queueTo(chanOf(name), box({ color: ui.COLORS.sync, title: `🔗 SYNC — ${origin} se aaya`, description: what }));
  /** Origin ke reply ke neeche: kis par chala, kaun skip hua. */
  function syncNote(ran, skipped) {
    const parts = [];
    if (ran.length) parts.push(`${ran.join(', ')} par bhi chalaya`);
    if (skipped.length) parts.push(`skip: ${skipped.join(', ')}`);
    return parts.length ? `\n🔗 sync: ${parts.join(' · ')}` : '';
  }
  /** `run(peer)` har online saathi par (parallel, intezaar nahi). Offline wale skip. @returns note for the origin reply */
  function fanOut(origin, peers, what, run) {
    const ran = []; const skipped = [];
    for (const n of peers) {
      if (!bots.get(n).isOnline()) { skipped.push(`${n} (offline)`); queueTo(chanOf(n), `🔗 sync: **${origin}** se ${what} - **skip**, bot offline hai.`); continue; }
      ran.push(n);
      syncLine(n, origin, what);
      Promise.resolve().then(() => run(n)).catch((e) => {
        console.warn(`[Sync:${n}] ${what} failed: ${e.message}`);
        queueTo(chanOf(n), `❌ **${n}**: ${what} fail — ${clip(e)}`);
      });
    }
    return syncNote(ran, skipped);
  }

  /** Synced /join: har saathi apna saved proxy rakhta hai - sync se koi bot proxy se direct par nahi girta. */
  function syncJoin(origin, peers, address, port, chosen) {
    const ran = []; const skipped = [];
    for (const n of peers) {
      const saved = sessionOf(n)?.server?.proxy || null;
      const proxy = PROXIES.find((p) => p.id === saved) || chosen;
      if (saved && !proxy) {
        skipped.push(`${n} (saved proxy proxies.json me nahi)`);
        queueTo(chanOf(n), `🔗 sync: **${origin}** se /join - **skip**: saved proxy \`${saved}\` proxies.json me nahi (direct join se IP dikh jata). \`/join\` yahin se proxy chun ke chalao.`);
        continue;
      }
      ran.push(n);
      syncLine(n, origin, `\`/join ${address}:${port}\` ${proxy ? `via proxy **${proxyLabel(proxy)}**` : '(direct)'}`);
      cancelPendingJoin(n);
      pendingJoins.set(n, setTimeout(() => {
        if (!bots.has(n)) return;
        joinSession(n, address, port, proxy?.id || null).catch((e) => console.warn(`[Sync:${n}] join: ${e.message}`));
      }, ran.length * SYNC_JOIN_GAP_MS));
    }
    return syncNote(ran, skipped);
  }

  const syncMembers = () => sync.list().map((n) => `${bots.get(n)?.isOnline() ? '🟢' : '⚪'} **${n}**`).join(', ');
  /** Jin channels se command nahi aaya unhe bhi batao. */
  const tellSync = (i, list, text) => { for (const n of list) if (chanOf(n) !== i.channelId) queueTo(chanOf(n), text); };
  function announceSyncOn(i, group) {
    tellSync(i, group, `🔗 Sync **ON**: ${group.join(', ')} - yahan ka command in sab par chalega.`);
    return `🔗 Sync **ON**: ${syncMembers()}\nInme se kisi ke channel me \`/join\` \`/leave\` \`/guiclick\` \`/refresh\` \`/sc set\` \`/sc run\` \`/sc del\` \`/onjoin\` ya message likho to sab par chalega. Sirf ek bot ke liye \`session:\` option do. Restart par sync band ho jata hai.`;
  }

  /** Multi-select dropdown: ek saath kai bots tick karo. `ticked` = pehle se chune hue. */
  function syncMenu(i, names, ticked) {
    const chosen = new Set([...sync.list(), ...ticked]);
    const shown = [...names].sort((a, b) => chosen.has(b) - chosen.has(a)).slice(0, 25);    // Discord: max 25
    const menu = new StringSelectMenuBuilder().setCustomId('sync:pick').setPlaceholder('Bots chuno (2 ya zyada)')
      .setMinValues(1).setMaxValues(shown.length)
      .addOptions(shown.map((n) => ({ label: n, value: n, description: bots.get(n)?.isOnline() ? '🟢 online' : '⚪ offline', default: chosen.has(n) })));
    return i.reply({
      content: `🔗 Jin bots ko sync karna hai un sab par tick karo, phir menu ke bahar click karo (mobile: menu band karo).${names.length > 25 ? '\nList me sirf 25 aate hain - baaki ke liye `/sync on bots:naam`.' : ''}`,
      components: [new ActionRowBuilder().addComponents(menu)],
      flags: EPHEMERAL,
    });
  }

  /** Dropdown ka jawab. */
  function handleSyncPick(i) {
    if (!hasRole(i)) return reply(i, '⛔ You need the control role to use this bot. (Control role chahiye - admin se role maango.)');
    const shown = i.component.options.map((o) => o.value);
    const r = sync.set(i.values, shown, Object.keys(data.sessions));
    if (r.error) return i.update({ content: `${r.error} Neeche se aur tick karo.` });   // menu wahi rehta hai
    tellSync(i, r.removed, `⛓️‍💥 Sync **OFF** (${r.removed.join(', ')}).`);
    return i.update({ content: announceSyncOn(i, r.group), components: [] });
  }

  /** /sync on|off|status */
  function handleSync(i) {
    const sub = i.options.getSubcommand();
    const names = Object.keys(data.sessions);
    if (sub === 'status') {
      return reply(i, sync.list().length ? `🔗 Sync **ON**: ${syncMembers()}` : '🔗 Sync **OFF** - `/sync on` chala ke bots chuno.');
    }
    if (sub === 'on') {
      if (names.length < 2) return reply(i, '❌ Sync ke liye kam se kam **2** seasons chahiye - `/newseason` se banao.');
      const text = String(i.options.getString('bots') ?? '').trim();
      if (!text) return syncMenu(i, names, []);
      const r = sync.on(text, names);
      if (r.few) return syncMenu(i, names, r.few);              // ek hi bot chuna -> baaki list se tick karo
      if (r.error) return reply(i, r.error);
      return i.reply(announceSyncOn(i, r.group));
    }
    const r = sync.off(i.options.getString('bots'), names);
    if (r.error) return reply(i, r.error);
    if (!r.removed.length) return reply(i, 'ℹ️ Inme se koi synced nahi tha - kuch nahi badla.');
    tellSync(i, r.removed, `⛓️‍💥 Sync **OFF** (${r.removed.join(', ')})${r.group.length ? ` - abhi synced: ${r.group.join(', ')}` : ''}.`);
    return i.reply(`⛓️‍💥 Sync se hataye: **${r.removed.join(', ')}**.${r.group.length ? ` Abhi synced: ${syncMembers()}` : ' Sync ab **OFF** hai.'}`);
  }

  // ── /guiclick (ek bot par) ───────────────────────────────────────────────────
  const guiSig = (d) => (d && d.open ? JSON.stringify([d.windowId, (d.slots || []).map((x) => [x.slot, x.label || x.name])]) : 'closed');

  async function performClick(name, target, slot) {
    const bot = bots.get(name);
    const startedAt = Date.now();
    const before = guiSig(gui.dumpOpenContainer(bot));
    // Ek waqt me ek hi click (dusra /guiclick tab tak ruka rehta hai). GUI khula hai par content slow aa raha ho to wait.
    const result = await bot.runExclusive(async () => {
      if (target === 'inv') return gui.useInventorySlot(bot, slot);
      if (bot.getOpenContainer()) await gui.waitForGui(bot, { timeoutMs: WAIT_GUI_OPEN_MS });
      return gui.clickSlotOnce(bot, slot);
    });
    const lab = result.label ? `"${gui.cleanLabel(result.label) || result.label}"${result.count > 1 ? ` x${result.count}` : ''}` : '';
    let text;
    if (target === 'inv') {
      text = result.ok ? `✅ **${name}**: used inventory slot **${slot}** ${lab}${result.moved ? ` (moved to hotbar slot ${result.hotbarSlot} first)` : ''}.`
        : `❌ **${name}**: inventory use failed — ${result.error || 'unknown reason'}`;
    } else {
      text = result.ok ? `✅ **${name}**: clicked slot **${slot}**${lab ? ` (${lab})` : ''}.` : `❌ **${name}**: click failed — ${result.error || 'unknown reason'}`;
    }
    return { result, text, startedAt, before };
  }

  /** Click ke baad GUI kaisa dikhta hai - card sirf tab jab auto GUI-log ne wo already print nahi kiya, warna null. */
  async function cardAfterClick(name, target, { result, startedAt, before }) {
    if (target !== 'gui' && !result.ok) return null;
    await sleep(1200);
    if ((lastGuiAnnouncedAt.get(name) || 0) >= startedAt) return null;
    const dump = gui.dumpOpenContainer(bots.get(name));
    if (!dump.open) return null;
    if (target === 'gui' && guiSig(dump) === before) return null;      // wahi GUI - kuch naya nahi
    return guiBox(name, target === 'inv' ? 'GUI opened by item' : 'GUI after click', dump);
  }

  /** Synced saathi ka click: result uske apne channel me. */
  async function peerClick(name, target, slot) {
    const done = await performClick(name, target, slot);
    queueTo(chanOf(name), done.text);
    const card = await cardAfterClick(name, target, done);
    if (card) queueTo(guiOn(name) ? guiCfg().channelId : chanOf(name), card);
  }

  // ── Slash commands ───────────────────────────────────────────────────────────
  const reply = (i, content) => i.reply({ content, flags: EPHEMERAL });
  const seasonOf = (i) => i.options.getString('session') || store.sessionForChannel(data, i.channelId);

  client.on(Events.InteractionCreate, async (i) => {
    try {
      if (i.isAutocomplete()) {
        if (!hasRole(i)) { try { return await i.respond([]); } catch { return; } }   // bina role ke suggestions (inventory/GUI naam) bhi nahi
        const f = i.options.getFocused(true);
        if (i.commandName === 'guiclick' && f.name === 'slot') {
          let choices = [];
          try { choices = slotChoices(i, String(f.value ?? '').trim()); } catch (e) { console.warn(`[Discord] guiclick autocomplete: ${e.message}`); }
          try { return await i.respond(choices); } catch { return; }
        }
        if (i.commandName === 'onjoin') {
          const sn = seasonOfChannel(i.channelId);
          const bot = sn && bots.get(sn);
          const typed = String(f.value ?? '').trim();
          let choices = [];
          try {
            if (f.name === 'step') choices = sn ? onjoin.delChoices(sn, typed) : [];
            else if (bot && f.name === 'inv') choices = gui.invSlotChoices(bot, typed);
            else if (bot && f.name === 'gui') {
              const dump = gui.dumpOpenContainer(bot);
              choices = dump.open ? gui.guiSlotChoices(dump.slots, typed) : gui.guiSlotChoices(lastGui.get(sn)?.slots || [], typed, ' (last seen)');
            }
          } catch (e) { console.warn(`[Discord] onjoin autocomplete: ${e.message}`); }
          try { return await i.respond(choices); } catch { return; }
        }
        if (i.commandName === 'sync' && f.name === 'bots') {
          const pool = i.options.getSubcommand() === 'off' ? sync.list() : Object.keys(data.sessions);
          try { return await i.respond(sync.choices(f.value, pool)); } catch { return; }
        }
        if (i.commandName === 'sc' && f.name === 'sc') {
          let choices = sc.delChoices(String(f.value ?? '').trim(), seasonOfChannel(i.channelId));
          const linked = syncPeers(store.sessionForChannel(data, i.channelId));
          if (linked.length) choices = choices.map((o) => (o.value === '*' ? { ...o, name: '🗑️ Sabhi sc delete karo - saare synced bots ke' } : o));
          try { return await i.respond(choices); } catch { return; }
        }
        if (i.commandName === 'sc' && f.name === 'block') {
          const sn = store.sessionForChannel(data, i.channelId) || (bots.size === 1 ? [...bots.keys()][0] : null);
          let choices = [];
          try { choices = sc.blockChoices(sn && bots.get(sn), String(f.value ?? '').trim()); } catch (e) { console.warn(`[Discord] sc autocomplete: ${e.message}`); }
          try { return await i.respond(choices); } catch { return; }
        }
        const typed = String(f.value || '').toLowerCase();
        const names = Object.keys(data.sessions).filter((n) => n.toLowerCase().includes(typed)).slice(0, 25);
        return i.respond(names.map((n) => ({ name: n, value: n })));
      }
      const label = i.commandName ? `/${i.commandName}` : '/sync';     // har reply rang wale box me
      for (const method of ['reply', 'editReply', 'followUp', 'update']) {
        const original = i[method]?.bind(i);
        if (original) i[method] = (payload) => original(ui.boxed(payload, label));
      }
      if (i.isStringSelectMenu?.() && i.customId === 'sync:pick') return await handleSyncPick(i);
      if (!i.isChatInputCommand()) return;
      if (!hasRole(i)) return reply(i, '⛔ You need the control role to use this bot. (Control role chahiye - admin se role maango.)');

      switch (i.commandName) {
        case 'newseason': {
          const name = i.options.getString('name', true).trim();
          const err = createSeason(name, i.channelId);
          if (err) return reply(i, err);
          return i.reply(`✅ Season **${name}** created and bound to this channel.\n`
            + '1) `/login` (sirf Microsoft login) ya seedha `/join address port`\n'
            + '2) Everything typed here goes to Minecraft through this bot: `/command` = command, plain text = chat.');
        }

        case 'login': {
          let name = store.sessionForChannel(data, i.channelId);
          const given = (i.options.getString('name') || '').trim();
          let created = false;
          if (!name) {
            if (!given) return reply(i, '❌ Ye channel kisi season se linked nahi. `/login name:bot1` chalao - season ban ke is channel se link ho jayega.');
            const err = createSeason(given, i.channelId);
            if (err) return reply(i, err);
            name = given; created = true;
          } else if (given && given !== name) {
            return reply(i, `❌ Ye channel season **${name}** ka hai. Naya season banane ke liye doosre channel me \`/login name:${given}\` chalao.`);
          }
          const bot = bots.get(name);
          if (bot.isOnline()) return reply(i, `✅ **${name}** already online (${bot.profile?.name || '?'}) - login valid hai.`);
          await i.reply(`🔑 **${name}** ka Microsoft login shuru${created ? ' (season bana ke is channel se link kar diya)' : ''}. Link + code abhi yahan aayega - sign in karo, server join nahi hoga.`);
          runLogin(name);                                           // result channel me aata hai
          return;
        }

        case 'join': {
          const name = seasonOf(i);
          if (!name || !bots.has(name)) return reply(i, '❌ No season here. Create one with `/newseason name` in this channel first.');
          let address = i.options.getString('address', true).trim();
          let port = i.options.getInteger('port');
          const m = /^([^:\s]+):(\d{1,5})$/.exec(address);          // "ip:port" typed in one go
          if (m && port == null) { address = m[1]; port = Number(m[2]); }
          port = port ?? 19132;
          const proxyId = i.options.getString('proxy');
          const proxy = proxyId ? PROXIES.find((p) => p.id === proxyId) : null;
          if (proxyId && !proxy) return reply(i, `❌ Proxy \`${proxyId}\` is not in proxies.json any more.`);
          const note = syncJoin(name, peersFor(i), address, port, proxy);
          await i.reply((proxy
            ? `⏳ **${name}** joining \`${address}:${port}\` via proxy **${proxyLabel(proxy)}** (NetherNet only - your IP stays hidden)…`
            : `⏳ **${name}** joining \`${address}:${port}\` (RakNet → NetherNet smart switch, up to 3 cycles)…`) + note);
          joinSession(name, address, port, proxy?.id);                         // result is posted to the channel; do not block the interaction
          return;
        }

        case 'leave': {
          const name = seasonOf(i);
          if (!name || !bots.has(name)) return reply(i, '❌ No season here.');
          const peers = peersFor(i);
          await Promise.all([name, ...peers].map((n) => { cancelPendingJoin(n); cancelOnjoin(n); sessionOf(n).online = false; return bots.get(n).leave(); }));
          persist();
          for (const n of peers) syncLine(n, name, '`/leave` - server chhod diya');
          return i.reply(`👋 **${name}** left the server.${syncNote(peers, [])}`);
        }

        case 'setlogchannel': {
          const ch = i.options.getChannel('channel') || i.channel;
          data.logChannelId = ch.id;
          persist();
          while (logBacklog.length) queueTo(ch.id, logBacklog.shift());
          return i.reply(`✅ Logs will be sent to <#${ch.id}>.`);
        }

        case 'setguilog': {
          const ch = i.options.getChannel('channel') || i.channel;
          const g = guiCfg();
          g.channelId = ch.id; g.enabled = true; g.seasons = {};
          persist();
          return i.reply(`✅ Saare seasons ke bots ki GUI info ab <#${ch.id}> me aayegi (sirf named slots, slot number ke saath).\n\`/guilog off\` / \`/guilog on\` se printing band/chalu. Ek season ke liye: \`/guilog off session:bot1\`.`);
        }

        case 'guilog': {
          const on = i.options.getString('mode', true) === 'on';
          const sess = i.options.getString('session');
          const g = guiCfg();
          if (sess) {
            if (!bots.has(sess)) return reply(i, `❌ Season **${sess}** nahi mila.`);
            g.seasons[sess] = on;
          } else {
            g.enabled = on; g.seasons = {};
          }
          persist();
          const warn = g.channelId ? '' : '\n⚠️ Abhi GUI log channel set nahi hai - pehle `/setguilog` chalao.';
          return i.reply(`${on ? '🟢' : '⏸️'} GUI log **${on ? 'ON' : 'OFF'}** (${sess ? `season ${sess}` : 'saare seasons'}).${warn}`);
        }

        case 'guiclick': {
          const name = seasonOf(i);
          if (!name || !bots.has(name)) return reply(i, '❌ Is channel me koi season nahi. `/newseason name` pehle chalao.');
          const bot = bots.get(name);
          const target = i.options.getString('action') || 'gui';
          const slot = i.options.getInteger('slot', true);
          const peers = peersFor(i);
          const spread = () => fanOut(name, peers, `\`/guiclick ${target} slot:${slot}\``, (n) => peerClick(n, target, slot));
          if (!bot.isOnline()) return reply(i, `⚠️ **${name}** online nahi hai - pehle \`/join\`.${spread()}`);
          await i.deferReply();

          const note = spread();                                        // saathi bots isi waqt click karte hain
          const done = await performClick(name, target, slot);
          await i.editReply(`${done.text}${note}`);

          try {
            const card = await cardAfterClick(name, target, done);
            if (!card) return;
            if (guiOn(name) && guiCfg().channelId !== i.channelId) {
              queueTo(guiCfg().channelId, card);
              await i.followUp({ content: `🪟 **${name}**: GUI info <#${guiCfg().channelId}> me bheji.`, flags: EPHEMERAL });
            } else {
              await i.followUp({ embeds: [card.embed] });
            }
          } catch (e) { console.warn(`[Discord] guiclick follow-up failed: ${e.message}`); }
          return;
        }

        case 'refresh': {
          const name = seasonOf(i);
          if (!name || !bots.has(name)) return reply(i, '❌ Is channel me koi season nahi.');
          const refreshText = async (n) => {
            const r = await bots.get(n).refresh();
            const parts = [];
            if (r.respawned) parts.push('💀➡️🟢 bot mara hua tha - respawn bhej diya');
            if (r.closedGui) parts.push('🪟 khula GUI close kar diya');
            return parts.length ? `🔄 **${n}**: ${parts.join(' · ')}.` : `🔄 **${n}**: bot zinda hai aur koi GUI khula nahi - refresh karne ko kuch nahi tha.`;
          };
          const note = fanOut(name, peersFor(i), '`/refresh`', async (n) => queueTo(chanOf(n), await refreshText(n)));
          if (!bots.get(name).isOnline()) return reply(i, `⚠️ **${name}** online nahi hai - pehle \`/join\`.${note}`);
          return i.reply(`${await refreshText(name)}${note}`);
        }

        case 'removeseason': {
          const name = seasonOf(i);
          if (!name || !bots.has(name)) return reply(i, '❌ No such season.');
          cancelPendingJoin(name);
          cancelOnjoin(name);
          onjoin.remove(name, '*');
          sync.remove(name);
          await bots.get(name).leave();
          bots.delete(name);
          delete data.sessions[name];
          persist();
          return i.reply(`🗑️ Season **${name}** removed. (Its Microsoft login stays cached in \`.auth_cache/${name}\`.)`);
        }

        case 'seasons': {
          const list = [...bots.values()];
          if (!list.length) return reply(i, 'No seasons yet - `/newseason name`.');
          const ICON = { online: '🟢', connecting: '🟡', reconnecting: '🟠', offline: '⚪' };
          const LABEL = { online: 'Online', connecting: 'Connecting', reconnecting: 'Reconnecting', offline: 'Offline' };
          let online = 0; let total = 0;
          const fields = list.slice(0, 25).map((b) => {
            const st = b.status(); const sess = sessionOf(st.name); const sv = sess?.server;
            const up = st.state === 'online' ? uptimeOf(st.name) : null;
            if (st.state === 'online') online++;
            if (up) total += up;
            const px = sv?.proxy ? PROXIES.find((p) => p.id === sv.proxy) : null;
            const lines = [
              `👤 **Account:** ${st.account ? `\`${st.account}\`` : '_login nahi_'}`,
              `🖥️ **Server:** ${sv ? `\`${sv.address}:${sv.port}\`` : '—'}${st.transport ? ` · ${st.transport}` : ''}${st.version && st.state === 'online' ? ` · v${st.version}` : ''}`,
              `🛰️ **Proxy:** ${px ? `${px.location} · \`${px.id}\`` : sv?.proxy ? `\`${sv.proxy}\`` : 'Direct (no proxy)'}`,
              `⏱️ **Uptime:** ${up !== null ? `**${fmtDur(up)}**` : '—'}`,
              sess?.channelId ? `💬 <#${sess.channelId}>` : null,
            ].filter(Boolean);
            return { name: `${ICON[st.state]} ${st.name} — ${LABEL[st.state]}`, value: lines.join('\n') };
          });
          const n = list.length;
          const color = online === n ? COLORS.ok : online ? COLORS.warn : COLORS.closed;
          const head = `**${n}** season${n > 1 ? 's' : ''} · 🟢 **${online}** online · ⚪ **${n - online}** offline\n⏱️ Combined uptime: **${online ? fmtDur(total) : '—'}**`;
          const more = n > 25 ? `\n… aur ${n - 25} seasons (Discord limit 25)` : '';
          return i.reply({ embeds: [box({ color, title: '🌐 Seasons Dashboard', description: head + more, fields, footer: 'Live status • /seasons dobara chalao refresh ke liye' }).embed] });
        }

        case 'sync': return handleSync(i);
        case 'onjoin': return handleOnjoin(i);

        case 'sc': {
          const sub = i.options.getSubcommand();
          if (sub === 'del') {
            const sn = seasonOfChannel(i.channelId);
            if (!sn) return reply(i, '❌ `/sc del` kisi season ke channel me chalao - har season ke apne sc hote hain.');
            const r = sc.remove(i.options.getString('sc'), sn);
            if (r.ambiguous) return reply(i, `❌ ${r.left.length} sc saved hain - \`sc\` option me suggestion se chuno (ya "Sabhi").`);
            if (r.notFound) return reply(i, '❌ Ye sc nahi mila - `sc` option ke suggestions me se chuno.');
            // synced: "Sabhi" = har synced bot ke sab; warna wahi user+cmd jo yahan se hata
            const every = String(i.options.getString('sc') ?? '').trim() === '*';
            const cleared = [];
            for (const n of peersFor(i)) {
              const gone = every ? sc.remove('*', n).removed : sc.removeSame(r.removed, n);
              if (!gone.length) continue;
              cleared.push(n);
              syncLine(n, sn, `\`/sc del\` - ${gone.map((c) => `**${c.name}** → \`${c.cmd}\``).join(', ')} delete`);
            }
            const note = cleared.length ? `\n🔗 sync: ${cleared.join(', ')} se bhi delete kiya` : '';
            scList = sc.loadAll();
            if (!r.removed.length) return reply(i, `${r.junk ? '🗑️ Purani/kharab `/sc` file hata di. Ab `/sc set` se naya banao.' : `ℹ️ **${sn}** me koi \`/sc\` saved nahi hai - delete karne ko kuch nahi.${r.others && !cleared.length ? ` (Doosre seasons me ${r.others} saved hain, unhe chhua nahi.)` : ''}`}${note}`);
            const old = r.removed.map((c) => `**${c.name}** → \`${c.cmd}\` · ${c.action}`).join(', ');
            return i.reply(`🗑️ **${sn}**: \`/sc\` delete ho gaya (${old}).${r.left.length ? ` Is season me baaki ${r.left.length} saved.` : ' Is season me ab koi chat command action nahi chalayega.'}${note}`);
          }
          if (sub === 'run') {
            const v = sc.validateRun({ action: i.options.getString('action', true), x: i.options.getInteger('x'), y: i.options.getInteger('y'), z: i.options.getInteger('z'), block: i.options.getString('block') });
            if (!v.ok) return reply(i, v.error);
            const sn = seasonOfChannel(i.channelId);
            const bot = sn && bots.get(sn);
            if (!bot) return reply(i, '❌ `/sc run` kisi season ke channel me chalao (ya sirf ek season rakho).');
            const note = fanOut(sn, peersFor(i), `\`/sc run\` ${sc.describe(v.cfg)}`, async (n) => {
              const peer = bots.get(n);
              const r = await peer.runExclusive(() => sc.runAction(peer, v.cfg));
              await reportSc(n, '/sc run', `**/sc run** (sync: ${sn})`, v.cfg, r, 'sync run');
            });
            if (!bot.connected) return reply(i, `❌ **${sn}** abhi online nahi hai - pehle \`/join\`.${note}`);
            await i.reply(`▶️ **${sn}** — ${sc.describe(v.cfg)} (ek baar, save nahi hoga)…${note}`);
            bot.runExclusive(() => sc.runAction(bot, v.cfg))
              .then((r) => reportSc(sn, '/sc run', '**/sc run**', v.cfg, r, 'run'))
              .catch((e) => console.warn(`[SC:${sn}] run error: ${e.message}`));
            return;
          }
          const v = sc.validate({
            season: seasonOfChannel(i.channelId), user: i.options.getString('user', true), cmd: i.options.getString('cmd', true), action: i.options.getString('action', true),
            x: i.options.getInteger('x'), y: i.options.getInteger('y'), z: i.options.getInteger('z'), block: i.options.getString('block'),
          });
          if (!v.ok) return reply(i, v.error);
          const r = sc.add(v.cfg);
          if (!r.ok) return reply(i, '❌ Config file save nahi hui (disk write fail) - console log dekho.');
          // synced: har saathi ke liye uski apni copy (offline ho tab bhi - ye sirf save hai)
          const copied = []; const notSaved = [];
          for (const n of peersFor(i)) {
            if (!sc.add({ ...v.cfg, season: n }).ok) { notSaved.push(`${n} (save fail)`); continue; }
            copied.push(n);
            syncLine(n, v.cfg.season, `\`/sc set\` **${v.cfg.name}** → \`${v.cfg.cmd}\` → ${sc.describe(v.cfg)} (saved)`);
          }
          scList = sc.loadAll();
          const owners = [v.cfg.season, ...copied];
          return i.reply(`✅ \`/sc\` ${r.replaced ? 'updated' : 'saved'} (season **${v.cfg.season}**): **${v.cfg.name}** → \`${v.cfg.cmd}\` → ${sc.describe(v.cfg)}\nJab **${v.cfg.name}** game chat me exactly \`${v.cfg.cmd}\` bhejega, bot turant ye karega. Sirf **${owners.join(', ')}** ${owners.length > 1 ? 'bots' : 'bot'} ye karega. Restart ke baad bhi yaad rahega. (Is season ke saved: ${r.list.filter((c) => c.season === v.cfg.season).length})${syncNote(copied, notSaved)}`);
        }
        default:
      }
    } catch (e) {
      console.warn(`[Discord] interaction error: ${e.stack || e.message}`);
      const msg = `❌ ${clip(e)}`;
      try { (i.replied || i.deferred) ? await i.followUp({ content: msg, flags: EPHEMERAL }) : await i.reply({ content: msg, flags: EPHEMERAL }); } catch { /* interaction expired */ }
    }
  });

  // ── Discord → Minecraft: anything typed in a season's channel ──────────────────
  client.on(Events.MessageCreate, async (msg) => {
    if (msg.author.bot || !msg.content?.trim()) return;
    const name = store.sessionForChannel(data, msg.channelId);
    if (!name || !bots.has(name)) return;
    if (roleIds.length && !msg.member && msg.guild) { try { await msg.guild.members.fetch(msg.author.id); } catch { /* member nahi mila -> role nahi maana jayega */ } }
    if (!hasRole(msg)) { try { await msg.react('⛔'); } catch { /* no permission */ } return; }

    const targets = [name, ...syncPeers(name)];                 // synced ho to message sab saathiyon se bhi jata hai
    const ready = targets.filter((n) => bots.get(n).isOnline());
    const offline = targets.filter((n) => !ready.includes(n));
    if (!ready.length) {
      const who = targets.length > 1 ? `Koi bhi synced bot (${targets.join(', ')}) online nahi hai.` : `**${name}** is not online.`;
      try { await msg.react('❌'); await msg.reply(ui.boxed({ content: `⚠️ ${who} Use \`/join\` first.`, allowedMentions: { repliedUser: false } })); } catch { /* ignore */ }
      return;
    }
    const failed = new Set();
    for (const line of msg.content.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 5)) {
      for (const n of ready) {
        if (failed.has(n)) continue;
        if (n !== name) syncLine(n, name, `\`${line.slice(0, 200).replace(/`/g, "'")}\``);
        try {
          bots.get(n).send(line.slice(0, 500));                   // raw, exactly as typed - no Discord name is added
        } catch (e) {
          failed.add(n);
          console.warn(`[Discord] bridge (${n}) failed: ${e.message}`);
        }
      }
      await sleep(350);
    }
    const problems = [...offline.map((n) => `${n} (offline)`), ...[...failed].map((n) => `${n} (send fail)`)];
    try {
      await msg.react(failed.size === ready.length ? '❌' : problems.length ? '⚠️' : '✅');
      if (targets.length > 1 && problems.length) await msg.reply(ui.boxed({ content: `🔗 sync skip: ${problems.join(', ')}`, allowedMentions: { repliedUser: false } }));
    } catch { /* no permission */ }
  });

  // ── Slash-command registration (Missing Access = galat guild id / bot us server me nahi / scope missing) ──
  async function registerCommands() {
    const rest = new REST({ version: '10' }).setToken(token);
    const body = buildCommands();
    const appId = client.application.id;
    const guilds = [...(client.guilds?.cache?.values?.() || [])];
    console.log(`[Discord] bot in servers me hai: ${guilds.length ? guilds.map((g) => `${g.name} (${g.id})`).join(', ') : 'KOI NAHI - invite link se bot ko server me add karo'}`);

    const tryPut = async (route, label) => {
      const res = await rest.put(route, { body });
      console.log(`[Discord] slash commands registered ${label}`);
      if (Array.isArray(res)) {                                 // Discord ne jo wapas bheja: confirm ki sab commands pahunchi
        const got = new Set(res.map((c) => c.name));
        console.log(`[Discord] ${res.length} commands live: ${res.map((c) => `/${c.name}`).join(' ')}`);
        const missing = body.map((c) => c.name).filter((n) => !got.has(n));
        if (missing.length) console.warn(`[Discord] ⚠️ ye commands Discord ne accept nahi ki: ${missing.join(', ')}`);
      }
    };

    let target = guildId;
    if (target && guilds.length && !guilds.some((g) => g.id === target)) {
      console.warn(`[Discord] ⚠️ DISCORD_GUILD_ID=${target} bot ke servers me nahi hai (upar list dekho) - ye galat ID ya doosre server ki ID hai.`);
      if (guilds.length === 1) {
        target = guilds[0].id;
        console.warn(`[Discord]    bot ka ek hi server hai, isliye ${guilds[0].name} (${target}) me register kar raha hoon. .env me DISCORD_GUILD_ID=${target} kar do.`);
      } else {
        target = null;
      }
    }

    if (target) {
      try {
        await tryPut(Routes.applicationGuildCommands(appId, target), `to guild ${target} (instant)`);
        return;
      } catch (e) {
        console.warn(`[Discord] guild ${target} me register nahi hua: ${e.message}`);
        if (/Missing Access|50001/i.test(e.message)) {
          console.warn('[Discord]    Is server me bot ke paas applications.commands scope nahi hai (ya ye alag bot/application ka invite tha).\n'
            + `[Discord]    Fix: Developer Portal > OAuth2 > URL Generator > scopes: bot + applications.commands, "Client ID" ${appId} wala link banao, usi link se bot ko is server me dobara add karo.`);
        }
        console.warn('[Discord]    Fallback: global registration try kar raha hoon (1 ghante tak lag sakta hai dikhne me).');
      }
    }
    try {
      await tryPut(Routes.applicationCommands(appId), 'globally (up to ~1h to show up)');
    } catch (e) {
      console.error(`[Discord] could not register slash commands: ${e.message}`);
    }
  }

  // ── Boot ───────────────────────────────────────────────────────────────────────
  client.once(Events.ClientReady, async () => {
    console.log(`[Discord] logged in as ${client.user.tag}`);
    await registerCommands();

    // Restore seasons; bots that were online rejoin one by one (spaced out, so logins don't pile up).
    let delay = 0;
    for (const name of Object.keys(data.sessions)) {
      const bot = spawnBot(name);
      const s = data.sessions[name];
      if (s.online && s.server) {
        setTimeout(() => {
          sendLog(box({ color: COLORS.info, title: `♻️ ${name}`, description: `Restoring → \`${s.server.address}:${s.server.port}\`` }));
          joinSession(name, s.server.address, s.server.port, s.server.proxy);
        }, delay);
        delay += 3000;
      }
      void bot;
    }
  });

  client.on(Events.Error, (e) => console.warn(`[Discord] client error: ${e.message}`));
  await client.login(token);
}

module.exports = { startDiscord, buildCommands };
