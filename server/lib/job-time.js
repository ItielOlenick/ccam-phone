/**
 * @file job-time.js
 * @description Reads and shows the times of scheduled jobs. A time must name its zone (ET, the home
 * zone's label, UTC, an IANA zone, or a UTC offset); daylight saving comes from the tz database. A local time that
 * does not exist or happens twice on a clock-change day is refused, because guessing could start a
 * job an hour off. Shown times are in the home zone and Eastern. The
 * home zone is CCAM_HOME_ZONE (an IANA name; default: this machine's zone) and its short name is
 * CCAM_HOME_ZONE_LABEL (default "local").
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const ET = "America/New_York";
const HOME =
  process.env.CCAM_HOME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const HOME_LABEL = (process.env.CCAM_HOME_ZONE_LABEL || "local").trim() || "local";

/** Zone words accepted after a time. */
const ZONES = {
  et: ET,
  eastern: ET,
  "us/eastern": ET,
  [HOME_LABEL.toLowerCase()]: HOME,
  utc: "UTC",
  gmt: "UTC",
  z: "UTC",
};

function bad(message) {
  return Object.assign(new Error(message), { code: "EBADTIME" });
}

/** The wall clock of an instant in a zone. */
function wall(ms, zone) {
  const parts = {};
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  for (const p of fmt.formatToParts(new Date(ms))) parts[p.type] = Number(p.value);
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second || 0
  );
}

/** Every instant whose wall clock in `zone` is `local` (a Date.UTC of that wall clock). */
function instants(local, zone) {
  const found = new Set();
  // Offsets in force around the moment; a day either side covers any change.
  for (const shift of [-26, -13, 0, 13, 26]) {
    const at = local + shift * 3600_000;
    const guess = local - (wall(at, zone) - Math.floor(at / 1000) * 1000);
    if (wall(guess, zone) === local) found.add(guess);
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * Parse a time with its zone.
 * @param {string} input For example "2026-11-24 21:07 ET", "2026-11-24 9:07 PM ET",
 *   "2026-11-25T02:07Z", "2026-11-25 03:07 Europe/Paris", "2026-11-25T04:07+02:00", or "+10m".
 * @param {number} [now] Current time in ms, for "+10m".
 * @returns {number} The instant in ms.
 */
function parseWhen(input, now = Date.now()) {
  const s = String(input || "").trim();
  const rel = /^\+(\d{1,4})\s*(m|min|h)$/i.exec(s);
  if (rel) return now + Number(rel[1]) * (rel[2].toLowerCase() === "h" ? 3600_000 : 60_000);
  const m =
    /^(\d{4})-(\d{2})-(\d{2})[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(am\b|pm\b)?\s*(.*)$/i.exec(
      s
    );
  if (!m)
    throw bad(
      `can't read the time "${s}". Use YYYY-MM-DD HH:MM and a zone: ET, ${HOME_LABEL} or UTC.`
    );
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] || 0);
  if (m[7]) {
    if (hour < 1 || hour > 12) throw bad(`"${s}" is not a valid 12-hour time.`);
    hour = (hour % 12) + (/pm/i.test(m[7]) ? 12 : 0);
  }
  const local = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(local);
  if (
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  )
    throw bad(`"${s}" is not a real date and time.`);
  const word = m[8].trim();
  if (!word) throw bad(`"${s}" has no time zone. Add ET, ${HOME_LABEL} or UTC.`);
  const off = /^(?:utc|gmt)?([+-])(\d{2}):?(\d{2})$/i.exec(word);
  if (off) {
    const mins = Number(off[2]) * 60 + Number(off[3]);
    if (mins > 14 * 60 || Number(off[3]) > 59) throw bad(`"${word}" is not a valid UTC offset.`);
    return local - (off[1] === "-" ? -1 : 1) * mins * 60_000;
  }
  const us = /^(est|edt)$/i.exec(word);
  let zone = us ? ET : ZONES[word.toLowerCase()];
  if (!zone && /^[A-Za-z_]+\/[A-Za-z0-9_/+-]+$/.test(word)) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: word });
      zone = word;
    } catch {
      /* unknown zone */
    }
  }
  if (!zone)
    throw bad(
      `unknown time zone "${word}". Use ET, ${HOME_LABEL}, UTC or a zone like Europe/Paris.`
    );
  let found = instants(local, zone);
  if (us) {
    const hours = us[1].toLowerCase() === "est" ? 5 : 4;
    found = found.filter((ms) => ms - local === hours * 3600_000);
    if (found.length === 0)
      throw bad(`${us[1].toUpperCase()} is not in effect then. Write ET instead.`);
  }
  if (found.length === 0)
    throw bad(`${s} does not exist: the clock jumps over it that day. Pick another time.`);
  if (found.length > 1)
    throw bad(
      `${s} happens twice: the clock goes back that day. Give it in UTC: ` +
        found.map((ms) => new Date(ms).toISOString().slice(0, 16) + "Z").join(" or ") +
        "."
    );
  return found[0];
}

/** An instant in both zones: "Wed 11/25 03:07 local (Tue 11/24 9:07 PM ET)". */
function showWhen(ms) {
  const part = (zone, h12) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      weekday: "short",
      month: "numeric",
      day: "numeric",
      hour: h12 ? "numeric" : "2-digit",
      minute: "2-digit",
      ...(h12 ? { hour12: true } : { hourCycle: "h23" }),
    })
      .format(new Date(ms))
      .replace(/,/g, "")
      .replace(/ /g, " ");
  return `${part(HOME, false)} ${HOME_LABEL} (${part(ET, true)} ET)`;
}

module.exports = { parseWhen, showWhen };
