'use strict';
// Test helper: bot ke box wale reply se wapas plain text nikalta hai (content == '' + embeds).
module.exports = (x) => {
  if (!x || typeof x !== 'object' || x.content !== '' || !x.embeds) return x;
  const content = x.embeds.map((e) => (e.title === '🔗 SYNC' && x.embeds.length > 1 && e !== x.embeds[0]
    ? `🔗 sync: ${e.description}` : `${e.title.split(' ')[0]} ${e.description}`)).join('\n');
  return { ...x, content, toString: () => content };
};
