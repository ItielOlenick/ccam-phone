/**
 * @file starting-windows.test.js
 * @description A task window whose shell stops at a question before the agent begins (an
 * oh-my-zsh update prompt): its screen can be read and answered from the dashboard, a message is
 * never typed into it, and it is listed. Runs on its own tmux server with a stand-in agent.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const has = (cmd) => {
  try {
    execFileSync("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const skip = process.platform !== "linux" || !has("tmux") || !has("zsh");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-starting-"));
const socket = path.join(dir, "tmux.sock");
const write = (name, text) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, text, { mode: 0o755 });
  return file;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what) => {
  for (let i = 0; i < 60; i++) {
    if (await fn()) return;
    await sleep(100);
  }
  assert.fail(`timed out: ${what}`);
};

let bridge;
let server;
let base;

/** A request to the terminal routes, with its status. */
async function call(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(dir, "bin"));
  write(
    "bin/claude",
    `#!/bin/sh\n[ -e "${dir}/fail" ] && exit 3\necho AGENT RUNS "$@" "CM=$CLAUDE_CODE_EXPERIMENTAL_CODE_MODE"\ncase "$*" in *"close me"*) touch "${dir}/ran";; esac\nexec sleep 60\n`
  );
  // The question, unless the window was told not to ask; `ask` forces it.
  write(
    ".zshrc",
    `PATH="${dir}/bin:$PATH"\nif [[ -e "${dir}/ask" || "$DISABLE_AUTO_UPDATE" != true ]]; then\n` +
      `  printf 'Would you like to update? [Y/n] '; read -r -k 1 a; echo; echo "ANSWER=$a"\nfi\n`
  );
  process.env.CCAM_TMUX_BIN = write(
    "tmux",
    `#!/bin/sh\nexec /usr/bin/env tmux -S "${socket}" "$@"\n`
  );
  process.env.SHELL = "/usr/bin/zsh";
  process.env.ZDOTDIR = dir;
  process.env.CCAM_TMUX_SESSION = "tasks";
  process.env.CCAM_NO_SYSTEMD_SCOPE = "1";
  process.env.CLAUDE_HOME = path.join(dir, "claude");
  // Codex's config here, not the real one: starting a Codex task trusts its folder there.
  process.env.DASHBOARD_CODEX_HOME = path.join(dir, "codex-home");
  process.env.DASHBOARD_DB_PATH = path.join(dir, "test.db");
  process.env.CCAM_PRESENCE_FILE = "";
  // A server whose environment has ZDOTDIR, with a plain first window.
  execFileSync(process.env.CCAM_TMUX_BIN, [
    "-f",
    "/dev/null",
    "new-session",
    "-d",
    "-s",
    "tasks",
    "sh",
  ]);
  bridge = require("../lib/tmux-bridge");
  const app = require("express")();
  app.use(require("express").json());
  app.use("/t", require("../routes/terminal"));
  await new Promise((r) => (server = app.listen(0, "127.0.0.1", r)));
  base = `http://127.0.0.1:${server.address().port}/t`;
});

after(() => {
  if (skip) return;
  server?.close();
  try {
    execFileSync(process.env.CCAM_TMUX_BIN, ["kill-server"]);
  } catch {
    /* already gone */
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A pane's text on one line, as a narrow window wraps it. */
const flat = async (pane) => (await bridge.capture(pane)).replace(/\s+/g, " ");

test("a message asked for again with the same id is typed once", { skip }, async () => {
  const { pane, sessionId } = await bridge.spawnAgent({ cwd: dir, prompt: "hello" });
  await until(async () => /AGENT RUNS/.test(await bridge.capture(pane)), "agent");
  const times = async (word) => (await flat(pane)).split(word).length - 1;
  const send = (text, sendId) => call("POST", `/${sessionId}/send`, { text, sendId });
  const both = await Promise.all([send("steerleft", "m1"), send("steerleft", "m1")]);
  assert.deepEqual(
    both.map((r) => r.status),
    [200, 200]
  );
  assert.equal((await send("steerleft", "m1")).status, 200);
  assert.equal(await times("steerleft"), 1);
  await send("steerright", "m2");
  await send("steerright", "m3");
  assert.equal(await times("steerright"), 2);
});

test("a task starts without the update question", { skip }, async () => {
  const { pane, sessionId } = await bridge.spawnAgent({ cwd: dir, prompt: "hello" });
  await until(async () => /AGENT RUNS/.test(await bridge.capture(pane)), "agent");
  assert.doesNotMatch(await bridge.capture(pane), /Would you like/);
  assert.equal((await bridge.windowState(sessionId)).state, "running");
});

test("a task starts, and a session resumes, on the model picked for it", { skip }, async () => {
  const one = await bridge.spawnAgent({ cwd: dir, prompt: "hello", model: "sonnet" });
  await until(
    async () => /--session-id \S+ --model sonnet hello/.test(await flat(one.pane)),
    "new with a model"
  );
  const two = await bridge.spawnAgent({
    cwd: dir,
    prompt: "more",
    resumeSessionId: "11111111-2222-3333-4444-555555555555",
    model: "haiku",
  });
  await until(
    async () => /--resume 1111\S+ --model haiku more/.test(await flat(two.pane)),
    "resume with a model"
  );
  const three = await bridge.spawnAgent({ cwd: dir, prompt: "hard", effort: "xhigh" });
  await until(
    async () => /--session-id \S+ --effort xhigh hard/.test(await flat(three.pane)),
    "new with an effort"
  );
  const four = await bridge.spawnAgent({
    cwd: dir,
    prompt: "both",
    resumeSessionId: "22222222-2222-3333-4444-555555555555",
    model: "opus",
    effort: "low",
  });
  await until(
    async () => /--resume 2222\S+ --model opus --effort low both/.test(await flat(four.pane)),
    "resume with both"
  );
  const older = await bridge.spawnAgent({ cwd: dir, prompt: "old", model: "claude-opus-4-8" });
  await until(
    async () => /--session-id \S+ --model claude-opus-4-8 old/.test(await flat(older.pane)),
    "an older version by its full id"
  );
  const none = await bridge.spawnAgent({ cwd: dir, prompt: "plain" });
  await until(async () => /--session-id \S+ plain/.test(await flat(none.pane)), "no model");

  const bad = { cwd: dir, prompt: "x" };
  assert.equal((await call("POST", "/spawn", { ...bad, model: "x; ls" })).status, 400);
  assert.equal(
    (await call("POST", "/spawn", { ...bad, provider: "codex", model: "opus" })).status,
    400
  );
  assert.equal((await call("POST", "/spawn", { ...bad, effort: "x; ls" })).status, 400);
  // Codex takes a reasoning level now, but only one it knows (nothing is started here).
  assert.equal(
    (await call("POST", "/spawn", { ...bad, provider: "codex", effort: "huge" })).status,
    400
  );
  assert.equal(
    (await call("POST", "/spawn", { ...bad, provider: "codex", effort: "x; ls" })).status,
    400
  );
  assert.equal((await call("POST", `/${one.sessionId}/model`, { model: "gpt" })).status, 400);
  assert.equal((await call("POST", `/${one.sessionId}/model`, { effort: "auto" })).status, 400);
  assert.equal((await call("POST", `/${one.sessionId}/model`, {})).status, 400);
  assert.equal((await call("POST", "/no-such-session/model", { model: "opus" })).status, 404);
});

test("a question before the agent is shown, listed and answered", { skip }, async () => {
  fs.writeFileSync(path.join(dir, "ask"), "");
  const { pane, sessionId } = await bridge.spawnAgent({ cwd: dir, prompt: "first\nsecond" });
  await until(async () => /\[Y\/n\]/.test(await bridge.capture(pane)), "question");

  const got = await call("GET", `/${sessionId}`);
  assert.equal(got.status, 200);
  assert.equal(got.body.state, "starting");
  assert.match(got.body.screen, /Would you like to update\? \[Y\/n\]/);

  const listed = (await call("GET", "/starting")).body.windows.find((w) => w.key === sessionId);
  assert.deepEqual(listed, { key: sessionId, prompt: "first\nsecond", cwd: fs.realpathSync(dir) });

  const text = await call("POST", `/${sessionId}/send`, { text: "yes please" });
  assert.equal(text.status, 409);
  assert.doesNotMatch(await bridge.capture(pane), /ANSWER/);

  const bad = await call("POST", `/${sessionId}/send`, { keys: ["C-c"] });
  assert.equal(bad.status, 400);

  const sent = await call("POST", `/${sessionId}/send`, { keys: ["n"] });
  assert.equal(sent.status, 200);
  await until(async () => /AGENT RUNS/.test(await bridge.capture(pane)), "agent");
  assert.match(await bridge.capture(pane), /ANSWER=n/);
  assert.equal((await bridge.windowState(sessionId)).state, "running");
});

test("resuming it twice is refused while it waits", { skip }, async () => {
  const id = "aaaaaaaa-1111-2222-3333-444444444444";
  const { pane } = await bridge.spawnAgent({ cwd: dir, prompt: "go", resumeSessionId: id });
  await until(async () => /\[Y\/n\]/.test(await bridge.capture(pane)), "question");
  await assert.rejects(bridge.spawnAgent({ cwd: dir, prompt: "go", resumeSessionId: id }), {
    code: "ELIVE",
  });
  // Found by the window itself, as after a restart of the dashboard.
  delete require.cache[require.resolve("../lib/tmux-bridge")];
  assert.equal(await require("../lib/tmux-bridge").findPane(id), pane);
});

test("the close route closes a window that waits, without answering", { skip }, async () => {
  const { pane, sessionId } = await bridge.spawnAgent({ cwd: dir, prompt: "close me" });
  await until(async () => /\[Y\/n\]/.test(await bridge.capture(pane)), "question");
  assert.equal((await call("POST", `/${sessionId}/end`, {})).status, 200);
  assert.equal(await bridge.windowState(sessionId), null);
  await sleep(500);
  assert.ok(!fs.existsSync(path.join(dir, "ran")));
});

test("ending a window that waits closes it without answering", { skip }, async () => {
  const { pane, sessionId } = await bridge.spawnAgent({ cwd: dir, prompt: "end me" });
  await until(async () => /\[Y\/n\]/.test(await bridge.capture(pane)), "question");
  assert.equal(await bridge.endAgent(pane, "claude"), true);
  assert.equal(await bridge.windowState(sessionId), null);
});

test("a new Codex task has a window key while it waits", { skip }, async () => {
  const { pane, sessionId, key } = await bridge.spawnAgent({
    provider: "codex",
    cwd: dir,
    prompt: "hi",
  });
  assert.equal(sessionId, null);
  // Its folder is trusted for Codex before Codex starts, in Codex's own config.
  const config = fs.readFileSync(
    path.join(process.env.DASHBOARD_CODEX_HOME, "config.toml"),
    "utf8"
  );
  assert.ok(config.includes(`[projects."${fs.realpathSync(dir)}"]\ntrust_level = "trusted"`));
  await until(async () => /\[Y\/n\]/.test(await bridge.capture(pane)), "question");
  assert.deepEqual(await bridge.windowState(key), { pane, state: "starting" });
});

/** A Codex home for these tests, and its thread lock folder (the real Codex holds one open). */
const codexHome = () => {
  const home = path.join(dir, "codex-home");
  fs.mkdirSync(path.join(home, "thread-writer-locks"), { recursive: true });
  process.env.DASHBOARD_CODEX_HOME = home;
  return path.join(home, "thread-writer-locks");
};

test("a Codex update menu is a start-up question; a later menu is not", { skip }, async () => {
  fs.rmSync(path.join(dir, "ask"));
  const args = path.join(dir, "codex-args");
  const lock = path.join(codexHome(), "01a2670b-0000-7000-8000-0000000000a1.lock");
  // Not a shell script: tmux must see a program other than a shell, as with the real Codex. Past
  // the update menu it opens its thread (holds the lock), then a menu of its own comes up.
  write(
    "bin/codex",
    `#!/usr/bin/env node
process.title = "codex";
const fs = require("fs");
fs.writeFileSync(${JSON.stringify(args)}, process.argv.slice(2).join(" "));
const screens = [">_ OpenAI Codex (v1)", "pick a model\\npress enter to confirm"];
let fd;
console.log("Update available\\n1. Update now\\n2. Skip\\n  enter continue · esc skip");
process.stdin.on("data", () => {
  fd ??= fs.openSync(${JSON.stringify(lock)}, "w");
  console.log("\\x1b[2J\\x1b[3J\\x1b[H" + (screens.shift() || ""));
});
`
  );
  const { pane, key } = await bridge.spawnAgent({ provider: "codex", cwd: dir, prompt: "hi" });
  const state = async () => (await bridge.windowState(key))?.state;
  await until(async () => /esc skip/.test(await bridge.capture(pane)), "menu");
  assert.equal(await state(), "starting");
  assert.match(fs.readFileSync(args, "utf8"), /check_for_update_on_startup=false/);
  assert.ok((await call("GET", "/starting")).body.windows.some((w) => w.key === key));
  assert.equal((await call("POST", `/${key}/send`, { text: "hello" })).status, 409);
  await call("POST", `/${key}/send`, { keys: ["Enter"] });
  await until(async () => /OpenAI Codex/.test(await bridge.capture(pane)), "header");
  assert.equal(await state(), "running");
  await bridge.send(pane, { keys: ["Enter"] });
  await until(async () => /press enter to confirm/.test(await bridge.capture(pane)), "picker");
  assert.equal(await state(), "running");
});

test("Codex 0.177's trust question after its header is a start-up question", { skip }, async () => {
  const lock = path.join(codexHome(), "01a2670b-0000-7000-8000-0000000000b2.lock");
  write(
    "bin/codex",
    `#!/usr/bin/env node
process.title = "codex";
const fs = require("fs");
console.log(">_ OpenAI Codex (v0.177.3)\\n\\n› Ask Codex to do anything");
setTimeout(() => console.log("\\x1b[2J\\x1b[H  Folder access\\n  /x\\n  Trust this folder?\\n› 1. Trust and continue\\n  2. Back to Agent Command Center\\n  enter continue · esc back · ^c quit"), 300);
let fd;
process.stdin.on("data", () => {
  fd ??= fs.openSync(${JSON.stringify(lock)}, "w");
  console.log("\\x1b[2J\\x1b[H>_ OpenAI Codex (v0.177.3)\\n› Ask Codex to do anything");
});
`
  );
  const { pane, key } = await bridge.spawnAgent({ provider: "codex", cwd: dir, prompt: "hi" });
  await until(async () => /Trust this folder/.test(await bridge.capture(pane)), "trust question");
  assert.equal((await bridge.windowState(key))?.state, "starting");
  assert.ok((await call("GET", "/starting")).body.windows.some((w) => w.key === key));
  await call("POST", `/${key}/send`, { keys: ["Enter"] });
  await until(async () => (await bridge.windowState(key))?.state === "running", "begun");
  await bridge.send(pane, { keys: ["C-c"] }).catch(() => {});
});

test("a new Codex task keeps its window key after Codex opens its thread", { skip }, async () => {
  const home = path.join(dir, "codex-home");
  const locks = path.join(home, "thread-writer-locks");
  fs.mkdirSync(locks, { recursive: true });
  const id = "01a2670b-0000-7000-8000-00000000c0de";
  // Like the real Codex: a process named codex that holds its thread's lock open.
  write(
    "bin/codex",
    `#!/usr/bin/env node
process.title = "codex";
const fd = require("fs").openSync(${JSON.stringify(path.join(locks, `${id}.lock`))}, "w");
console.log(">_ OpenAI Codex (v1)\\nthread open", fd);
setInterval(() => {}, 1000);
`
  );
  try {
    const { pane, key } = await bridge.spawnAgent({ provider: "codex", cwd: dir, prompt: "hi" });
    await until(async () => /thread open/.test(await bridge.capture(pane)), "thread");
    await until(
      async () => require("../lib/codex-live").codexPid(id) !== null,
      "codex process seen"
    );
    // The New task page asks by the key until it learns the session: still running, and named.
    assert.deepEqual(await bridge.windowState(key), { pane, state: "running" });
    const got = await call("GET", `/${key}`);
    assert.equal(got.status, 200);
    assert.equal(got.body.sessionId, id);
    assert.deepEqual(await bridge.windowState(key), { pane, state: "running" });
    assert.equal(await bridge.findPane(id), pane);
    await bridge.endAgent(pane, "codex").catch(() => {});
    await bridge.send(pane, { keys: ["C-c"] }).catch(() => {});
  } finally {
    /* the file's own Codex home stays */
  }
});

test("a waiting task is pushed once, after a while, and again only if it waits anew", async () => {
  const { check } = require("../lib/starting-tasks");
  const seen = new Map();
  const pushes = [];
  let windows = [{ key: "window-9", pane: "%9", prompt: "do it\nnow", cwd: "/x/proj" }];
  const pass = (now) =>
    check(seen, {
      now,
      list: async () => windows,
      capture: async () => "[oh-my-zsh] Would you like to update? [Y/n]\n\n",
      push: (...a) => pushes.push(a),
    });
  await pass(0);
  await pass(19_000);
  assert.equal(pushes.length, 0);
  await pass(20_000);
  await pass(60_000);
  assert.deepEqual(pushes, [
    [
      "Not started: do it · proj",
      "[oh-my-zsh] Would you like to update? [Y/n]",
      { url: "/new?starting=window-9", tag: "starting-window-9" },
    ],
  ]);
  windows = [];
  await pass(61_000);
  windows = [{ key: "window-9", pane: "%9", prompt: "", cwd: "/x/proj" }];
  await pass(62_000);
  await pass(82_000);
  assert.equal(pushes.length, 2);
  assert.match(pushes[1][0], /Resumed session/);
});

test(
  "an agent that fails to start: its output shows only on the page that started it",
  { skip },
  async () => {
    fs.writeFileSync(path.join(dir, "fail"), "");
    const { pane, sessionId } = await bridge.spawnAgent({ cwd: dir, prompt: "x" });
    await until(async () => /exited with code 3/.test(await bridge.capture(pane)), "exit");
    assert.equal(await bridge.findPane(sessionId), null);
    assert.equal((await call("GET", `/${sessionId}`)).status, 404);
    const got = await call("GET", `/${sessionId}?start=1`);
    assert.equal(got.body.state, "exited");
    assert.match(got.body.screen, /exited with code 3/);
    assert.equal((await call("POST", `/${sessionId}/send`, { keys: ["Enter"] })).status, 404);
  }
);

test("an unknown session has no window", { skip }, async () => {
  assert.equal((await call("GET", "/bbbbbbbb-0000-0000-0000-000000000000?start=1")).status, 404);
});

test(
  "Code Mode: a new task gets it when asked, a resume keeps the chat's own",
  { skip },
  async () => {
    fs.rmSync(path.join(dir, "fail"), { force: true }); // left by the failed-agent test
    const proj = path.join(dir, "claude", "projects", "-tmp-x");
    fs.mkdirSync(proj, { recursive: true });
    const codeId = "aaaaaaaa-2222-3333-4444-555555555555";
    const plainId = "bbbbbbbb-2222-3333-4444-555555555555";
    fs.writeFileSync(
      path.join(proj, `${codeId}.jsonl`),
      '{"type":"user"}\n{"type":"repl-mode","replMode":true,"sessionId":"x"}\n'
    );
    fs.writeFileSync(path.join(proj, `${plainId}.jsonl`), '{"type":"user"}\n');
    const on = await bridge.spawnAgent({ cwd: dir, prompt: "cm on", codeMode: true });
    await until(async () => /cm on CM=1/.test(await flat(on.pane)), "new in Code Mode");
    const off = await bridge.spawnAgent({ cwd: dir, prompt: "cm off" });
    await until(async () => /cm off CM=(\s|$)/.test(await flat(off.pane)), "new without");
    const code = await bridge.spawnAgent({ cwd: dir, prompt: "cm r1", resumeSessionId: codeId });
    await until(async () => /cm r1 CM=1/.test(await flat(code.pane)), "resume a Code Mode chat");
    const plain = await bridge.spawnAgent({
      cwd: dir,
      prompt: "cm r2",
      resumeSessionId: plainId,
      codeMode: true,
    });
    await until(
      async () => /cm r2 CM=(\s|$)/.test(await flat(plain.pane)),
      "resume an ordinary chat"
    );
    const bad = await call("POST", "/spawn", { cwd: dir, prompt: "x", codeMode: "yes" });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, "EBADCODEMODE");
    assert.deepEqual((await call("GET", `/${codeId}/code-mode`)).body, { codeMode: true });
    assert.deepEqual((await call("GET", `/${plainId}/code-mode`)).body, { codeMode: false });
    assert.deepEqual((await call("GET", "/cccccccc-2222-3333-4444-555555555555/code-mode")).body, {
      codeMode: null,
    });
  }
);
