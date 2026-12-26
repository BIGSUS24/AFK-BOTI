'use strict';

/**
 * onjoin.js - "/onjoin": bot jab bhi server join / reconnect kare, saved kaam ek-ek karke apne aap.
 *
 *   /onjoin add cmd:/server survival time:3s     -> 3s baad command / chat
 *   /onjoin add inv:0 gui:13 time:3s             -> inventory item use, GUI khulne ka wait, slot 13 click
 *   /onjoin add gui:11 time:2s                   -> pehle se khule GUI me click (menu ke andar menu)
 *
 * Saved: .auth_cache/onjoin.json = [ { id, season, time, cmd?, inv?, gui? }, ... ]  - SEASON-WISE, order = add ka order.
 * `time` = pichhle kaam ke baad (pehle kaam ke liye: join ke baad) kitne second.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const gui = require('./gui');

const file = () => path.join(store.ROOT, 'onjoin.json');
const MAX_STEPS = 10;
const CMD_MAX = 200;
const DEFAULT_TIME = 3;
const MAX_TIME = 600;
const ITEM_WAIT_MS = 5000;                 // join ke turant baad inventory aane me der ho sakti hai
const GUI_WAIT_MS = Number(process.env.ONJOIN_GUI_WAIT_MS) || 5000;           // itni der baad "abhi nahi khula" message (wait jaari rehta hai)
const GUI_MAX_WAIT_MS = Number(process.env.ONJOIN_GUI_MAX_MS) || 5 * 60 * 1000;  // GUI kabhi na khule to itne baad hi haar mano
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const has = (v) => v !== undefined && v !== null && v !== '';

/** "3s" / "3" / "1.5s" / "2m" -> seconds; khali -> 3; galat -> null. */
function parseTime(text) {
  if (!has(text)) return DEFAULT_TIME;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(s|sec|secs|m|min|mins)?\s*$/i.exec(String(text));
  if (!m) return null;
  const sec = Number(m[1]) * (/^m/i.test(m[2] || '') ? 60 : 1);
  return sec <= MAX_TIME ? sec : null;
}

/** @returns {{ok:true,step}|{ok:false,error}} */
function validate({ cmd, inv, gui: slot, time }) {
  const text = String(cmd ?? '').trim();
  if (!text && !has(inv) && !has(slot)) return { ok: false, error: '❌ `cmd`, `inv` ya `gui` me se kam se kam ek do.' };
  if (text && has(inv)) return { ok: false, error: '❌ `cmd` aur `inv` ek saath nahi - do alag `/onjoin add` karo.' };
  if (text.length > CMD_MAX || /[\u0000-\u001f]/.test(text)) return { ok: false, error: `❌ \`cmd\` ek line ka, max ${CMD_MAX} characters.` };
  const sec = parseTime(time);
  if (sec === null) return { ok: false, error: `❌ \`time\` aise likho: \`3s\`, \`10\`, \`2m\` (max ${MAX_TIME / 60} min).` };
  const step = { time: sec };
  if (text) step.cmd = text;
  if (has(inv)) step.inv = Number(inv);
  if (has(slot)) step.gui = Number(slot);
  return { ok: true, step };
}

function loadAll() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return (Array.isArray(raw) ? raw : []).filter((s) => s && s.id && s.season && (s.cmd || has(s.inv) || has(s.gui)));
  } catch { return []; }
}

/** Atomic write (tmp + rename). Khali list -> file hata do. @returns {boolean} */
function saveAll(list) {
  try {
    if (!list.length) { fs.rmSync(file(), { force: true }); return true; }
    fs.mkdirSync(store.ROOT, { recursive: true });
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
    fs.renameSync(tmp, file());
    return true;
  } catch (e) {
    console.warn(`[OnJoin] could not save ${file()}: ${e.message}`);
    return false;
  }
}

const forSeason = (season) => loadAll().filter((s) => s.season === season);

// ── /onjoin use: kaunsa saved kaam chalega ───────────────────────────────────
// State alag file me: onjoin_state.json = { season: { mode: 'one'|'off', id? } }.
// Entry nahi = purana tarika ("all": saare saved kaam chalte hain) - isliye pehle ka sab kuchh waisa hi chalta hai.
const stateFile = () => path.join(store.ROOT, 'onjoin_state.json');

function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

function saveState(st) {
  try {
    if (!Object.keys(st).length) { fs.rmSync(stateFile(), { force: true }); return true; }
    fs.mkdirSync(store.ROOT, { recursive: true });
    const tmp = `${stateFile()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2));
    fs.renameSync(tmp, stateFile());
    return true;
  } catch (e) {
    console.warn(`[OnJoin] could not save ${stateFile()}: ${e.message}`);
    return false;
  }
}

function setState(season, entry) {
  const st = loadState();
  if (entry) st[season] = entry; else delete st[season];
  return saveState(st);
}

/** 'all' (purana: sab chalte hain) | 'one' (sirf chuna hua) | 'off' (kuchh nahi). */
function getMode(season) {
  const e = loadState()[season];
  if (!e) return 'all';
  if (e.mode === 'one') return forSeason(season).some((s) => s.id === e.id) ? 'one' : 'off';
  return 'off';
}

/** Chuna hua kaam id (mode 'one' me), warna null. */
const selectedId = (season) => (getMode(season) === 'one' ? loadState()[season].id : null);

/** Ye kaam chalu hai? ('all' me har kaam, 'one' me sirf chuna hua, 'off' me koi nahi). */
const isActive = (season, id) => { const m = getMode(season); return m === 'all' || (m === 'one' && selectedId(season) === id); };

/** Join par jo kaam chalenge. */
const activeSteps = (season) => forSeason(season).filter((s) => isActive(season, s.id));

/** Sirf ye kaam chalao (baaki off). @returns {boolean} false = ye kaam is season me nahi hai */
function setOne(season, id) {
  if (!forSeason(season).some((s) => s.id === id)) return false;
  return setState(season, { mode: 'one', id });
}

/** Is season ka onjoin off (kaam saved rehte hain). */
const setOff = (season) => setState(season, { mode: 'off' });

/** Purane tarike par wapas (sab chalenge) - delete / removeseason ke baad safai. */
const clearState = (season) => setState(season, null);

/** Delete ke baad state theek karo: chuna hua kaam gaya -> off; kuchh bacha hi nahi -> purana tarika. */
function fixState(season) {
  const e = loadState()[season];
  if (!e) return;
  if (!forSeason(season).length) clearState(season);
  else if (e.mode === 'one' && !forSeason(season).some((s) => s.id === e.id)) setOff(season);
}

/** @returns {{ok:true,count}|{ok:false,error}} */
function add(season, step) {
  const list = loadAll();
  const count = list.filter((s) => s.season === season).length;
  if (count >= MAX_STEPS) return { ok: false, error: `max ${MAX_STEPS} kaam` };
  const id = crypto.randomBytes(5).toString('hex');
  list.push({ id, season, ...step });
  if (!saveAll(list)) return { ok: false, error: 'save fail' };
  if (loadState()[season]?.mode === 'off') setOne(season, id);       // onjoin off tha: naya kaam use me aa jaye (jab tak off na karo)
  return { ok: true, count: count + 1, id };
}

/** `id` ya "*" (sab). Sirf is season se. @returns {object[]} jo hate */
function remove(season, id) {
  const all = loadAll();
  const removed = all.filter((s) => s.season === season && (id === '*' || s.id === id));
  if (removed.length) { saveAll(all.filter((s) => !removed.includes(s))); fixState(season); }
  return removed;
}

const sameStep = (a, b) => ['cmd', 'inv', 'gui', 'time'].every((k) => a[k] === b[k]);

/** /sync: `like` jaisa hi kaam is season se bhi hatao (har ek ke badle ek). */
function removeSame(season, like) {
  const all = loadAll();
  const removed = [];
  for (const l of like) {
    const hit = all.find((s) => s.season === season && !removed.includes(s) && sameStep(s, l));
    if (hit) removed.push(hit);
  }
  if (removed.length) { saveAll(all.filter((s) => !removed.includes(s))); fixState(season); }
  return removed;
}

function describe(s) {
  const what = [];
  if (s.cmd) what.push(s.cmd);
  if (has(s.inv)) what.push(`inv ${s.inv}`);
  if (has(s.gui)) what.push(`gui ${s.gui}`);
  return `${what.join(' → ')} · ${s.time}s`;
}

/** /onjoin del suggestions. */
function delChoices(season, typed = '') {
  const list = forSeason(season);
  const q = String(typed).toLowerCase();
  const clip = (t) => (t.length > 100 ? `${t.slice(0, 99)}…` : t);
  const out = list.map((s, k) => ({ name: clip(`${k + 1} · ${describe(s)}`), value: s.id })).filter((o) => !q || o.name.toLowerCase().includes(q));
  if (list.length > 1 && (!q || 'sabhi all'.includes(q))) out.push({ name: `🗑️ Sabhi ${list.length} kaam delete karo`, value: '*' });
  return out.slice(0, 25);
}

/** `ready()` true hone tak (max ms). */
async function until(ready, ms) {
  const end = Date.now() + ms;
  while (!ready() && Date.now() < end) await sleep(100);
  return ready();
}

/**
 * Ek kaam chalao. Never throws. @returns {{ok:boolean, done:string[], error?:string, cancelled?:boolean}}
 * hooks (sab optional): alive() - false ho to wait band; locked(fn) - bot ka lock sirf action ke dauran (GUI ka intezaar lock ke bahar,
 * taaki beech me /guiclick jaise kaam na atkein); notify(text) - "GUI abhi nahi khula" message.
 */
async function runStep(bot, step, hooks = {}) {
  const done = [];
  const fail = (error) => ({ ok: false, done, error });
  const alive = hooks.alive || (() => true);
  const locked = hooks.locked || ((fn) => fn());
  const CANCELLED = { ok: false, done, cancelled: true };
  try {
    if (!bot.connected) return fail('bot connected nahi hai');
    // naya GUI kholne wala kaam: purana khula ho to band, warna click usi me lag jata
    const fresh = async () => { if (has(step.gui) && bot.getOpenContainer?.()) await bot.closeContainer(); };
    if (has(step.inv) || step.cmd) {
      const first = await locked(async () => {
        if (has(step.inv)) {
          await until(() => !gui.isEmptySlot(bot.inventory?.slots?.[step.inv]), ITEM_WAIT_MS);
          await fresh();
          const r = await gui.useInventorySlot(bot, step.inv);
          if (!r.ok) return fail(r.error || 'inventory use fail');
          done.push(`inventory slot **${step.inv}** use kiya${r.label ? ` (${gui.cleanLabel(r.label) || r.label})` : ''}`);
        } else {
          await fresh();
          bot.send(step.cmd);
          done.push(`\`${step.cmd.replace(/`/g, "'")}\` bheja`);
        }
        return null;
      });
      if (first === null || first === undefined) { if (!alive()) return CANCELLED; } else if (first.ok === false) return first;
    }
    if (has(step.gui)) {
      const open = () => bot.getOpenContainer?.();
      const ready = () => open() && !gui.isEmptySlot((open().slots || [])[step.gui]);
      await until(() => ready() || !alive(), GUI_WAIT_MS);
      if (!alive()) return CANCELLED;
      if (!ready()) {                                            // der ho rahi hai: message do, par wait karte raho
        hooks.notify?.(`GUI ${GUI_WAIT_MS / 1000}s me nahi khula - intezaar kar raha hoon, khulte hi slot **${step.gui}** click karunga.`);
        await until(() => ready() || !alive(), GUI_MAX_WAIT_MS - GUI_WAIT_MS);
        if (!alive()) return CANCELLED;
        if (!open()) return fail(`GUI ${Math.round(GUI_MAX_WAIT_MS / 60000)} min tak nahi khula - rukk gaya`);
      }
      await sleep(150);
      const r = await locked(() => gui.clickSlotOnce(bot, step.gui));
      if (!r) return CANCELLED;
      if (!r.ok) return fail(r.error || 'click fail');
      done.push(`GUI slot **${step.gui}** click kiya${r.label ? ` (${gui.cleanLabel(r.label) || r.label})` : ''}`);
    }
    return { ok: true, done };
  } catch (e) {
    return fail(e.message);
  }
}

module.exports = { parseTime, validate, loadAll, forSeason, add, remove, removeSame, describe, delChoices, runStep, MAX_STEPS, getMode, selectedId, isActive, activeSteps, setOne, setOff, clearState };
