/**
 * @file claude-live.js
 * @description Which Claude Code sessions are running on this machine right now, from the files
 * Claude Code keeps for each live interactive session (`~/.claude/sessions/<pid>.json`, holding
 * { pid, sessionId }). A session counts as live when its file names a pid that still exists and
 * belongs to a `claude` process (so a reused pid doesn't count). This is more reliable than
 * matching process working directories: a session's recorded cwd follows where its tools ran,
 * not where the process started, and an idle session sends no events for hours.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/**
 * Session ids of the Claude Code sessions whose process is alive. Empty when the folder is
 * missing or /proc is unavailable (non-Linux), so callers fall back to their old behavior.
 * @returns {Set<string>}
 */
function liveClaudeSessionIds() {
  const ids = new Set();
  if (process.env.CCAM_CLAUDE_LIVE_FILES === "0") return ids;
  const dir = path.join(process.env.CLAUDE_HOME || path.join(os.homedir(), ".claude"), "sessions");
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f));
  } catch {
    return ids;
  }
  for (const f of files) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      if (!d || !d.sessionId || !d.pid) continue;
      const comm = fs.readFileSync(`/proc/${Number(d.pid)}/comm`, "utf8").trim();
      if (/claude/i.test(comm)) ids.add(String(d.sessionId));
    } catch {
      /* process gone, or unreadable file */
    }
  }
  return ids;
}

module.exports = { liveClaudeSessionIds };
