/**
 * @file model-switch.test.js
 * @description Tests for reading Claude Code's /model list, its /effort scale, its confirmation and its answer off a
 * screen (real screens from Claude Code 2.1.331 and 2.1.332), for picking an older version under
 * "More models" against a simulated list, and for the model a new window starts with.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const m = require("../lib/model-switch");

const SHORT = `▔▔▔▔▔▔▔▔▔▔▔▔▔▔
  Select model
  Your pick is the default for new sessions. For
  other models, use --model.
    ↑ 3 more
    4.  Sonnet 5.5             Most efficient for
                               simpler tasks
  ❯ 5.  Haiku 5.5 ✔            Fastest for quick
                               answers
    ↓ 1 more


  ◐ Medium effort (default) ←/→ to adjust

  Use /fast to turn on fast mode (Opus 5.5).

  s to use this session only · Enter to save · Esc
  to cancel`;

const FULL = `❯ /model
  ⎿  Kept model as Haiku 5.5
▔▔▔▔▔▔▔▔▔▔▔▔▔▔
  Select model
  Your pick is the default for new sessions. For other models, use --model.

    1.  Default (recommended)  Opus 5.5 · Best for everyday, complex tasks
    2.  Opus 5.5               For complex work and everyday tasks
    3.  Fable 5.2              For your toughest challenges
    4.  Sonnet 5.5             Most efficient for simpler tasks
    5.  Haiku 5.5 ✔            Fastest for quick answers
  ❯ ▸   More models

  Use /fast to turn on fast mode (Opus 5.5).

  Enter to expand · Esc to cancel`;

const CONFIRM = `▔▔▔▔▔▔▔▔▔▔▔▔▔▔
  Switch model?

  Your next response will be slower and use more tokens

  ❯ 1. Yes, switch to Sonnet 5.5
    2. No, go back

  Enter to confirm · Esc to cancel`;

const DONE = `❯ /model
  ⎿  Set model to Opus 5.5 for this session only

❯ /model
  ⎿  Set model to Sonnet 5.5 for this session
     only

──────────────────────────
❯ 
──────────────────────────
  ⏵⏵ bypass permissions on (shift+tab to cycle)`;

test("a scrolled list in a narrow window is read, wrapped footer included", () => {
  const list = m.readPicker(SHORT);
  assert.deepEqual(list, {
    rows: [
      { num: 4, label: "Sonnet 5.5", at: 3 },
      { num: 5, label: "Haiku 5.5", at: 5 },
    ],
    cursor: 5,
    cursorAt: 5,
    more: null,
    sessionOnly: true,
    expandable: false,
  });
  assert.equal(m.rowFor(list, "sonnet").num, 4);
  assert.equal(m.rowFor(list, "opus"), undefined);
});

test("the Default row is not the model it names, and s is not offered on More models", () => {
  const list = m.readPicker(FULL);
  assert.equal(m.rowFor(list, "opus").num, 2);
  assert.equal(list.cursor, Infinity);
  assert.equal(list.sessionOnly, false);
});

test("the list, the confirmation and the answer are told apart", () => {
  assert.equal(m.readPicker(CONFIRM), null);
  assert.equal(m.readPicker(DONE), null);
  assert.equal(m.readPicker(""), null);
  assert.equal(m.readConfirm(CONFIRM), "Yes, switch to Sonnet 5.5");
  assert.equal(m.readConfirm(CONFIRM.replace("❯ 1", "  1").replace("  2.", "❯ 2.")), "No, go back");
  assert.equal(m.readConfirm(FULL), null);
  assert.equal(m.readConfirm(DONE), null);
  assert.equal(m.readResult(DONE), "Set model to Sonnet 5.5 for this session only");
  assert.equal(m.readResult("❯ /model\n"), null);
});

test("an unknown model is refused before anything is typed", async () => {
  await assert.rejects(m.switchModel("abcdefgh", "%1", "gpt"), { code: "EBADMODEL" });
});

const RULE = "─".repeat(52);
const scale = (mark, foot) => `❯ /model
  ⎿  Set model to Opus 5.5 for this session only
${RULE}
  Effort

     Faster                             Smarter
     ${mark}
     low     medium     high     xhigh      max

                   Ultracode  off
                   Tab to toggle

  ←/→ to adjust · ${foot}`;
const S_KEY = `s to use this session only ·
  Enter to save · Esc to cancel`;

test("the effort scale is read off its marker, at every level", () => {
  const at = { low: 1, medium: 10, high: 20, xhigh: 30, max: 40 };
  for (const [level, col] of Object.entries(at)) {
    const mark = "─".repeat(col) + "▲" + "─".repeat(41 - col);
    assert.deepEqual(m.readEffort(scale(mark, S_KEY)), { level, sessionOnly: true }, level);
  }
});

test("max is session only by Enter; a cut-off footer offers nothing", () => {
  const mark = "─".repeat(40) + "▲─";
  const max = scale(mark, "Enter to use this session only · Esc to cancel");
  assert.deepEqual(m.readEffort(max), { level: "max", sessionOnly: true });
  assert.equal(m.readEffort(scale(mark, "")).sessionOnly, false);
});

test("a narrow window shows only the current level", () => {
  const narrow = (row) => `  Effort

             ${row}

   ~0.9x the estimated cost of medium
   (the default)

             Ultracode  off
             Tab to toggle

  ←/→ to adjust · s to use this
  session only · Enter to save · Esc
  to cancel`;
  for (const [row, level] of [
    ["low ›", "low"],
    ["‹ high ›", "high"],
    ["‹ max", "max"],
  ])
    assert.deepEqual(m.readEffort(narrow(row)), { level, sessionOnly: true });
  assert.equal(m.readEffort(narrow("‹ turbo ›")), null);
});

test("the effort scale, its confirmation and its answer are told apart", () => {
  const done = `❯ /effort
  ⎿  Set effort level to high (this session only):
     Comprehensive implementation

${RULE}
❯ 
${RULE}`;
  assert.equal(m.readEffort(done), null);
  assert.equal(m.readEffort(DONE), null);
  assert.equal(m.readEffort(FULL), null);
  assert.equal(m.readPicker(scale("▲", S_KEY)), null);
  assert.equal(
    m.readResult(done, "/effort"),
    "Set effort level to high (this session only): Comprehensive implementation"
  );
  assert.equal(m.readResult(done), null);
  assert.equal(
    m.readConfirm(
      CONFIRM.replace("Switch model?", "Change effort level?").replace("Sonnet 5.5", "high")
    ),
    "Yes, switch to high"
  );
});

test("an unknown effort is refused before anything is typed", async () => {
  for (const bad of ["auto", "ultracode", "high; ls", ""])
    await assert.rejects(m.switchEffort("abcdefgh", "%1", bad), { code: "EBADEFFORT" });
});

test("the current effort is the last one used or set since the process started", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "effort-"));
  const before = process.env.CLAUDE_HOME;
  process.env.CLAUDE_HOME = home;
  t.after(() => {
    if (before === undefined) delete process.env.CLAUDE_HOME;
    else process.env.CLAUDE_HOME = before;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const id = "aaaaaaaa-1111-2222-3333-444444444444";
  fs.mkdirSync(path.join(home, "sessions"));
  fs.mkdirSync(path.join(home, "projects", "p"), { recursive: true });
  const stat = fs.readFileSync(`/proc/${process.pid}/stat`, "utf8");
  const procStart = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  const started = Date.parse("2026-11-24T10:00:00Z");
  fs.writeFileSync(
    path.join(home, "sessions", `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: id, procStart, startedAt: started })
  );
  const reply = (min, effort, over) => ({
    type: "assistant",
    timestamp: new Date(started + min * 60000).toISOString(),
    effort,
    ...over,
  });
  const set = (min, level) => ({
    type: "user",
    timestamp: new Date(started + min * 60000).toISOString(),
    message: {
      content: `<local-command-stdout>Set effort level to ${level} (this session only): x</local-command-stdout>`,
    },
  });
  const write = (...rows) =>
    fs.writeFileSync(
      path.join(home, "projects", "p", `${id}.jsonl`),
      '{"cut off ffort\n' + rows.map((r) => JSON.stringify(r)).join("\n") + "\n"
    );
  assert.equal(m.currentEffort(id), "");
  write(reply(-5, "high"));
  assert.equal(m.currentEffort(id), "", "before this process: the default again");
  write(reply(-5, "high"), reply(1, "medium"));
  assert.equal(m.currentEffort(id), "medium");
  write(reply(1, "medium"), set(2, "max"));
  assert.equal(m.currentEffort(id), "max");
  write(set(2, "max"), reply(3, "low"), reply(4, "xhigh", { isSidechain: true }));
  assert.equal(m.currentEffort(id), "low", "not a subagent's");
  write(reply(1, "low"), {
    ...set(2, "max"),
    message: { content: [{ type: "tool_result", content: "Set effort level to max" }] },
  });
  assert.equal(m.currentEffort(id), "low", "not text that only quotes it");
  assert.equal(m.currentEffort("bbbbbbbb-1111-2222-3333-444444444444"), "");
});

const EXPANDED = `▔▔▔▔▔▔▔▔▔▔▔▔▔▔
  Select model
  Your pick is the default for new sessions. For other models, use --model.
    1.  Default (recommended) ✔  Opus 5.5 · Best for everyday, complex tasks
    2.  Opus 5.5                 For complex work and everyday tasks
    3.  Fable 5.2                For your toughest challenges
    4.  Sonnet 5.5               Most efficient for simpler tasks
    5.  Haiku 5.5                Fastest for quick answers
    ▾   More models
    6.  Fable 5.1                Most capable for your hardest and longest-running tasks
    7.  Haiku 4.5                Fastest for quick answers
  ❯ 8.  Sonnet 5                 Efficient for routine tasks
    9.  Opus 5                   Best for everyday, complex tasks
    ↓ 5 more
  ◐ Medium effort (default) ←/→ to adjust
  s to use this session only · Enter to save · Esc to cancel`;

test("More models is read collapsed or expanded, and older versions are told from the newest", () => {
  const full = m.readPicker(FULL);
  assert.equal(full.more, "collapsed");
  assert.equal(full.expandable, true);
  const list = m.readPicker(EXPANDED);
  assert.equal(list.more, "expanded");
  assert.equal(list.cursor, 8);
  assert.equal(list.sessionOnly, true);
  assert.equal(m.rowFor(list, "claude-sonnet-5").num, 8);
  assert.equal(m.rowFor(list, "sonnet").num, 4);
  assert.equal(m.rowFor(list, "opus").num, 2);
  assert.equal(m.rowFor(list, "claude-opus-5").num, 9);
  assert.equal(m.rowFor(list, "claude-opus-4-6"), undefined);
  // A newer Claude Code renaming the newest still finds it by family, never an older version.
  const renamed = {
    ...list,
    rows: list.rows.map((r) => (r.num === 2 ? { ...r, label: "Opus 5.6" } : r)),
  };
  assert.equal(m.rowFor(renamed, "opus").num, 2);
  const onlyOld = { ...list, rows: list.rows.filter((r) => r.num >= 6) };
  assert.equal(m.rowFor(onlyOld, "opus"), undefined);
});

/**
 * A stand-in for Claude's /model list (2.1.332 behavior seen 11/29): Up/Down wrap, "More models"
 * sits after row 5 and Enter there expands it, a window shows 6 rows after the header, `s` asks
 * "Switch model?" and Enter on Yes answers. Enter on a model row is recorded as a saved default.
 */
function fakeClaude() {
  const NEWEST = ["Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5"];
  const OLDER = [
    "Fable 5.1",
    "Haiku 4.5",
    "Sonnet 5",
    "Opus 5",
    "Fable 5",
    "Opus 4.8",
    "Opus 4.7",
    "Opus 4.6",
    "Sonnet 4.6",
  ];
  const st = {
    view: "input",
    input: "",
    expanded: false,
    at: 0,
    saved: [],
    said: [],
    confirm: null,
  };
  const items = () => ["Default (recommended)", ...NEWEST, "MORE", ...(st.expanded ? OLDER : [])];
  const render = () => {
    if (st.view === "input")
      return [
        ...st.said.map((x) => `❯ /model\n  ⎿  ${x}`),
        "─────────",
        `❯ ${st.input}`,
        "─────────",
      ].join("\n");
    if (st.view === "confirm")
      return `  Switch model?\n  ❯ 1. Yes, switch to ${st.confirm}\n    2. No, go back\n  Enter to confirm · Esc to cancel`;
    const all = items();
    const lines = all.map((it, i) => {
      const c = i === st.at ? "❯" : " ";
      if (it === "MORE") return `  ${c} ${st.expanded ? "▾" : "▸"}   More models`;
      const num = i < 6 ? i + 1 : i;
      return `  ${c} ${String(num + ".").padEnd(3)} ${it.padEnd(24)} About it`;
    });
    const start = Math.max(0, Math.min(st.at - 3, all.length - 8));
    const footer =
      all[st.at] === "MORE"
        ? `  Enter to ${st.expanded ? "collapse" : "expand"} · Esc to cancel`
        : "  s to use this session only · Enter to save · Esc to cancel";
    return ["  Select model", ...lines.slice(start, start + 8), footer].join("\n");
  };
  const key = (k) => {
    const all = items();
    if (st.view === "list") {
      if (k === "Down") st.at = (st.at + 1) % all.length;
      else if (k === "Up") st.at = (st.at - 1 + all.length) % all.length;
      else if (k === "Enter") {
        if (all[st.at] === "MORE") st.expanded = !st.expanded;
        else {
          st.saved.push(all[st.at]);
          st.view = "input";
        }
      } else if (k === "s" && all[st.at] !== "MORE") {
        st.confirm = all[st.at];
        st.view = "confirm";
      } else if (k === "Escape") st.view = "input";
    } else if (st.view === "confirm" && k === "Enter") {
      st.said.push(`Set model to ${st.confirm} for this session only`);
      st.view = "input";
    } else if (st.view === "input" && k === "Enter" && st.input === "/model") {
      st.input = "";
      st.view = "list";
      st.expanded = false;
      st.at = 0;
    }
  };
  return { st, render, key };
}

function withFake(t, claude) {
  const bridge = require("../lib/tmux-bridge");
  const screen = require("../lib/claude-screen");
  const proc = require("../lib/session-process");
  const orig = {
    send: bridge.send,
    capture: bridge.capture,
    captureStyled: bridge.captureStyled,
    inMode: bridge.inMode,
    pressSessionOnly: bridge.pressSessionOnly,
    readInput: screen.readInput,
    inputHolds: screen.inputHolds,
    liveSessions: proc.liveSessions,
  };
  t.after(() => {
    Object.assign(bridge, {
      send: orig.send,
      capture: orig.capture,
      captureStyled: orig.captureStyled,
      inMode: orig.inMode,
      pressSessionOnly: orig.pressSessionOnly,
    });
    Object.assign(screen, { readInput: orig.readInput, inputHolds: orig.inputHolds });
    proc.liveSessions = orig.liveSessions;
  });
  bridge.send = async (_pane, { text, keys }) => {
    if (text) claude.st.input = text;
    for (const k of keys || []) claude.key(k);
  };
  bridge.capture = async () => claude.render();
  bridge.captureStyled = async () => claude.render();
  bridge.inMode = async () => false;
  bridge.pressSessionOnly = async () => claude.key("s");
  screen.readInput = () =>
    claude.st.view !== "input"
      ? { state: "none" }
      : claude.st.input
        ? { state: "draft" }
        : { state: "empty" };
  screen.inputHolds = () => claude.st.input === "/model";
  // "shell": the turn is over and a background shell still runs (seen on 2.1.332, 11/29).
  proc.liveSessions = () => [
    { sessionId: "s1", status: "shell", pid: 1, start: "1", startedAt: 0 },
  ];
}

test("an older version is picked under More models with s; Enter only ever expands", async (t) => {
  const claude = fakeClaude();
  withFake(t, claude);
  const said = await m.switchModel("s1", "%1", "claude-sonnet-5");
  assert.equal(said, "Set model to Sonnet 5 for this session only");
  assert.deepEqual(claude.st.saved, []);
});

test("the newest of a family is picked while a background shell runs, nothing saved", async (t) => {
  const claude = fakeClaude();
  withFake(t, claude);
  assert.equal(
    await m.switchModel("s1", "%1", "haiku"),
    "Set model to Haiku 5.5 for this session only"
  );
  assert.equal(
    await m.switchModel("s1", "%1", "claude-opus-4-6"),
    "Set model to Opus 4.6 for this session only"
  );
  assert.deepEqual(claude.st.saved, []);
});
