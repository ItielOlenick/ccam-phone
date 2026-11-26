/**
 * @file needs-you-push.js
 * @description Server-side "needs you" Web Push, so the phone is told when an agent waits on the
 * user even when no dashboard tab is open (upstream only sends pushes from an open tab).
 * Enabled with CCAM_PUSH_NEEDS_YOU=1. It watches `session_updated` broadcasts and pushes when a
 * live session's waiting reason changes to "notification" (a permission prompt or other blocking
 * notice) or "stop" (the turn finished), and `notifyQuestion` is called from the PreToolUse hook
 * when the agent asks with AskUserQuestion. One push per session per 15 s at most; each push
 * carries the session page URL and replaces the previous push for the same session (tag).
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

function push(s, kind) {
  const now = Date.now();
  if (now - (lastPushAt.get(s.id) || 0) < MIN_GAP_MS) return;
  lastPushAt.set(s.id, now);
  const { sendPushToAll } = require("./push");
  sendPushToAll(db().db, titleFor(s), BODY[kind], {
    url: `/sessions/${s.id}`,
    tag: `session-${s.id}`,
  }).catch((err) => console.warn("[push] needs-you push failed:", err.message));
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
    const s = db().stmts.getSession.get(sessionId);
    if (s) push(s, "question");
  } catch {
    /* ignore */
  }
}

module.exports = { observe, notifyQuestion };
