/**
 * @file Regression: while a permission prompt is open, another agent's tool events and a stray
 * SubagentStop (Claude Code's internal agents send one) must not clear the 'notification' waiting
 * flag; the call that asked must clear it when it moves on. Replays the hook sequence of a
 * background worker, with the `tool_use_id` / `agent_id` fields Claude Code 2.1.330 sends.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const os = require("os");
const http = require("http");

const TEST_DB = path.join(os.tmpdir(), `awaiting-prompt-${Date.now()}-${process.pid}.db`);
process.env.DASHBOARD_DB_PATH = TEST_DB;
process.env.DASHBOARD_LIVENESS_PROBE = "0";

const { createApp, startServer } = require("../index");

let server;
let BASE;

function fetch(urlPath, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, BASE);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: options.method || "GET",
        headers: { "Content-Type": "application/json", ...options.headers },
      },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          let parsed;
          try {
            parsed = JSON.parse(body);
          } catch {
            parsed = body;
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    req.on("error", reject);
    if (options.body) req.write(JSON.stringify(options.body));
    req.end();
  });
}

const post = (p, body) => fetch(p, { method: "POST", body });
const hook = (hook_type, data) => post("/api/hooks/event", { hook_type, data });
const sessionOf = async (id) => (await fetch(`/api/sessions/${id}`)).body.session;

const A = { agent_id: "worker-a", agent_type: "general-purpose" };
const B = { agent_id: "worker-b", agent_type: "general-purpose" };

const pre = (sid, id, agent = {}, tool = "Bash", tool_input = { command: "x" }) =>
  hook("PreToolUse", { session_id: sid, tool_name: tool, tool_input, tool_use_id: id, ...agent });
const done = (sid, id, agent = {}, tool = "Bash") =>
  hook("PostToolUse", { session_id: sid, tool_name: tool, tool_use_id: id, ...agent });
const prompt = (sid) =>
  hook("Notification", {
    session_id: sid,
    notification_type: "permission_prompt",
    message: "Claude needs your permission",
  });

/** The prompt Claude Code injects when a background worker finishes. */
const finished = (id) =>
  `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>`;

/** Main spawned a background worker and ended its turn. */
async function backgroundWorker(sid) {
  await hook("SessionStart", { session_id: sid });
  await hook("UserPromptSubmit", { session_id: sid, prompt: "go" });
  await pre(sid, "spawn", {}, "Agent", { description: "worker", prompt: "p" });
  await done(sid, "spawn", {}, "Agent");
  await hook("Stop", { session_id: sid });
}

/** Worker A waits at a permission prompt, after a stray SubagentStop. */
async function workerAsks(sid) {
  await backgroundWorker(sid);
  await pre(sid, "a1", A);
  await hook("SubagentStop", { session_id: sid, agent_id: "internal-1" });
  await prompt(sid);
  await assertAsking(sid, "precondition");
}

async function assertAsking(sid, msg) {
  const s = await sessionOf(sid);
  assert.equal(s.awaiting_reason, "notification", msg);
  assert.ok(s.awaiting_input_since, msg);
}

async function assertCleared(sid, msg) {
  const s = await sessionOf(sid);
  assert.equal(s.awaiting_reason, null, msg);
  assert.equal(s.awaiting_input_since, null, msg);
}

before(async () => {
  server = await startServer(createApp(), 0);
  BASE = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  if (server) server.close();
});

describe("awaiting flag while a permission prompt is open", () => {
  it("survives another worker's tool events and stray SubagentStops", async () => {
    const sid = "prompt-other-worker";
    await workerAsks(sid);
    await pre(sid, "b1", B);
    await assertAsking(sid, "other worker's PreToolUse");
    await done(sid, "b1", B);
    await assertAsking(sid, "other worker's PostToolUse");
    await hook("SubagentStop", { session_id: sid, agent_id: "internal-2" });
    await assertAsking(sid, "stray SubagentStop");
    await pre(sid, "b2", B);
    await hook("SubagentStop", { session_id: sid, ...B });
    await assertAsking(sid, "other worker stopped");
    await done(sid, "a1", A);
    await assertCleared(sid, "approved call finished");
  });

  it("survives the main agent's own tool call", async () => {
    const sid = "prompt-main-busy";
    await workerAsks(sid);
    await pre(sid, "m1");
    await done(sid, "m1");
    await assertAsking(sid, "main's tool call");
    await done(sid, "a1", A);
    await assertCleared(sid, "approved call finished");
  });

  it("clears when the prompt is refused and the worker goes on", async () => {
    const sid = "prompt-refused";
    await workerAsks(sid);
    await pre(sid, "a2", A);
    await assertCleared(sid, "the asking worker started another tool");
  });

  it("clears when the prompt is refused and the worker stops", async () => {
    const sid = "prompt-refused-stop";
    await workerAsks(sid);
    await hook("SubagentStop", { session_id: sid, ...A });
    await assertCleared(sid, "the asking worker stopped");
  });

  it("stays until both workers' prompts are answered", async () => {
    const sid = "prompt-two";
    await backgroundWorker(sid);
    await pre(sid, "a1", A);
    await pre(sid, "b1", B);
    await hook("SubagentStop", { session_id: sid, agent_id: "internal-1" });
    await prompt(sid);
    await done(sid, "a1", A);
    await assertAsking(sid, "second prompt still open");
    await done(sid, "b1", B);
    await assertCleared(sid, "both answered");
  });

  it("is not held by the unfinished Agent call of a foreground worker", async () => {
    const sid = "prompt-foreground";
    await hook("SessionStart", { session_id: sid });
    await hook("UserPromptSubmit", { session_id: sid, prompt: "go" });
    await pre(sid, "spawn", {}, "Agent", { description: "worker", prompt: "p" });
    await pre(sid, "a1", A);
    await prompt(sid);
    await done(sid, "a1", A);
    await assertCleared(sid, "approved call finished");
  });

  it("survives the main agent's Stop, and clears when the call is approved", async () => {
    const sid = "prompt-stop";
    await workerAsks(sid);
    await hook("UserPromptSubmit", { session_id: sid, prompt: finished("worker-b") });
    await assertAsking(sid, "another worker's finish message");
    await pre(sid, "m1");
    await done(sid, "m1");
    await hook("Stop", { session_id: sid });
    await assertAsking(sid, "main ended the turn it triggered");
    await pre(sid, "b1", B);
    await done(sid, "b1", B);
    await assertAsking(sid, "another worker after main's Stop");
    await done(sid, "a1", A);
    await assertCleared(sid, "approved call finished");
    await hook("Stop", { session_id: sid });
    assert.equal((await sessionOf(sid)).awaiting_reason, "stop", "a later Stop shows as usual");
  });

  it("survives a message injected from another session", async () => {
    const sid = "prompt-cross-session";
    await workerAsks(sid);
    await hook("UserPromptSubmit", {
      session_id: sid,
      prompt: '<cross-session-message from="uds:/x">hello</cross-session-message>',
    });
    await assertAsking(sid, "cross-session message");
    await pre(sid, "a2", A);
    await assertCleared(sid, "refused, the worker went on");
  });

  it("clears after main's Stop when the asking worker stops", async () => {
    const sid = "prompt-stop-worker-stops";
    await workerAsks(sid);
    await hook("UserPromptSubmit", { session_id: sid, prompt: finished("worker-b") });
    await hook("Stop", { session_id: sid });
    await assertAsking(sid, "precondition");
    await hook("SubagentStop", { session_id: sid, ...A });
    await assertCleared(sid, "the asking worker stopped");
  });

  it("clears when the asking worker's own finish message arrives (no SubagentStop)", async () => {
    const sid = "prompt-worker-killed";
    await workerAsks(sid);
    await hook("UserPromptSubmit", { session_id: sid, prompt: finished("worker-a") });
    await assertCleared(sid, "the asking worker ended");
  });

  it("clears on a typed prompt, and stays clear", async () => {
    const sid = "prompt-typed";
    await workerAsks(sid);
    await hook("UserPromptSubmit", { session_id: sid, prompt: finished("worker-b") });
    await hook("Stop", { session_id: sid });
    await assertAsking(sid, "precondition");
    await hook("UserPromptSubmit", { session_id: sid, prompt: "go on" });
    await assertCleared(sid, "typed prompt");
    await hook("Stop", { session_id: sid });
    assert.equal((await sessionOf(sid)).awaiting_reason, "stop");
  });

  it("clears when the session ends", async () => {
    const sid = "prompt-session-end";
    await workerAsks(sid);
    await hook("UserPromptSubmit", { session_id: sid, prompt: finished("worker-b") });
    await hook("Stop", { session_id: sid });
    await assertAsking(sid, "precondition");
    await hook("SessionEnd", { session_id: sid, reason: "prompt_input_exit" });
    await assertCleared(sid, "session ended");
    assert.equal(require("../lib/permission-prompts").isOpen(sid), null, "nothing kept");
  });

  it("main's own prompt is not kept past its Stop", async () => {
    const sid = "prompt-main-stop";
    await hook("SessionStart", { session_id: sid });
    await hook("UserPromptSubmit", { session_id: sid, prompt: "go" });
    await pre(sid, "m1");
    await prompt(sid);
    await hook("Stop", { session_id: sid });
    assert.equal((await sessionOf(sid)).awaiting_reason, "stop");
  });

  it("uses the older rule without tool_use_id, and after a restart forgot the call", async () => {
    const noId = "prompt-no-id";
    await hook("SessionStart", { session_id: noId });
    await hook("UserPromptSubmit", { session_id: noId, prompt: "go" });
    await hook("PreToolUse", { session_id: noId, tool_name: "Bash", ...A });
    await prompt(noId);
    await hook("Stop", { session_id: noId });
    assert.equal((await sessionOf(noId)).awaiting_reason, "stop");

    const restarted = "prompt-restart";
    await workerAsks(restarted);
    require("../lib/permission-prompts").observeHook(restarted, "SessionEnd", {}); // memory lost
    await hook("UserPromptSubmit", { session_id: restarted, prompt: finished("worker-b") });
    await assertCleared(restarted, "older rule");
  });

  it("clears the main agent's own prompt when its tool finishes", async () => {
    const sid = "prompt-main";
    await hook("SessionStart", { session_id: sid });
    await hook("UserPromptSubmit", { session_id: sid, prompt: "go" });
    await pre(sid, "m1");
    await prompt(sid);
    await assertAsking(sid, "precondition");
    await done(sid, "m1");
    await assertCleared(sid, "approved call finished");
  });
});

describe("permission-prompts call choice", () => {
  const prompts = require("../lib/permission-prompts");
  const at = (type, data, now) => prompts.observeHook("unit", type, data, now);

  it("prefers calls that started shortly before the notification", () => {
    at("PreToolUse", { tool_name: "Bash", tool_use_id: "long", ...B }, 0);
    at("PreToolUse", { tool_name: "Bash", tool_use_id: "ask", ...A }, 100_000);
    prompts.opened("unit", "permission_prompt", 106_000);
    assert.equal(prompts.isOpen("unit"), true);
    at("PostToolUse", { tool_use_id: "ask", ...A }, 120_000);
    assert.equal(prompts.isOpen("unit"), false, "a long-running call must not hold the flag");
    at("SessionEnd", {}, 130_000);
  });

  it("leaves out calls too new or too old to be behind the notification", () => {
    at("PreToolUse", { tool_name: "Bash", tool_use_id: "older", ...B }, 85_000);
    at("PreToolUse", { tool_name: "Bash", tool_use_id: "ask", ...A }, 100_000);
    at("PreToolUse", { tool_name: "Bash", tool_use_id: "newer", agent_id: "c" }, 104_000);
    prompts.opened("unit", "permission_prompt", 106_200);
    at("PostToolUse", { tool_use_id: "ask", ...A }, 120_000);
    assert.equal(prompts.isOpen("unit"), false);
    at("SessionEnd", {}, 130_000);
  });

  it("takes every unfinished call when none started at the usual time", () => {
    at("PreToolUse", { tool_name: "Bash", tool_use_id: "queued", ...A }, 0);
    prompts.opened("unit", "permission_prompt", 90_000);
    assert.equal(prompts.isOpen("unit"), true);
    at("SessionStart", { source: "compact" }, 91_000);
    assert.equal(prompts.isOpen("unit"), true, "compaction keeps the prompt");
    at("SessionStart", { source: "resume" }, 92_000);
    assert.equal(prompts.isOpen("unit"), null, "a resumed process has no prompt open");
  });

  it("knows nothing without tool_use_id, or for another kind of notification", () => {
    at("PreToolUse", { tool_name: "Bash" }, 0);
    prompts.opened("unit", "permission_prompt", 6_000);
    assert.equal(prompts.isOpen("unit"), null);
    at("PreToolUse", { tool_name: "Bash", tool_use_id: "x" }, 10_000);
    prompts.opened("unit", "elicitation_dialog", 16_000);
    assert.equal(prompts.isOpen("unit"), null);
    at("SessionEnd", {}, 20_000);
  });
});
