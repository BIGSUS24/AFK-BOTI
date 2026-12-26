'use strict';

/** ui.js - bot ke apne messages (command reply, sync, result) ko rang wale box (embed) me badalta hai. Game chat plain rehta hai. */

const COLORS = { ok: 0x57F287, warn: 0xFEE75C, error: 0xED4245, info: 0x5865F2, gone: 0x747F8D, sync: 0xEB459E, macro: 0x9B59B6 };
const LEVELS = [
  { color: COLORS.error, word: 'Error', icons: ['❌', '⛔', '🔴', '💀'] },
  { color: COLORS.warn, word: 'Dhyan do', icons: ['⚠', '⏳', '▶', '🟠', '🔕'] },
  { color: COLORS.ok, word: 'Done', icons: ['✅', '🟢', '🔄'] },
  { color: COLORS.gone, word: 'Band', icons: ['👋', '🗑', '⚪'] },
  { color: COLORS.sync, word: 'SYNC', icons: ['🔗', '⛓'] },
  { color: COLORS.info, word: 'GUI', icons: ['🪟'] },
];
const ICON = /^((?:\p{Extended_Pictographic}|\uFE0F|\u200D)+)\s*/u;
const SYNC_NOTE = '\n🔗 sync: ';
const fit = (t) => (t.length > 3900 ? `${t.slice(0, 3886)}\n… (kat gaya)` : t);

function one(text, label) {
  const m = ICON.exec(text);
  const icon = m ? m[1] : 'ℹ️';
  const level = LEVELS.find((l) => l.icons.some((x) => icon.startsWith(x))) || { color: COLORS.info, word: 'Info' };
  const body = (m ? text.slice(m[0].length) : text).replace(/^sync: /, '');
  const title = level.color === COLORS.sync ? '🔗 SYNC' : `${icon} ${label || level.word}`;
  const color = label === '/macro' && level.color !== COLORS.sync ? COLORS.macro : level.color;      // /macro ke saare box purple (icon se pata chalta hai ok/error)
  return { embed: { title, description: fit(body), color } };
}

/** text -> [{embed}] ; reply ke neeche wali "sync:" line apne alag (pink) box me. */
function boxes(text, label) {
  const [main, ...rest] = String(text).split(SYNC_NOTE);
  const out = [one(main, label)];
  if (rest.length) out.push({ embed: { title: '🔗 SYNC', description: fit(rest.join('\n')), color: COLORS.sync } });
  return out;
}

/** Discord payload (string / {content,...}) -> wahi payload box ke saath. Pehle se embeds ho to waisa hi. */
function boxed(payload, label) {
  const p = typeof payload === 'string' ? { content: payload } : payload;
  if (!p?.content || p.embeds || p.files) return payload;
  const { content, ...rest } = p;
  return { ...rest, content: '', embeds: boxes(content, label).map((b) => b.embed) };
}

/** Discord limit: ek message me max 10 embeds aur kul 6000 characters. */
function batches(embeds) {
  const size = (e) => [e.title, e.description, e.footer?.text, ...(e.fields || []).flatMap((f) => [f.name, f.value])]
    .reduce((n, t) => n + String(t || '').length, 0);
  const out = []; let cur = []; let total = 0;
  for (const e of embeds) {
    const n = size(e);
    if (cur.length && (cur.length >= 10 || total + n > 5900)) { out.push(cur); cur = []; total = 0; }
    cur.push(e); total += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

module.exports = { boxes, boxed, batches, COLORS };
