'use strict';
// Test helper: /sync panel (open, dropdown pick, All / OFF buttons). `getHandlers()` = the fake client's handlers (they change on reboot).
module.exports = (getHandlers) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const run = async (i) => { for (const f of getHandlers().interactionCreate) await f(i); await sleep(20); };
  const rows = (p) => (p.components || []).map((r) => (r.toJSON ? r.toJSON() : r));
  const api = {
    /** `/sync` -> the panel payload. */
    async open(channelId = 'C1') {
      let out = null;
      await run({ isAutocomplete: () => false, isChatInputCommand: () => true, commandName: 'sync', channelId, channel: { id: channelId }, member: null,
        options: { getString: () => null, getSubcommand: () => { throw new Error('/sync has no subcommands'); } }, reply: async (x) => { out = x; } });
      return out;
    },
    /** A button / dropdown press -> the updated panel. */
    async press(customId, { values = null, options = null, channelId = 'C1', member = null } = {}) {
      let out = null;
      await run({ isAutocomplete: () => false, isChatInputCommand: () => false, isButton: () => !values, isStringSelectMenu: () => !!values, isModalSubmit: () => false,
        customId, values, component: { options: options || [] }, channelId, channel: { id: channelId }, member, replied: false, deferred: false,
        update: async (x) => { out = x; }, reply: async (x) => { out = x; }, editReply: async (x) => { out = x; }, followUp: async () => {} });
      return out;
    },
    text: (p) => (p.embeds || []).map((e) => `${e.title}\n${e.description}`).join('\n'),
    menu: (p) => rows(p).flatMap((r) => r.components).find((c) => c.custom_id === 'sync:pick') || null,
    buttons: (p) => rows(p).flatMap((r) => r.components).filter((c) => c.custom_id.startsWith('sync:') && c.custom_id !== 'sync:pick'),
    /** Tick exactly these bots in the dropdown. */
    async pick(names, channelId = 'C1') {
      const m = api.menu(await api.open(channelId));
      return api.press('sync:pick', { values: names, options: m.options, channelId });
    },
    all: (channelId = 'C1') => api.press('sync:all', { channelId }),
    off: (channelId = 'C1') => api.press('sync:off', { channelId }),
    /** Panel text right now (state + members). */
    async status(channelId = 'C1') { return api.text(await api.open(channelId)); },
  };
  return api;
};
