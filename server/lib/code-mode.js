/**
 * @file code-mode.js
 * @description Claude Code's Code Mode (experimental) for sessions the dashboard starts, and the
 * dashboard's own defaults for new Claude tasks (model, effort, Code Mode).
 *
 * Code Mode is the env var CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1, read once when Claude starts
 * (checked on 2.1.332, 11/26). A chat keeps the mode it started with: resuming a Code Mode chat
 * without the variable exits with "can't be resumed", and resuming an ordinary chat with it
 * carries on with the ordinary tools. Claude writes {"type":"repl-mode","replMode":true} near the
 * top of a Code Mode transcript (again on each resume), so that row tells the two apart.
 * Claude refuses it for print / stream-json runs (the Run page) and for models older than 5.5
 * (Fable 5.2): the newest of each family (the aliases) qualify, the older versions do not.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const fs = require("node:fs");
const path = require("node:path");
const proc = require("./session-process");
const { getDataDir } = require("./claude-home");

const CODE_MODE_ENV = "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE";
const { CLAUDE_MODELS: MODELS, codeModeAllowed } = require("./claude-models");
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** The marker row is written at the start; this much of the file is enough to find it. */
const HEAD_BYTES = 1024 * 1024;

/**
 * Whether a Claude session was started in Code Mode, from its transcript.
 * @param {string} id
 * @returns {boolean|null} null when there is no transcript (yet).
 */
function sessionCodeMode(id) {
  const file = proc.transcriptFile(id);
  if (!file) return null;
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(Math.min(fs.fstatSync(fd).size, HEAD_BYTES));
    fs.readSync(fd, buf, 0, buf.length, 0);
    return /"type":"repl-mode","replMode":true/.test(buf.toString("utf8"));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function defaultsFile() {
  return path.join(getDataDir(), "ccam-defaults.json");
}

/**
 * The dashboard's defaults for a new Claude task. Empty model/effort = Claude's own default
 * (its ~/.claude/settings.json).
 * @returns {{ model: string, effort: string, codeMode: boolean }}
 */
function readDefaults() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(defaultsFile(), "utf8")) || {};
  } catch {
    /* none saved yet */
  }
  return {
    model: MODELS.includes(raw.model) ? raw.model : "",
    effort: EFFORTS.includes(raw.effort) ? raw.effort : "",
    codeMode: raw.codeMode === true,
  };
}

/**
 * Save some of the defaults; unknown values are refused.
 * @param {{ model?: string, effort?: string, codeMode?: boolean }} patch
 */
function writeDefaults(patch) {
  const next = { ...readDefaults() };
  if (patch.model !== undefined) {
    if (patch.model !== "" && !MODELS.includes(patch.model))
      throw Object.assign(new Error("unknown model"), { code: "EBADMODEL" });
    next.model = patch.model;
  }
  if (patch.effort !== undefined) {
    if (patch.effort !== "" && !EFFORTS.includes(patch.effort))
      throw Object.assign(new Error("unknown effort level"), { code: "EBADEFFORT" });
    next.effort = patch.effort;
  }
  if (patch.codeMode !== undefined) {
    if (typeof patch.codeMode !== "boolean")
      throw Object.assign(new Error("codeMode must be true or false"), { code: "EBADCODEMODE" });
    next.codeMode = patch.codeMode;
  }
  if (next.codeMode && !codeModeAllowed(next.model))
    throw Object.assign(new Error("Code Mode needs the newest model of a family"), {
      code: "EBADCODEMODE",
    });
  const file = defaultsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
  fs.renameSync(tmp, file);
  return next;
}

module.exports = { CODE_MODE_ENV, sessionCodeMode, readDefaults, writeDefaults };
