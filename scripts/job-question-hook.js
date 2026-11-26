#!/usr/bin/env node
/**
 * @file job-question-hook.js
 * @description Claude Code UserPromptSubmit hook. A scheduled job can end with a question to the user
 * (`ccam-job done --ask`), and only the agent can tell whether a message answers it. When the session has
 * such a question open, this reminds it, next to the user's message, to close it. Says nothing otherwise,
 * also when the dashboard does not answer, and never blocks a prompt.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

setTimeout(() => process.exit(0), 1500).unref();

function token() {
  if (process.env.DASHBOARD_TOKEN) return process.env.DASHBOARD_TOKEN;
  try {
    const file =
      process.env.DASHBOARD_TOKEN_FILE || path.join(os.homedir(), ".config/ccam/dashboard-token");
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

async function main() {
  const { session_id: session, prompt } = JSON.parse(fs.readFileSync(0, "utf8"));
  // Notifications and other injected texts are not the user.
  if (!session || /^\s*</.test(prompt || "")) return;
  const base = (process.env.CCAM_URL || "http://127.0.0.1:4820").replace(/\/+$/, "");
  const res = await fetch(`${base}/api/jobs/questions?session=${encodeURIComponent(session)}`, {
    headers: { "x-dashboard-token": token() },
    signal: AbortSignal.timeout(1000),
  });
  if (!res.ok) return;
  const { questions } = await res.json();
  if (!questions?.length) return;
  const lines = questions.map((q) => {
    const asked = q.question.replace(/\s+/g, " ");
    return `- Job ${q.id} (${q.title}): ${asked} If answered: ccam-job answered ${q.id} "<what the user said>"`;
  });
  const additionalContext = [
    "These scheduled jobs still show an open question to the user on the dashboard. If the user's message answers one, run its command now, before the work. If it doesn't answer it, leave it open.",
    ...lines,
  ].join("\n");
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } })
  );
}

main().catch(() => {});
