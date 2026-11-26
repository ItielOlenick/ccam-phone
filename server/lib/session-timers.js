/**
 * @file session-timers.js
 * @description Timers that live inside a Claude session (CronCreate), read from its transcript:
 * which are set, deleted or fired. They are not jobs: they are gone when the session ends, and only
 * the session itself can delete them. Reads only what was added to a transcript since the last look.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");

const CHUNK = 4 * 1024 * 1024;
/** Lines worth parsing, besides the results of calls already seen. */
const WORTH = /"name":\s*"Cron(?:Create|Delete|List)"|"scheduled_task_fire"|"session_cron_carry"/;
const TOOLS = new Set(["CronCreate", "CronDelete", "CronList"]);

/** When a pinned one-shot cron ("7 2 24 11 *") is due after `from`, in ms, or null. */
function cronTime(cron, from) {
  const m = /^(\d+) (\d+) (\d+) (\d+) \*$/.exec(cron || "");
  if (!m) return null;
  const [min, hour, day, month] = m.slice(1).map(Number);
  const year = new Date(from).getFullYear();
  for (const y of [year, year + 1]) {
    const t = new Date(y, month - 1, day, hour, min);
    if (t.getMonth() === month - 1 && t.getTime() >= from - 60_000) return t.getTime();
  }
  return null;
}

/** An empty reading of one transcript. */
const blank = () => ({ offset: 0, rest: Buffer.alloc(0), calls: new Map(), timers: new Map() });

/** Set or refresh one timer. */
function put(state, t, at) {
  if (!t || typeof t.id !== "string") return;
  const old = state.timers.get(t.id);
  // A timer that fired or was deleted does not come back. One a list left out may.
  if (old?.state === "fired" || old?.state === "deleted") return;
  const cron = t.cron ?? t.humanSchedule ?? old?.cron ?? "";
  const recurring = t.recurring ?? old?.recurring ?? true;
  state.timers.set(t.id, {
    id: t.id,
    state: "set",
    cron,
    recurring,
    prompt: t.prompt ?? old?.prompt ?? "",
    due: recurring ? null : (t.nextFireAt ?? old?.due ?? cronTime(cron, at)),
    created: old?.created ?? t.createdAt ?? at,
    /** The last time the log showed it was there. */
    seen: at,
  });
}

/** Take one transcript entry in. */
function take(state, e) {
  if (!e || e.isSidechain) return;
  const at = Date.parse(e.timestamp) || 0;
  if (e.type === "system" && e.subtype === "scheduled_task_fire") {
    const t = state.timers.get(e.taskId);
    if (t && !t.recurring) state.timers.set(t.id, { ...t, state: "fired", seen: at });
    else if (!t && e.taskId) state.timers.set(e.taskId, { id: e.taskId, state: "fired", seen: at });
    return;
  }
  if (e.type === "attachment" && e.attachment?.type === "session_cron_carry") {
    for (const t of e.attachment.tasks || []) put(state, t, at);
    return;
  }
  const content = e.message?.content;
  if ((e.type !== "assistant" && e.type !== "user") || !Array.isArray(content)) return;
  for (const b of content) {
    if (e.type === "assistant" && b.type === "tool_use" && TOOLS.has(b.name))
      state.calls.set(b.id, { name: b.name, input: b.input || {} });
    if (e.type !== "user" || b.type !== "tool_result") continue;
    const call = state.calls.get(b.tool_use_id);
    if (!call) continue;
    state.calls.delete(b.tool_use_id);
    if (b.is_error) continue;
    const r = e.toolUseResult || {};
    if (call.name === "CronCreate")
      put(state, { ...r, cron: call.input.cron, prompt: call.input.prompt }, at);
    if (call.name === "CronDelete") {
      const id = call.input.id;
      const t = state.timers.get(id);
      if (t?.state !== "fired")
        state.timers.set(id, { ...(t || { id }), state: "deleted", seen: at });
    }
    if (call.name === "CronList" && Array.isArray(r.jobs)) {
      const there = new Set(r.jobs.map((j) => j.id));
      for (const t of state.timers.values())
        if (t.state === "set" && !there.has(t.id))
          state.timers.set(t.id, { ...t, state: "gone", seen: at });
      for (const j of r.jobs) put(state, { ...j, recurring: j.recurring }, at);
    }
  }
}

/** Read what was added to a file. Unfinished last lines wait for the next look. */
function advance(state, file) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    if (size < state.offset) Object.assign(state, blank());
    const buf = Buffer.alloc(CHUNK);
    while (state.offset < size) {
      const n = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - state.offset), state.offset);
      if (n === 0) break;
      state.offset += n;
      const data = Buffer.concat([state.rest, buf.subarray(0, n)]);
      const end = data.lastIndexOf(10);
      state.rest = Buffer.from(data.subarray(end + 1));
      for (const line of data
        .subarray(0, end + 1)
        .toString("utf8")
        .split("\n")) {
        if (!WORTH.test(line) && ![...state.calls.keys()].some((id) => line.includes(id))) continue;
        try {
          take(state, JSON.parse(line));
        } catch {
          /* not a whole entry */
        }
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * A reader of session timers.
 * @param {(id: string) => string|null} transcriptFile
 */
function createTimerReader(transcriptFile) {
  const cache = new Map();

  /** Every timer the transcript ever showed, or null when it can't be read. */
  function read(sessionId) {
    const file = transcriptFile(sessionId);
    if (!file) return null;
    let entry = cache.get(sessionId);
    if (!entry || entry.file !== file) cache.set(sessionId, (entry = { file, state: blank() }));
    try {
      advance(entry.state, file);
    } catch {
      cache.delete(sessionId);
      return null;
    }
    return [...entry.state.timers.values()];
  }

  return {
    /**
     * Timers still set in a session, soonest first. `sure` is false when the log has not shown one
     * since the session's process started: it may be gone.
     */
    pending(sessionId, startedAt = 0) {
      return (read(sessionId) || [])
        .filter((t) => t.state === "set")
        .map((t) => ({ ...t, sure: t.seen >= startedAt }))
        .sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity));
    },

    /** "set", "deleted", "gone", "fired", or "unknown". */
    stateOf(sessionId, timerId) {
      return (read(sessionId) || []).find((t) => t.id === timerId)?.state || "unknown";
    },
  };
}

module.exports = { createTimerReader, cronTime };
