/**
 * @file permission-prompts.js
 * @description Which tool call a Claude permission prompt is waiting on, so the "Asking you" flag
 * is cleared when that call moves on and not by another agent's activity. The permission
 * Notification hook doesn't say which call asked, so this keeps the calls that started and have
 * not finished (PreToolUse / PostToolUse `tool_use_id` and `agent_id`), and when a prompt opens it
 * remembers the ones that can be asking. A call stops being a candidate when it finishes, its
 * agent starts another tool (the prompt was refused and the agent went on) or its agent stops.
 *
 * Claude Code sends the Notification about 6 s after the prompt appears (6.1 to 6.3 s in all 16
 * prompts recorded up to 2026-11-23), so calls that started that long before it are preferred: a
 * newer call can't be behind it and an older one is most likely running, not asking. If no call
 * fits, every unfinished call is a candidate.
 *
 * The main agent ending its turn, or a prompt Claude Code injects (a finished worker's
 * task-notification, a message from another session), doesn't answer a worker's prompt and keeps
 * its candidates. A prompt the person typed forgets them: the flag is cleared with it.
 *
 * Kept in memory. After a dashboard restart, or for events without `tool_use_id`, `isOpen` returns
 * null and the caller falls back to its older rule.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

/** How long before its Notification the asking call started, at least and at most. */
const ASK_MIN_MS = 5_000;
const ASK_MAX_MS = 10_000;
/** After this long a call still unfinished when its agent starts another is taken as failed. */
const FAILED_MS = 30_000;
/** Prompts Claude Code submits by itself. */
const INJECTED = /^\s*<(?:task-notification|cross-session-message|scheduled-job)\b/;

/** Tools that stay unfinished while another agent works; they would hold the flag too long. */
const CONTAINERS = new Set(["Agent", "Task", "Skill", "Workflow"]);

/** sessionId -> { calls: Map(toolUseId -> { agent, at }), asking: Set(toolUseId) | null } */
const sessions = new Map();

const agentOf = (data) => (typeof data.agent_id === "string" && data.agent_id) || "main";

/** Drop every call of one agent. */
function dropAgent(s, agent) {
  for (const [id, call] of s.calls) {
    if (call.agent !== agent) continue;
    s.calls.delete(id);
    if (s.asking) s.asking.delete(id);
  }
}

/** Called for every hook event, before the event changes the session. */
function observeHook(sessionId, hookType, data, now = Date.now()) {
  if (!sessionId || !data) return;
  // A process that starts or resumes has no prompt open from before (compaction keeps running).
  if (hookType === "SessionEnd" || (hookType === "SessionStart" && data.source !== "compact")) {
    sessions.delete(sessionId);
    return;
  }
  const id = typeof data.tool_use_id === "string" ? data.tool_use_id : "";
  if (hookType === "PreToolUse" && id) {
    let s = sessions.get(sessionId);
    if (!s) sessions.set(sessionId, (s = { calls: new Map(), asking: null }));
    const agent = agentOf(data);
    // Starting another tool means this agent is no longer stopped at the prompt.
    if (s.asking)
      for (const askingId of [...s.asking])
        if (s.calls.get(askingId)?.agent === agent) {
          s.asking.delete(askingId);
          s.calls.delete(askingId);
        }
    // A failed call sends no PostToolUse; forget this agent's old ones.
    for (const [oldId, call] of s.calls)
      if (call.agent === agent && now - call.at > FAILED_MS) s.calls.delete(oldId);
    if (!CONTAINERS.has(data.tool_name)) s.calls.set(id, { agent, at: now });
    return;
  }
  const s = sessions.get(sessionId);
  if (!s) return;
  if ((hookType === "PostToolUse" || hookType === "PostToolUseFailure") && id) {
    s.calls.delete(id);
    if (s.asking) s.asking.delete(id);
  } else if (hookType === "SubagentStop") {
    // Claude Code also fires this for its own internal agents; their ids match no call here.
    if (typeof data.agent_id === "string" && data.agent_id) dropAgent(s, data.agent_id);
  } else if (hookType === "Stop") {
    dropAgent(s, "main");
  } else if (hookType === "UserPromptSubmit") {
    dropAgent(s, "main");
    const prompt = typeof data.prompt === "string" ? data.prompt : "";
    if (INJECTED.test(prompt)) {
      // A worker that ended without a SubagentStop (killed) is reported here.
      for (const m of prompt.matchAll(/<task-id>([^<]+)<\/task-id>/g)) dropAgent(s, m[1]);
    } else s.asking = null; // the waiting flag is cleared with it
  }
}

/** Called when a blocking Notification raises the flag. */
function opened(sessionId, notificationType, now = Date.now()) {
  const s = sessions.get(sessionId);
  if (!s) return;
  if (notificationType !== "permission_prompt") {
    s.asking = null;
    return;
  }
  const all = [...s.calls];
  const fits = all.filter(([, c]) => now - c.at >= ASK_MIN_MS && now - c.at <= ASK_MAX_MS);
  const ids = (fits.length > 0 ? fits : all).map(([id]) => id);
  s.asking = ids.length > 0 ? new Set(ids) : null;
}

/** True while the prompt waits, false once its call moved on, null when the call isn't known. */
function isOpen(sessionId) {
  const asking = sessions.get(sessionId)?.asking;
  return asking ? asking.size > 0 : null;
}

module.exports = { observeHook, opened, isOpen };
