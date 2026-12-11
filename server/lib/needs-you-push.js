/**
 * @file needs-you-push.js
 * @description Server-side "needs you" Web Push, so the phone is told when an agent waits on the
 * user even when no dashboard tab is open (upstream only sends pushes from an open tab).
 * Enabled with CCAM_PUSH_NEEDS_YOU=1. It watches `session_updated` broadcasts and pushes when a
 * live session's waiting reason changes to "notification" (a permission prompt or other blocking
 * notice) or "stop" (the turn finished), and `notifyQuestion` is called from the PreToolUse hook
 * when the agent asks with AskUserQuestion. A finished turn is not pushed while the session still
 * has background work running (commands, monitors, subagents, timers): that work wakes the agent
 * again, and the turn that ends with nothing left running is the one pushed. One push per session
 * per 15 s at most; a push inside that window is sent when it ends, if the session still waits,
 * instead of being dropped. Each push carries the session page URL and replaces the previous push
 * for the same session (tag). Headless runs (`claude -p`, transcript entrypoint "sdk-cli", such as a
 * scheduled script) are never pushed: nobody is waiting on them, and each run is its own session.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const path = require("node:path");

const ENABLED = process.env.CCAM_PUSH_NEEDS_YOU === "1";
const MIN_GAP_MS = 15_000;

/** sessionId -> last waiting reason seen (null when working or ended). */
let lastReason = null;
/** sessionId -> time of the last push. */
const lastPushAt = new Map();
/** sessionId -> { timer, kind } for a push held back by MIN_GAP_MS. */
const held = new Map();

let deps = {
  now: () => Date.now(),
  send: (title, body, extra) => require("./push").sendPushToAll(db().db, title, body, extra),
  getSession: (id) => db().stmts.getSession.get(id),
  background: null,
};

function db() {
  return require("../db");
}

/** Seed from the database once, so a restart doesn't re-push sessions already waiting. */
function seed() {
  if (lastReason) return;
  lastReason = new Map();
  try {
    const rows = db()
      .db.prepare("SELECT id, awaiting_reason FROM sessions WHERE status = 'active'")
      .all();
    for (const r of rows) lastReason.set(r.id, r.awaiting_reason || null);
  } catch {
    /* DB not ready */
  }
}

/** Short title for a session: its name, else its project folder. */
function titleFor(s) {
  const project = s.cwd ? path.basename(s.cwd) : "";
  return s.name ? (project ? `${s.name} · ${project}` : s.name) : project || "Agent";
}

const BODY = {
  question: "Asking you a question",
  notification: "Needs your approval or answer",
  stop: "Finished its turn. Your move.",
};

/** What the live session still has running, as words; [] when nothing or it can't be told. */
function stillRunning(sessionId) {
  try {
    if (deps.background) return deps.background(sessionId);
    const proc = require("./session-process");
    const live = proc.liveSessions().find((l) => l.sessionId === sessionId);
    if (!live) return [];
    reader ??= require("./session-background").createBackgroundReader(proc);
    return reader.items(live);
  } catch {
    return [];
  }
}
let reader = null;

/** sessionId -> true when its transcript says it is a headless `claude -p` run. */
const headlessCache = new Map();

/** Does the transcript's first rows name the headless entrypoint ("sdk-cli")? */
function readHeadless(s) {
  let file = s.transcript_path;
  if (!file) {
    try {
      file = deps.getSession(s.id)?.transcript_path;
    } catch {
      /* ignore */
    }
  }
  if (!file) return false;
  const fs = require("node:fs");
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const m = /"entrypoint":"([^"]+)"/.exec(buf.toString("utf8", 0, n));
    return m ? m[1] === "sdk-cli" : false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function isHeadless(s) {
  if (deps.isHeadless) return deps.isHeadless(s);
  if (headlessCache.has(s.id)) return headlessCache.get(s.id);
  const yes = readHeadless(s);
  // A transcript not written yet reads as "no": only a yes is kept, so it is read again later.
  if (yes) headlessCache.set(s.id, true);
  return yes;
}

/** Is this still worth a push now? A finished turn only when nothing is left running. */
function wanted(s, kind) {
  if (isHeadless(s)) return false;
  if (kind === "question") return true;
  if (s.status !== "active" || s.awaiting_reason !== kind) return false;
  return kind !== "stop" || stillRunning(s.id).length === 0;
}

function send(s, kind) {
  lastPushAt.set(s.id, deps.now());
  deps
    .send(titleFor(s), BODY[kind], { url: `/sessions/${s.id}`, tag: `session-${s.id}` })
    .catch((err) => console.warn("[push] needs-you push failed:", err.message));
}

function push(s, kind) {
  if (!wanted(s, kind)) return;
  const wait = MIN_GAP_MS - (deps.now() - (lastPushAt.get(s.id) || 0));
  if (wait <= 0) {
    clearTimeout(held.get(s.id)?.timer);
    held.delete(s.id);
    send(s, kind);
    return;
  }
  // Inside the gap: hold it, keeping the newest kind, and send it when the gap ends if still due.
  const prev = held.get(s.id);
  if (prev) clearTimeout(prev.timer);
  const timer = setTimeout(() => {
    held.delete(s.id);
    let now;
    try {
      now = deps.getSession(s.id);
    } catch {
      return;
    }
    if (now && (kind === "question" || wanted(now, kind))) send(now, kind);
  }, wait);
  timer.unref?.();
  held.set(s.id, { timer, kind });
}

/** Called for every WebSocket broadcast. */
function observe(type, data) {
  if (!ENABLED || type !== "session_updated" || !data || !data.id) return;
  seed();
  const reason = data.status === "active" ? data.awaiting_reason || null : null;
  const prev = lastReason.has(data.id) ? lastReason.get(data.id) : null;
  lastReason.set(data.id, reason);
  if (reason === prev) return;
  if (reason === "notification" || reason === "stop") push(data, reason);
}

/** Called when the agent asks the user with AskUserQuestion. */
function notifyQuestion(sessionId) {
  if (!ENABLED || !sessionId) return;
  try {
    const s = deps.getSession(sessionId);
    if (s) push(s, "question");
  } catch {
    /* ignore */
  }
}

/** For tests: replace clock, sender, session lookup or background check, and reset state. */
function _setDeps(over) {
  deps = { ...deps, ...over };
  lastReason = new Map();
  lastPushAt.clear();
  headlessCache.clear();
  for (const h of held.values()) clearTimeout(h.timer);
  held.clear();
}

module.exports = { observe, notifyQuestion, _setDeps };
