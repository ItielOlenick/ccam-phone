/**
 * @file pending-questions.js
 * @description The AskUserQuestion call each Claude session is waiting on, taken from the
 * PreToolUse hook (the tool's own input: questions, headers, options with descriptions,
 * multi-select), so the dashboard can show the question as buttons from the agent's data
 * instead of reading it off the terminal screen. Kept in memory: set on PreToolUse for
 * AskUserQuestion, cleared when the tool finishes or fails, the user sends a prompt, the turn
 * stops or the session ends. A dashboard restart forgets it, and the session page then falls
 * back to reading the screen.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

/** sessionId -> { questions, at } */
const pending = new Map();

/** Keep only well-formed questions, with bounded sizes. */
function clean(questions) {
  if (!Array.isArray(questions)) return null;
  const out = [];
  for (const q of questions.slice(0, 8)) {
    if (!q || typeof q.question !== "string" || !Array.isArray(q.options)) continue;
    out.push({
      question: q.question.slice(0, 2000),
      header: typeof q.header === "string" ? q.header.slice(0, 100) : "",
      multiSelect: q.multiSelect === true,
      options: q.options
        .filter((o) => o && typeof o.label === "string")
        .slice(0, 12)
        .map((o) => ({
          label: o.label.slice(0, 500),
          description: typeof o.description === "string" ? o.description.slice(0, 1000) : "",
        })),
    });
  }
  return out.length > 0 ? out : null;
}

/** Called for every Claude hook event. */
function observeHook(sessionId, hookType, toolName, toolInput) {
  if (!sessionId) return;
  if (hookType === "PreToolUse" && toolName === "AskUserQuestion") {
    const questions = clean(toolInput && toolInput.questions);
    if (questions) pending.set(sessionId, { questions, at: new Date().toISOString() });
    return;
  }
  const finished =
    ((hookType === "PostToolUse" || hookType === "PostToolUseFailure") &&
      toolName === "AskUserQuestion") ||
    hookType === "UserPromptSubmit" ||
    hookType === "Stop" ||
    hookType === "SessionEnd";
  if (finished) pending.delete(sessionId);
}

/** The questions the session is waiting on, or null. */
function get(sessionId) {
  return pending.get(sessionId) || null;
}

module.exports = { observeHook, get };
