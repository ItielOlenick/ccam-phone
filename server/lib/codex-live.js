/**
 * @file codex-live.js
 * @description The interactive Codex sessions running on this machine, read straight from /proc:
 * a native `codex` process holds `<codex home>/thread-writer-locks/<session id>.lock` open from the
 * moment its thread exists (before the first message, unlike the rollout file), so the session id
 * of a fresh window is known within a second. Its state comes from the end of its rollout:
 * "busy" after `task_started` until `task_complete` or `turn_aborted`, "waiting" while a blocking
 * `request_user_input` call has no output yet, otherwise "idle". Also finds a session's rollout
 * and the folder it was started in, which `codex resume` should run from. Checked against Codex
 * CLI 0.164.0 on 2026-12-11.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { getCodexHome, getCodexSessionsDir } = require("./codex-home");

const ID_RE = /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i;

/** Clock ticks per second and boot time, to turn a process start into a date. */
const HZ = 100;
let bootMs = null;
function bootTime() {
  if (bootMs !== null) return bootMs;
  try {
    const m = /^btime (\d+)$/m.exec(fs.readFileSync("/proc/stat", "utf8"));
    bootMs = m ? Number(m[1]) * 1000 : 0;
  } catch {
    bootMs = 0;
  }
  return bootMs;
}

/** Fields of /proc/<pid>/stat after the command name, or null when it is gone. */
function statFields(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  } catch {
    return null;
  }
}

/** Parent pid, or 0. */
function parentOf(pid) {
  return Number(statFields(pid)?.[1]) || 0;
}

/** Session ids whose writer lock a process holds open. */
function locksOf(pid, lockDir) {
  let fds = [];
  try {
    fds = fs.readdirSync(`/proc/${pid}/fd`);
  } catch {
    return [];
  }
  const ids = [];
  for (const fd of fds) {
    let target;
    try {
      target = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
    } catch {
      continue;
    }
    if (path.dirname(target) !== lockDir || !target.endsWith(".lock")) continue;
    const id = path.basename(target, ".lock");
    if (ID_RE.test(id)) ids.push(id);
  }
  return ids;
}

/**
 * The live Codex processes and their sessions. A process with several locks (it opened one
 * thread after another) counts for the newest lock it holds.
 * @returns {{ pid: number, start: string, sessionId: string, cwd: string|null, startedAt: number,
 *   provider: "codex" }[]}
 */
function liveCodexProcesses() {
  if (process.env.CCAM_CODEX_LIVE === "0") return [];
  const lockDir = path.join(getCodexHome(), "thread-writer-locks");
  let pids = [];
  try {
    pids = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
  } catch {
    return [];
  }
  const out = [];
  for (const p of pids) {
    let comm;
    try {
      comm = fs.readFileSync(`/proc/${p}/comm`, "utf8").trim();
    } catch {
      continue;
    }
    if (comm !== "codex") continue;
    // One process holds a lock per thread: its own, and one per sub-agent it spawned. Those are
    // part of its session, so they never stand for the process.
    const ids = locksOf(p, lockDir).filter((id) => {
      const file = rolloutFile(id);
      return !file || !isSubagentRollout(file);
    });
    if (ids.length === 0) continue;
    let sessionId = ids[0];
    if (ids.length > 1) {
      const born = (id) => {
        try {
          return fs.statSync(path.join(lockDir, `${id}.lock`)).mtimeMs;
        } catch {
          return 0;
        }
      };
      sessionId = ids.sort((a, b) => born(b) - born(a))[0];
    }
    const fields = statFields(p);
    if (!fields) continue;
    let cwd = null;
    try {
      cwd = fs.readlinkSync(`/proc/${p}/cwd`);
    } catch {
      /* gone */
    }
    out.push({
      pid: Number(p),
      start: fields[19],
      sessionId,
      cwd,
      startedAt: bootTime() + (Number(fields[19]) / HZ) * 1000,
      provider: "codex",
    });
  }
  return out;
}

/** Rollout paths by session id, so a lookup does not walk the whole folder every time. */
const rolloutCache = new Map();

/**
 * The rollout file of a Codex session, or null. Codex names it
 * `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`; newest days are looked at first.
 * @param {string} id
 */
function rolloutFile(id) {
  if (!ID_RE.test(String(id || ""))) return null;
  const cached = rolloutCache.get(id);
  if (cached && fs.existsSync(cached)) return cached;
  const root = getCodexSessionsDir();
  const desc = (dir) => {
    try {
      return fs.readdirSync(dir).sort().reverse();
    } catch {
      return [];
    }
  };
  const suffix = `-${id}.jsonl`;
  for (const y of desc(root))
    for (const m of desc(path.join(root, y)))
      for (const d of desc(path.join(root, y, m))) {
        const dir = path.join(root, y, m, d);
        const hit = desc(dir).find((f) => f.endsWith(suffix));
        if (hit) {
          const file = path.join(dir, hit);
          rolloutCache.set(id, file);
          return file;
        }
      }
  return null;
}

/** The last `bytes` of a file as text (the first, maybe cut, line dropped), or "". */
function tail(file, bytes = 512 * 1024) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const { size } = fs.fstatSync(fd);
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const text = buf.toString("utf8");
    return len < size ? text.slice(text.indexOf("\n") + 1) : text;
  } catch {
    return "";
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Raw rows that start or end a turn. */
const TURN_EDGE = /"type":"(?:task_started|task_complete|turn_aborted)"/;
/** Raw rows that carry a turn's model and reasoning level. */
const TURN_CONTEXT = /"type":"turn_context"/;
/** Raw rows that set the model or reasoning level. */
const SETTINGS_ROW = /"type":"(?:turn_context|thread_settings_applied)"/;
/** How far back to look for the start of a turn (a turn can write several MB). */
const MAX_BACK = 256 * 1024 * 1024;
const CHUNK = 1024 * 1024;

/**
 * The lines of a file from the last one that matches `mark` to the end, read backwards in chunks,
 * so a long turn is read whole (a fixed tail would miss where it began). All of the file when no
 * line matches (or more than MAX_BACK back). Lines are split on bytes, so a character cut at a
 * chunk edge is not mangled.
 * @param {string} file
 * @param {RegExp} mark tested on each raw line
 * @returns {string[]}
 */
function linesSince(file, mark) {
  const out = [];
  let fd;
  try {
    fd = fs.openSync(file, "r");
    let pos = fs.fstatSync(fd).size;
    let carry = Buffer.alloc(0); // the start of a line whose beginning is in an earlier chunk
    let read = 0;
    while (pos > 0 && read < MAX_BACK) {
      const start = Math.max(0, pos - CHUNK);
      const buf = Buffer.alloc(pos - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      read += buf.length;
      pos = start;
      const data = Buffer.concat([buf, carry]);
      let end = data.length;
      for (let i = data.length - 1; i >= -1; i--) {
        if (i >= 0 && data[i] !== 0x0a) continue;
        if (i < 0 && pos > 0) break; // the line goes on in the chunk before
        const line = data.toString("utf8", i + 1, end);
        end = i;
        if (!line) continue;
        out.push(line);
        if (mark.test(line)) return out.reverse();
      }
      carry = data.subarray(0, end);
    }
  } catch {
    /* unreadable: what was read so far */
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return out.reverse();
}

/** Answers read from a rollout, kept while the file has the same size and time. */
const readCache = new Map();

/** `read(file)` once per version of the file (a long turn is several MB to go through). */
function cached(kind, file, read) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return read(file);
  }
  const key = `${kind}:${file}`;
  const hit = readCache.get(key);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.value;
  const value = read(file);
  if (readCache.size > 200) readCache.clear();
  readCache.set(key, { size: st.size, mtimeMs: st.mtimeMs, value });
  return value;
}

/** Raw rows a turn's status depends on; the rest of a long turn is not parsed. */
const STATUS_ROW =
  /"type":"(?:task_started|task_complete|turn_aborted|function_call|function_call_output)"/;

/** Parsed rows of a text, skipping lines that don't parse (one still being written). */
function rows(text) {
  const out = [];
  for (const line of Array.isArray(text) ? text : text.split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* half-written */
    }
  }
  return out;
}

/**
 * What a Codex session is doing, from the end of its rollout.
 * @param {string} id
 * @returns {"busy"|"idle"|"waiting"|null} null when there is no rollout yet (a new thread before
 *   its first message, which is idle at its input).
 */
function rolloutStatus(id) {
  const file = rolloutFile(id);
  if (!file) return null;
  return cached("status", file, statusOf);
}

/** What the rollout at `file` says the session is doing. */
function statusOf(file) {
  let status = "idle";
  const asking = new Set();
  for (const row of rows(linesSince(file, TURN_EDGE).filter((l) => STATUS_ROW.test(l)))) {
    const p = row.payload || {};
    if (row.type === "event_msg") {
      if (p.type === "task_started") {
        status = "busy";
        asking.clear();
      } else if (p.type === "task_complete" || p.type === "turn_aborted") {
        status = "idle";
        asking.clear();
      }
    } else if (row.type === "response_item") {
      if (p.type === "function_call" && p.name === "request_user_input") asking.add(p.call_id);
      else if (p.type === "function_call_output") asking.delete(p.call_id);
    }
  }
  return status === "busy" && asking.size > 0 ? "waiting" : status;
}

/**
 * The blocking question a Codex session waits on, or null: the arguments of its open
 * `request_user_input` call ({ questions: [{ title, ... }] }).
 * @param {string} id
 */
function pendingQuestion(id) {
  const file = rolloutFile(id);
  if (!file) return null;
  return cached("question", file, questionOf);
}

/** The open question in the rollout at `file`, or null. */
function questionOf(file) {
  const open = new Map();
  for (const row of rows(linesSince(file, TURN_EDGE).filter((l) => STATUS_ROW.test(l)))) {
    const p = row.payload || {};
    if (row.type === "event_msg" && /^(task_started|task_complete|turn_aborted)$/.test(p.type))
      open.clear();
    else if (
      row.type === "response_item" &&
      p.type === "function_call" &&
      p.name === "request_user_input"
    ) {
      try {
        open.set(p.call_id, JSON.parse(p.arguments || "{}"));
      } catch {
        open.set(p.call_id, {});
      }
    } else if (row.type === "response_item" && p.type === "function_call_output")
      open.delete(p.call_id);
  }
  return open.size > 0 ? [...open.values()].pop() : null;
}

/**
 * Live Codex sessions in the shape of `session-process.liveSessions()`, with `status` read from
 * the rollout ("idle" before the first message).
 */
function liveSessions() {
  return liveCodexProcesses().map((l) => ({ ...l, status: rolloutStatus(l.sessionId) || "idle" }));
}

/** Session ids of the live Codex processes. */
function liveCodexSessionIds() {
  return new Set(liveCodexProcesses().map((l) => l.sessionId));
}

/** The live Codex process of a session, or null. */
function codexPid(id) {
  return liveCodexProcesses().find((l) => l.sessionId === id)?.pid || null;
}

/** The session a live Codex process works on, or null. */
function sessionOfCodexPid(pid) {
  if (comm(pid) !== "codex") return null;
  const ids = locksOf(pid, path.join(getCodexHome(), "thread-writer-locks"));
  return ids.length === 1
    ? ids[0]
    : (liveCodexProcesses().find((l) => l.pid === Number(pid))?.sessionId ?? null);
}

function comm(pid) {
  try {
    return fs.readFileSync(`/proc/${Number(pid)}/comm`, "utf8").trim();
  } catch {
    return "";
  }
}

/** The first rollout row of a session (its session_meta payload), or null. */
function sessionMeta(id) {
  const file = rolloutFile(id);
  if (!file) return null;
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(256 * 1024);
    const text = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, buf.length, 0));
    const first = JSON.parse(text.slice(0, text.indexOf("\n")));
    return first.type === "session_meta" ? first.payload || null : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Sub-agent answers by rollout path (a rollout's first line never changes once written). */
const subagentCache = new Map();

/**
 * True when a rollout belongs to a Codex sub-agent: a thread its parent spawned (multi-agent,
 * 0.177+), marked `thread_source: "subagent"` with `parent_thread_id` in its session_meta. Such
 * a thread is part of its parent's session, not a chat of its own.
 * @param {string} file rollout path
 */
function isSubagentRollout(file) {
  const key = path.resolve(String(file || ""));
  if (subagentCache.has(key)) return subagentCache.get(key);
  let fd;
  try {
    fd = fs.openSync(key, "r");
    const buf = Buffer.alloc(256 * 1024);
    const text = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, buf.length, 0));
    const end = text.indexOf("\n");
    if (end < 0) return false; // first line not written yet: ask again later
    let answer = false;
    try {
      const first = JSON.parse(text.slice(0, end));
      answer = first.type === "session_meta" && isSubagentMeta(first.payload);
    } catch {
      /* not a rollout */
    }
    if (subagentCache.size > 5000) subagentCache.clear();
    subagentCache.set(key, answer);
    return answer;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** True for the session_meta payload of a Codex sub-agent thread. */
function isSubagentMeta(meta) {
  return Boolean(
    meta &&
    (meta.thread_source === "subagent" ||
      (meta.source && typeof meta.source === "object" && meta.source.subagent))
  );
}

/** The folder a Codex session was started in, from its session_meta, or null. */
function homeFolder(id) {
  const cwd = sessionMeta(id)?.cwd;
  return typeof cwd === "string" && path.isAbsolute(cwd) ? cwd : null;
}

/**
 * The model and reasoning level a Codex session runs now: the last `turn_context` (or
 * `thread_settings_applied`) in its rollout, or nulls.
 * @param {string} id
 * @returns {{ model: string|null, effort: string|null, at: number }} `at`: when that row was
 *   written (ms), 0 when none.
 */
function currentSettings(id) {
  const file = rolloutFile(id);
  if (!file) return { model: null, effort: null, at: 0 };
  return cached("settings", file, settingsOf);
}

/** The model and reasoning level the rollout at `file` last set. */
function settingsOf(file) {
  const out = { model: null, effort: null, at: 0 };
  // From the last turn_context (written when a turn starts, with both), then any change since.
  const lines = linesSince(file, TURN_CONTEXT).filter((l) => SETTINGS_ROW.test(l));
  for (const row of rows(lines)) {
    const p = row.payload || {};
    const s =
      row.type === "turn_context"
        ? p
        : row.type === "event_msg" && p.type === "thread_settings_applied"
          ? p.thread_settings || {}
          : null;
    if (!s) continue;
    out.at = Date.parse(row.timestamp) || out.at;
    if (typeof s.model === "string") out.model = s.model;
    const effort = s.effort ?? s.reasoning_effort ?? s.model_reasoning_effort;
    if (typeof effort === "string") out.effort = effort;
  }
  return out;
}

/** True when some process was started to resume this Codex session (`codex resume <id>`). */
function resumingProcess(id) {
  if (!ID_RE.test(String(id || ""))) return false;
  let pids = [];
  try {
    pids = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
  } catch {
    return false;
  }
  const re = new RegExp(`(^|[/\\s'"])codex['"]?\\s[^;\\n]*\\bresume\\s+['"]?${id}`);
  for (const p of pids) {
    try {
      const argv = fs.readFileSync(`/proc/${p}/cmdline`, "utf8").split("\0").filter(Boolean);
      const prog = path.basename(argv[0] || "");
      if (prog === "codex" ? argv.includes("resume") && argv.includes(id) : re.test(argv.join(" ")))
        return true;
    } catch {
      /* gone */
    }
  }
  return false;
}

/** True when the rollout's last part holds `marker` (a delivered job line). */
function rolloutHas(id, marker) {
  const file = rolloutFile(id);
  return file ? tail(file, 2 * 1024 * 1024).includes(marker) : false;
}

module.exports = {
  liveCodexProcesses,
  liveSessions,
  liveCodexSessionIds,
  codexPid,
  sessionOfCodexPid,
  parentOf,
  rolloutFile,
  rolloutStatus,
  pendingQuestion,
  sessionMeta,
  homeFolder,
  currentSettings,
  resumingProcess,
  rolloutHas,
  isSubagentRollout,
  isSubagentMeta,
};
