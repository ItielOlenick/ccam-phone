/**
 * @file codex-trust.js
 * @description Marks folders as trusted for Codex in its own config (`[projects."<dir>"]
 * trust_level = "trusted"` in `~/.codex/config.toml`), so Codex never stops a task at "Trust this
 * folder?". Since Codex 0.177 trust is per folder: an entry for a parent (even the home folder)
 * does not cover a git repository inside it, and `-c` on the command line does not count. The
 * dashboard trusts a task's folder before it starts Codex there, and `scripts/codex-trust.js`
 * trusts every git repository and worktree under the home folder (run from cron). Entries are
 * only added, never changed or removed. Off with CCAM_CODEX_TRUST=0.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { getCodexHome } = require("./codex-home");

/** Folders skipped when looking for repositories: large, and never a project. */
const SKIP = new Set([
  "node_modules",
  ".cache",
  ".npm",
  ".gradle",
  ".local",
  ".codex",
  ".claude",
  ".git",
  ".venv",
  "venv",
  "__pycache__",
]);

function configFile() {
  return path.join(getCodexHome(), "config.toml");
}

/** A path as a TOML basic string. */
function tomlString(s) {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Folders that already have a `[projects."<dir>"]` table, from the config's text. */
function trustedIn(text) {
  const out = new Set();
  for (const m of text.matchAll(/^\[projects\."((?:[^"\\]|\\.)*)"\]\s*$/gm))
    out.add(m[1].replace(/\\(["\\])/g, "$1"));
  return out;
}

/** The top of the git repository or worktree a folder is in, or null. */
function gitTop(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Trust these folders, and the repository each is in, where not trusted yet.
 * @param {string[]} dirs absolute folders
 * @returns {string[]} the folders added
 */
function trust(dirs) {
  if (process.env.CCAM_CODEX_TRUST === "0") return [];
  const want = new Set();
  for (const d of dirs) {
    if (!d || !path.isAbsolute(d)) continue;
    let real;
    try {
      real = fs.realpathSync(d);
    } catch {
      continue;
    }
    want.add(real);
    const top = gitTop(real);
    if (top) want.add(top);
  }
  const file = configFile();
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    /* no config yet: it is created */
  }
  const have = trustedIn(text);
  const add = [...want].filter((d) => !have.has(d));
  if (add.length === 0) return [];
  const block = add.map((d) => `[projects.${tomlString(d)}]\ntrust_level = "trusted"\n`).join("\n");
  // Appended in one write (O_APPEND), so an edit Codex makes at the same time is not lost.
  const lead = text === "" || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, lead + block);
  return add;
}

/** Every git repository and worktree under `root`, `depth` folders down at most. */
function repositories(root = os.homedir(), depth = 5) {
  const out = [];
  const walk = (dir, left) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.name === ".git")) out.push(dir);
    if (left === 0) return;
    for (const e of entries)
      if (e.isDirectory() && !SKIP.has(e.name)) walk(path.join(dir, e.name), left - 1);
  };
  walk(root, depth);
  return out;
}

module.exports = { trust, repositories, trustedIn, tomlString };
