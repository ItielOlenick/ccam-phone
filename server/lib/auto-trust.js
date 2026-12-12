/**
 * @file auto-trust.js
 * @description Answers the folder trust question of Claude ("Quick safety check: Is this a project
 * you created or one you trust?") and of Codex ("Trust this folder?", since Codex 0.177 asked per
 * folder) with "Yes" in windows the dashboard started, for folders inside the home folder. Nobody
 * is there to answer it when a scheduled job starts a new session, and neither carries trust from
 * the home folder down into ~/repos/<repo>. Off with CCAM_AUTO_TRUST=0; CCAM_AUTO_TRUST_ROOT sets
 * the folder it covers.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const os = require("node:os");
const path = require("node:path");
const bridge = require("./tmux-bridge");
const { sessionKnown } = require("./starting-tasks");

const TICK_MS = 3000;
/** After pressing Enter in a pane, leave it alone this long, so a slow redraw is not answered twice. */
const QUIET_MS = 30_000;

/** The root whose folders are trusted without asking. */
function root() {
  return path.resolve(process.env.CCAM_AUTO_TRUST_ROOT || os.homedir());
}

/** True when `dir` is `top` or inside it. */
function inside(dir, top) {
  const rel = path.relative(top, path.resolve(dir));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Read a screen: the trust question's folder and whether "Yes, I trust this folder" is selected,
 * or null when the question is not on screen. The menu opens on "No, exit".
 * @param {string} screen
 * @returns {{ folder: string, yes: boolean }|null}
 */
function trustQuestion(screen) {
  const lines = screen.split("\n").map((l) => l.trim());
  if (lines.some((l) => /^Trust this folder\?/.test(l))) return codexTrustQuestion(lines);
  if (!lines.some((l) => /^Quick safety check:/.test(l))) return null;
  const yes = lines.some((l) => /^❯\s*(\d+\.\s*)?Yes, I trust this folder/.test(l));
  const no = lines.some((l) => /^❯\s*(\d+\.\s*)?No, exit/.test(l));
  if (yes === no) return null; // no menu, or a screen we can't read: leave it
  const at = lines.findIndex((l) => /^Accessing workspace:/.test(l));
  if (at < 0) return null;
  const folder = lines.slice(at + 1).find((l) => l.length > 0);
  return folder && folder.startsWith("/") ? { folder, yes } : null;
}

/**
 * Codex's form: "Folder access", the folder, "Trust this folder?", then a menu that opens on
 * "1. Trust and continue" (the other choice leaves the folder).
 * @param {string[]} lines trimmed screen lines
 */
function codexTrustQuestion(lines) {
  const yes = lines.some((l) => /^›\s*(\d+\.\s*)?Trust and continue/.test(l));
  const no = lines.some((l) => /^›\s*(\d+\.\s*)?(Back|Quit|Exit|No)\b/i.test(l));
  if (yes === no) return null;
  const at = lines.findLastIndex((l) => /^Folder access$/.test(l));
  if (at < 0) return null;
  const folder = lines.slice(at + 1).find((l) => l.length > 0);
  // "Trust and continue" is the first choice: the way to it is up.
  return folder && folder.startsWith("/") ? { folder, yes, toYes: "Up" } : null;
}

/**
 * One pass over the dashboard's windows whose session has not begun. With "No, exit" selected it
 * presses Down; Enter only once a later look shows "Yes" selected, so Enter never lands on "No".
 * @param {Map<string, number>} pressed pane -> when Enter was pressed, kept between passes
 */
async function check(pressed, { now, windows, capture, press, top = root(), log = () => {} }) {
  for (const [pane, at] of pressed) if (now - at > QUIET_MS) pressed.delete(pane);
  for (const w of await windows()) {
    // A new Codex task's trust question is a start-up menu ("menu"): its thread opens after it.
    if (w.phase === "shell" || pressed.has(w.pane)) continue;
    if (w.sessionId && sessionKnown(w.sessionId)) continue;
    const q = trustQuestion(await capture(w.pane, 60).catch(() => ""));
    if (!q) continue;
    if (!inside(q.folder, top) || !inside(w.cwd, top)) {
      log(`[auto-trust] left the trust question in ${w.pane} for ${q.folder}: outside ${top}`);
      continue;
    }
    if (!q.yes) {
      await press(w.pane, q.toYes || "Down");
      continue;
    }
    pressed.set(w.pane, now);
    await press(w.pane, "Enter");
    log(`[auto-trust] trusted ${q.folder} in ${w.pane}`);
  }
}

/** Watch the dashboard's windows and answer the trust question; off with CCAM_AUTO_TRUST=0. */
function watch() {
  if (process.env.CCAM_AUTO_TRUST === "0") return;
  const pressed = new Map();
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await check(pressed, {
        now: Date.now(),
        windows: bridge.taskWindows,
        capture: bridge.capture,
        press: (pane, key) => bridge.send(pane, { keys: [key] }),
        log: (m) => console.log(m),
      });
    } catch (err) {
      console.warn("[auto-trust] check failed:", err.message);
    } finally {
      busy = false;
    }
  }, TICK_MS);
  timer.unref();
}

module.exports = { trustQuestion, inside, check, watch };
