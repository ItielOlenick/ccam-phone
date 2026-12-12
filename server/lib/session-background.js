/**
 * @file session-background.js
 * @description What a Claude session still has running when its turn is over: background commands and
 * monitors (child shells of its process), subagents (their logs are being written) and timers set inside
 * it. Used so a job with a watcher is not shown as done, so its session is not closed under it, and so
 * the "needs you" push skips a turn that ends while work still runs. A subagent that reported its end
 * after its last log write is over. Also tells whether a person typed in a conversation, ever or
 * since a time (Claude transcripts and Codex rollouts).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createTimerReader } = require("./session-timers");

/** A subagent that wrote to its log this recently is running. */
const AGENT_QUIET_MS = 3 * 60_000;
const TAIL = 4 * 1024 * 1024;

/** Direct children of a process, of all its threads. */
function childrenOf(pid) {
  const out = [];
  let threads = [];
  try {
    threads = fs.readdirSync(`/proc/${pid}/task`);
  } catch {
    return out;
  }
  for (const t of threads)
    try {
      const line = fs.readFileSync(`/proc/${pid}/task/${t}/children`, "utf8");
      out.push(...line.split(" ").filter(Boolean).map(Number));
    } catch {
      /* thread gone */
    }
  return out;
}

function argsOf(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ");
  } catch {
    return "";
  }
}

/** Parent pid, or 0. */
function parentOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]) || 0;
  } catch {
    return 0;
  }
}

let bootMs = null;
/** When a process started, in ms, or 0. */
function startedMs(pid) {
  try {
    bootMs ??= Number(/^btime (\d+)/m.exec(fs.readFileSync("/proc/stat", "utf8"))[1]) * 1000;
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
    return bootMs + ticks * 10;
  } catch {
    return 0;
  }
}

/** The process and its parents up to init. */
function lineage(pid) {
  const out = new Set();
  for (let p = Number(pid) || 0, hops = 0; p > 1 && hops < 30; p = parentOf(p), hops++) out.add(p);
  return out;
}

/** Shells Claude runs commands in. Its other children (MCP servers) live as long as the session. */
const commandShells = (pid) =>
  childrenOf(pid).filter((c) => /\/shell-snapshots\/|\bshell-snapshot/.test(argsOf(c)));

/** The last part of a file, from a whole line on. */
function tail(file) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL);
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

/** Descriptions of background commands and monitors that were started and not reported over, newest last. */
function startedWork(file) {
  const open = new Map();
  for (const line of tail(file).split("\n")) {
    if (!/"Monitor"|run_in_background|<tool-use-id>/.test(line)) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.isSidechain) continue;
    const content = e.message?.content;
    if (e.type === "assistant" && Array.isArray(content))
      for (const b of content)
        if (
          b.type === "tool_use" &&
          (b.name === "Monitor" || (b.name === "Bash" && b.input?.run_in_background))
        )
          open.set(b.id, String(b.input?.description || "").trim());
    const said =
      typeof content === "string" ? content : typeof e.content === "string" ? e.content : "";
    const id = /<tool-use-id>([^<]+)</.exec(said)?.[1];
    if (id && /<status>(completed|failed|killed|stopped)</.test(said)) open.delete(id);
  }
  return [...open.values()].filter(Boolean);
}

/**
 * When each background subagent last reported that it ended (agent id -> ms). A report that says the
 * agent "stopped with background work of its own still running" is not an end: it may resume.
 */
function agentEnds(transcript) {
  const ends = new Map();
  for (const line of tail(transcript).split("\n")) {
    if (!line.includes("<task-notification")) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.isSidechain) continue;
    const c = e.message?.content ?? e.attachment?.prompt ?? e.content;
    const said =
      typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b.text || "").join("\n") : "";
    for (const note of said.split("</task-notification>")) {
      const id = /<task-id>([^<]+)</.exec(note)?.[1];
      if (!id || !/<status>(completed|failed|killed|stopped)</.test(note)) continue;
      if (
        /background work of its own still running|waiting on its own background work/.test(note)
      ) {
        ends.delete(id);
        continue;
      }
      const at = Date.parse(e.timestamp);
      if (Number.isFinite(at)) ends.set(id, at);
    }
  }
  return ends;
}

/**
 * Subagents of a session whose log was written to just now, started since a time. One that reported
 * its end after its last write is over, even if that write was recent.
 */
function runningAgents(transcript, now, since) {
  const dir = path.join(path.dirname(transcript), path.basename(transcript, ".jsonl"), "subagents");
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => ({ f, st: fs.statSync(path.join(dir, f)) }))
      .filter(({ st }) => now - st.mtimeMs < AGENT_QUIET_MS && st.birthtimeMs >= since);
    if (files.length === 0) return 0;
    const ends = agentEnds(transcript);
    return files.filter(({ f, st }) => {
      const ended = ends.get(f.replace(/^agent-/, "").replace(/\.jsonl$/, ""));
      return !(ended >= st.mtimeMs - 2000);
    }).length;
  } catch {
    return 0;
  }
}

/**
 * A reader of background work.
 * @param {object} proc session-process.js
 * @param {{ now?: () => number, shells?: (pid: number) => number[] }} [over] for tests
 */
function createBackgroundReader(proc, over = {}) {
  const now = over.now || Date.now;
  const shells = over.shells || commandShells;
  const startOf = over.startOf || startedMs;
  const timers = over.timers || createTimerReader((id) => proc.transcriptFile(id));

  /**
   * What a live session still has running, in words.
   * @param {{ pid: number, sessionId: string, startedAt?: number }} live
   * @param {{ caller?: number, since?: number }} [opts] `caller`: a process inside a running command,
   *   which is not background work itself. `since`: only what was started at or after this time (ms).
   * @returns {string[]}
   */
  function items(live, { caller = 0, since = 0 } = {}) {
    const own = caller ? lineage(caller) : new Set();
    const running = shells(live.pid).filter((p) => !own.has(p) && startOf(p) >= since - 2000);
    const file = proc.transcriptFile(live.sessionId);
    const names = running.length > 0 && file ? startedWork(file).slice(-running.length) : [];
    const out = running.map((_, i) => names[i] || "a background command");
    const agents = file ? runningAgents(file, now(), since) : 0;
    if (agents > 0) out.push(agents === 1 ? "a subagent" : `${agents} subagents`);
    for (const t of timers.pending(live.sessionId, live.startedAt || 0))
      if (t.sure && (Number(t.created) || 0) >= since)
        out.push(t.recurring ? "a repeating timer" : "a timer");
    return out;
  }

  return { items };
}

/** Texts Claude Code or the dashboard put in a conversation, not a person. */
const INJECTED =
  /^\s*<(?:scheduled-job|task-notification|command-|local-command|system-reminder|bash-|artifact-content)|^\s*(?:This session is being continued|Another Claude session sent|\[Request interrupted)/;

/** Text Codex puts in the conversation as a user message, not written by a person. */
const CODEX_CONTEXT = /^\s*(?:<environment_context>|<user_instructions>|# AGENTS\.md instructions)/;

/** What a person said in this transcript entry, or "". Also a message typed while the agent worked. */
function personSaid(e) {
  // A Codex rollout: a user message item. Codex also adds its own context (environment, AGENTS.md).
  if (e.type === "response_item" && e.payload?.type === "message") {
    if (e.payload.role !== "user" || !Array.isArray(e.payload.content)) return "";
    const said = e.payload.content
      .map((b) => b.text || (b.type === "input_image" ? "image" : ""))
      .join(" ");
    return INJECTED.test(said) || CODEX_CONTEXT.test(said) ? "" : said.trim();
  }
  if (e.isSidechain || e.isMeta || e.isCompactSummary) return "";
  const queued = e.type === "attachment" && e.attachment?.type === "queued_command";
  if (e.type !== "user" && !queued) return "";
  const kind = (queued ? e.attachment.origin : e.origin)?.kind;
  if (kind ? kind !== "human" : queued && e.attachment.commandMode !== "prompt") return "";
  const c = queued ? e.attachment.prompt : e.message?.content;
  const said =
    typeof c === "string"
      ? c
      : Array.isArray(c) && !c.some((b) => b.type === "tool_result")
        ? c.map((b) => b.text || (b.type === "image" ? "image" : "")).join(" ")
        : "";
  return INJECTED.test(said) ? "" : said.trim();
}

/**
 * Did a person write in this conversation, after `since` (ms) if given? True when it can't be read:
 * then it is not ours to close.
 */
function personWrote(file, since = null) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return true;
  }
  for (const line of text.split("\n")) {
    if (!line.includes('"user"') && !line.includes('"queued_command"')) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (since !== null && !(Date.parse(e.timestamp) > since)) continue;
    if (personSaid(e)) return true;
  }
  return false;
}

/** Answers to "did a person reply since then?", so a growing transcript is not read over and over. */
const replies = new Map();

/** Did a person write in this conversation after `since` (ms)? False when it can't be read. */
function personReplied(file, since) {
  if (!file || !Number.isFinite(since)) return false;
  let size;
  try {
    size = fs.statSync(file).size;
  } catch {
    return false;
  }
  const key = `${file}:${since}`;
  const seen = replies.get(key);
  // A reply stays a reply; "no" holds until something is added.
  if (seen && (seen.yes || seen.size === size)) return seen.yes;
  if (replies.size > 200) replies.clear();
  const yes = personWrote(file, since);
  replies.set(key, { yes, size });
  return yes;
}

module.exports = { createBackgroundReader, personWrote, personReplied, startedWork, commandShells };
