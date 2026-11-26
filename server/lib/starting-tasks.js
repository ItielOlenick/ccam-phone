/**
 * @file starting-tasks.js
 * @description Tasks whose agent has not begun: their window is at a question before the agent (the
 * shell's start-up, a Codex menu), or the agent runs but its session is not recorded yet (Claude's
 * folder trust question). They have no session, so `needs-you-push.js` never sees them; `watch`
 * pushes once for each that has waited a while (with CCAM_PUSH_NEEDS_YOU=1).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const path = require("node:path");
const bridge = require("./tmux-bridge");

const TICK_MS = 5000;
/** A normal start takes a few seconds; only one still waiting after this is pushed. */
const WAIT_MS = 20_000;

/** True once the dashboard has a row for this session (its SessionStart hook arrived). */
function sessionKnown(id) {
  try {
    const { stmts } = require("../db");
    return Boolean(stmts.getSession.get(id));
  } catch {
    return false;
  }
}

/** Task windows whose agent has not begun (see tmux-bridge taskWindows). */
async function list() {
  return (await bridge.taskWindows()).filter(
    (w) => w.phase !== "agent" || (w.sessionId && !sessionKnown(w.sessionId))
  );
}

/** The question on a window's screen: its last line, or the line above a menu. */
function question(screen) {
  const lines = screen
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const asks = [...lines].reverse().find((l) => /\?|update available/i.test(l));
  return (asks || lines.at(-1) || "").slice(0, 120);
}

/**
 * One pass: push for each window that has waited long enough, once.
 * @param {Map<string, { since: number, pushed: boolean }>} seen kept between passes
 */
async function check(seen, { now, list, capture, push }) {
  const waiting = await list();
  const keys = new Set(waiting.map((w) => w.key));
  for (const key of seen.keys()) if (!keys.has(key)) seen.delete(key);
  for (const w of waiting) {
    const s = seen.get(w.key) || { since: now, pushed: false };
    seen.set(w.key, s);
    if (s.pushed || now - s.since < WAIT_MS) continue;
    s.pushed = true;
    const asks = question(await capture(w.pane, 40).catch(() => ""));
    const title = w.prompt.split("\n")[0].trim().slice(0, 60) || "Resumed session";
    push(`Not started: ${title} · ${path.basename(w.cwd)}`, asks || "Waiting before it starts", {
      url: `/new?starting=${encodeURIComponent(w.key)}`,
      tag: `starting-${w.key}`,
    });
  }
}

/** Watch for waiting tasks and push; does nothing unless CCAM_PUSH_NEEDS_YOU=1. */
function watch() {
  if (process.env.CCAM_PUSH_NEEDS_YOU !== "1") return;
  const seen = new Map();
  const push = (title, body, extra) => {
    const { sendPushToAll } = require("./push");
    sendPushToAll(require("../db").db, title, body, extra).catch((err) =>
      console.warn("[push] starting-task push failed:", err.message)
    );
  };
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await check(seen, { now: Date.now(), list, capture: bridge.capture, push });
    } catch (err) {
      console.warn("[push] starting-task check failed:", err.message);
    } finally {
      busy = false;
    }
  }, TICK_MS);
  timer.unref();
}

module.exports = { sessionKnown, list, check, watch };
