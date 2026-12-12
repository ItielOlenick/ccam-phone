/**
 * @file session-process.js
 * @description What is running for one session id on this machine (Claude Code, and Codex through
 * `codex-live.js`; the Claude-only parts below are named claude*): the live process from
 * `~/.claude/sessions/<pid>.json` with the state Claude Code writes there (idle, busy, waiting), and
 * any process whose command line resumes or starts that id. The command line matters because a
 * window restored after a reboot is running before Claude has written its session file, and
 * starting a second process on the same conversation must never happen. Also finds the folder a
 * session was started in, which `claude --resume` needs (the dashboard's `cwd` follows the tools).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const codexLive = require("./codex-live");

const SHELLS = new Set(["zsh", "bash", "sh", "dash", "-zsh", "-bash"]);

function claudeDir() {
  return process.env.CLAUDE_HOME || path.join(os.homedir(), ".claude");
}

/** Start time of a process in clock ticks since boot, or null when it is gone. */
function startTime(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] || null;
  } catch {
    return null;
  }
}

/**
 * Whether Claude's own status says its turn is over: "idle", or "shell" (Claude Code 2.1.332:
 * the turn ended while a background shell it started still runs; the input takes commands).
 * @param {string|null} status
 */
function isIdleStatus(status) {
  return status === "idle" || status === "shell";
}

/**
 * The live interactive Claude processes, from Claude Code's own files.
 * @returns {{ pid: number, start: string, sessionId: string, status: string|null }[]}
 */
function claudeLiveSessions() {
  const dir = path.join(claudeDir(), "sessions");
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f));
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      const start = startTime(d.pid);
      if (!d.sessionId || !start) continue;
      if (d.procStart ? String(d.procStart) !== start : !/claude/i.test(comm(d.pid))) continue;
      out.push({
        pid: Number(d.pid),
        start,
        sessionId: String(d.sessionId),
        status: typeof d.status === "string" ? d.status : null,
        startedAt: Number(d.startedAt) || 0,
      });
    } catch {
      /* process gone, or a half-written file */
    }
  }
  return out;
}

function comm(pid) {
  try {
    return fs.readFileSync(`/proc/${Number(pid)}/comm`, "utf8").trim();
  } catch {
    return "";
  }
}

/** True when a command line starts or resumes the session. */
function namesSession(argv, id) {
  const prog = path.basename(argv[0] || "");
  if (prog === "claude" || prog.startsWith("claude"))
    return argv.some(
      (a, i) =>
        (a === id && /^(--resume|-r|--session-id)$/.test(argv[i - 1] || "")) ||
        a === `--resume=${id}` ||
        a === `--session-id=${id}`
    );
  if (SHELLS.has(prog))
    return argv.some((a) =>
      new RegExp(`(^|[/\\s'"])claude['"]?\\s[^;\\n]*--(resume|session-id)[ =]['"]?${id}`).test(a)
    );
  return false;
}

/** Parent pid of a process, or 0. */
function parentOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]) || 0;
  } catch {
    return 0;
  }
}

/** True when the Claude process at or under `pid` has since moved to another conversation. */
function movedOn(pid, id, live) {
  let found = false;
  for (const l of live) {
    for (let p = l.pid, hops = 0; p > 1 && hops < 20; p = parentOf(p), hops++) {
      if (p !== pid) continue;
      if (l.sessionId === id) return false;
      found = true;
      break;
    }
  }
  return found;
}

/**
 * True when some process on this machine was started for this session id and has not moved to
 * another conversation since (after /clear its command line still names the old one).
 */
function claudeHasProcessFor(id) {
  if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) return false;
  let pids = [];
  try {
    pids = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
  } catch {
    return false;
  }
  const live = claudeLiveSessions();
  for (const p of pids) {
    try {
      const argv = fs.readFileSync(`/proc/${p}/cmdline`, "utf8").split("\0").filter(Boolean);
      if (argv.length > 0 && namesSession(argv, id) && !movedOn(Number(p), id, live)) return true;
    } catch {
      /* process gone */
    }
  }
  return false;
}

/** The session's transcript file, or null. */
function claudeTranscriptFile(id) {
  if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) return null;
  const root = path.join(claudeDir(), "projects");
  let dirs = [];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return null;
  }
  for (const d of dirs) {
    const f = path.join(root, d, `${id}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

/**
 * The folder the session was started in: the first `cwd` in its transcript that matches the
 * transcript's own project folder.
 * @returns {string|null}
 */
function claudeHomeFolder(id) {
  const file = claudeTranscriptFile(id);
  if (!file) return null;
  const slug = path.basename(path.dirname(file));
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(4 * 1024 * 1024);
    const text = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, buf.length, 0));
    for (const m of text.matchAll(/"cwd":"((?:[^"\\]|\\.)+)"/g)) {
      const cwd = JSON.parse(`"${m[1]}"`);
      if (cwd.replace(/[^A-Za-z0-9]/g, "-") === slug) return cwd;
    }
  } catch {
    /* unreadable */
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return null;
}

/** True when the transcript's last part holds `marker` (the delivered job line). */
function transcriptHas(id, marker) {
  const file = transcriptFile(id);
  if (!file) return false;
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 2 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.includes(marker);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * The live interactive sessions: Claude's (from its session files) and Codex's (`codex-live.js`,
 * marked `provider: "codex"`, status read from its rollout).
 * @returns {{ pid: number, start: string, sessionId: string, status: string|null,
 *   startedAt: number, provider?: "codex" }[]}
 */
function liveSessions() {
  return [...claudeLiveSessions(), ...codexLive.liveSessions()];
}

/** True when a process was started for this session (see claudeHasProcessFor), Codex's too. */
function hasProcessFor(id) {
  return claudeHasProcessFor(id) || codexLive.resumingProcess(id);
}

/** The session's transcript: Claude's, or a Codex session's rollout; null when neither. */
function transcriptFile(id) {
  return claudeTranscriptFile(id) || codexLive.rolloutFile(id);
}

/** The folder the session was started in (Claude's transcript, or Codex's session_meta). */
function homeFolder(id) {
  return claudeTranscriptFile(id) ? claudeHomeFolder(id) : codexLive.homeFolder(id);
}

/** "codex" when the id is a Codex session on this machine, else "claude". */
function providerOf(id) {
  return !claudeTranscriptFile(id) && codexLive.rolloutFile(id) ? "codex" : "claude";
}

/** Identifies this process across restarts and reboots. */
function processToken(pid = process.pid) {
  let boot = "";
  try {
    boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    /* not Linux */
  }
  return `${boot}:${pid}:${startTime(pid) || ""}`;
}

/** True when the process behind a token is still running. */
function tokenAlive(token) {
  const pid = Number(String(token || "").split(":")[1]);
  return Number.isInteger(pid) && pid > 0 && processToken(pid) === token && startTime(pid) !== null;
}

module.exports = {
  isIdleStatus,
  providerOf,
  liveSessions,
  hasProcessFor,
  namesSession,
  homeFolder,
  transcriptFile,
  transcriptHas,
  processToken,
  tokenAlive,
};
