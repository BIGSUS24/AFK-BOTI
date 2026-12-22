'use strict';

/**
 * sc.js - "/sc": player + chat command + action save karo (kai sc ek saath ho sakte hain); wo player game chat me
 * exactly wahi command bheje to bot turant action chalata hai. `/sc run` = wahi action ek baar, bina save kiye.
 *
 *   /sc set user:skSky cmd:pull action:click x:10 y:64 z:12            -> block pe right-click (lever / door / trapdoor / chest / spawner)
 *   /sc set user:skSky cmd:pull action:place x:10 y:64 z:12 block:cobblestone   -> inventory ka block (suggestions) place
 *   /sc set user:skSky cmd:pull action:click                            -> x y z KHALI: bot jahan dekh raha hai wahi block click (aim-click)
 *   /sc run action:click x:10 y:64 z:12                                -> abhi ek baar chalao, JSON me save NAHI
 *   /sc del [sc]                                                       -> saved sc delete (naam suggest hote hain)
 *
 * Saved: .auth_cache/sc.json = [ { season, name, cmd, action, x, y, z, block? }, ... ]
 *   sc SEASON-WISE hai: jis season ke channel me `/sc set` chalaya wahi bot us sc pe chalta hai (season+user+cmd = ek sc; dobara set = update)
 *
 * Packets = existing bot primitives (item_use / click_block, hotbar select, item_stack_request move) - gui.js.
 * Sender hamesha chat packet ke structured field se aata hai (type "chat" -> source_name,
 * "translation chat.type.text" -> parameters[0]); message text me naam dhoondh kar kabhi nahi.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const gui = require('./gui');

const file = () => path.join(store.ROOT, 'sc.json');
const DEDUPE_MS = 2000;                     // same player + same command is window me ek hi baar chalta hai
const NAME_MAX = 32;
const CMD_MAX = 100;
const ACTIONS = ['click', 'place'];
const REACH = 6;                            // blocks (eye -> block centre); usse door ho to click nahi jata
const COORD_MAX = 30000000;

const clean = (s) => String(s ?? '').replace(/§./g, '').trim();
const lower = (s) => String(s ?? '').toLowerCase();

// ── JSON config ─────────────────────────────────────────────────────────────────────────────

const isCoord = (n) => Number.isInteger(n) && Math.abs(n) <= COORD_MAX;

/** Ek sc ki pehchaan: season + player (case-insensitive) + cmd. Same teeno dobara set = purana update. Har sc ek season (bot) ka hota hai. */
const keyOf = (c) => `${c.season}|${lower(c.name)}|${c.cmd}`;
/** Autocomplete value (<=100 chars): key ka chhota stable hash. */
const idOf = (c) => crypto.createHash('sha1').update(keyOf(c)).digest('hex').slice(0, 10);

/** Raw JSON entry -> clean cfg, or null when incomplete / old format. */
function normalize(raw) {
  const season = String(raw?.season ?? '').trim();
  const name = clean(raw?.name);
  const cmd = String(raw?.cmd ?? '').trim();
  const { action, x, y, z } = raw || {};
  const block = String(raw?.block ?? '').trim();
  if (!season || !name || !cmd || !ACTIONS.includes(action)) return null;      // season ke bina (purana global format) ignore
  const none = [x, y, z].every((v) => v === undefined || v === null);
  if (action === 'click' && none) return { season, name, cmd, action };         // aim-click: coordinates nahi
  if (![x, y, z].every(isCoord)) return null;
  if (action === 'place') return block ? { season, name, cmd, action, x, y, z, block } : null;
  return { season, name, cmd, action, x, y, z };
}

/** Saved list (array). Old single-object file is read too. Missing / broken file -> []. */
function loadAll() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    const seen = new Set(); const out = [];
    for (const r of Array.isArray(raw) ? raw : [raw]) {
      const c = normalize(r);
      if (c && !seen.has(keyOf(c))) { seen.add(keyOf(c)); out.push(c); }
    }
    return out;
  } catch { return []; }
}

/** @returns {boolean} true when written. Atomic (tmp + rename), same as store.js. Empty list -> file removed. */
function saveAll(list) {
  try {
    if (!list.length) { fs.rmSync(file(), { force: true }); return true; }
    fs.mkdirSync(store.ROOT, { recursive: true });
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
    fs.renameSync(tmp, file());
    return true;
  } catch (e) {
    console.warn(`[SC] could not save ${file()}: ${e.message}`);
    return false;
  }
}

/** Add or update (same user+cmd). @returns {{ok:boolean, list, replaced}} */
function add(cfg) {
  const list = loadAll();
  const i = list.findIndex((c) => keyOf(c) === keyOf(cfg));
  if (i >= 0) list[i] = cfg; else list.push(cfg);
  return { ok: saveAll(list), list, replaced: i >= 0 };
}

/**
 * Delete saved sc - SIRF is `season` ke. target = autocomplete id, "*" (is season ke sab), player name (agar uska ek hi sc ho) ya
 * undefined (sirf jab is season me ek hi saved ho). Doosre seasons ke sc kabhi nahi chhue jate.
 * @returns {{removed:object[], left:object[], ambiguous?:boolean, notFound?:boolean, junk?:boolean, others?:number}}
 */
function remove(target, season) {
  const all = loadAll();
  if (!all.length) {                                        // kuch parse nahi hota: broken / old-format file ho to bhi saaf
    const junk = fs.existsSync(file());
    if (junk) { try { fs.rmSync(file(), { force: true }); } catch { /* ignore */ } }
    return { removed: [], left: [], junk };
  }
  const mine = all.filter((c) => c.season === season);
  const others = all.length - mine.length;
  if (!mine.length) return { removed: [], left: [], others };
  const t = String(target ?? '').trim();
  const finish = (removed) => {
    const left = mine.filter((c) => !removed.includes(c));
    saveAll(all.filter((c) => !removed.includes(c)));
    return { removed, left, others };
  };
  if (t === '*') return finish(mine);
  if (!t) return mine.length > 1 ? { removed: [], left: mine, ambiguous: true, others } : finish([mine[0]]);
  let hit = mine.find((c) => idOf(c) === t);
  if (!hit) { const same = mine.filter((c) => lower(c.name) === lower(t)); if (same.length === 1) hit = same[0]; }
  return hit ? finish([hit]) : { removed: [], left: mine, notFound: true, others };
}

/** /sync: `like` jaise (same user+cmd) sc is `season` se bhi delete. @returns {object[]} jo hate */
function removeSame(like, season) {
  const keys = new Set(like.map((l) => keyOf({ ...l, season })));
  const all = loadAll();
  const removed = all.filter((c) => keys.has(keyOf(c)));
  if (removed.length) saveAll(all.filter((c) => !keys.has(keyOf(c))));
  return removed;
}

/** One-line description of the action, for Discord messages. */
/** Coordinates nahi = aim-click (bot jahan dekh raha hai). */
const isLook = (c) => c.x === undefined || c.x === null;
const describe = (c) => (isLook(c) ? 'right-click **jahan bot dekh raha hai** (aim-click)' : c.action === 'place' ? `place **${c.block}** @ ${c.x} ${c.y} ${c.z}` : `right-click @ ${c.x} ${c.y} ${c.z}`);

/** action + coordinates (+ block for place) - /sc set aur /sc run dono. @returns {{ok:true,target}|{ok:false,error}} */
function validateTarget(o) {
  if (!ACTIONS.includes(o.action)) return { ok: false, error: '❌ `action` = click ya place.' };
  const given = ['x', 'y', 'z'].filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== '');
  if (given.length === 0) {
    if (o.action === 'click') return { ok: true, target: { action: 'click' } };         // aim-click: bot jahan dekh raha hai
    return { ok: false, error: '❌ `action:place` ke liye `x` `y` `z` chahiye (aim-click sirf `click` me hota hai).' };
  }
  if (given.length < 3) return { ok: false, error: '❌ `x` `y` `z` teeno do, ya teeno khali chhodo (khali = bot jahan dekh raha hai wahi click).' };
  const x = Number(o.x); const y = Number(o.y); const z = Number(o.z);
  if (![x, y, z].every(isCoord)) return { ok: false, error: '❌ `x` `y` `z` poore numbers (integer) hone chahiye.' };
  if (o.action === 'click') return { ok: true, target: { action: 'click', x, y, z } };
  const block = String(o.block ?? '').trim();
  if (!block || block.length > 100) return { ok: false, error: '❌ `action:place` ke liye `block` chahiye - inventory se suggestion me se chuno (bot online ho to dikhte hain).' };
  return { ok: true, target: { action: 'place', x, y, z, block } };
}

/** /sc set. @param {{user,cmd,action,x,y,z,block}} o  @returns {{ok:true,cfg}|{ok:false,error}} */
function validate(o) {
  const season = String(o.season ?? '').trim();
  if (!season) return { ok: false, error: '❌ `/sc set` kisi season ke channel me chalao - sc usi season (bot) ka hota hai.' };
  const name = String(o.user ?? '').replace(/\s+/g, ' ').trim();
  const cmd = String(o.cmd ?? '').trim();
  if (!name || name.length > NAME_MAX || /[\u0000-\u001f§]/.test(name)) return { ok: false, error: `❌ \`user\` 1-${NAME_MAX} characters ka Minecraft username hona chahiye.` };
  if (!cmd || cmd.length > CMD_MAX || /[\u0000-\u001f§]/.test(cmd)) return { ok: false, error: `❌ \`cmd\` 1-${CMD_MAX} characters ka plain chat text hona chahiye.` };
  if (cmd.startsWith('/')) return { ok: false, error: '❌ `cmd` "/" se shuru nahi ho sakta - game me "/" wale messages chat nahi, command hote hain. `pull` jaisa plain text daalo.' };
  const t = validateTarget(o);
  return t.ok ? { ok: true, cfg: { season, name, cmd, ...t.target } } : t;
}

/** /sc run: sirf action + coordinates (+ block). Kuch save nahi hota. @returns {{ok:true,cfg}|{ok:false,error}} */
function validateRun(o) {
  const t = validateTarget(o);
  return t.ok ? { ok: true, cfg: t.target } : t;
}

/** /sc del suggestions: "skSky → pull · click @ x y z"; kai ho to last me "Sabhi". */
function delChoices(typed = '', season) {
  const list = loadAll().filter((c) => c.season === season);
  const q = String(typed).toLowerCase();
  const clip = (t) => (t.length > 100 ? `${t.slice(0, 99)}…` : t);
  const out = list
    .map((c) => ({ name: clip(`${c.name} → ${c.cmd} · ${c.action === 'place' ? `place ${c.block}` : 'click'} @ ${isLook(c) ? 'aim' : `${c.x} ${c.y} ${c.z}`}`), value: idOf(c) }))
    .filter((o) => !q || o.name.toLowerCase().includes(q));
  if (list.length > 1 && (!q || 'sabhi all'.includes(q))) out.push({ name: `🗑️ Sabhi ${list.length} sc delete karo`, value: '*' });
  return out.slice(0, 25);
}

// ── Chat matching ───────────────────────────────────────────────────────────────────────────

/** `[tag]` blocks (emoji / text) nikaal do. */
const stripTags = (t) => t.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Server ki formatted chat line: "<rank> <name> [tag]» <message>" (jaise "MEMBER skSky [🍪 COOKIE]» pull").
 * Line PEHLE "»" pe kategi: left = server ka banaya prefix (rank + naam), right = player ka message. Player ke message
 * me aur "»" ho to bhi wo message ka hissa hai - prefix kabhi message se nahi aata. Prefix se [tags] hatte hain, phir
 * naam = poora prefix ya prefix ka pehla word (rank) hata kar. Bina "»" wali line (system / announcements) -> null.
 */
function parseLine(line) {
  const i = String(line ?? '').indexOf('»');
  if (i < 0) return null;
  const pre = stripTags(clean(line.slice(0, i)));
  if (!pre) return null;
  const words = pre.split(' ');
  const names = words.length > 1 ? [pre, words.slice(1).join(' ')] : [pre];     // [rank-wala, rank hata ke]
  return { names, message: clean(line.slice(i + 1)) };
}

/** Same text formatChat() ko Discord pe dikhata hai, translation params ke saath. */
function lineOf({ message, parameters }) {
  const params = (parameters || []).map(clean);
  let k = 0;
  let t = clean(message);
  if (/^%[\w.]+$/.test(t)) t = t.slice(1);                  // "%chat.type.x" key -> "chat.type.x"; "%s » %s" format string stays
  t = t.replace(/%s|%\d\$s/g, () => params[k++] ?? '');
  return k === 0 && params.length ? `${t} ${params.join(' ')}` : t;
}

/** Bot 'chat' event -> { names: [candidate sender names], message } for real player chat only, else null. */
function parseChat(chat = {}) {
  const { type, sender, message, parameters } = chat;
  if (process.env.SC_DEBUG) console.log(`[SC:debug] ${JSON.stringify({ type, sender, message, parameters })}`);
  if (type === 'chat' && clean(sender)) return { names: [clean(sender)], message: clean(message) };                 // structured sender
  if (type === 'translation' && String(message || '').replace(/^%/, '') === 'chat.type.text') {
    return { names: [clean(parameters?.[0])], message: clean(parameters?.[1]) };
  }
  if (type === 'chat' || type === 'raw' || type === 'system' || type === 'translation') return parseLine(lineOf({ message, parameters }));
  return null;                              // whisper / tip / popup / announcement ... never a trigger
}

const lastFired = new Map();                // bot name -> ms

/**
 * Should this chat event start an action?  `list` = saved sc list (ya ek cfg). `selfNames` = bot ke apne naam (uski chat ignore).
 * Returns { cfg, sender, cmd } or null. Trigger "fired" mark hota hai, to duplicate event (same sc, 2s) drop hota hai.
 */
function match(list, botName, chat, selfNames = [], now = Date.now()) {
  const cfgs = (Array.isArray(list) ? list : list ? [list] : []).filter((c) => c.season === undefined || c.season === botName);   // har sc sirf apne season ke bot pe chalta hai
  if (!cfgs.length) return null;
  const p = parseChat(chat);
  if (!p) return null;
  const names = p.names.filter(Boolean).map(lower);
  if (!names.length) return null;
  if (selfNames.some((n) => n && names.includes(lower(n)))) return null;  // bot's own messages (incl. Discord bridge)
  for (const cfg of cfgs) {
    if (!names.includes(lower(cfg.name))) continue;
    if (p.message !== cfg.cmd) continue;                                  // exact command
    const k = `${botName}|${keyOf(cfg)}`;
    const last = lastFired.get(k);
    if (last !== undefined && now - last < DEDUPE_MS) return null;        // duplicate chat event
    lastFired.set(k, now);
    return { cfg, sender: cfg.name, cmd: cfg.cmd };
  }
  return null;
}

// ── Action ──────────────────────────────────────────────────────────────────────────────────

/** Bedrock face ids: 0 down, 1 up, 2 north(-z), 3 south(+z), 4 west(-x), 5 east(+x) - the side of the block that faces the bot. */
function faceToward(eye, c) {
  const v = { x: eye.x - c.x, y: eye.y - c.y, z: eye.z - c.z };
  const ax = Math.abs(v.x); const ay = Math.abs(v.y); const az = Math.abs(v.z);
  if (ay >= ax && ay >= az) return v.y > 0 ? 1 : 0;
  if (ax >= az) return v.x > 0 ? 5 : 4;
  return v.z > 0 ? 3 : 2;
}
const CLICK_POS = [[0.5, 0, 0.5], [0.5, 1, 0.5], [0.5, 0.5, 0], [0.5, 0.5, 1], [0, 0.5, 0.5], [1, 0.5, 0.5]];

const EYE_H = 1.62;
/**
 * Bot ki eye position. Bedrock me server jo position deta hai wo aksar EYE level hoti hai (feet + 1.62), par bot ki
 * `pos` kabhi feet bhi ho sakti hai - zameen pe khade player ka feet y (poora number / slab .5) hota hai, eye y ka
 * fraction ~.62. Isse pehchan kar sahi eye nikalte hain (galat eye = galat pitch = bot block ko dekhta hi nahi).
 */
function eyeOf(bot) {
  const { x, y, z } = bot.pos;
  const f = ((y % 1) + 1) % 1;
  const isEye = Math.abs(f - 0.62) < 0.03;
  return { x, y: isEye ? y : y + EYE_H, z, detected: isEye ? 'eye' : 'feet' };
}

/** Rotation server ko bhejo: modern = player_auth_input (move packet), 1.21.80 se purane = legacy move_player. */
function sendLook(bot) {
  if (bot._isAtLeast('1.21.80')) { bot._sendAuthInput(); return; }
  try {
    const { pitch, yaw } = bot.rot;
    const e = eyeOf(bot);
    bot.client?.queue('move_player', {
      runtime_id: Number(bot.runtimeId || 0), position: { x: e.x, y: e.y, z: e.z }, pitch, yaw, head_yaw: yaw,      // < 1.21.80: runtime ids are varint (number)
      mode: 'normal', on_ground: true, ridden_runtime_id: 0, tick: 0n,
    });
  } catch { /* connection closing */ }
}

const AIM_WAIT_MS = 150;                    // rotation server tak pahunchne/apply hone ka time (~3 ticks) - click se pehle
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

/**
 * Bot ko block ke center ki taraf mod do (camera formula = bot._camera) aur rotation frame turant bhejo.
 * Click ke waqt server ko bot ka aim block pe dikhna chahiye - isliye caller `aimed.settle()` ka wait karta hai.
 * @returns {{ off:number, at:number }} off = purane aim se kitne degree ka farak (chhota = pehle se aim me)
 */
function aimAt(bot, eye, c) {
  const dx = c.x - eye.x; const dy = c.y - eye.y; const dz = c.z - eye.z;
  const len = Math.hypot(dx, dy, dz) || 1;
  const want = { yaw: (Math.atan2(-dx, dz) * 180) / Math.PI, pitch: (-Math.asin(dy / len) * 180) / Math.PI };
  const cur = bot.rot || { yaw: 0, pitch: 0 };
  const off = Math.max(Math.abs(wrap180(want.yaw - Number(cur.yaw || 0))), Math.abs(want.pitch - Number(cur.pitch || 0)));
  bot.rot = want;
  sendLook(bot);
  return { off, at: Date.now() };
}

/** Aim apply hone tak ruko (sirf jab aim badla ho), phir click se theek pehle taaza aim frame bhejo. */
async function settleAim(bot, aim) {
  const left = AIM_WAIT_MS - (Date.now() - aim.at);
  if (aim.off > 0.5 && left > 0) await sleep(left);
  sendLook(bot);
}

const FEEDBACK_MS = 1200;
/**
 * Click ke baad server ka response dekhta hai: update_block (block ki state badli / place hua), level_sound_event
 * (lever/door/trapdoor ki awaaz) target ke aas-paas, aur containerOpen (chest / spawner / furnace ka GUI khula).
 * Kuch nahi aaya = server ne click ignore kiya ya block interactive nahi.
 */
function watchFeedback(bot, cfg, ms = FEEDBACK_MS) {
  const out = { block: 0, sound: 0, gui: null };
  const c = bot.client;
  if (!c?.on) return { done: Promise.resolve(out), stop() {} };
  const near = (p, r) => p && Math.abs(Number(p.x) - (cfg.x + 0.5)) <= r && Math.abs(Number(p.y) - (cfg.y + 0.5)) <= r && Math.abs(Number(p.z) - (cfg.z + 0.5)) <= r;
  const onBlock = (p) => { if (near(p?.position, 1.6)) out.block++; };
  const onSound = (p) => { if (near(p?.position, 3.5)) out.sound++; };
  const onGui = (oc) => { out.gui = String(oc?.windowType ?? 'container'); };
  let timer;
  const stop = () => { clearTimeout(timer); c.removeListener('update_block', onBlock); c.removeListener('level_sound_event', onSound); bot.removeListener('containerOpen', onGui); };
  c.on('update_block', onBlock); c.on('level_sound_event', onSound); bot.on('containerOpen', onGui);
  const done = new Promise((resolve) => { timer = setTimeout(() => { stop(); resolve(out); }, ms); });
  return { done, stop };
}

/** First inventory slot (hotbar first) holding the item `block`. */
const findBlockSlot = (bot, block) => {
  const slots = bot.inventory?.slots || [];
  for (let i = 0; i < Math.min(slots.length, 36); i++) if (!gui.isEmptySlot(slots[i]) && gui.itemName(slots[i]) === block) return i;
  return -1;
};

// ── Aim-click: x y z nahi - bot jahan dekh raha hai ─────────────────────────────────────────────
const REACH_LOOK = 5;                       // eye se itni door tak ray (blocks)
const PROBE_MS = 300;                       // har block ke click ke baad response ka intezaar

/**
 * Eye se nazar ki seedh me jo blocks aate hain (3D DDA), paas se door. Har entry: voxel, wo face jisse ray andar aayi
 * (Bedrock ids: 0 down 1 up 2 north 3 south 4 west 5 east) aur click_pos (0-1). Direction = bot._camera formula.
 */
function rayVoxels(eye, yaw, pitch, maxDist = REACH_LOOK) {
  const yr = (yaw * Math.PI) / 180; const pr = (pitch * Math.PI) / 180;
  const d = { x: -Math.sin(yr) * Math.cos(pr), y: -Math.sin(pr), z: Math.cos(yr) * Math.cos(pr) };
  const v = { x: Math.floor(eye.x), y: Math.floor(eye.y), z: Math.floor(eye.z) };
  const e = { x: eye.x, y: eye.y, z: eye.z };
  const step = {}; const tDelta = {}; const tMax = {};
  for (const a of ['x', 'y', 'z']) {
    step[a] = Math.sign(d[a]);
    tDelta[a] = d[a] === 0 ? Infinity : Math.abs(1 / d[a]);
    tMax[a] = d[a] > 0 ? (v[a] + 1 - e[a]) / d[a] : d[a] < 0 ? (e[a] - v[a]) / -d[a] : Infinity;
  }
  const FACE = { x: [5, 4], y: [1, 0], z: [3, 2] };                 // [ray moves -axis, ray moves +axis]
  const out = [];
  while (out.length < 16) {
    const a = ['x', 'y', 'z'].reduce((m, k) => (tMax[k] < tMax[m] ? k : m), 'x');
    const t = tMax[a];
    if (!Number.isFinite(t) || t > maxDist) break;
    v[a] += step[a]; tMax[a] += tDelta[a];
    const face = FACE[a][step[a] > 0 ? 1 : 0];
    const hit = { x: e.x + d.x * t, y: e.y + d.y * t, z: e.z + d.z * t };
    const cl = (n, base) => Math.min(1, Math.max(0, n - base));
    const click = { x: cl(hit.x, v.x), y: cl(hit.y, v.y), z: cl(hit.z, v.z) };
    const [ca, cv] = { 4: ['x', 0], 5: ['x', 1], 0: ['y', 0], 1: ['y', 1], 2: ['z', 0], 3: ['z', 1] }[face];
    click[ca] = cv;                                                  // entry face pe snap
    out.push({ x: v.x, y: v.y, z: v.z, face, click, t });
  }
  return out;
}

/** Face id -> us side wale padosi block ka offset (ray usi side se andar aayi = pichla voxel = hawa). */
const FACE_NORMAL = { 0: [0, -1, 0], 1: [0, 1, 0], 2: [0, 0, -1], 3: [0, 0, 1], 4: [-1, 0, 0], 5: [1, 0, 0] };

/**
 * Ek block ka response: update_block usi block pe, sound ~1.5 block ke andar, ya container khulna. Pehla event aate hi resolve (80ms burst ke baad).
 * `id` = us block ki runtime id (layer 0), `nbId` = pichle voxel ki id - server hawa pe bhi resync bhejta hai, to sirf "block update aaya" kaafi nahi.
 */
function awaitResponse(bot, v, ms) {
  const c = bot.client;
  const out = { block: 0, sound: 0, gui: null };
  const nn = FACE_NORMAL[v.face] || [0, 0, 0];
  const nb = { x: v.x + nn[0], y: v.y + nn[1], z: v.z + nn[2] };
  if (!c?.on) return { promise: Promise.resolve(null), stop() {} };
  const near = (p, r) => p && Math.abs(Number(p.x) - (v.x + 0.5)) <= r && Math.abs(Number(p.y) - (v.y + 0.5)) <= r && Math.abs(Number(p.z) - (v.z + 0.5)) <= r;
  let timer; let burst = null; let settle;
  const stop = () => { clearTimeout(timer); clearTimeout(burst); c.removeListener('update_block', onBlock); c.removeListener('level_sound_event', onSound); bot.removeListener('containerOpen', onGui); };
  const hit = () => { if (burst) return; clearTimeout(timer); burst = setTimeout(() => { stop(); settle(out); }, 80); };
  const onBlock = (p) => {
    const q = p?.position; if (!q) return;
    const layer0 = !Number(p.layer || 0);
    if (near(q, 0.6)) { out.block++; if (layer0) out.id = p.block_runtime_id; hit(); }
    else if (layer0 && Number(q.x) === nb.x && Number(q.y) === nb.y && Number(q.z) === nb.z) out.nbId = p.block_runtime_id;
  };
  const onSound = (p) => { if (near(p?.position, 1.6)) { out.sound++; hit(); } };
  const onGui = (oc) => { out.gui = String(oc?.windowType ?? 'container'); hit(); };
  const promise = new Promise((resolve) => { settle = resolve; timer = setTimeout(() => { stop(); resolve(null); }, ms); });
  c.on('update_block', onBlock); c.on('level_sound_event', onSound); bot.on('containerOpen', onGui);
  return { promise, stop };
}

/**
 * Aim-click: bot ke paas world ka map nahi, isliye nazar ki seedh me block-block click karke dekhta hai ki kisne server se
 * response diya (lever/button/trapdoor/chest...) - pehla jawab dene wala target. Haath KHALI rakhta hai (khali hotbar slot
 * chunta hai, kaam ke baad purana slot wapas) taaki khali jagah/solid block pe kuch place/till na ho. Bot ka aim badalta nahi.
 */
async function runLookClick(bot) {
  const slots = bot.inventory?.slots || [];
  const held = Number(bot.inventory?.heldSlot || 0);
  let hand = gui.isEmptySlot(slots[held]) ? held : -1;
  for (let i = 0; hand < 0 && i < 9; i++) if (gui.isEmptySlot(slots[i])) hand = i;
  if (hand < 0) return { ok: false, error: 'hotbar me ek slot khali rakho - aim-click khali haath se hi safe hai (haath me block/tool ho to galat jagah place/till ho sakta hai)' };
  const eye = eyeOf(bot);
  const vox = rayVoxels(eye, Number(bot.rot?.yaw || 0), Number(bot.rot?.pitch || 0));
  if (!vox.length) return { ok: false, error: 'aim ke aage range me koi block nahi' };
  let swapped = false;
  try {
    gui.warmUseItem(bot);
    if (hand !== held) { await bot.selectHotbarSlot(hand); swapped = true; await sleep(200); }
    sendLook(bot);
    // Server khali hawa pe click par bhi "block update" (resync) bhejta hai - isliye wo asli block ka saboot nahi.
    // Hawa ki id = pehle voxel ke padosi (bot ke sir wali jagah) ki id; use alag id wala block "asli block" hai.
    let air = null; let airOnly = 0;
    for (let n = 0; n < vox.length; n++) {
      const v = vox[n];
      const w = awaitResponse(bot, v, PROBE_MS);
      try { gui.sendUseItemOnBlock(bot, { pos: { x: v.x, y: v.y, z: v.z }, face: v.face, clickPos: v.click, eye }); } catch (e) { w.stop(); throw e; }
      const fb = await w.promise;
      if (n === 0 && fb) air = fb.nbId ?? fb.id ?? null;
      const strong = !!(fb && (fb.sound || fb.gui));                                  // lever/button ki awaaz, ya GUI khula
      const solid = !!(fb && fb.block && (air === null || (fb.id !== undefined && fb.id !== air)));
      if (process.env.SC_DEBUG) console.log(`[SC:debug] aim-click probe ${n + 1}/${vox.length} ${v.x} ${v.y} ${v.z} face=${v.face} air=${air} -> ${fb ? JSON.stringify(fb) : 'no response'} => ${strong ? 'strong' : solid ? 'block' : 'skip (hawa/resync)'}`);
      if (strong || solid) return { ok: true, target: { x: v.x, y: v.y, z: v.z }, face: v.face, tried: n + 1, feedback: Promise.resolve(fb) };
      if (fb) airOnly++;
    }
    if (airOnly) return { ok: false, error: `aim ke aage ${REACH_LOOK} block tak (${vox.length} blocks) koi asli block nahi mila - server ne sirf khali jagah ka resync bheja. Bot ko block ki taraf dekhne do (aim set karo, jaise /tpahere se) ya \`x y z\` do` };
    return { ok: false, error: `aim ke aage ${REACH_LOOK} block tak (${vox.length} blocks try kiye) kisi ne response nahi diya - bot ko block ki taraf dekhne do (aim set karo, jaise /tpahere se) ya \`x y z\` do` };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    if (swapped) { try { await bot.selectHotbarSlot(held); } catch { /* connection closing */ } }
  }
}

/** /sc action: click -> right-click the block; place -> equip the block from the inventory and place it against the block. Never throws. */
async function runAction(bot, cfg) {
  if (!bot.connected) return { ok: false, error: 'bot connected nahi hai' };
  if (isLook(cfg)) return runLookClick(bot);
  const eye = eyeOf(bot);
  const c = { x: cfg.x + 0.5, y: cfg.y + 0.5, z: cfg.z + 0.5 };
  const dist = Math.hypot(eye.x - c.x, eye.y - c.y, eye.z - c.z);
  if (dist > REACH) return { ok: false, error: `block bahut door hai (${dist.toFixed(1)} blocks, max ${REACH}) - bot ko ${cfg.x} ${cfg.y} ${cfg.z} ke paas khada karo` };

  let label = null;
  try {
    gui.warmUseItem(bot);                                                 // pehli baar ka serializer-build cost aim ke wait se pehle
    const face = faceToward(eye, c);
    const [fx, fy, fz] = CLICK_POS[face];
    const aim = aimAt(bot, eye, c);                                       // pehle block ko dekho (equip ke dauran aim apply ho jata hai)
    if (cfg.action === 'place') {
      const slot = findBlockSlot(bot, cfg.block);
      if (slot < 0) return { ok: false, error: `inventory me **${cfg.block}** nahi mila` };
      const eq = await gui.equipInventorySlot(bot, slot);
      if (!eq.ok) return { ok: false, error: eq.error };
      label = gui.cleanLabel(eq.label) || cfg.block;
    }
    await settleAim(bot, aim);
    const watch = watchFeedback(bot, cfg);                                // click se PEHLE listen shuru
    try {
      gui.sendUseItemOnBlock(bot, { pos: { x: cfg.x, y: cfg.y, z: cfg.z }, face, clickPos: { x: fx, y: fy, z: fz }, eye });
    } catch (e) { watch.stop(); throw e; }
    if (process.env.SC_DEBUG) console.log(`[SC:debug] click_block ${cfg.x} ${cfg.y} ${cfg.z} face=${face} click=${fx},${fy},${fz} bot.pos=${bot.pos.x.toFixed(2)},${bot.pos.y.toFixed(2)},${bot.pos.z.toFixed(2)} (${eye.detected}) eye.y=${eye.y.toFixed(2)} v=${bot.activeVersion} dist=${dist.toFixed(2)} aim(yaw/pitch)=${bot.rot.yaw.toFixed(1)}/${bot.rot.pitch.toFixed(1)}`);
    return { ok: true, face, dist, label, feedback: watch.done };          // feedback = promise (lock chhodne ke baad await karo)
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** Autocomplete for /sc block: bot ke inventory ke items. value = item name (slot badal sakta hai, naam nahi). */
function blockChoices(bot, typed = '') {
  const slots = bot?.inventory?.slots || [];
  const seen = new Set(); const out = [];
  for (let i = 0; i < Math.min(slots.length, 36); i++) {
    if (gui.isEmptySlot(slots[i])) continue;
    const name = gui.itemName(slots[i]);
    if (seen.has(name) || name.length > 100) continue;
    const label = gui.cleanLabel(gui.itemDisplayName(slots[i]));
    const text = label && label !== name ? `${label} (${name})` : name;
    if (typed && !`${text} ${name}`.toLowerCase().includes(String(typed).toLowerCase())) continue;
    seen.add(name);
    out.push({ name: text.length > 100 ? `${text.slice(0, 99)}…` : text, value: name });
  }
  return out.slice(0, 25);
}

module.exports = { rayVoxels, isLook, eyeOf, sendLook, loadAll, add, remove, removeSame, idOf, validate, validateRun, describe, parseChat, match, runAction, blockChoices, delChoices, DEDUPE_MS };
