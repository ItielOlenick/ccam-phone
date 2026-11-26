/**
 * @file claude-screen.js
 * @description Reads Claude Code's input line off a pane captured with its text attributes
 * (`tmux capture-pane -e`), to tell whether a message may be typed into it. The input is the lines
 * between the last two horizontal rules on the screen, starting with "❯". An empty input shows a
 * suggestion in dim text ("Try …"), which without the attributes looks like a draft. Anything that
 * is not clearly an empty input (a draft, "!" shell mode, a menu, a screen without an input) counts
 * as not ready. Checked against Claude Code 2.1.330 on 2026-11-23.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const ESC = "\x1b";
const RULE = /^─{8,}/;

/** Apply one SGR sequence's parameters to the dim flag. */
function dimAfter(params, dim) {
  const codes = params === "" ? [0] : params.split(/[;:]/).map(Number);
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i];
    if (c === 0 || c === 22) dim = false;
    else if (c === 2) dim = true;
    else if (c === 38 || c === 48 || c === 58) {
      // An extended color: skip its own parameters, so "38;2;…" is not read as dim.
      if (codes[i + 1] === 5) i += 2;
      else if (codes[i + 1] === 2) i += 4;
    }
  }
  return dim;
}

/**
 * Split a styled screen into lines of cells. tmux carries attributes over line ends.
 * @param {string} screen
 * @returns {{ ch: string, dim: boolean }[][]}
 */
function cells(screen) {
  const lines = [[]];
  let dim = false;
  for (let i = 0; i < screen.length; ) {
    if (screen[i] === ESC && screen[i + 1] === "[") {
      const m = /^\x1b\[([0-9;:?]*)([@-~])/.exec(screen.slice(i, i + 64));
      if (m) {
        if (m[2] === "m") dim = dimAfter(m[1], dim);
        i += m[0].length;
        continue;
      }
    }
    if (screen[i] === ESC && screen[i + 1] === "]") {
      // OSC (a hyperlink), ended by BEL or ESC \.
      const m = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(screen.slice(i, i + 4096));
      if (m) {
        i += m[0].length;
        continue;
      }
    }
    const ch = String.fromCodePoint(screen.codePointAt(i));
    i += ch.length;
    if (ch === "\n") lines.push([]);
    else if (ch >= " ") lines[lines.length - 1].push({ ch, dim });
  }
  return lines;
}

/**
 * Read the input line.
 * @param {string} styled The screen from `captureStyled`.
 * @returns {{ state: "empty"|"draft"|"none", text: string }} `empty` may be typed into; `draft` holds
 *   text (`text`, wrapped lines joined with a newline); `none` means no input is on the screen.
 */
function readInput(styled) {
  const none = { state: "none", text: "" };
  const lines = cells(String(styled || ""));
  const plain = lines.map((l) => l.map((c) => c.ch).join(""));
  const rules = [];
  plain.forEach((l, i) => RULE.test(l) && rules.push(i));
  if (rules.length < 2) return none;
  const bottom = rules[rules.length - 1];
  const top = rules[rules.length - 2];
  const box = lines.slice(top + 1, bottom);
  if (box.length === 0 || box[0][0]?.ch !== "❯" || !/^❯[\s ]/.test(plain[top + 1] + " "))
    return none;
  // Below the input only its short footer may follow.
  if (plain.slice(bottom + 1).some((l) => /enter to (?:select|confirm)|esc to cancel/i.test(l)))
    return none;
  const body = [box[0].slice(1), ...box.slice(1)];
  const visible = body.flat().filter((c) => c.ch.trim() !== "");
  if (visible.length === 0 && body.length === 1) return { state: "empty", text: "" };
  if (visible.length > 0 && visible.every((c) => c.dim)) return { state: "empty", text: "" };
  const text = body
    .map((l) =>
      l
        .map((c) => c.ch)
        .join("")
        .trim()
    )
    .join("\n");
  return { state: "draft", text };
}

/** True when the input holds exactly `text` (line wraps and spacing aside). */
function inputHolds(styled, text) {
  const squash = (s) => s.replace(/[\s ]+/g, "");
  const read = readInput(styled);
  return read.state === "draft" && squash(read.text) === squash(text);
}

module.exports = { readInput, inputHolds };
