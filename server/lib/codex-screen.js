/**
 * @file codex-screen.js
 * @description Reads the Codex TUI's input off a pane captured with its text attributes
 * (`tmux capture-pane -e`), the Codex counterpart of `claude-screen.js`. The input is the last
 * line that starts with a bold "›" ("»" at the Ultra reasoning level; earlier messages in the history carry a dim bold "›", menu
 * rows a reverse one). An empty input shows a placeholder in dim text ("Ask Codex to do anything").
 * Wrapped or multi-line drafts continue on the lines below, indented, until a blank line. While a
 * menu is open Codex hides the input, so no input line means "none". Checked against Codex CLI
 * 0.164.0 on 2026-12-11 and 0.177.3 on 2026-12-12.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

/** A line that starts with a styled "›" (or "»", at Ultra): its styles, and what follows. */
const PROMPT = /^((?:\x1b\[[0-9;:]*m)+)[›»]((?:\x1b\[[0-9;:]*m)*)(?: (.*))?$/;

/**
 * The text after the input's "›", or null when the line is not the input: the "›" must be bold,
 * and neither dim (an earlier message) nor reverse (a menu row). At high reasoning levels Codex
 * also colors it.
 */
function inputText(line) {
  const m = PROMPT.exec(line);
  if (!m) return null;
  const codes = [...m[1].matchAll(/\x1b\[([0-9;:]*)m/g)].flatMap((x) =>
    (x[1] || "0").split(/[;:]/).map(Number)
  );
  let bold = false;
  let off = false;
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i];
    if (c === 38 || c === 48 || c === 58) {
      i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0;
      continue;
    }
    if (c === 0) [bold, off] = [false, false];
    else if (c === 1) bold = true;
    else if (c === 2 || c === 7) off = true;
  }
  return bold && !off ? m[3] || "" : null;
}
const SGR = /\x1b\[[0-9;:]*m/g;
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/** Text of a styled line without its escape codes. */
function plain(line) {
  return line.replace(OSC, "").replace(SGR, "");
}

/** True when every visible character of a styled fragment is dim. */
function allDim(fragment) {
  let dim = false;
  let seen = false;
  for (const part of fragment.replace(OSC, "").split(/(\x1b\[[0-9;:]*m)/)) {
    if (part.startsWith("\x1b[")) {
      const codes = part.slice(2, -1) === "" ? [0] : part.slice(2, -1).split(/[;:]/).map(Number);
      for (const c of codes) {
        if (c === 0 || c === 22) dim = false;
        else if (c === 2) dim = true;
      }
      continue;
    }
    if (part.trim() === "") continue;
    seen = true;
    if (!dim) return false;
  }
  return seen;
}

/**
 * Read the input.
 * @param {string} styled The screen from `captureStyled`.
 * @returns {{ state: "empty"|"draft"|"none", text: string }} like `claude-screen.readInput`.
 */
function readInput(styled) {
  const lines = String(styled || "").split("\n");
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--)
    if (inputText(lines[i]) !== null) {
      at = i;
      break;
    }
  if (at < 0) return { state: "none", text: "" };
  // A menu footer below the input means the input is not what keys go to.
  if (
    lines
      .slice(at + 1)
      .some((l) =>
        /\benter (?:to )?(?:select|confirm|continue)\b|\besc (?:to )?(?:back|cancel)\b/i.test(
          plain(l)
        )
      )
  )
    return { state: "none", text: "" };
  const first = inputText(lines[at]);
  const body = [first];
  for (const line of lines.slice(at + 1)) {
    const text = plain(line);
    if (!text.trim() || !/^ {2}/.test(text)) break;
    // The footer line under the input (model · folder) is set off by a blank line, so a
    // continuation is only taken while no blank line came.
    body.push(line);
  }
  if (body.length === 1 && (plain(first).trim() === "" || allDim(first)))
    return { state: "empty", text: "" };
  const text = body
    .map((l) => plain(l).trim())
    .join("\n")
    .trim();
  return text ? { state: "draft", text } : { state: "empty", text: "" };
}

/** True when the input holds exactly `text` (line wraps and spacing aside). */
function inputHolds(styled, text) {
  const squash = (s) => s.replace(/[\s ]+/g, "");
  const read = readInput(styled);
  return read.state === "draft" && squash(read.text) === squash(text);
}

module.exports = { readInput, inputHolds };
