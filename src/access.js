'use strict';
// Kaun bot chala sakta hai: role ID wale log. DISCORD_CONTROL_ROLE_ID me ek ya kai ID (comma / space se alag).
// Khali ho to koi rok-tok nahi (pehle jaisa).

/** "123, 456 789" -> ['123','456','789'] (quotes aur bekar characters hata deta hai). */
function parseRoleIds(raw) {
  return [...new Set(String(raw ?? '').split(/[\s,;]+/).map((s) => s.replace(/^["']|["']$/g, '').trim()).filter(Boolean))];
}

/** Member ke roles ki ID list - GuildMember (roles.cache) aur raw API member (roles = array) dono chalte hain. */
function memberRoleIds(member) {
  const r = member?.roles;
  if (!r) return [];
  if (Array.isArray(r)) return r.map(String);
  if (r.cache?.keys) return [...r.cache.keys()].map(String);
  return [];
}

/** x = interaction ya message. Role set nahi to sabko allow; set hai to member ke paas koi ek role hona chahiye. */
function allowed(roleIds, x) {
  if (!roleIds.length) return true;
  const mine = memberRoleIds(x?.member);
  return roleIds.some((id) => mine.includes(id));
}

module.exports = { parseRoleIds, memberRoleIds, allowed };
