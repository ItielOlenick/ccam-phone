/**
 * @file codex-model-switch.js
 * @description Switches the model and reasoning level of one live Codex session through its own
 * `/model` screens, for that session only. Codex shows the model list first ("Select Model and
 * Effort", Enter only moves on) and then the level list ("Select Reasoning Level for …"), where
 * Enter would save the pick as the default in config.toml and `s` uses it for this session only.
 * Max and Ultra sit under "More reasoning…", which Enter opens. Keys are sent one at a time and
 * each step waits for the screen to show the cursor where it should be; anything unexpected is
 * left with Escape and reported. Codex answers "Model changed to <model> <level> for this session
 * only". Checked against Codex CLI 0.164.0 (2026-12-11) and
 * 0.177.3 (2026-12-12), which draws a rule above the input.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const bridge = require("./tmux-bridge");
const screen = require("./codex-screen");
const live = require("./codex-live");
const { codexModel, EFFORT_LABELS } = require("./codex-models");

const ROW = /^\s*(›)?\s*(\d+)\.\s+(.*\S)\s*$/;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (code, message) => Object.assign(new Error(message), { code });

/**
 * Read a Codex list under a heading off a screen.
 * @param {string} text
 * @param {RegExp} heading
 * @returns {{ rows: { num: number, label: string, current: boolean, at: number }[], cursor: number,
 *   cursorAt: number, sessionOnly: boolean }|null}
 */
function readList(text, heading) {
  const lines = String(text || "").split("\n");
  const head = lines.findLastIndex((l) => heading.test(l));
  if (head < 0) return null;
  const rows = [];
  let cursor = 0;
  let cursorAt = -1;
  for (const [at, line] of lines.slice(head + 1).entries()) {
    const m = ROW.exec(line);
    if (!m) continue;
    const cell = m[3].split(/\s{2,}/)[0].trim();
    const num = Number(m[2]);
    rows.push({
      num,
      label: cell.replace(/\s*\((?:current|default)\)/g, "").trim(),
      current: /\(current\)/.test(cell),
      at,
    });
    if (m[1]) [cursor, cursorAt] = [num, at];
  }
  if (rows.length === 0 || !cursor) return null;
  const footer = lines.slice(head).join(" ");
  return { rows, cursor, cursorAt, sessionOnly: /\bs session\b/.test(footer) };
}

const MODEL_LIST = /^\s*Select Model and Effort\s*$/;
const LEVEL_LIST = /^\s*Select Reasoning Level for /;
const MORE_LIST = /^\s*Advanced Reasoning\s*$/;

/**
 * Codex's answer right after a switch: the last line above the input, or null. While the list is
 * open the input is hidden, so an older answer is never read as this one.
 */
function readChanged(text) {
  const lines = String(text || "").split("\n");
  const input = lines.findLastIndex((l) => /^[›»]\s/.test(l));
  if (input < 0) return null;
  // Codex 0.177 draws a rule above the input: not a line of its own to read.
  const above = lines.slice(0, input).findLast((l) => l.trim() && !/^\s*─+\s*$/.test(l));
  const m = /^\s*•\s*(Model changed to .*\S)\s*$/.exec(above || "");
  return m ? m[1] : null;
}

/** The model and level in the status line under the input ("GPT-6-Luna medium · /folder"). */
function readStatusLine(text) {
  const lines = String(text || "").split("\n");
  const at = lines.findLastIndex((l) => /^[›»]\s/.test(l));
  if (at < 0) return null;
  for (const line of lines.slice(at + 1)) {
    const m = /^\s{2}(\S.*?)\s+(minimal|low|medium|high|xhigh|extra high|max|ultra)\s+·/i.exec(
      line
    );
    if (m) return { label: m[1], effort: m[2].toLowerCase().replace("extra high", "xhigh") };
  }
  return null;
}

/** Why the session can't be switched right now, or null. */
async function notReady(id, pane) {
  const here = live.liveSessions().find((l) => l.sessionId === id);
  if (!here) return "this only works for a Codex session that has started";
  if (here.status === "waiting") return "the session is waiting on a question";
  if (here.status !== "idle") return "the session is working; try again when it is done";
  if (await bridge.inMode(pane)) return "its tmux window is in copy mode";
  const read = screen.readInput(await bridge.captureStyled(pane));
  if (read.state === "draft") return "there is a draft in its input";
  if (read.state === "none") return "its input is not on the screen (a menu, or another view)";
  return null;
}

/**
 * Escape out of Codex's lists until the input is back. Escape is only pressed while one of its
 * lists is on the screen: on the input itself, Escape twice opens "edit previous message".
 */
async function close(pane) {
  for (let i = 0; i < 4; i++) {
    const text = await bridge.capture(pane, 0).catch(() => "");
    const listOpen = [MODEL_LIST, LEVEL_LIST, MORE_LIST].some((h) => readList(text, h));
    if (!listOpen) return screen.readInput(await bridge.captureStyled(pane)).state !== "none";
    await bridge.send(pane, { keys: ["Escape"] });
    await pause(400);
  }
  return false;
}

/** Panes being switched, so two taps don't type into one list. */
const switching = new Set();

/** The last switch made here per session: { model, effort, at }. */
const lastSwitch = new Map();

/** The model slug and level named in Codex's answer, or null. */
function parseChanged(said) {
  const m = /^Model changed to (\S+) (.+?) for this session only/.exec(String(said || ""));
  if (!m) return null;
  return { model: m[1], effort: m[2].toLowerCase().replace(/^extra high$/, "xhigh") };
}

/**
 * The model and level of the last switch made here, when it is newer than `since` (ms): at Max
 * and Ultra Codex shows a banner in its status line instead of them for a while.
 */
function switchedSince(id, since = 0) {
  const s = lastSwitch.get(id);
  return s && s.at > since ? { model: s.model, effort: s.effort } : null;
}

/**
 * Switch a live Codex session's model and/or reasoning level, for this session only.
 * @param {string} id session id
 * @param {string} pane
 * @param {{ model?: string, effort?: string }} want an empty model keeps the current one; an empty
 *   level keeps the cursor where Codex puts it (the current level, or the new model's default).
 * @returns {Promise<string>} Codex's own answer. Throws EBADMODEL, EBADEFFORT, ENOTREADY (nothing
 *   typed) or EMODEL (left with Escape).
 */
async function switchCodex(id, pane, { model = "", effort = "" } = {}) {
  const target = model ? codexModel(model) : null;
  if (model && !target) throw fail("EBADMODEL", "unknown model");
  if (effort && !EFFORT_LABELS[effort]) throw fail("EBADEFFORT", "unknown reasoning level");
  if (target && effort && !target.efforts.includes(effort))
    throw fail("EBADEFFORT", `${target.label} has no ${EFFORT_LABELS[effort]} level`);
  if (switching.has(pane)) throw fail("ENOTREADY", "it is already being switched");
  switching.add(pane);
  let open = false;
  const wait = async (get, ms = 5000) => {
    for (let t = 0; t < ms; t += 150) {
      await pause(150);
      const got = get(await bridge.capture(pane, 0).catch(() => ""));
      if (got) return got;
    }
    return null;
  };
  const unread = (what) => fail("EMODEL", `Codex's ${what} could not be read`);
  /** Move the cursor in a list to the row `pick` chooses. */
  const moveTo = async (list, heading, pick, what) => {
    for (let i = 0; i < 20; i++) {
      const row = pick(list);
      if (!row) throw fail("EMODEL", `${what} is not in Codex's list`);
      if (row.num === list.cursor) return list;
      const from = list.cursor;
      await bridge.send(pane, { keys: [row.at > list.cursorAt ? "Down" : "Up"] });
      list = await wait((s) => {
        const l = readList(s, heading);
        return l && l.cursor !== from ? l : null;
      }, 1500);
      if (!list) throw unread("list");
    }
    throw fail("EMODEL", `could not reach ${what} in Codex's list`);
  };
  try {
    const why = await notReady(id, pane);
    if (why) throw fail("ENOTREADY", why);
    await bridge.send(pane, { text: "/model", submit: false });
    let holds = false;
    for (let i = 0; i < 15 && !holds; i++) {
      await pause(150);
      holds = screen.inputHolds(await bridge.captureStyled(pane), "/model");
    }
    if (!holds) throw fail("EMODEL", "/model was typed but not sent; check the session's input");
    open = true;
    await bridge.send(pane, { keys: ["Enter"] });
    let models = await wait((s) => readList(s, MODEL_LIST));
    if (!models) throw unread("model list");
    const want = (target?.label || "").toLowerCase();
    models = await moveTo(
      models,
      MODEL_LIST,
      (l) =>
        want ? l.rows.find((r) => r.label.toLowerCase() === want) : l.rows.find((r) => r.current),
      target ? target.label : "the current model"
    );
    // Enter here only opens the level list.
    await bridge.send(pane, { keys: ["Enter"] });
    let levels = await wait((s) => readList(s, LEVEL_LIST));
    if (!levels) throw unread("reasoning level list");
    let heading = LEVEL_LIST;
    if (effort) {
      const label = EFFORT_LABELS[effort].toLowerCase();
      const has = (l) => l.rows.find((r) => r.label.toLowerCase() === label);
      if (!has(levels)) {
        levels = await moveTo(
          levels,
          LEVEL_LIST,
          (l) => l.rows.find((r) => /^more reasoning/i.test(r.label)),
          "More reasoning"
        );
        await bridge.send(pane, { keys: ["Enter"] });
        levels = await wait((s) => readList(s, MORE_LIST));
        if (!levels) throw unread("advanced reasoning list");
        heading = MORE_LIST;
      }
      levels = await moveTo(levels, heading, has, EFFORT_LABELS[effort]);
    } else if (
      /^more reasoning/i.test(levels.rows.find((r) => r.num === levels.cursor)?.label || "")
    ) {
      throw fail("EMODEL", "pick a reasoning level too");
    }
    if (!levels.sessionOnly)
      throw fail("EMODEL", "Codex's list does not offer this session only; nothing was changed");
    await bridge.pressSessionOnly(pane);
    // Only an answer that names this pick: an older one can sit above the input too.
    const named = (c) => {
      const got = parseChanged(c);
      return got && (!target || got.model === target.id) && (!effort || got.effort === effort);
    };
    const said = await wait((s) => {
      if (readList(s, heading)) return null;
      const c = readChanged(s);
      return named(c) ? c : null;
    });
    if (!said) throw fail("EMODEL", "Codex did not confirm the switch; check its screen");
    open = false;
    lastSwitch.set(id, { ...parseChanged(said), at: Date.now() });
    return said;
  } catch (err) {
    if (open && !(await close(pane).catch(() => false)))
      err.message += ". Codex's list may still be open: press Esc on its screen before sending.";
    throw err;
  } finally {
    switching.delete(pane);
  }
}

module.exports = {
  switchCodex,
  switchedSince,
  parseChanged,
  readList,
  readChanged,
  readStatusLine,
  MODEL_LIST,
  LEVEL_LIST,
};
