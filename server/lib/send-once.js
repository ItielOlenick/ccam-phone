/**
 * @file send-once.js
 * @description Runs a delivery once per id, so a browser that lost the reply can ask again with the
 * same id without the agent getting the message twice. A repeat waits for, and gets, the first
 * one's result. A failed delivery is forgotten, so it can be tried again. Held in memory.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

/** How long a delivered id is remembered. Browsers stop retrying long before this. */
const KEEP_MS = 60 * 60 * 1000;

const seen = new Map();

/**
 * @template T
 * @param {string} id identifies the delivery; empty runs `fn` every time
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function once(id, fn) {
  if (!id) return fn();
  const now = Date.now();
  for (const [key, entry] of seen) if (now - entry.at > KEEP_MS) seen.delete(key);
  const known = seen.get(id);
  if (known) return known.result;
  const result = fn();
  seen.set(id, { at: now, result });
  result.catch(() => seen.delete(id));
  return result;
}

module.exports = { once };
