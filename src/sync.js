'use strict';

/**
 * sync.js - "/sync" group: jude hue seasons me se kisi ek ke channel me chala command baaki sab par bhi chalta hai.
 * Sirf memory me rehta hai - disk par kuch save nahi hota, restart = sync OFF.
 * Group me hamesha 0 ya 2+ seasons hote hain (akela bot kisse sync karega).
 */

const split = (text) => String(text ?? '').split(/[,\s]+/).filter(Boolean);

/** "bot1, bot2" / "all" -> real season names (case-insensitive). */
function resolve(text, names) {
  const picked = new Set(); const unknown = [];
  const tokens = split(text);
  if (tokens.some((t) => t.toLowerCase() === 'all')) return { picked: [...names], unknown };
  for (const t of tokens) {
    const hit = names.includes(t) ? t : names.find((n) => n.toLowerCase() === t.toLowerCase());
    if (hit) picked.add(hit); else unknown.push(t);
  }
  return { picked: [...picked], unknown };
}

function createSync() {
  const group = new Set();
  const list = () => [...group];
  /** Akela member bacha to group khatam. */
  const tidy = () => { if (group.size < 2) group.clear(); };

  return {
    list,
    /** `name` ke saathi (khud ko chhod kar); group me nahi to []. */
    peers: (name) => (group.has(name) ? list().filter((n) => n !== name) : []),
    /** Jodo (pehle se group ho to usme add). @returns {{group:string[]}|{error:string}} */
    on(text, names) {
      const { picked, unknown } = resolve(text, names);
      if (unknown.length) return { error: `❌ Season nahi mila: ${unknown.join(', ')}` };
      const next = new Set([...group, ...picked]);
      if (next.size < 2) return { error: '❌ Sync ke liye kam se kam **2** seasons chahiye (jaise `bot1,bot2` ya `all`).', few: picked };
      for (const n of next) group.add(n);
      return { group: list() };
    },
    /** Dropdown: jo tick kiye wahi group. `shown` = menu me dikhe naam; jo dikhe hi nahi wo jaise the waise. */
    set(selected, shown, names) {
      const gone = selected.filter((n) => !names.includes(n));
      if (gone.length) return { error: `❌ Season nahi mila: ${gone.join(', ')}` };
      const next = new Set([...list().filter((n) => !shown.includes(n)), ...selected]);
      if (next.size < 2) return { error: '❌ Sync ke liye kam se kam **2** seasons chuno.' };
      const removed = list().filter((n) => !next.has(n));
      group.clear();
      for (const n of next) group.add(n);
      return { group: list(), removed };
    },
    /** Khali text / "all" = sab hatao; warna sirf wahi. @returns {{removed:string[],group:string[]}|{error:string}} */
    off(text, names) {
      const before = list();
      if (!split(text).length) group.clear();
      else {
        const { picked, unknown } = resolve(text, names);
        if (unknown.length) return { error: `❌ Season nahi mila: ${unknown.join(', ')}` };
        for (const n of picked) group.delete(n);
        tidy();
      }
      return { removed: before.filter((n) => !group.has(n)), group: list() };
    },
    /** Season delete hua. */
    remove(name) { group.delete(name); tidy(); },
    /** Autocomplete for a comma list: "bot1,bo" -> "bot1,bot2", "bot1,bot3". */
    choices(typed, names) {
      const parts = String(typed ?? '').split(/[,\s]+/);
      const last = parts.pop().toLowerCase();
      const done = parts.filter(Boolean);
      const taken = new Set(done.map((n) => n.toLowerCase()));
      const out = !done.length && 'all'.includes(last) && names.length ? ['all'] : [];
      for (const n of names) {
        if (!taken.has(n.toLowerCase()) && n.toLowerCase().includes(last)) out.push([...done, n].join(','));
      }
      return out.filter((v) => v.length <= 100).slice(0, 25).map((v) => ({ name: v, value: v }));
    },
  };
}

module.exports = { createSync };
