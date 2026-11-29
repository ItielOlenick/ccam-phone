/**
 * @file model-switch.js
 * @description Switches the model or the thinking effort of one live Claude Code session through
 * its own `/model` list and `/effort` scale, for that session only. Enter (or a number in the list)
 * also saves the pick as the user's default for new sessions, and so does `/effort high` typed out,
 * so the only keys sent are arrows and `s` ("use this session only"), and `s` only after the screen
 * shows the cursor on the wanted pick. When the conversation is cached Claude may ask "Switch
 * model?" or "Change effort level?" first; that is confirmed, again only with the cursor on its
 * "Yes" row.
 * Anything unexpected is left with Escape and reported. Checked against Claude Code 2.1.331 on
 * 2026-11-24, and 2.1.332 ("More models", background shells) on 2026-11-29.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const bridge = require("./tmux-bridge");
const screen = require("./claude-screen");
const proc = require("./session-process");
const pendingQuestions = require("./pending-questions");
const { CLAUDE_MODELS, MODELS, modelInfo } = require("./claude-models");

/** Claude Code's effort levels, lowest first, as /effort shows them (also valid for --effort). */
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const ROW = /^\s*(❯)?\s*(\d+)\.\s+(.*\S)\s*$/;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (code, message) => Object.assign(new Error(message), { code });

/**
 * Read the `/model` list off a screen. Short windows show only some rows, and cut the footer off.
 * Older versions sit under a "More models" row that Enter expands (▸) or collapses (▾).
 * @param {string} text
 * @returns {{ rows: { num: number, label: string }[], cursor: number, sessionOnly: boolean,
 *   more: "collapsed"|"expanded"|null, expandable: boolean }|null}
 *   null when the list is not on the screen. `cursor` is the row number at the cursor (Infinity on
 *   "More models", which has no number, 0 when not visible); `sessionOnly` is true when the footer
 *   offers `s`; `cursorAt` is the cursor's line (rows carry theirs as `at`, so "More models",
 *   which sits between rows 5 and 6 when expanded, can be ordered too); `more` is the state of "More models" when it is visible; `expandable` is true when
 *   the footer says Enter expands or collapses (the cursor is on "More models").
 */
function readPicker(text) {
  const lines = String(text || "").split("\n");
  const head = lines.findLastIndex((l) => /^\s*Select model\s*$/.test(l));
  if (head < 0 || lines.slice(head).some((l) => /^❯\s*(\/|$)|^\s*⎿/.test(l))) return null;
  const rows = [];
  let cursor = 0;
  let cursorAt = -1;
  let more = null;
  for (const [at, line] of lines.slice(head + 1).entries()) {
    const m = ROW.exec(line);
    if (m) {
      const num = Number(m[2]);
      rows.push({ num, label: m[3].split(/\s{2,}|\s*✔/)[0].trim(), at });
      if (m[1]) [cursor, cursorAt] = [num, at];
      continue;
    }
    const mm = /^\s*(❯)?\s*([▸▾])\s+More models/.exec(line);
    if (mm) more = mm[2] === "▸" ? "collapsed" : "expanded";
    if (/^\s*❯/.test(line)) [cursor, cursorAt] = [Infinity, at];
  }
  const footer = lines.slice(head).join(" ").replace(/\s+/g, " ");
  return {
    rows,
    cursor,
    cursorAt,
    more,
    sessionOnly: /\bs to use this session only\b/.test(footer),
    expandable: /\bEnter to (?:expand|collapse)\b/.test(footer),
  };
}

/** Labels of the older versions; a newest model's row never carries one of these. */
const OLDER = new Set(MODELS.filter((m) => !m.latest).map((m) => m.label.toLowerCase()));

/**
 * The visible row for a model id: an older version by its exact label ("Sonnet 5"); the newest of
 * a family by its label, or else by the family name on a row that is not an older version (so a
 * newer Claude Code that names it "Opus 5.6" still works). Never the "Default" row.
 */
function rowFor(list, model) {
  const info = modelInfo(model);
  if (!info) return undefined;
  const label = info.label.toLowerCase();
  const exact = list.rows.find((r) => r.label.toLowerCase() === label);
  if (exact || !info.latest) return exact;
  const family = label.split(" ")[0];
  return list.rows.find(
    (r) => r.label.toLowerCase().split(" ")[0] === family && !OLDER.has(r.label.toLowerCase())
  );
}

/**
 * Read the `/effort` scale off a screen: a marker above the level names, or in a narrow window
 * only the current one ("‹ high ›", "low ›", "‹ max").
 * @param {string} text
 * @returns {{ level: string, sessionOnly: boolean }|null} null when the scale is not on the screen;
 *   `sessionOnly` is true when the footer offers this session only (at max it names Enter for it,
 *   as max is never saved, and `s` does the same).
 */
function readEffort(text) {
  const lines = String(text || "").split("\n");
  const head = lines.findLastIndex((l) => /^\s*Effort\s*$/.test(l));
  if (head < 0 || lines.slice(head).some((l) => /^❯|^\s*⎿/.test(l))) return null;
  const body = lines.slice(head + 1);
  const at = body.findIndex((l) => l.includes("▲"));
  let level = null;
  if (at >= 0) {
    const mark = body[at].indexOf("▲");
    const names = [...(body[at + 1] || "").matchAll(/\S+/g)].filter((m) =>
      CLAUDE_EFFORTS.includes(m[0])
    );
    const off = (m) => Math.abs(m.index + (m[0].length - 1) / 2 - mark);
    const near = names.sort((a, b) => off(a) - off(b))[0];
    if (near && off(near) <= 3) level = near[0];
  } else {
    level = body.map((l) => /^\s*(?:‹ )?([a-z]+)(?: ›)?\s*$/.exec(l)?.[1]).find(Boolean);
  }
  if (!CLAUDE_EFFORTS.includes(level)) return null;
  const footer = body.join(" ").replace(/\s+/g, " ");
  return { level, sessionOnly: /\b(?:s|Enter) to use this session only\b/.test(footer) };
}

/** Claude's "are you sure" question before a switch: the label of the row at the cursor, or null. */
function readConfirm(text) {
  const tail = String(text || "").split("\n");
  const head = tail.findLastIndex((l) => /^\s*(?:Switch model|Change effort level)\?\s*$/.test(l));
  if (head < 0 || !tail.slice(head).some((l) => /Enter to confirm/.test(l))) return null;
  for (const line of tail.slice(head)) {
    const m = ROW.exec(line);
    if (m && m[1]) return m[3];
  }
  return null;
}

/** What the last `/model` (or other) command answered ("Set model to …"), or null. */
function readResult(text, command = "/model") {
  const lines = String(text || "").split("\n");
  const at = lines.findLastIndex((l) => /^❯/.test(l) && l.slice(1).trim() === command);
  if (at < 0) return null;
  const answer = [];
  for (const line of lines.slice(at + 1)) {
    if (answer.length === 0 && !/^\s*⎿/.test(line)) continue;
    if (!line.trim() || /^─{8,}/.test(line)) break;
    answer.push(line.replace(/^\s*⎿\s*/, "").trim());
  }
  return answer.join(" ") || null;
}

/** Why the session can't be switched right now, or null. */
async function notReady(id, pane) {
  const live = proc.liveSessions().find((l) => l.sessionId === id);
  if (!live) return "this only works for a Claude session that has started";
  if (pendingQuestions.get(id)) return "the session is asking a question";
  if (live.status === "waiting") return "the session is waiting on a question or permission";
  if (!proc.isIdleStatus(live.status)) return "the session is working; try again when it is done";
  if (await bridge.inMode(pane)) return "its tmux window is in copy mode";
  const read = screen.readInput(await bridge.captureStyled(pane));
  if (read.state === "draft") return "there is a draft in its input";
  if (read.state === "none") return "its input is not on the screen (a menu, or another view)";
  return null;
}

/**
 * Leave whatever the switch opened, so the next message does not fall into it (Enter there would
 * save a default): Escape until the input is back. A working turn is never interrupted.
 * @returns {Promise<boolean>} true when the input is back.
 */
async function close(id, pane) {
  for (let i = 0; ; i++) {
    if (screen.readInput(await bridge.captureStyled(pane)).state !== "none") return true;
    if (i === 3 || proc.liveSessions().find((l) => l.sessionId === id)?.status === "busy")
      return false;
    await bridge.send(pane, { keys: ["Escape"] });
    await pause(500);
  }
}

/** Panes being switched, so two taps don't type into one list. */
const switching = new Set();

/**
 * Open one of Claude's own screens in an idle session, pick there with `choose`, press `s` and
 * return Claude's answer. Whatever goes wrong, the screen is closed again.
 * @param {string} id session id
 * @param {string} pane
 * @param {string} command "/model" or "/effort"
 * @param {{ read: (screen: string) => object|null, choose: (first: object, move: (key: string,
 *   read: (screen: string) => object|null) => Promise<object|null>) => Promise<(answer: string) =>
 *   boolean> }} how `read` reads the open screen; `choose` moves to the wanted pick and returns
 *   the test Claude's answer must pass (an older answer on the screen is about something else).
 */
async function pickIn(id, pane, command, { read, choose }) {
  if (switching.has(pane)) throw fail("ENOTREADY", "it is already being switched");
  switching.add(pane);
  let open = false;
  /** Poll the visible screen until `get` gives something, or null after `ms`. */
  const wait = async (get, ms = 5000) => {
    for (let t = 0; t < ms; t += 150) {
      await pause(150);
      const got = get(await bridge.capture(pane, 0).catch(() => ""));
      if (got) return got;
    }
    return null;
  };
  const unread = () => fail("EMODEL", `Claude's ${command} screen could not be read`);
  try {
    const why = await notReady(id, pane);
    if (why) throw fail("ENOTREADY", why);
    await bridge.send(pane, { text: command, submit: false });
    let holds = false;
    for (let i = 0; i < 15 && !holds; i++) {
      await pause(150);
      holds = screen.inputHolds(await bridge.captureStyled(pane), command);
    }
    if (!holds)
      throw fail("EMODEL", `${command} was typed but not sent; check the session's input`);
    open = true;
    await bridge.send(pane, { keys: ["Enter"] });
    const first = await wait(read);
    if (!first) throw unread();
    const matches = await choose(first, async (key, get) => {
      await bridge.send(pane, { keys: [key] });
      const next = await wait(get, 1500);
      if (!next) throw unread();
      return next;
    });
    /** Claude's answer about this pick. */
    const result = (s) => {
      const said = readResult(s, command);
      return said && matches(said) ? said : null;
    };
    await bridge.pressSessionOnly(pane);
    const answer = await wait((s) => {
      if (read(s)) return null;
      const yes = readConfirm(s);
      if (yes) return /^Yes, switch to /.test(yes) ? { yes } : null;
      const said = result(s);
      return said ? { said } : null;
    });
    let said = answer?.said || null;
    if (answer?.yes) {
      await bridge.send(pane, { keys: ["Enter"] });
      said = (await wait((s) => (readConfirm(s) ? null : result(s)))) || null;
    }
    if (!said) throw fail("EMODEL", "Claude did not confirm the switch; check its screen");
    open = false;
    return said;
  } catch (err) {
    if (open && !(await close(id, pane).catch(() => false)))
      err.message += ". Claude's list may still be open: press Esc on its screen before sending.";
    throw err;
  } finally {
    switching.delete(pane);
  }
}

/**
 * Switch a session's model for that session only.
 * @param {string} id session id
 * @param {string} pane
 * @param {string} model one of CLAUDE_MODELS (`lib/claude-models.js`)
 * @returns {Promise<string>} Claude's own answer, such as "Set model to Sonnet 5.5 for this session
 *   only". Throws EBADMODEL, ENOTREADY (nothing typed) or EMODEL (left with Escape).
 */
async function switchModel(id, pane, model) {
  if (!CLAUDE_MODELS.includes(model)) throw fail("EBADMODEL", "unknown model");
  const read = (s) => {
    const l = readPicker(s);
    return l && l.cursor ? l : null;
  };
  return pickIn(id, pane, "/model", {
    read,
    choose: async (list, move) => {
      const older = !modelInfo(model).latest;
      /** Cursor positions seen while sweeping down; seeing one again means a full lap. */
      let seen = null;
      for (let i = 0; i < 40; i++) {
        const row = rowFor(list, model);
        if (row && row.num === list.cursor) break;
        const from = list.cursor;
        /** The list once the cursor left `from` (get is given the screen text). */
        const moved = (text) => {
          const l = read(text);
          return l && l.cursor !== from ? l : null;
        };
        if (row) {
          list = await move(row.at > list.cursorAt ? "Down" : "Up", moved);
        } else if (older && list.more === "collapsed") {
          if (from === Infinity && list.expandable) {
            // Enter here only opens "More models"; on any other row it would save a default.
            list = await move("Enter", (text) => {
              const l = read(text);
              return l && l.more === "expanded" ? l : null;
            });
          } else {
            list = await move("Up", moved);
          }
        } else {
          seen ??= new Set([from]);
          list = await move("Down", moved);
          if (seen.has(list.cursor))
            throw fail("EMODEL", `${modelInfo(model).label} is not in Claude's model list`);
          seen.add(list.cursor);
        }
      }
      const row = rowFor(list, model);
      if (!row || row.num !== list.cursor || !list.sessionOnly)
        throw fail(
          "EMODEL",
          "could not pick that model in Claude's list (is its window very small?)"
        );
      const said = new RegExp(`\\b${row.label.replace(/\./g, "\\.")}\`?(?![.\\d])`);
      return (answer) => said.test(answer);
    },
  });
}

/**
 * Switch a session's thinking effort for that session only.
 * @param {string} id session id
 * @param {string} pane
 * @param {string} effort one of CLAUDE_EFFORTS
 * @returns {Promise<string>} Claude's own answer, such as "Set effort level to high (this session
 *   only)". Throws like switchModel (EBADEFFORT for an unknown level).
 */
async function switchEffort(id, pane, effort) {
  if (!CLAUDE_EFFORTS.includes(effort)) throw fail("EBADEFFORT", "unknown effort level");
  const want = CLAUDE_EFFORTS.indexOf(effort);
  const said = await pickIn(id, pane, "/effort", {
    read: readEffort,
    choose: async (scale, move) => {
      for (let i = 0; i < 8 && scale.level !== effort; i++) {
        const from = scale.level;
        const key = CLAUDE_EFFORTS.indexOf(from) < want ? "Right" : "Left";
        scale = await move(key, (s) => {
          const e = readEffort(s);
          return e && e.level !== from ? e : null;
        });
      }
      if (scale.level !== effort || !scale.sessionOnly)
        throw fail("EMODEL", "could not pick that level in Claude's effort scale");
      return (answer) => answer.startsWith(`Set effort level to ${effort} (this session only)`);
    },
  });
  return said.split(":")[0];
}

/**
 * The effort a live session last used or was set to, from its transcript, or "" when not known.
 * Rows from before its process started don't count: a resume goes back to the default.
 * @param {string} id session id
 */
function currentEffort(id) {
  const since = proc.liveSessions().find((l) => l.sessionId === id)?.startedAt;
  const file = since ? proc.transcriptFile(id) : null;
  if (!file) return "";
  let fd;
  let text = "";
  try {
    fd = fs.openSync(file, "r");
    const { size } = fs.fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, 2 * 1024 * 1024));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    text = buf.toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  for (const line of text.split("\n").reverse()) {
    if (!line.includes("ffort")) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // cut off at the start of the part read, or still being written
    }
    if (row.isSidechain || !(Date.parse(row.timestamp) >= since)) continue;
    const content = row.type === "user" ? row.message?.content : null;
    const set =
      typeof content === "string" &&
      /^<local-command-stdout>Set effort level to (\w+)/.exec(content)?.[1];
    const level = row.type === "assistant" ? row.effort : set;
    if (CLAUDE_EFFORTS.includes(level)) return level;
  }
  return "";
}

module.exports = {
  CLAUDE_MODELS,
  CLAUDE_EFFORTS,
  switchModel,
  switchEffort,
  currentEffort,
  readPicker,
  readEffort,
  readConfirm,
  readResult,
  rowFor,
};
