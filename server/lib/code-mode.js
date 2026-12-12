/**
 * @file code-mode.js
 * @description Claude Code's Code Mode (experimental) for sessions the dashboard starts, and the
 * dashboard's own defaults for new tasks (Claude: model, effort, Code Mode; Codex: model and
 * reasoning level).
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
const codexModels = require("./codex-models");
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
 * The dashboard's defaults for a new task. Empty model/effort = Claude's own default (its
 * ~/.claude/settings.json); empty codexModel/codexEffort = Codex's own (its config.toml).
 * @returns {{ model: string, effort: string, codeMode: boolean, codexModel: string,
 *   codexEffort: string }}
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
    codexModel:
      typeof raw.codexModel === "string" && codexModels.codexModel(raw.codexModel)
        ? raw.codexModel
        : "",
    codexEffort:
      typeof raw.codexEffort === "string" && codexModels.CODEX_EFFORTS.includes(raw.codexEffort)
        ? raw.codexEffort
        : "",
  };
}

/**
 * Save some of the defaults; unknown values are refused.
 * @param {{ model?: string, effort?: string, codeMode?: boolean, codexModel?: string,
 *   codexEffort?: string }} patch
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
  if (patch.codexModel !== undefined) next.codexModel = patch.codexModel;
  if (patch.codexEffort !== undefined) next.codexEffort = patch.codexEffort;
  if (patch.codexModel !== undefined || patch.codexEffort !== undefined) {
    const bad =
      typeof next.codexModel !== "string" || typeof next.codexEffort !== "string"
        ? "unknown model"
        : codexModels.validCodexChoice(next.codexModel, next.codexEffort);
    if (bad)
      throw Object.assign(new Error(`Codex: ${bad}`), {
        code: /level/.test(bad) ? "EBADEFFORT" : "EBADMODEL",
      });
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
