'use strict';

/**
 * macro.js - "/macro": saved kaamon ki list (macro) ek saath chalao - ek baar, loop me, inventory full hone par ya game chat se.
 *
 *   /macro set name:try                              -> khali macro
 *   /macro add name:try action:gui value:2           -> GUI slot 2 click
 *   /macro add name:try action:putinv value:all      -> inventory ka saman khule GUI me daalo (all | item naam | slots 9-35)
 *   /macro add name:try action:inv value:0           -> inventory slot 0 ka item use
 *   /macro add name:try action:rclick value:10 64 12 -> block pe right-click (value khali = jahan bot dekh raha hai)
 *   /macro add name:try action:cmd value:/home       -> command / chat
 *   /macro run                                       -> menu: macro chuno, phir trigger: one time | inventory full | loop (delay) | in-game chat (player + command)
 *
 * Har step ke beech apne aap 2s (+-20% farak - anti-cheat se bachne ke liye); `time:` se badal sakte ho.
 * GUI na khule: 5s baad message, 2 min tak wait, phir step 1 se dobara. Saved: .auth_cache/macros.json (season-wise).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const gui = require('./gui');
const sc = require('./sc');

const file = () => path.join(store.ROOT, 'macros.json');
const MAX_STEPS = 20;
const MAX_MACROS = 20;
const CMD_MAX = 200;
const MAX_TIME = 600;
const NAME_RE = /^[a-z0-9_-]{1,24}$/;
const ACTIONS = ['gui', 'inv', 'putinv', 'rclick', 'cmd', 'wait', 'close'];
const DEDUPE_MS = 2000;

// Timing - env se badal sakte ho (tests bhi yahin se tez karte hain). Har call par padhe jaate hain.
const num = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' && Number.isFinite(Number(process.env[k])) ? Number(process.env[k]) : d);
const T = {
  gap: () => num('MACRO_GAP_MS', 2000),                  // har step ke beech automatic delay
  minGap: () => num('MACRO_MIN_GAP_MS', 250),            // do actions ke beech kam se kam
  jitter: () => num('MACRO_JITTER', 20),                 // +- % random farak
  putGap: () => num('MACRO_PUT_GAP_MS', 300),            // putinv me ek item se doosre tak
  guiNotice: () => num('MACRO_GUI_NOTICE_MS', 5000),     // GUI nahi khula: itni der baad pehla message
  guiRemind: () => num('MACRO_GUI_REMIND_MS', 30000),    // uske baad itne itne par yaad dilao
  guiLimit: () => num('MACRO_GUI_LIMIT_MS', 120000),     // itna wait, phir step 1 se dobara
  itemWait: () => num('MACRO_ITEM_WAIT_MS', 5000),
  poll: () => num('MACRO_POLL_MS', 2000),                // inventory full check
  maxRestarts: () => num('MACRO_MAX_RESTARTS', 10),      // lagatar itni baar GUI na khule to macro band
  summaryEvery: () => num('MACRO_SUMMARY_EVERY', 10),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const has = (v) => v !== undefined && v !== null && v !== '';
const lower = (s) => String(s ?? '').toLowerCase();

/** `ms` tak ruko, par `alive()` false hote hi nikal jao. @returns {boolean} alive() */
async function nap(ms, alive = () => true) {
  const end = Date.now() + ms;
  while (alive() && Date.now() < end) await sleep(Math.min(100, Math.max(1, end - Date.now())));
  return alive();
}

// ── Parsing / validation ────────────────────────────────────────────────────────────────────────────────

/** "3s" / "3" / "1.5s" / "2m" -> seconds. Khali -> undefined, galat -> null. 0 allowed. */
function secs(text) {
  if (!has(text)) return undefined;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(s|sec|secs|m|min|mins)?\s*$/i.exec(String(text));
  if (!m) return null;
  const sec = Number(m[1]) * (/^m/i.test(m[2] || '') ? 60 : 1);
  return sec <= MAX_TIME ? sec : null;
}

/** putinv value -> {kind:'all'} | {kind:'slots',from,to} | {kind:'item',text} | null (galat). */
function parsePut(value) {
  const t = String(value ?? '').trim().toLowerCase().replace(/^minecraft:/, '');
  if (!t || t === 'all' || t === 'sab') return { kind: 'all' };
  const m = /^(?:slots?\s*)?(\d{1,2})(?:\s*(?:-|–|to)\s*(\d{1,2}))?$/.exec(t);
  if (m) {
    const from = Number(m[1]); const to = m[2] === undefined ? from : Number(m[2]);
    return from <= to && to <= 35 ? { kind: 'slots', from, to } : null;
  }
  if (t.length > 40 || /[\u0000-\u001f]/.test(t)) return null;
  return { kind: 'item', text: t };
}

/** rclick value -> {x,y,z} | null (khali = aim) | undefined (galat). */
function parseXyz(value) {
  if (!has(value) || !String(value).trim()) return null;
  const n = String(value).match(/-?\d+/g) || [];
  return n.length === 3 && /^[\s,\-\d]+$/.test(String(value)) ? { x: Number(n[0]), y: Number(n[1]), z: Number(n[2]) } : undefined;
}

const validName = (name) => NAME_RE.test(String(name ?? '').trim().toLowerCase());
const cleanName = (name) => String(name ?? '').trim().toLowerCase();

/** @returns {{ok:true,step}|{ok:false,error}} */
function validateStep({ action, value, time }) {
  const act = lower(action);
  if (!ACTIONS.includes(act)) return { ok: false, error: `❌ \`action\` in me se ek chuno: ${ACTIONS.join(', ')}.` };
  const sec = secs(time);
  if (sec === null) return { ok: false, error: `❌ \`time\` aise likho: \`3s\`, \`0\`, \`2m\` (max ${MAX_TIME / 60} min).` };
  const step = { action: act };
  const v = String(value ?? '').trim();
  const intIn = (min, max, what) => {
    if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max) return `❌ \`value\` me ${what} (${min}-${max}) likho.`;
    return null;
  };
  if (act === 'gui') { const e = intIn(0, 255, 'GUI slot number'); if (e) return { ok: false, error: e }; step.value = Number(v); }
  else if (act === 'inv') { const e = intIn(0, 35, 'inventory slot number'); if (e) return { ok: false, error: e }; step.value = Number(v); }
  else if (act === 'putinv') {
    const p = parsePut(v);
    if (!p) return { ok: false, error: '❌ `value`: `all`, item ka naam (jaise `diamond`) ya slots (jaise `9-35`) likho.' };
    step.value = p.kind === 'all' ? 'all' : p.kind === 'slots' ? (p.from === p.to ? String(p.from) : `${p.from}-${p.to}`) : p.text;
  } else if (act === 'rclick') {
    const aim = !v || ['aim', '-', 'look'].includes(lower(v));                          // aim = jahan bot dekh raha hai
    const xyz = aim ? null : parseXyz(v);
    if (xyz === undefined) return { ok: false, error: '❌ `value` me teen number likho: `x y z` (jaise `10 64 12`), ya `aim` (jahan bot dekh raha hai).' };
    if (xyz) step.value = `${xyz.x} ${xyz.y} ${xyz.z}`;
  } else if (act === 'cmd') {
    if (!v) return { ok: false, error: '❌ `value` me command ya chat likho, jaise `/home`.' };
    if (v.length > CMD_MAX || /[\u0000-\u001f]/.test(v)) return { ok: false, error: `❌ \`value\` ek line ka, max ${CMD_MAX} characters.` };
    step.value = v;
  } else if (act === 'wait') {
    const w = secs(v);
    if (w === undefined || w === null || w <= 0) return { ok: false, error: `❌ \`value\` me kitni der ruke, jaise \`10s\` (max ${MAX_TIME / 60} min).` };
    step.value = w;
  }                                                                                      // close: value ignore (Discord me value zaroori hai, `-` likh do)
  if (sec !== undefined) step.time = sec;
  return { ok: true, step };
}

function describe(s) {
  const what = {
    gui: () => `gui slot ${s.value}`,
    inv: () => `inv slot ${s.value}`,
    putinv: () => `putinv ${s.value}`,
    rclick: () => (has(s.value) ? `rclick ${s.value}` : 'rclick (jahan dekh raha)'),
    cmd: () => `cmd ${s.value}`,
    wait: () => `wait ${s.value}s`,
    close: () => 'close GUI',
  }[s.action]?.() || s.action;
  return `${what}${s.time !== undefined ? ` · ${s.time}s pehle` : ''}`;
}

// ── Storage: { [season]: { [name]: { steps:[{id,action,value?,time?}], trigger?:{user,cmd,paused} } } } ──────────────────

function loadAll() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

/** Atomic write (tmp + rename). Khali -> file hata do. @returns {boolean} */
function saveAll(all) {
  try {
    for (const season of Object.keys(all)) if (!Object.keys(all[season] || {}).length) delete all[season];
    if (!Object.keys(all).length) { fs.rmSync(file(), { force: true }); return true; }
    fs.mkdirSync(store.ROOT, { recursive: true });
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
    fs.renameSync(tmp, file());
    return true;
  } catch (e) {
    console.warn(`[Macro] could not save ${file()}: ${e.message}`);
    return false;
  }
}

// Sirf padhne wale raste (har game-chat message par trigger check hota hai) file dobara parse nahi karte:
// file ka size+mtime wahi ho to purana parsed object (kabhi badla nahi jata) use hota hai.
let cache = { sig: null, data: {} };
function readCached() {
  let sig = 'none';
  try { const st = fs.statSync(file()); sig = `${st.size}:${st.mtimeMs}`; } catch { /* file nahi */ }
  if (sig !== cache.sig) cache = { sig, data: sig === 'none' ? {} : loadAll() };
  return cache.data;
}
const seasonMacros = (season) => readCached()[season] || {};
const get = (season, name) => { const m = seasonMacros(season)[cleanName(name)]; return m ? JSON.parse(JSON.stringify(m)) : null; };   // copy: caller badle to file/cache na bigde
const names = (season) => Object.keys(seasonMacros(season));

/** @returns {{ok:true,created:boolean}|{ok:false,error}} */
function create(season, name) {
  const n = cleanName(name);
  if (!validName(n)) return { ok: false, error: '❌ `name` me sirf a-z, 0-9, `_` `-` (max 24 characters).' };
  const all = loadAll();
  all[season] ||= {};
  if (all[season][n]) return { ok: true, created: false };
  if (Object.keys(all[season]).length >= MAX_MACROS) return { ok: false, error: `❌ Ek season me max ${MAX_MACROS} macro.` };
  all[season][n] = { steps: [] };
  return saveAll(all) ? { ok: true, created: true } : { ok: false, error: '❌ Save nahi hua.' };
}

/** @returns {{ok:true,count,step}|{ok:false,error}} */
function addStep(season, name, step) {
  const n = cleanName(name);
  const all = loadAll();
  const m = all[season]?.[n];
  if (!m) return { ok: false, error: `❌ Macro **${n}** nahi mila - pehle \`/macro set name:${n}\`.` };
  if (m.steps.length >= MAX_STEPS) return { ok: false, error: `❌ Ek macro me max ${MAX_STEPS} step.` };
  const saved = { id: crypto.randomBytes(5).toString('hex'), ...step };
  m.steps.push(saved);
  return saveAll(all) ? { ok: true, count: m.steps.length, step: saved } : { ok: false, error: '❌ Save nahi hua.' };
}

const sameStep = (a, b) => ['action', 'value', 'time'].every((k) => a[k] === b[k]);

/** Ek step (id se) ya `like` jaisa step. @returns {object|null} hataya hua step */
function removeStep(season, name, idOrLike) {
  const n = cleanName(name);
  const all = loadAll();
  const m = all[season]?.[n];
  if (!m) return null;
  const k = m.steps.findIndex((s) => (typeof idOrLike === 'string' ? s.id === idOrLike : sameStep(s, idOrLike)));
  if (k < 0) return null;
  const [gone] = m.steps.splice(k, 1);
  return saveAll(all) ? gone : null;
}

/** Poora macro. @returns {object|null} */
function removeMacro(season, name) {
  const n = cleanName(name);
  const all = loadAll();
  const gone = all[season]?.[n];
  if (!gone) return null;
  delete all[season][n];
  return saveAll(all) ? gone : null;
}

/** Season ke saare macro (removeseason). @returns {number} */
function removeSeason(season) {
  const all = loadAll();
  const count = Object.keys(all[season] || {}).length;
  if (count) { delete all[season]; saveAll(all); }
  return count;
}

/** trigger = {user, cmd, paused?} ya null (hatao). */
function setTrigger(season, name, trigger) {
  const n = cleanName(name);
  const all = loadAll();
  const m = all[season]?.[n];
  if (!m) return false;
  if (trigger) m.trigger = { user: String(trigger.user), cmd: String(trigger.cmd), paused: !!trigger.paused };
  else delete m.trigger;
  return saveAll(all);
}

/** /macro stop: is season ke saare chat triggers pause. @returns {number} kitne active the */
function pauseTriggers(season) {
  const all = loadAll();
  let count = 0;
  for (const m of Object.values(all[season] || {})) if (m.trigger && !m.trigger.paused) { m.trigger.paused = true; count++; }
  if (count) saveAll(all);
  return count;
}

const triggersOf = (season) => Object.entries(seasonMacros(season)).filter(([, m]) => m.trigger).map(([name, m]) => ({ name, ...m.trigger }));

// ── Suggestions ─────────────────────────────────────────────────────────────────────────────────────────

const clip = (t, n = 100) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

function nameChoices(season, typed = '') {
  const q = lower(typed);
  return names(season).filter((n) => !q || n.includes(q)).slice(0, 25).map((n) => ({ name: clip(`${n} (${get(season, n).steps.length} step)`), value: n }));
}

/** /macro del step: har step + trigger + poora macro. */
function delChoices(season, name, typed = '') {
  const m = get(season, name);
  if (!m) return [];
  const q = lower(typed);
  const out = m.steps.map((s, k) => ({ name: clip(`${k + 1} · ${describe(s)}`), value: s.id })).filter((o) => !q || lower(o.name).includes(q));
  if (m.trigger && (!q || 'trigger'.includes(q))) out.push({ name: clip(`🔔 chat trigger hatao (${m.trigger.user}: ${m.trigger.cmd})`), value: 'trigger' });
  if (!q || 'poora macro delete all'.includes(q)) out.push({ name: clip(`🗑️ Poora macro "${cleanName(name)}" delete karo`), value: '*' });
  return out.slice(0, 25);
}

/** putinv value suggestions: all / slots / inventory ke item naam. */
function putChoices(bot, typed = '') {
  const q = lower(typed);
  const hit = (o) => !q || lower(o.name).includes(q) || lower(o.value).includes(q);
  const out = [
    { name: '🎒 all - poora inventory (slots 9-35, hotbar chhod ke)', value: 'all' },
    { name: '🔢 0-35 - hotbar samet sab', value: '0-35' },
  ].filter(hit);
  const items = gui.inventoryDump(bot).items;
  const nice = (it) => gui.cleanLabel(it.label) || it.name;
  const slots = items.map((it) => ({ name: clip(`📍 slot ${it.slot} · ${nice(it)}${it.count > 1 ? ` ×${it.count}` : ''} (${it.slot < 9 ? 'hotbar' : 'inventory'})`), value: String(it.slot) })).filter(hit);
  const seen = new Set(); const kinds = [];
  for (const it of items) {
    const key = lower(it.name);
    if (seen.has(key)) continue;
    seen.add(key);
    const o = { name: clip(`📦 ${it.name}${lower(nice(it)) !== key ? ` (${nice(it)})` : ''} - is item ke sab stacks`), value: it.name.replace(/^minecraft:/, '') };
    if (hit(o)) kinds.push(o);
  }
  out.push(...slots.slice(0, Math.max(0, 25 - out.length - Math.min(kinds.length, 6))), ...kinds);   // slots pehle, item naam ke liye 6 jagah
  if (q && /^\d{1,2}(\s*-\s*\d{1,2})?$/.test(q) && !out.some((o) => o.value === q)) out.unshift({ name: `🔢 slots ${q}`, value: q });
  return out.slice(0, 25);
}

/** /macro add value suggestions (gui ke alawa - uske liye discord.js me khule GUI ke slots). */
function valueChoices(action, bot, typed = '') {
  const q = String(typed).trim();
  if (action === 'putinv') return putChoices(bot, q);
  if (action === 'inv') {
    let out = gui.invSlotChoices(bot, q).map((o) => ({ ...o, value: String(o.value) }));
    if (!out.length) out = /^\d{1,2}$/.test(q) ? [{ name: `slot ${q}`, value: q }] : [{ name: 'ℹ️ inventory khali ya load nahi hua - slot number (0-35) khud likho', value: '0' }];
    return out;
  }
  if (action === 'rclick') {
    const out = [{ name: '🎯 aim - jahan bot dekh raha hai', value: 'aim' }];
    if (q && parseXyz(q)) out.unshift({ name: `📍 block ${q}`, value: q });
    return out;
  }
  if (action === 'close') return [{ name: '✅ is step ko value nahi chahiye - ye chuno (-)', value: '-' }];
  if (action === 'wait') return ['5s', '10s', '30s', '1m', '5m'].filter((t) => !q || t.includes(q)).map((t) => ({ name: `⏱️ ${t}`, value: t }));
  return [];
}

// ── Engine: ek step ──────────────────────────────────────────────────────────────────────────────────────

const isFull = (bot) => {
  const slots = bot?.inventory?.slots || [];
  if (slots.length < 36) return false;
  for (let i = 0; i < 36; i++) if (gui.isEmptySlot(slots[i])) return false;
  return true;
};

/** putinv: kaun se inventory slots (0-35) uthane hain. */
function pickSlots(bot, spec) {
  const slots = bot?.inventory?.slots || [];
  const out = [];
  for (let i = 0; i < Math.min(slots.length, 36); i++) {
    if (gui.isEmptySlot(slots[i])) continue;
    if (spec.kind === 'all' && i >= 9) out.push(i);
    else if (spec.kind === 'slots' && i >= spec.from && i <= spec.to) out.push(i);
    else if (spec.kind === 'item') {
      const key = spec.text.replace(/\s+/g, '_');
      if (lower(gui.itemName(slots[i])).includes(key) || lower(gui.cleanLabel(gui.itemDisplayName(slots[i]))).includes(spec.text)) out.push(i);
    }
  }
  return out;
}

/** Step se pehle kitni der (ms): explicit `time`, warna 2s (pehle step ko 0), +-jitter, kam se kam minGap. */
function delayMs(step, index) {
  const explicit = step.time !== undefined;
  let base = explicit ? step.time * 1000 : (index === 0 || step.action === 'wait' ? 0 : T.gap());
  if (base > 0) base *= 1 + ((Math.random() * 2 - 1) * T.jitter()) / 100;
  if (index > 0 && step.action !== 'wait') base = Math.max(base, T.minGap());
  return Math.round(base);
}

/**
 * Ek step chalao. Never throws.
 * @returns {{ok:true,done:string[]} | {ok:false,error:string,restart?:true} | {cancelled:true}}
 * ctx: alive(), locked(fn) (bot ka lock sirf action ke dauran), notify(text)
 */
async function runStep(bot, step, ctx) {
  const done = [];
  const CANCELLED = { cancelled: true };
  const fail = (error) => ({ ok: false, error });
  const open = () => bot.getOpenContainer?.();
  const cancelledIf = (v) => (v === null || v === undefined ? CANCELLED : null);
  try {
    if (!bot.connected) return fail('bot connected nahi hai');
    const closeOpen = async () => { if (open()) { await bot.closeContainer(); await sleep(150); } };

    /** GUI/slot ready hone tak: 5s baad message, phir yaad dilana, 2 min baad haar -> step 1 se dobara. */
    const waitGui = async (ready, what) => {
      const t0 = Date.now(); let noticed = false; let last = 0;
      for (;;) {
        if (!ctx.alive() || !bot.connected) return 'cancelled';
        if (ready()) return 'ok';
        const waited = Date.now() - t0;
        if (waited >= T.guiLimit()) return 'timeout';
        if (!noticed && waited >= T.guiNotice()) {
          noticed = true; last = waited;
          ctx.notify(`GUI ${Math.round(T.guiNotice() / 1000)}s me nahi khula - intezaar kar raha hoon (max ${Math.round(T.guiLimit() / 1000)}s), khulte hi ${what}.`);
        } else if (noticed && waited - last >= T.guiRemind()) {
          last = waited;
          ctx.notify(`GUI abhi bhi nahi khula (${Math.round(waited / 1000)}s / ${Math.round(T.guiLimit() / 1000)}s) - ${what}. Na khula to step 1 se dobara.`);
        }
        await sleep(100);
      }
    };
    const guiTimeout = () => ({ ok: false, restart: true, error: `GUI ${Math.round(T.guiLimit() / 1000)}s tak nahi khula` });

    switch (step.action) {
      case 'cmd': {
        const r = await ctx.locked(async () => { bot.send(step.value); return true; });
        if (cancelledIf(r)) return CANCELLED;
        done.push(`\`${String(step.value).replace(/`/g, "'")}\` bheja`);
        break;
      }
      case 'inv': {
        const first = await ctx.locked(async () => {
          const end = Date.now() + T.itemWait();
          while (gui.isEmptySlot(bot.inventory?.slots?.[step.value]) && Date.now() < end && ctx.alive()) await sleep(100);
          await closeOpen();
          return gui.useInventorySlot(bot, step.value);
        });
        if (cancelledIf(first)) return CANCELLED;
        if (!first.ok) return fail(first.error || 'inventory use fail');
        done.push(`inventory slot **${step.value}** use kiya${first.label ? ` (${gui.cleanLabel(first.label) || first.label})` : ''}`);
        break;
      }
      case 'gui': {
        const ready = () => open() && !gui.isEmptySlot((open().slots || [])[step.value]);
        const w = await waitGui(ready, `slot **${step.value}** click karunga`);
        if (w === 'cancelled') return CANCELLED;
        if (w === 'timeout') return guiTimeout();
        await sleep(150);
        const r = await ctx.locked(() => gui.clickSlotOnce(bot, step.value));
        if (cancelledIf(r)) return CANCELLED;
        if (!r.ok) return fail(r.error || 'GUI click fail');
        done.push(`GUI slot **${step.value}** click kiya${r.label ? ` (${gui.cleanLabel(r.label) || r.label})` : ''}`);
        break;
      }
      case 'putinv': {
        const spec = parsePut(step.value) || { kind: 'all' };
        const w = await waitGui(() => !!open(), 'inventory ka saman GUI me daalunga');
        if (w === 'cancelled') return CANCELLED;
        if (w === 'timeout') return guiTimeout();
        try { await gui.waitForGui(bot, { timeoutMs: 1500 }); } catch { /* khali GUI bhi theek */ }
        await sleep(150);
        const picks = pickSlots(bot, spec);
        if (!picks.length) { done.push('inventory me match karne wala item nahi mila - kuch nahi daala'); break; }
        const used = new Set();
        let moved = 0; let failed = 0; let full = false; let firstError = '';
        for (const src of picks) {
          if (!ctx.alive()) return CANCELLED;
          const oc = open();
          if (!oc) return fail('GUI beech me band ho gaya');
          let dest = -1;
          for (let d = 0; d < (oc.slots || []).length; d++) if (!used.has(d) && gui.isEmptySlot(oc.slots[d])) { dest = d; break; }
          if (dest < 0) { full = true; break; }
          used.add(dest);
          const r = await ctx.locked(() => gui.putInvSlot(bot, src, dest));
          if (cancelledIf(r)) return CANCELLED;
          if (r.ok) moved++; else { failed++; firstError ||= r.error || ''; }
          let pause = T.putGap();
          if (pause > 0) pause = Math.max(T.minGap(), pause * (1 + ((Math.random() * 2 - 1) * T.jitter()) / 100));
          if (!(await nap(pause, ctx.alive))) return CANCELLED;
        }
        if (!moved) return fail(full ? 'GUI me jagah nahi (full)' : `server ne koi item nahi rakha${firstError ? ` - ${firstError}` : ''}`);
        done.push(`**${moved}** item GUI me daale${full ? ' (GUI full ho gaya)' : ''}${failed ? ` · ${failed} fail${firstError ? ` (${firstError})` : ''}` : ''}`);
        break;
      }
      case 'rclick': {
        const xyz = parseXyz(step.value);
        const cfg = xyz ? { action: 'click', ...xyz } : { action: 'click' };
        const r = await ctx.locked(async () => { await closeOpen(); return sc.runAction(bot, cfg); });
        if (cancelledIf(r)) return CANCELLED;
        if (!r.ok) return fail(r.error || 'right-click fail');
        const fb = (await r.feedback) || {};
        const at = r.target || xyz;
        const heard = [fb.gui ? `GUI \`${fb.gui}\`` : '', fb.block ? `block update ×${fb.block}` : '', fb.sound ? `sound ×${fb.sound}` : ''].filter(Boolean).join(' · ');
        done.push(`right-click kiya${at ? ` @ ${at.x} ${at.y} ${at.z}` : ''}${r.target ? ` (aim se mila, ${r.tried} try)` : ''}${heard ? ` → ${heard}` : ''}`);
        break;
      }
      case 'wait': {
        if (!(await nap(step.value * 1000, ctx.alive))) return CANCELLED;
        done.push(`${step.value}s ruka`);
        break;
      }
      case 'close': {
        const r = await ctx.locked(async () => (await bot.closeContainer(), true));
        if (cancelledIf(r)) return CANCELLED;
        done.push('GUI band kiya');
        break;
      }
      default:
        return fail(`unknown action ${step.action}`);
    }
    return { ok: true, done };
  } catch (e) {
    return fail(e.message);
  }
}

/**
 * Poora macro ek baar (step 1 se). @returns {{ok:true,lines:string[]} | {ok:false,error,at,restart?,lines} | {cancelled:true}}
 * ctx: alive, locked, notify(text), onStep(index,total,step)
 */
async function runSteps(bot, steps, ctx) {
  const lines = [];
  for (const [k, step] of steps.entries()) {
    const wait = delayMs(step, k);
    if (wait > 0 && !(await nap(wait, ctx.alive))) return { cancelled: true };
    if (!ctx.alive() || !bot.connected) return { cancelled: true };
    ctx.onStep?.(k, steps.length, step);
    const r = await runStep(bot, step, { ...ctx, notify: (t) => ctx.notify?.(`step ${k + 1}/${steps.length}: ${t}`) });
    if (r.cancelled) return { cancelled: true };
    if (!r.ok) return { ok: false, error: r.error, restart: !!r.restart, at: k, step, lines };
    for (const t of r.done) lines.push(`${k + 1}. ${t}`);
  }
  return { ok: true, lines };
}

// ── Runner: loop / once / inventory-full / chat trigger, season-wise ───────────────────────────────────────

const DISCONNECT_TEXT = 'Bot disconnect ho gaya - macro roka gaya. Rejoin ke baad apne aap nahi chalega, dobara `/macro run` karo.';
const fmtMs = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s` : `${Math.round(ms / 100) / 10}s`);

/**
 * deps: getBot(season) -> Bot|undefined; canStart(season) -> bool (bot idle - jaise /onjoin chal raha ho to false);
 *       say(season, level 'ok'|'warn'|'error'|'info', title, text) - log channel ka message.
 */
function createRunner(deps) {
  const tasks = new Map();                       // season -> task (ek time me ek macro)
  const lastFired = new Map();

  const bot = (season) => deps.getBot(season);

  async function loop(task) {
    const { season } = task;
    const alive = () => tasks.get(season) === task;
    const title = (extra = '') => `/macro ${task.name} — ${season}${extra}`;
    const finish = () => { if (tasks.get(season) === task) tasks.delete(season); };
    while (alive()) {
      const b = bot(season);
      if (!b || !b.connected) { deps.say(season, 'warn', `⏹️ ${title()}`, DISCONNECT_TEXT); finish(); break; }   // disconnect = macro band, rejoin par wapas nahi chalta
      if (!deps.canStart(season)) { task.phase = 'waiting-onjoin'; await nap(500, alive); continue; }          // /onjoin chal raha: uske baad
      if (task.mode === 'full') {
        if (!isFull(b)) { task.armed = true; task.phase = 'waiting-full'; await nap(T.poll(), alive); continue; }
        if (!task.armed) { task.phase = 'waiting-full'; await nap(T.poll(), alive); continue; }   // abhi bhi full (pichle run ke baad)
        task.armed = false;
      }
      const m = get(season, task.name);
      if (!m || !m.steps.length) { deps.say(season, 'error', title(), 'Macro ab nahi mila / khali hai - roka gaya.'); finish(); break; }
      task.phase = 'running';
      task.round++;
      task.startedAt = Date.now();
      const roundAlive = () => alive() && !!bot(season)?.connected;
      const res = await runSteps(b, m.steps, {
        alive: roundAlive,
        locked: (fn) => b.runExclusive(() => (roundAlive() ? fn() : null)),
        notify: (t) => deps.say(season, 'warn', `⏳ ${title()}`, t),
        onStep: (k, total, step) => { task.stepIdx = k + 1; task.total = total; task.stepText = describe(step); },
      });
      if (!alive()) break;
      if (res.cancelled) {                                                // bot disconnect hua beech round me
        deps.say(season, 'warn', `⏹️ ${title()}`, DISCONNECT_TEXT);
        finish(); break;
      }
      const took = Date.now() - task.startedAt;
      if (res.ok) {
        task.ok++; task.consec = 0; task.lastText = `ok · ${fmtMs(took)}`;
        const every = T.summaryEvery();
        if (task.round === 1 || task.mode === 'once' || task.mode === 'chat') {
          deps.say(season, 'ok', `⚙️ ${title()}${task.by ? ` (${task.by})` : ''}`, `${res.lines.map((l) => `▸ ${l}`).join('\n')}\n⏱️ ${fmtMs(took)}`);
        } else if (every > 0 && task.round % every === 0) {
          deps.say(season, 'ok', `📊 ${title()}`, `Round **${task.round}** ho gaye - ok **${task.ok}** · GUI-restart **${task.restarts}**\nAakhri round: ${fmtMs(took)}`);
        }
      } else if (res.restart) {
        task.restarts++; task.consec++; task.lastText = `restart (${res.error})`;
        if (task.consec >= T.maxRestarts()) {
          deps.say(season, 'error', `❌ ${title()}`, `${res.error} - lagatar **${task.consec}** baar step 1 se try kiya, ab macro band.\nStep ${res.at + 1}: \`${describe(res.step)}\``);
          finish(); break;
        }
        deps.say(season, 'warn', `🔁 ${title()}`, `${res.error} (step ${res.at + 1}: \`${describe(res.step)}\`) - **step 1 se dobara** (${task.consec}/${T.maxRestarts()}).`);
        task.round--; task.restarted = true;
        await nap(1000, alive);
        continue;
      } else {
        task.lastText = `fail: ${res.error}`;
        deps.say(season, 'error', `❌ ${title()}`, `${res.lines.length ? `${res.lines.map((l) => `▸ ${l}`).join('\n')}\n` : ''}**Fail** step ${res.at + 1} (\`${describe(res.step)}\`): ${res.error}\nMacro roka gaya.`);
        finish(); break;
      }
      if (task.mode === 'once' || task.mode === 'chat') { finish(); break; }
      if (task.mode === 'every') { task.phase = 'sleeping'; task.nextAt = Date.now() + task.everyMs; await nap(task.everyMs, alive); task.nextAt = null; }
    }
  }

  /**
   * @param {{mode:'once'|'every'|'full'|'chat', everyMs?:number, by?:string}} opts
   * @returns {{ok:true}|{ok:false,error}}
   */
  function start(season, name, opts = {}) {
    const n = cleanName(name);
    const m = get(season, n);
    if (!m) return { ok: false, error: `Macro **${n}** nahi mila` };
    if (!m.steps.length) return { ok: false, error: `Macro **${n}** me abhi koi step nahi - \`/macro add\` karo` };
    if (tasks.has(season)) return { ok: false, busy: true, error: `**${tasks.get(season).name}** abhi chal raha hai - pehle \`/macro stop\`` };
    const task = {
      season, name: n, mode: opts.mode || 'once', everyMs: opts.everyMs || 0, by: opts.by || '',
      round: 0, ok: 0, restarts: 0, consec: 0, armed: true, phase: 'starting', stepIdx: 0, total: m.steps.length, stepText: '', nextAt: null, startedAt: 0, since: Date.now(), lastText: '',
    };
    tasks.set(season, task);
    loop(task).catch((e) => { console.warn(`[Macro:${season}] ${e.stack || e.message}`); deps.say(season, 'error', `❌ /macro ${n} — ${season}`, `Andar ki galti: ${e.message}`); if (tasks.get(season) === task) tasks.delete(season); });
    return { ok: true };
  }

  /** /macro stop: chalta macro, loop, inventory-full wait aur chat triggers - sab. */
  function stop(season) {
    const t = tasks.get(season) || null;
    tasks.delete(season);
    return { task: t, triggers: pauseTriggers(season) };
  }

  /** Game chat: saved trigger (user + exact cmd) mile to macro ek baar chalao. */
  function onChat(season, b, chat) {
    const trigs = triggersOf(season).filter((t) => !t.paused);
    if (!trigs.length) return null;
    const p = sc.parseChat(chat);
    if (!p) return null;
    const who = p.names.filter(Boolean).map(lower);
    if (!who.length) return null;
    if ([b?.profile?.name, b?.client?.username].some((x) => x && who.includes(lower(x)))) return null;   // bot ki apni chat
    for (const t of trigs) {
      if (!who.includes(lower(t.user)) || p.message !== t.cmd) continue;
      const key = `${season}|${t.name}|${lower(t.user)}|${t.cmd}`;
      const last = lastFired.get(key); const now = Date.now();
      if (last !== undefined && now - last < DEDUPE_MS) return null;
      lastFired.set(key, now);
      const r = start(season, t.name, { mode: 'chat', by: `${t.user}: ${t.cmd}` });
      if (!r.ok) console.log(`[Macro:${season}] chat trigger "${t.cmd}" skip: ${r.error}`);
      else deps.say(season, 'info', `▶️ /macro ${t.name} — ${season}`, `**${t.user}** ne \`${t.cmd}\` bheja - macro shuru.`);
      return r;
    }
    return null;
  }

  function status(season) {
    const t = tasks.get(season);
    return {
      task: t ? { name: t.name, mode: t.mode, everyMs: t.everyMs, round: t.round, ok: t.ok, restarts: t.restarts, phase: t.phase, stepIdx: t.stepIdx, total: t.total, stepText: t.stepText, nextAt: t.nextAt, since: t.since, lastText: t.lastText, by: t.by } : null,
      triggers: triggersOf(season),
    };
  }

  /** Sirf chalta macro roko (triggers jaise ke taise) - /leave, /removeseason, disconnect. @returns {boolean} kuchh chal raha tha */
  const halt = (season) => tasks.delete(season);

  return { start, stop, halt, onChat, status, isRunning: (season) => tasks.has(season) };
}

module.exports = {
  ACTIONS, MAX_STEPS, secs, parsePut, parseXyz, validName, cleanName, validateStep, describe,
  loadAll, get, names, create, addStep, removeStep, removeMacro, removeSeason, setTrigger, pauseTriggers, triggersOf,
  nameChoices, delChoices, putChoices, valueChoices, isFull, pickSlots, delayMs, runStep, runSteps, createRunner, T,
};
