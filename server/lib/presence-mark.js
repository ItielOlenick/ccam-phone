/**
 * @file presence-mark.js
 * @description Records when the person last acted on the dashboard (typed into a session, spawned or
 * ended one, uploaded a file, or tapped, scrolled or typed on a visible page), and which session they
 * were on. It overwrites one small JSON file, `{ ts, session, kind }`, that a time tracker of your own
 * can read. Facts only: what counts as work is decided by whoever reads it. Failures are ignored so a full disk or a
 * missing folder never breaks a dashboard request. CCAM_PRESENCE_FILE names the file; without it
 * nothing is recorded.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SESSION_ID_RE = /^[A-Za-z0-9-]{8,80}$/;
const KINDS = new Set(["send", "spawn", "end", "upload", "ui"]);

function file() {
  return process.env.CCAM_PRESENCE_FILE || null;
}

/**
 * Note that the person acted just now.
 * @param {string|null|undefined} sessionId the session they were on, if any
 * @param {string} kind one of send, spawn, end, upload, ui
 * @returns {boolean} true when written
 */
function mark(sessionId, kind = "ui") {
  const target = file();
  if (!target) return false;
  const rec = {
    ts: Math.floor(Date.now() / 1000),
    session: typeof sessionId === "string" && SESSION_ID_RE.test(sessionId) ? sessionId : null,
    kind: KINDS.has(kind) ? kind : "ui",
  };
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec));
    fs.renameSync(tmp, target);
    return true;
  } catch {
    return false;
  }
}

module.exports = { mark };
