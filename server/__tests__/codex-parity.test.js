/**
 * @file codex-parity.test.js
 * @description Tests for the Codex side of the phone dashboard: reading Codex's input off real
 * screens (Codex CLI 0.164.0, in fixtures/codex-screen), its /model lists and its answer, a Codex
 * session's state, question, model and folder from its rollout, Codex's own model list, and the
 * dashboard's Codex defaults.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const test = require("node:test");
const { describe } = test;
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-codex-parity-"));
process.env.DASHBOARD_CODEX_HOME = path.join(TMP, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(TMP, "data");
process.env.CCAM_CODEX_LIVE = "0";

const screen = require("../lib/codex-screen");
const sw = require("../lib/codex-model-switch");
const live = require("../lib/codex-live");
const models = require("../lib/codex-models");
const codeMode = require("../lib/code-mode");

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const FIX = path.join(__dirname, "fixtures", "codex-screen");
const fixture = (name) => fs.readFileSync(path.join(FIX, `${name}.txt`), "utf8");
const plain = (s) => s.replace(/\x1b\[[0-9;:]*m/g, "");

describe("Codex input", () => {
  test("the placeholder is empty, typed text is a draft", () => {
    assert.deepEqual(screen.readInput(fixture("empty")), { state: "empty", text: "" });
    assert.deepEqual(screen.readInput(fixture("draft")), {
      state: "draft",
      text: "fix the login bug",
    });
  });

  test("a wrapped, multi-line draft is read whole", () => {
    const read = screen.readInput(fixture("multiline"));
    assert.equal(read.state, "draft");
    assert.match(read.text, /^line one is quite long/);
    assert.match(read.text, /second line$/);
    assert.ok(
      screen.inputHolds(
        fixture("multiline"),
        "line one is quite long and it goes on and on and on and on and on and on and on past the width of the pane for sure yes\nsecond line"
      )
    );
    assert.ok(!screen.inputHolds(fixture("multiline"), "line one"));
  });

  test("an open list hides the input", () => {
    assert.equal(screen.readInput(fixture("model-list")).state, "none");
    assert.equal(screen.readInput(fixture("level-list")).state, "none");
  });

  test("the colored prompt at Max and the » prompt at Ultra are the input", () => {
    assert.equal(screen.readInput(fixture("max")).state, "empty");
    assert.equal(screen.readInput(fixture("ultra")).state, "empty");
  });

  test("earlier messages (dim ›) and menu rows (reverse ›) are not the input", () => {
    assert.equal(screen.readInput("\x1b[1;2m› \x1b[0mearlier message\n").state, "none");
    assert.equal(screen.readInput("\x1b[1;7m› 2. GPT-6.1-Sol\x1b[0m\n").state, "none");
    assert.equal(screen.readInput("").state, "none");
  });
});

describe("Codex /model screens", () => {
  test("reads the model list with its cursor and current model", () => {
    const list = sw.readList(plain(fixture("model-list")), sw.MODEL_LIST);
    assert.ok(list);
    assert.ok(list.rows.length >= 5);
    const current = list.rows.find((r) => r.current);
    assert.equal(current.label, "GPT-6.1-Sol");
    assert.equal(list.cursor, current.num);
    assert.equal(list.sessionOnly, false);
  });

  test("reads the level list, which offers this session only", () => {
    const list = sw.readList(plain(fixture("level-list")), sw.LEVEL_LIST);
    assert.ok(list);
    assert.deepEqual(list.rows.map((r) => r.label).slice(0, 4), [
      "Low",
      "Medium",
      "High",
      "Extra high",
    ]);
    assert.equal(list.rows.find((r) => r.num === list.cursor).label, "High");
    assert.equal(list.sessionOnly, true);
  });

  test("reads Codex's answer only right above the input", () => {
    assert.equal(
      sw.readChanged(plain(fixture("max"))),
      "Model changed to gpt-6.1-sol max for this session only"
    );
    // Codex 0.177 draws rules above and below the input; its input and status line still read.
    const v177 = fixture("changed-0177");
    assert.equal(
      sw.readChanged(plain(v177)),
      "Model changed to gpt-6.1-sol medium for this session only"
    );
    assert.deepEqual(screen.readInput(v177), { state: "empty", text: "" });
    assert.deepEqual(sw.readStatusLine(plain(v177)), { label: "GPT-6.1-Sol", effort: "medium" });
    // While the list is open the input is hidden: no answer is read.
    assert.equal(sw.readChanged(plain(fixture("model-list"))), null);
    assert.deepEqual(
      sw.parseChanged("Model changed to gpt-6-luna extra high for this session only"),
      {
        model: "gpt-6-luna",
        effort: "xhigh",
      }
    );
    assert.equal(sw.parseChanged("banana"), null);
  });

  test("reads the model and level in the status line, not the Max/Ultra banner", () => {
    assert.deepEqual(sw.readStatusLine(plain(fixture("empty"))), {
      label: "GPT-6.1-Sol",
      effort: "high",
    });
    assert.equal(sw.readStatusLine(plain(fixture("max"))), null);
    assert.equal(sw.readStatusLine(plain(fixture("ultra"))), null);
  });
});

/** Write a rollout for a session id under the test Codex home. */
function rollout(id, rows) {
  const dir = path.join(process.env.DASHBOARD_CODEX_HOME, "sessions", "2026", "12", "11");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-12-11T10-00-00-${id}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  return file;
}
const ev = (type, extra = {}) => ({ type: "event_msg", payload: { type, ...extra } });
const item = (payload) => ({ type: "response_item", payload });

describe("Codex session state from its rollout", () => {
  const ID = "01a266f3-07ab-7f83-a9b3-48b7946197ab";

  test("finds the rollout and the folder it started in", () => {
    const file = rollout(ID, [
      { type: "session_meta", payload: { id: ID, cwd: "/home/user/project" } },
    ]);
    assert.equal(live.rolloutFile(ID), file);
    assert.equal(live.homeFolder(ID), "/home/user/project");
    assert.equal(live.rolloutFile("01a266f3-0000-7000-8000-000000000000"), null);
    assert.equal(live.rolloutFile("../etc"), null);
  });

  test("busy during a turn, idle after it, waiting on a blocking question", () => {
    const meta = { type: "session_meta", payload: { id: ID, cwd: "/x" } };
    rollout(ID, [meta]);
    assert.equal(live.rolloutStatus(ID), "idle");
    rollout(ID, [meta, ev("task_started")]);
    assert.equal(live.rolloutStatus(ID), "busy");
    const ask = item({
      type: "function_call",
      name: "request_user_input",
      call_id: "c1",
      arguments: JSON.stringify({ questions: [{ id: "q", question: "Which?", options: [] }] }),
    });
    rollout(ID, [meta, ev("task_started"), ask]);
    assert.equal(live.rolloutStatus(ID), "waiting");
    assert.equal(live.pendingQuestion(ID).questions[0].question, "Which?");
    const answered = item({ type: "function_call_output", call_id: "c1", output: "{}" });
    rollout(ID, [meta, ev("task_started"), ask, answered]);
    assert.equal(live.rolloutStatus(ID), "busy");
    assert.equal(live.pendingQuestion(ID), null);
    rollout(ID, [meta, ev("task_started"), ask, answered, ev("task_complete")]);
    assert.equal(live.rolloutStatus(ID), "idle");
    // The non-blocking kind does not wait on the person.
    const later = item({ type: "function_call", name: "request_user_input_async", call_id: "c2" });
    rollout(ID, [meta, ev("task_started"), later]);
    assert.equal(live.rolloutStatus(ID), "busy");
  });

  test("a turn that wrote many MB is still read from its start", () => {
    // Several MB of output, with characters of more than one byte cut at the chunk edges.
    const filler = Array.from({ length: 2500 }, (_, i) =>
      item({
        type: "function_call_output",
        call_id: `o${i}`,
        output: `שלום ${i} `.repeat(200),
      })
    );
    const ask = item({ type: "function_call", name: "request_user_input", call_id: "q1" });
    const file = rollout(ID, [
      { type: "session_meta", payload: { id: ID, cwd: "/x" } },
      ev("task_complete"),
      { type: "turn_context", payload: { model: "gpt-6-luna", effort: "max" } },
      ev("task_started"),
      ask,
      ...filler,
    ]);
    assert.ok(fs.statSync(file).size > 4 * 1024 * 1024);
    assert.equal(live.rolloutStatus(ID), "waiting");
    assert.deepEqual(live.pendingQuestion(ID), {});
    const now = live.currentSettings(ID);
    assert.equal(now.model, "gpt-6-luna");
    assert.equal(now.effort, "max");
    // The answer, still in the same long turn: working, and read again though cached before.
    fs.appendFileSync(
      file,
      JSON.stringify(item({ type: "function_call_output", call_id: "q1", output: "{}" })) + "\n"
    );
    assert.equal(live.rolloutStatus(ID), "busy");
    fs.appendFileSync(file, JSON.stringify(ev("task_complete")) + "\n");
    assert.equal(live.rolloutStatus(ID), "idle");
  });

  test("the model and level of the last turn", () => {
    rollout(ID, [
      { type: "session_meta", payload: { id: ID, cwd: "/x" } },
      ev("thread_settings_applied", {
        thread_settings: { model: "gpt-6.1-sol", reasoning_effort: "high" },
      }),
      { type: "turn_context", payload: { model: "gpt-6-luna", effort: "medium" } },
    ]);
    const now = live.currentSettings(ID);
    assert.equal(now.model, "gpt-6-luna");
    assert.equal(now.effort, "medium");
  });

  test("a delivered job line is found in the rollout", () => {
    rollout(ID, [
      { type: "session_meta", payload: { id: ID, cwd: "/x" } },
      item({
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: '<scheduled-job id="7" created-by="user">' }],
      }),
    ]);
    assert.ok(live.rolloutHas(ID, '<scheduled-job id=\\"7\\" '));
    assert.ok(!live.rolloutHas(ID, '<scheduled-job id=\\"8\\" '));
  });

  test("CCAM_CODEX_LIVE=0 reports no live processes", () => {
    assert.deepEqual(live.liveCodexProcesses(), []);
  });
});

describe("Codex models and the dashboard's Codex defaults", () => {
  const home = process.env.DASHBOARD_CODEX_HOME;
  fs.mkdirSync(home, { recursive: true });
  const levels = (...e) => e.map((effort) => ({ effort, description: "" }));
  fs.writeFileSync(
    path.join(home, "models_cache.json"),
    JSON.stringify({
      models: [
        {
          slug: "gpt-b",
          display_name: "GPT-B",
          visibility: "list",
          priority: 2,
          supported_reasoning_levels: levels("low", "medium", "high", "max"),
          default_reasoning_level: "medium",
        },
        {
          slug: "gpt-a",
          display_name: "GPT-A",
          visibility: "list",
          priority: 1,
          supported_reasoning_levels: levels("low", "high", "ultra"),
          default_reasoning_level: "low",
        },
        { slug: "hidden", display_name: "Hidden", visibility: "hide", priority: 0 },
      ],
    })
  );
  fs.writeFileSync(
    path.join(home, "config.toml"),
    'model = "gpt-a"\nmodel_reasoning_effort = "high"\n\n[tui]\nmodel = "not-this"\n'
  );

  test("lists what /model lists, in Codex's order, with each model's levels", () => {
    const list = models.codexModels();
    assert.deepEqual(
      list.map((m) => m.id),
      ["gpt-a", "gpt-b"]
    );
    assert.deepEqual(list[0].efforts, ["low", "high", "ultra"]);
    assert.equal(list[1].defaultEffort, "medium");
  });

  test("reads the user's Codex defaults from the top of config.toml", () => {
    assert.deepEqual(models.codexDefaults(), { model: "gpt-a", effort: "high" });
  });

  test("a level must be one the model (or the default model) takes", () => {
    assert.equal(models.validCodexChoice("", ""), null);
    assert.equal(models.validCodexChoice("gpt-b", "max"), null);
    assert.match(models.validCodexChoice("gpt-b", "ultra"), /level/);
    assert.match(models.validCodexChoice("nope", ""), /model/);
    assert.equal(models.validCodexChoice("", "ultra"), null); // gpt-a, the default, takes it
    assert.match(models.validCodexChoice("", "max"), /level/);
  });

  test("Codex defaults are kept beside Claude's and checked", () => {
    assert.deepEqual(codeMode.readDefaults(), {
      model: "",
      effort: "",
      codeMode: false,
      codexModel: "",
      codexEffort: "",
    });
    const saved = codeMode.writeDefaults({ codexModel: "gpt-b", codexEffort: "max" });
    assert.equal(saved.codexModel, "gpt-b");
    assert.equal(saved.codexEffort, "max");
    assert.equal(saved.model, "");
    assert.throws(() => codeMode.writeDefaults({ codexEffort: "ultra" }), { code: "EBADEFFORT" });
    assert.throws(() => codeMode.writeDefaults({ codexModel: "nope" }), { code: "EBADMODEL" });
    assert.equal(codeMode.readDefaults().codexEffort, "max");
  });
});

describe("trusting folders for Codex", () => {
  const trust = require("../lib/codex-trust");
  const config = () => path.join(process.env.DASHBOARD_CODEX_HOME, "config.toml");

  test("adds a folder once, keeping the rest of the config", () => {
    // (Its git repository is added too; this repo's tests do not run git, so that was checked live.)
    const dir = path.join(fs.realpathSync(TMP), "trust-dir", "app");
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.dirname(config()), { recursive: true });
    fs.writeFileSync(
      config(),
      'model = "gpt-6.1-sol"\n[projects."/elsewhere"]\ntrust_level = "trusted"'
    );
    assert.deepEqual(trust.trust([dir]), [dir]);
    assert.deepEqual(trust.trust([dir]), []);
    const text = fs.readFileSync(config(), "utf8");
    assert.equal(
      text,
      `model = "gpt-6.1-sol"\n[projects."/elsewhere"]\ntrust_level = "trusted"\n\n` +
        `[projects."${dir}"]\ntrust_level = "trusted"\n`
    );
    assert.deepEqual([...trust.trustedIn(text)].sort(), ["/elsewhere", dir].sort());
    // Not a folder, or relative: nothing.
    assert.deepEqual(trust.trust(["/no/such/folder", "relative"]), []);
  });

  test("quotes a path TOML would misread, and reads it back", () => {
    const odd = 'C:\\x "y"';
    const text = `[projects.${trust.tomlString(odd)}]\ntrust_level = "trusted"\n`;
    assert.deepEqual([...trust.trustedIn(text)], [odd]);
  });

  test("finds repositories and worktrees, not inside node_modules", () => {
    const root = path.join(TMP, "find");
    for (const d of ["a/.git", "b/c/.git", "node_modules/pkg/.git"])
      fs.mkdirSync(path.join(root, d), { recursive: true });
    fs.mkdirSync(path.join(root, "wt"), { recursive: true });
    fs.writeFileSync(path.join(root, "wt", ".git"), "gitdir: /x\n"); // a worktree
    assert.deepEqual(
      trust.repositories(root).sort(),
      ["a", "b/c", "wt"].map((d) => path.join(root, d))
    );
  });

  test("CCAM_CODEX_TRUST=0 writes nothing", () => {
    process.env.CCAM_CODEX_TRUST = "0";
    try {
      assert.deepEqual(trust.trust([TMP]), []);
    } finally {
      delete process.env.CCAM_CODEX_TRUST;
    }
  });
});

test("a sub-agent's rollout is known by its first line; a parent's or a half-written one is not", () => {
  const dir = path.join(TMP, "subagent");
  fs.mkdirSync(dir, { recursive: true });
  const meta = (payload) => JSON.stringify({ type: "session_meta", payload }) + "\n";
  const child = path.join(dir, "child.jsonl");
  fs.writeFileSync(child, meta({ id: "c", thread_source: "subagent", parent_thread_id: "p" }));
  const parent = path.join(dir, "parent.jsonl");
  fs.writeFileSync(parent, meta({ id: "p", thread_source: "user", source: "cli" }));
  const older = path.join(dir, "older.jsonl"); // marked only in source, as older builds did
  fs.writeFileSync(older, meta({ id: "o", source: { subagent: { thread_spawn: {} } } }));
  const half = path.join(dir, "half.jsonl");
  fs.writeFileSync(half, '{"type":"session_meta","payload":{"thread_source":"sub');
  assert.equal(live.isSubagentRollout(child), true);
  assert.equal(live.isSubagentRollout(parent), false);
  assert.equal(live.isSubagentRollout(older), true);
  assert.equal(live.isSubagentRollout(half), false);
  assert.equal(live.isSubagentRollout(path.join(dir, "missing.jsonl")), false);
  // Once its first line is written, the half-written one is read again.
  fs.writeFileSync(half, meta({ id: "h", thread_source: "subagent" }));
  assert.equal(live.isSubagentRollout(half), true);
});

test("a Codex process holding its sub-agents' locks stands for its own thread", async (t) => {
  if (process.platform !== "linux") return t.skip("reads /proc");
  const home = process.env.DASHBOARD_CODEX_HOME;
  const locks = path.join(home, "thread-writer-locks");
  const days = path.join(home, "sessions", "2026", "12", "12");
  fs.mkdirSync(locks, { recursive: true });
  fs.mkdirSync(days, { recursive: true });
  const parent = "01a268f1-d090-7a30-8d7a-d99c10b714c1";
  const child = "01a2692e-fec0-70e2-8f44-57500e6702c1";
  const meta = (id, extra) =>
    JSON.stringify({ type: "session_meta", payload: { id, ...extra } }) + "\n";
  fs.writeFileSync(
    path.join(days, `rollout-2026-12-12T06-30-07-${parent}.jsonl`),
    meta(parent, {})
  );
  fs.writeFileSync(
    path.join(days, `rollout-2026-12-12T07-36-57-${child}.jsonl`),
    meta(child, { thread_source: "subagent", parent_thread_id: parent })
  );
  // The parent's lock first, the sub-agent's later (newer), as Codex opens them.
  const script = `process.title = "codex";
const fs = require("fs");
fs.openSync(${JSON.stringify(path.join(locks, `${parent}.lock`))}, "w");
setTimeout(() => { fs.openSync(${JSON.stringify(path.join(locks, `${child}.lock`))}, "w"); console.log("ready"); }, 50);
setInterval(() => {}, 1000);`;
  const proc = require("node:child_process").spawn(process.execPath, ["-e", script], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  t.after(() => proc.kill());
  await new Promise((resolve) => proc.stdout.once("data", resolve));
  const before = process.env.CCAM_CODEX_LIVE;
  delete process.env.CCAM_CODEX_LIVE;
  try {
    const mine = live.liveCodexProcesses().find((p) => p.pid === proc.pid);
    assert.equal(mine?.sessionId, parent);
  } finally {
    process.env.CCAM_CODEX_LIVE = before;
  }
});
