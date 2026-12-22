'use strict';
// Asli discord.js jaisa: `required=true` par option na ho to "Required option ... not found." throw karta hai.
module.exports = (opts) => (n, required) => {
  const v = opts[n] ?? null;
  if (required && v === null) throw new Error(`Required option "${n}" not found.`);
  return v;
};
