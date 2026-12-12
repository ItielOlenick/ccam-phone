/**
 * @file scheduled-jobs.test.js
 * @description Tests for scheduled jobs: time parsing over both clock changes, reading Claude's input
 * line from captured screens, the guarded state changes, the runner (with a fake tmux), and the
 * HTTP routes with and without the token.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-jobs-"));
process.env.DASHBOARD_DB_PATH = path.join(TMP, "dashboard.db");
process.env.CCAM_JOBS_DIR = path.join(TMP, "jobs");
process.env.CCAM_PRESENCE_FILE = path.join(TMP, "presence.json");
process.env.CCAM_TMUX_RESTORE = "";
process.env.CCAM_HOME_ZONE = "Europe/Paris";
process.env.CCAM_HOME_ZONE_LABEL = "Paris";
process.env.CLAUDE_HOME = path.join(TMP, "claude");

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { db } = require("../db");
const { createJobStore, attention, onReply } = require("../lib/job-store");
const { parseWhen, showWhen } = require("../lib/job-time");
const { readInput, inputHolds } = require("../lib/claude-screen");
const { namesSession } = require("../lib/session-process");
const { createJobRunner, jobLine, jobFile } = require("../job-runner");

const T0 = Date.parse("2026-11-24T02:00:00.000Z");
const MIN = 60_000;
const SID = "11111111-2222-3333-4444-555555555555";
const RULE = "\x1b[38;5;244m" + "─".repeat(60);
const FOOT =
  "\x1b[39m  \x1b[38;5;211m⏵⏵ bypass permissions on\x1b[38;5;246m (shift+tab to cycle)\x1b[39m";
const box = (inner) => `\x1b[1mhello\x1b[0m\n${RULE}\n\x1b[39m${inner}\n${RULE}\n${FOOT}\n`;
const SUGGEST = '❯ \x1b[2mTry "how do I log an error?"\x1b[0m';

after(() => {
  db.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe("times", () => {
  const at = (s) => new Date(parseWhen(s, T0)).toISOString();
  test("reads ET, the home zone, UTC, offsets and 12-hour times", () => {
    for (const s of [
      "2026-11-24 21:07 ET",
      "2026-11-24 9:07 PM ET",
      "2026-11-24 21:07 EST",
      "2026-11-25 03:07 Paris",
      "2026-11-25 03:07 Europe/Paris",
      "2026-11-25T02:07Z",
      "2026-11-25 02:07 UTC",
      "2026-11-25T04:07+02:00",
      "2026-11-24 21:07 America/New_York",
    ])
      assert.equal(at(s), "2026-11-25T02:07:00.000Z", s);
    assert.equal(at("+10m"), "2026-11-24T02:10:00.000Z");
  });
  test("follows both daylight saving changes", () => {
    assert.equal(at("2026-11-01 00:59 ET"), "2026-11-01T04:59:00.000Z");
    assert.equal(at("2026-11-01 02:00 ET"), "2026-11-01T07:00:00.000Z");
    assert.equal(at("2027-03-14 01:59 ET"), "2027-03-14T06:59:00.000Z");
    assert.equal(at("2027-03-14 03:00 ET"), "2027-03-14T07:00:00.000Z");
    assert.equal(at("2026-10-25 03:00 Paris"), "2026-10-25T02:00:00.000Z");
    assert.equal(at("2027-03-28 03:00 Paris"), "2027-03-28T01:00:00.000Z");
    // Between the two countries' changes the gap is 6 hours, not 7.
    assert.equal(
      showWhen(Date.parse("2026-10-28T01:00:00Z")),
      "Wed 10/28 02:00 Paris (Tue 10/27 9:00 PM ET)"
    );
    assert.equal(
      showWhen(Date.parse("2026-11-25T02:07:00Z")),
      "Wed 11/25 03:07 Paris (Tue 11/24 9:07 PM ET)"
    );
  });
  test("refuses times that do not exist, happen twice, or have no zone", () => {
    assert.throws(() => at("2027-03-14 02:30 ET"), /does not exist/);
    assert.throws(() => at("2027-03-28 02:30 Paris"), /does not exist/);
    assert.throws(() => at("2026-11-01 01:30 ET"), /happens twice.*05:30Z or .*06:30Z/);
    assert.throws(() => at("2026-10-25 02:30 Paris"), /happens twice/);
    assert.throws(() => at("2026-11-24 21:07"), /no time zone/);
    assert.throws(() => at("2026-11-24 21:07 EDT"), /not in effect/);
    assert.throws(() => at("2026-11-24 21:07 IST"), /unknown time zone/);
    assert.throws(() => at("2026-02-30 10:00 ET"), /not a real date/);
    assert.throws(() => at("2026-11-24 25:00 ET"), /not a real date/);
    assert.throws(() => at("tonight"), /can't read/);
  });
});

describe("input line", () => {
  test("a suggestion is empty, a draft is not", () => {
    assert.equal(readInput(box(SUGGEST)).state, "empty");
    assert.equal(readInput(box("❯ ")).state, "empty");
    assert.deepEqual(readInput(box("❯ hello draft")), { state: "draft", text: "hello draft" });
    assert.equal(readInput(box("❯ x")).state, "draft");
    assert.equal(readInput(box("❯ line one\n  two")).state, "draft");
    assert.equal(readInput(box("❯ /mod\x1b[2mel\x1b[0m")).state, "draft");
    assert.equal(readInput(box("❯ \n  ")).state, "draft");
  });
  test("an extended color is not read as dim", () => {
    assert.equal(readInput(box("❯ \x1b[38;2;10;20;30mreal\x1b[39m")).state, "draft");
    assert.equal(readInput(box("❯ \x1b[38;5;2mreal\x1b[39m")).state, "draft");
  });
  test("shell mode, menus and other screens are not an input", () => {
    assert.equal(readInput(box("! \x1b[2mTry\x1b[0m")).state, "none");
    assert.equal(readInput("plain shell\n$ ").state, "none");
    assert.equal(readInput("").state, "none");
    assert.notEqual(
      readInput(`${RULE}\n\x1b[39mAllow?\n❯ 1. Yes\n  2. No\n${RULE}\nEsc to cancel\n`).state,
      "empty"
    );
    assert.equal(readInput(`${RULE}\n❯ 1. Yes\n${RULE}\nEnter to select\n`).state, "none");
  });
  test("recognizes its own wrapped line only when nothing was added", () => {
    const text = "<scheduled-job id=1>Read the file and do it.</scheduled-job>";
    assert.ok(
      inputHolds(box("❯ <scheduled-job id=1>Read the\n  file and do it.</scheduled-job>"), text)
    );
    assert.ok(
      !inputHolds(box("❯ hi <scheduled-job id=1>Read the file and do it.</scheduled-job>"), text)
    );
    assert.ok(!inputHolds(box(SUGGEST), text));
  });
});

describe("session processes", () => {
  test("a command line names the session it starts or resumes", () => {
    assert.ok(namesSession(["claude", "--resume", SID], SID));
    assert.ok(namesSession(["/home/x/.local/bin/claude", "--session-id", SID], SID));
    assert.ok(
      namesSession(["zsh", "-ic", `cd /x && claude --yes --resume ${SID}; exec zsh -i`], SID)
    );
    assert.ok(!namesSession(["tail", "-f", `${SID}.jsonl`], SID));
    assert.ok(!namesSession(["zsh", "-c", `grep ${SID} file`], SID));
    assert.ok(!namesSession(["claude", "--resume", "other-id-000"], SID));
  });
});

/** A fake tmux with one Claude session in a pane. */
function world(over = {}) {
  const w = {
    now: T0,
    live: [{ pid: 10, start: "1", sessionId: SID, status: "idle" }],
    pane: "%1",
    input: "",
    suggestion: true,
    sent: [],
    spawned: [],
    question: null,
    mode: false,
    extra: "",
    processFor: false,
    transcript: "/t.jsonl",
    home: os.tmpdir(),
    server: true,
    ...over,
  };
  const bridge = {
    serverRunning: async () => w.server,
    execScoped: async () => {},
    findPane: async () => w.pane,
    inMode: async () => w.mode,
    onScreen: async () => w.onScreen ?? false,
    capture: async () => w.plain ?? "",
    captureStyled: async () =>
      w.screen ??
      (w.provider === "codex"
        ? // Codex's input: a bold "›", a dim placeholder when empty, a blank line, its status line.
          `\x1b[1m›\x1b[0m ${w.input || "\x1b[2mAsk Codex to do anything\x1b[0m"}\n\n  GPT-6.1-Sol high · /x\n`
        : box(w.input ? `❯ ${w.input}` : w.suggestion ? SUGGEST : "❯ ")),
    send: async (_p, { text, submit, keys = [] }) => {
      if (text) {
        assert.equal(submit, false);
        w.input += w.extra + text;
      }
      for (const k of keys)
        if (k === "Escape") w.escaped = true;
        else if (k === "Enter") {
          if (w.input === "/exit") {
            w.exits = (w.exits || 0) + 1;
            w.input = "";
            if (w.exitWorks !== false) w.live.length = 0;
            continue;
          }
          w.sent.push(w.input);
          w.input = "";
          w.live.forEach((l) => (l.status = "busy"));
        }
    },
    spawnAgent: async (o) => {
      w.spawned.push(o);
      return { pane: "%9", sessionId: o.resumeSessionId || "99999999-0000-0000-0000-000000000000" };
    },
  };
  const proc = {
    providerOf: () => w.provider || "claude",
    liveSessions: () => w.live,
    hasProcessFor: () => w.processFor,
    transcriptFile: () => w.transcript,
    homeFolder: () => w.home,
    transcriptHas: () => true,
    processToken: () => "boot:1:1",
    tokenAlive: (t) => t === "boot:1:1" || t === "boot:2:2",
  };
  w.runner = (o = {}) =>
    createJobRunner({
      db,
      bridge,
      proc,
      liveIds: () => new Set(w.live.map((l) => l.sessionId)),
      pendingQuestion: () => w.question,
      now: () => w.now,
      grace: 0,
      pause: async () => {},
      owner: "boot:1:1",
      background: { items: () => w.background ?? [] },
      personWrote: () => w.wrote ?? false,
      ...o,
    });
  w.store = createJobStore(db, () => w.now);
  w.add = (o = {}) =>
    w.store.add({
      title: "t",
      prompt: "do it",
      due: T0,
      windowEnd: T0 + 30 * MIN,
      session_id: SID,
      created_by: "user",
      ...o,
    });
  return w;
}

describe("runner", () => {
  beforeEach(() => db.exec("DELETE FROM scheduled_jobs"));
  const state = (w, j) => w.store.get(j.id).state;

  test("types one line into an idle session, once", async () => {
    const w = world();
    const j = w.add({ authorized_by: "yes release it" });
    const r = w.runner();
    await r.tick();
    w.live[0].status = "idle";
    await r.tick();
    assert.equal(w.sent.length, 1);
    assert.equal(w.sent[0], jobLine(w.store.get(j.id)));
    assert.ok(!w.sent[0].includes("\n"));
    assert.equal(state(w, j), "delivered");
    const file = path.join(process.env.CCAM_JOBS_DIR, `${j.id}.md`);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.match(fs.readFileSync(file, "utf8"), /> yes release it[\s\S]*do it/);
  });

  test("is not started before its time", async () => {
    const w = world({ now: T0 - MIN });
    const j = w.add();
    await w.runner().tick();
    assert.equal(w.sent.length, 0);
    assert.equal(state(w, j), "pending");
  });

  for (const [name, set, clear] of [
    ["busy", (w) => (w.live[0].status = "busy"), (w) => (w.live[0].status = "idle")],
    ["waiting", (w) => (w.live[0].status = "waiting"), (w) => (w.live[0].status = "idle")],
    ["question", (w) => (w.question = {}), (w) => (w.question = null)],
    ["copy mode", (w) => (w.mode = true), (w) => (w.mode = false)],
    ["no input on screen", (w) => (w.screen = "menu"), (w) => (w.screen = undefined)],
  ])
    test(`waits while: ${name}, then delivers`, async () => {
      const w = world();
      const j = w.add();
      const r = w.runner();
      set(w);
      await r.tick();
      await r.tick();
      assert.equal(w.sent.length, 0);
      assert.equal(state(w, j), "pending");
      assert.ok(w.store.get(j.id).wait_reason);
      clear(w);
      await r.tick();
      assert.equal(w.sent.length, 1);
      assert.equal(state(w, j), "delivered");
    });

  test("delivers while a background shell runs after the turn (Claude status shell)", async () => {
    const w = world();
    w.live[0].status = "shell";
    const j = w.add();
    await w.runner().tick();
    assert.equal(w.sent.length, 1);
    assert.equal(state(w, j), "delivered");
  });

  test("never touches a draft", async () => {
    const w = world({ input: "my half written" });
    const j = w.add();
    await w.runner().tick();
    assert.equal(w.input, "my half written");
    assert.equal(w.sent.length, 0);
    assert.equal(w.store.get(j.id).wait_reason, "there is a draft in its input");
  });

  test("presses no Enter when someone typed at the same moment", async () => {
    const w = world({ extra: "oops" });
    const j = w.add();
    await w.runner().tick();
    assert.equal(w.sent.length, 0);
    assert.equal(state(w, j), "failed");
  });

  test("resumes an ended session once, without the summary question", async () => {
    const w = world({ live: [], pane: null });
    const j = w.add();
    const r = w.runner();
    await r.tick();
    await r.tick();
    assert.equal(w.spawned.length, 1);
    assert.equal(w.spawned[0].resumeSessionId, SID);
    assert.ok(w.spawned[0].env.CLAUDE_CODE_RESUME_THRESHOLD_MINUTES);
    assert.equal(state(w, j), "delivered");
  });

  test("types one line into an idle Codex session, reading Codex's input", async () => {
    const w = world({ provider: "codex" });
    const j = w.add();
    await w.runner().tick();
    assert.equal(w.sent.length, 1);
    assert.equal(w.sent[0], jobLine(w.store.get(j.id)));
    assert.equal(state(w, j), "delivered");
  });

  test("never types over a draft in a Codex session", async () => {
    const w = world({ provider: "codex", input: "half a thought" });
    const j = w.add();
    await w.runner().tick();
    assert.equal(w.sent.length, 0);
    assert.equal(state(w, j), "pending");
    assert.match(w.store.get(j.id).wait_reason, /draft/);
  });

  test("resumes an ended Codex session with Codex", async () => {
    const w = world({ provider: "codex", live: [], pane: null });
    const j = w.add();
    await w.runner().tick();
    assert.equal(w.spawned.length, 1);
    assert.equal(w.spawned[0].provider, "codex");
    assert.equal(w.spawned[0].resumeSessionId, SID);
    assert.equal(state(w, j), "delivered");
  });

  for (const [name, over] of [
    ["live outside tmux", { pane: null }],
    ["being restored", { pane: null, live: [], processFor: true }],
    ["starting in its pane", { live: [] }],
  ])
    test(`does not resume a session that is ${name}`, async () => {
      const w = world(over);
      const j = w.add();
      const r = w.runner();
      await r.tick();
      assert.equal(w.spawned.length + w.sent.length, 0);
      w.now = T0 + 31 * MIN;
      await r.tick();
      assert.equal(w.spawned.length + w.sent.length, 0);
      assert.equal(state(w, j), "missed");
      assert.ok(attention(w.store.get(j.id), undefined, w.now).text.includes("not started"));
    });

  test("starts a new session", async () => {
    const w = world();
    const j = w.add({ session_id: null, cwd: os.tmpdir() });
    await w.runner().tick();
    assert.equal(w.spawned[0].cwd, os.tmpdir());
    assert.equal(w.store.get(j.id).ran_session_id, "99999999-0000-0000-0000-000000000000");
  });

  test("a new session is not started when its folder is gone", async () => {
    const w = world();
    const dir = fs.mkdtempSync(path.join(TMP, "worktree-"));
    const j = w.add({ session_id: null, cwd: dir });
    fs.rmdirSync(dir);
    await w.runner().tick();
    assert.equal(w.spawned.length, 0);
    assert.equal(state(w, j), "failed");
    assert.match(w.store.get(j.id).result, /folder is missing/);
  });

  test("an ended session is not resumed when its folder is gone", async () => {
    const w = world({ live: [], pane: null, home: "/no/such/worktree" });
    const j = w.add();
    await w.runner().tick();
    assert.equal(w.spawned.length, 0);
    assert.match(w.store.get(j.id).result, /folder is missing/);
  });

  test("a window that passed while the service was down is missed, never run", async () => {
    const w = world({ now: T0 + 31 * MIN });
    const j = w.add();
    await w.runner().tick();
    assert.equal(w.sent.length, 0);
    assert.equal(state(w, j), "missed");
  });

  test("killed between claim and delivery: failed, never run again", async () => {
    const w = world();
    const j = w.add();
    assert.ok(w.store.claim(j.id, "boot:77:1"));
    const r = w.runner();
    await r.tick();
    await r.tick();
    assert.equal(w.sent.length, 0);
    assert.equal(state(w, j), "failed");
    assert.match(w.store.get(j.id).result, /check whether it ran/);
    // The agent did run after all: its report is kept.
    assert.ok(w.store.note(j.id, "done reported later: ok"));
    assert.match(w.store.get(j.id).result, /reported later/);
  });

  test("another service's claim is left alone while that service lives", async () => {
    const w = world();
    const j = w.add();
    assert.ok(w.store.claim(j.id, "boot:2:2"));
    await w.runner().tick();
    assert.equal(state(w, j), "claimed");
    assert.equal(w.sent.length, 0);
  });

  test("two runners and overlapping ticks deliver once", async () => {
    const w = world();
    const j = w.add();
    const a = w.runner();
    const b = w.runner({ owner: "boot:2:2" });
    await Promise.all([a.tick(), b.tick(), a.tick(), b.tick()]);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(w.sent.length, 1);
    assert.equal(w.store.events(j.id).filter((e) => e.event === "delivered").length, 1);
  });

  test("two jobs for one session don't land together", async () => {
    const w = world();
    w.add();
    const second = w.add();
    const r = w.runner();
    await r.tick();
    w.live[0].status = "idle";
    await r.tick();
    assert.equal(w.sent.length, 1);
    w.now += 61_000;
    await r.tick();
    assert.equal(w.sent.length, 2);
    assert.equal(state(w, second), "delivered");
  });

  test("cancel and edit racing the claim: one outcome", async () => {
    const w = world();
    const j = w.add();
    const r = w.runner({
      afterClaim: async () => {
        assert.equal(w.store.cancel(j.id, "user"), false);
        assert.equal(w.store.edit(j.id, { title: "x" }, "user"), false);
        assert.equal(w.store.runNow(j.id, MIN, "user"), false);
      },
    });
    await r.tick();
    assert.equal(w.sent.length, 1);
    const k = w.add({ session_id: null, cwd: os.tmpdir() });
    assert.ok(w.store.cancel(k.id, "user"));
    assert.equal(w.store.claim(k.id, "boot:1:1"), false);
    await r.tick();
    assert.equal(w.spawned.length, 0);
  });

  test("run now goes through the same claim and keeps a 30 minute window", async () => {
    const w = world();
    const j = w.add({ due: T0 + 600 * MIN, windowEnd: T0 + 900 * MIN });
    const r = w.runner();
    await r.tick();
    assert.equal(w.sent.length, 0);
    assert.ok(w.store.runNow(j.id, 30 * MIN, "user"));
    assert.equal(Date.parse(w.store.get(j.id).window_end), T0 + 30 * MIN);
    await r.tick();
    assert.equal(w.sent.length, 1);
  });

  test("after /clear it holds for the user, who can pick either conversation", async () => {
    const NEW = "22222222-2222-3333-4444-555555555555";
    const w = world();
    const j = w.add({ due: T0 + 5 * MIN, windowEnd: T0 + 30 * MIN });
    const r = w.runner();
    await r.tick();
    w.live[0].sessionId = NEW;
    w.pane = null;
    await r.tick();
    assert.equal(attention(w.store.get(j.id), undefined, w.now).kind, "moved");
    w.live = []; // even when that window is closed later
    w.now = T0 + 6 * MIN;
    await r.tick();
    assert.equal(w.spawned.length, 0);
    assert.ok(w.store.keepOld(j.id, "user"));
    await r.tick();
    assert.equal(w.spawned[0].resumeSessionId, SID);

    const k = w.add();
    w.store.setMoved(k.id, NEW);
    assert.ok(w.store.edit(k.id, { session_id: NEW }, "user"));
    assert.equal(w.store.get(k.id).moved_to, null);
  });

  test("states only change along the allowed paths", () => {
    const w = world();
    const j = w.add();
    assert.equal(w.store.close(j.id, "done", "x", "user"), false);
    assert.equal(w.store.delivered(j.id, "boot:1:1", SID, ""), false);
    assert.ok(w.store.claim(j.id, "boot:1:1"));
    assert.equal(w.store.release(j.id, "boot:2:2", "not mine"), false);
    assert.ok(w.store.delivered(j.id, "boot:1:1", SID, ""));
    assert.equal(w.store.release(j.id, "boot:1:1", "no"), false);
    assert.equal(w.store.cancel(j.id, "user"), false);
    assert.ok(w.store.close(j.id, "done", "ok", SID));
    assert.equal(w.store.close(j.id, "failed", "no", SID), false);
  });

  test("no result yet: shown after the session stops or after 2 hours, never rerun", async () => {
    const w = world();
    const j = w.add();
    const r = w.runner();
    await r.tick();
    const job = w.store.get(j.id);
    assert.equal(attention(job, { status: "active", awaiting_reason: null }, w.now), null);
    const stop = {
      status: "active",
      awaiting_reason: "stop",
      awaiting_input_since: new Date(w.now + MIN).toISOString(),
    };
    assert.equal(attention(job, stop, w.now + MIN).kind, "no_result");
    assert.equal(attention(job, undefined, w.now + 121 * MIN).kind, "no_result");
    w.live[0].status = "idle";
    w.now += 121 * MIN;
    await r.tick();
    assert.equal(w.sent.length, 1);
    assert.ok(w.store.dismiss(j.id));
    assert.equal(attention(w.store.get(j.id), stop, w.now), null);
  });

  test("the job file tells the agent how to check and close it", () => {
    const w = world();
    const f = jobFile(w.add({ created_by: SID }));
    assert.match(f, /ccam-job done \d+/);
    assert.match(f, /past the end of the window/);
    assert.match(f, /session 11111111/);
  });
});

describe("jobs that come after others, and notes", () => {
  beforeEach(() => db.exec("DELETE FROM scheduled_jobs"));
  const OTHER = "22222222-2222-3333-4444-555555555555";

  test("waits for the earlier job, even when its own session is idle, then starts", async () => {
    const w = world();
    const a = w.add({ title: "G10" });
    const b = w.add({ title: "G14", due: T0 + MIN, windowEnd: T0 + 300 * MIN, after: [a.id] });
    const r = w.runner();
    await r.tick();
    assert.equal(w.store.get(a.id).state, "delivered");
    // G10 stops its turn to wait for a worker: the session looks idle.
    w.live[0].status = "idle";
    w.now += 45 * MIN;
    await r.tick();
    assert.equal(w.store.get(b.id).state, "pending");
    assert.match(w.store.get(b.id).wait_reason, /job \d+ \(G10\) has not finished/);
    // Even a claim that skips that look is refused.
    assert.equal(w.store.claim(b.id, "boot:1:1"), false);
    w.store.close(a.id, "done", "six migrations live", SID);
    await r.tick();
    assert.equal(w.store.get(b.id).state, "delivered");
    const f = fs.readFileSync(path.join(process.env.CCAM_JOBS_DIR, `${b.id}.md`), "utf8");
    assert.match(f, /Job \d+ \(G10\): done\. six migrations live/);
    assert.equal(w.sent.length, 2);
  });

  test("without --after the second job does start in that gap", async () => {
    const w = world();
    w.add({ title: "G10" });
    const b = w.add({ title: "G14", due: T0 + MIN, windowEnd: T0 + 300 * MIN });
    const r = w.runner();
    await r.tick();
    w.live[0].status = "idle";
    w.now += 45 * MIN;
    await r.tick();
    assert.equal(w.store.get(b.id).state, "delivered");
  });

  test("a new-session job waits too", async () => {
    const w = world({ live: [], pane: null });
    const a = w.add({ session_id: null, cwd: os.tmpdir() });
    const b = w.add({ session_id: null, cwd: os.tmpdir(), after: [a.id] });
    const r = w.runner();
    await r.tick();
    await r.tick();
    assert.equal(w.spawned.length, 1);
    assert.equal(w.store.get(b.id).state, "pending");
  });

  test("a reported failure lets it start; a crash only once reported or dismissed", async () => {
    for (const [end, over] of [
      [(w, a) => w.store.close(a.id, "failed", "undone", SID), true],
      [(w, a) => w.store.claimFailed(a.id, "x", "crash"), false],
    ]) {
      const w = world();
      const a = w.add();
      const b = w.add({ after: [a.id] });
      w.store.claim(a.id, "x");
      if (over) w.store.delivered(a.id, "x", SID, "");
      end(w, a);
      assert.equal(w.store.get(a.id).state, "failed");
      assert.equal(w.store.after(w.store.get(b.id))[0].over, over);
      db.exec("DELETE FROM scheduled_jobs");
    }
    for (const fix of [
      (w, a) => w.store.dismiss(a.id),
      (w, a) => w.store.note(a.id, "done reported later: it ran"),
    ]) {
      const w = world({ session_id: OTHER });
      const a = w.add({ session_id: OTHER });
      const b = w.add({ after: [a.id] });
      w.store.claim(a.id, "x");
      w.store.claimFailed(a.id, "x", "crash");
      const r = w.runner();
      await r.tick();
      assert.match(w.store.get(b.id).wait_reason, /may have run: check it/);
      assert.equal(w.store.claim(b.id, "x"), false);
      fix(w, a);
      assert.equal(w.store.after(w.store.get(b.id))[0].over, true);
      db.exec("DELETE FROM scheduled_jobs");
    }
  });

  test("a dismissed job without a result still holds the next one", () => {
    const w = world();
    const a = w.add();
    const b = w.add({ session_id: OTHER, after: [a.id] });
    w.store.claim(a.id, "x");
    w.store.delivered(a.id, "x", SID, "");
    w.store.dismiss(a.id);
    assert.equal(w.store.claim(b.id, "x"), false);
  });

  test("cancelled and missed earlier jobs are over; past its window it is missed, saying why", async () => {
    const w = world();
    const a = w.add({ session_id: OTHER });
    const b = w.add({ after: [a.id] });
    w.store.claim(a.id, "boot:1:1");
    w.store.delivered(a.id, "boot:1:1", OTHER, "");
    const r = w.runner();
    await r.tick();
    w.now += 31 * MIN;
    await r.tick();
    assert.equal(w.store.get(b.id).state, "missed");
    assert.match(w.store.get(b.id).result, /has not finished/);
    const c = w.add({ due: w.now, windowEnd: w.now + MIN, after: [b.id] });
    assert.equal(w.store.after(c)[0].over, true);
    assert.ok(w.store.cancel(c.id, "user"));
    const d = w.add({ due: w.now, windowEnd: w.now + MIN, after: [c.id] });
    assert.equal(w.store.after(d)[0].over, true);
  });

  test("Run now stops waiting for others", async () => {
    const w = world();
    const a = w.add({ session_id: OTHER, due: T0 + MIN });
    const b = w.add({ after: [a.id] });
    assert.ok(w.store.runNow(b.id, 30 * MIN, "user"));
    await w.runner().tick();
    assert.equal(w.store.get(b.id).state, "delivered");
  });

  test("notes: only while it runs, kept in the log, and they quiet 'no result' for 20 minutes", async () => {
    const w = world();
    const j = w.add();
    assert.equal(w.store.progress(j.id, "x", SID), false);
    await w.runner().tick();
    w.now += MIN;
    const stopped = {
      status: "active",
      awaiting_reason: "stop",
      awaiting_input_since: new Date(w.now + MIN).toISOString(),
    };
    assert.equal(attention(w.store.get(j.id), stopped, w.now).kind, "no_result");
    assert.ok(w.store.progress(j.id, "step 3 of 7: migrations in", SID));
    assert.equal(attention(w.store.get(j.id), stopped, w.now + 19 * MIN), null);
    assert.equal(attention(w.store.get(j.id), stopped, w.now + 21 * MIN).kind, "no_result");
    // A long run that keeps reporting is not called silent 2 hours after its start.
    const busy = { status: "active", awaiting_reason: null };
    assert.equal(attention(w.store.get(j.id), busy, w.now + 119.5 * MIN), null);
    assert.match(attention(w.store.get(j.id), busy, w.now + 121 * MIN).text, /No word/);
    assert.ok(w.store.progress(j.id, "step 4", SID));
    assert.deepEqual(
      w.store
        .events(j.id)
        .filter((e) => e.event === "note")
        .map((e) => e.detail.split(" (by")[0]),
      ["step 3 of 7: migrations in", "step 4"]
    );
    assert.ok(w.store.close(j.id, "done", "ok", SID));
    assert.equal(w.store.progress(j.id, "late", SID), false);
  });

  test("the job file says what it is about, what to read and how to report", () => {
    const w = world();
    const f = jobFile(
      w.add({
        about: "Renames the columns.",
        ticket: "ABC-1025",
        files: ["/a/tasks.md"],
        prod: true,
      })
    );
    assert.match(f, /Renames the columns\.[\s\S]*Touches production[\s\S]*ABC-1025/);
    assert.match(f, /## Read first\n\n- \/a\/tasks\.md/);
    assert.match(f, /ccam-job note \d+/);
  });

  test("an older database gets the new columns and keeps its jobs", () => {
    const Database = db.constructor;
    const old = new Database(":memory:");
    old.exec(`CREATE TABLE scheduled_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL,
      session_id TEXT, cwd TEXT, prompt TEXT NOT NULL, due_at TEXT NOT NULL, window_start TEXT NOT NULL,
      window_end TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', created_by TEXT NOT NULL,
      created_at TEXT NOT NULL, finished_at TEXT, dismissed_at TEXT, ran_session_id TEXT,
      started_at TEXT, result TEXT);
      INSERT INTO scheduled_jobs (title, prompt, due_at, window_start, window_end, state, created_by,
        created_at) VALUES ('old','p','a','a','b','done','user','a')`);
    const { migrate } = require("../lib/job-store");
    migrate(old);
    migrate(old);
    const row = createJobStore(old).get(1);
    assert.equal(row.title, "old");
    assert.equal(row.prod, 0);
    assert.deepEqual(createJobStore(old).after(row), []);
    old.close();
  });
});

describe("questions, corrections, as soon as, and changes", () => {
  beforeEach(() => db.exec("DELETE FROM scheduled_jobs"));
  const OTHER = "22222222-2222-3333-4444-555555555555";
  /** A job that was started. */
  const ran = (w, o) => {
    const j = w.add(o);
    assert.ok(w.store.claim(j.id, "x"));
    assert.ok(w.store.delivered(j.id, "x", SID, ""));
    return j;
  };
  const kind = (w, j, now = w.now) => {
    const row = w.store.get(j.id);
    return attention(row, undefined, now, w.store.heldWhy(row))?.kind ?? null;
  };
  const file = (j) => fs.readFileSync(path.join(process.env.CCAM_JOBS_DIR, `${j.id}.md`), "utf8");

  test("done with a question: needs the user, the next job starts and reads it", async () => {
    const w = world();
    const a = ran(w, { title: "ABC-892" });
    const b = w.add({ after: [a.id], due: T0 + MIN });
    w.now += 2 * MIN;
    assert.ok(w.store.close(a.id, "done", "live", SID, "Close the ticket?"));
    assert.deepEqual(attention(w.store.get(a.id), undefined, w.now), {
      kind: "question",
      text: "Close the ticket?",
    });
    // Also days later, when a plain done job is no longer listed.
    const c = ran(w, { session_id: OTHER });
    w.store.close(c.id, "done", "plain", SID);
    assert.equal(kind(w, c), null);
    const later = createJobStore(db, () => T0 + 72 * 60 * MIN).list();
    assert.ok(later.some((j) => j.id === a.id));
    assert.ok(!later.some((j) => j.id === c.id));
    assert.equal(w.store.after(w.store.get(b.id))[0].over, true);
    await w.runner().tick();
    assert.equal(w.store.get(b.id).state, "delivered");
    assert.match(file(b), /ABC-892\): done\. live\n.*Close the ticket\? The user has not answered/);
  });

  test("a question closes on dismiss or on an answer, which stays", () => {
    const w = world();
    const a = ran(w);
    w.store.close(a.id, "done", "ok", SID, "Which one?");
    assert.ok(w.store.dismiss(a.id));
    assert.equal(kind(w, a), null);
    assert.equal(w.store.dismiss(a.id), false);
    // The answer can still be recorded after that.
    assert.ok(w.store.answered(a.id, "the first", SID));
    w.now += MIN;
    const b = ran(w);
    w.store.close(b.id, "failed", "undone", SID, "Try again?");
    assert.equal(kind(w, b), "question");
    assert.ok(w.store.answered(b.id, "no, leave it", SID));
    assert.equal(kind(w, b), null);
    assert.equal(w.store.answered(b.id, "again", SID), false);
    assert.ok(
      w.store.events(b.id).some((e) => e.event === "answered" && /leave it/.test(e.detail))
    );
    const c = w.add({ after: [a.id, b.id] });
    const f = jobFile(c, w.store.after(c));
    assert.match(f, /Which one\? The user's answer.*the first/);
    assert.match(f, /Try again\? The user's answer.*no, leave it/);
    // A plain done can't be dismissed or answered, as before.
    w.now += MIN;
    const d = ran(w);
    w.store.close(d.id, "done", "ok", SID);
    assert.equal(w.store.dismiss(d.id), false);
    assert.equal(w.store.answered(d.id, "x", SID), false);
  });

  test("a question shows even if the job was dismissed while it ran, or had crashed", () => {
    const w = world();
    const a = ran(w);
    assert.ok(w.store.dismiss(a.id));
    w.store.close(a.id, "done", "ok", SID, "And now?");
    assert.equal(kind(w, a), "question");
    w.now += MIN;
    const b = w.add();
    w.store.claim(b.id, "x");
    w.store.claimFailed(b.id, "x", "crash");
    w.store.dismiss(b.id);
    assert.ok(w.store.note(b.id, "done reported later: ok", "Check it?"));
    assert.equal(kind(w, b), "question");
    w.store.answered(b.id, "fine", SID);
    // Another report without a question keeps the answer.
    w.store.note(b.id, "more");
    assert.equal(w.store.get(b.id).answer, "fine");
  });

  test("revise changes only the words of a started job, and keeps the old ones", () => {
    const w = world();
    const p = w.add({ title: "six", about: "six payments", prod: true, authorized_by: "go" });
    assert.equal(w.store.revise(p.id, { title: "eight" }, SID, "why"), false);
    w.store.claim(p.id, "x");
    assert.equal(w.store.revise(p.id, { title: "eight" }, SID, "why"), false);
    w.store.delivered(p.id, "x", SID, "");
    const before = w.store.get(p.id);
    assert.ok(
      w.store.revise(
        p.id,
        { about: "eight payments", prompt: "x", prod: 0, due_at: "x", authorized_by: "x" },
        SID,
        "the user answered"
      )
    );
    w.store.close(p.id, "done", "ok", SID);
    assert.ok(w.store.revise(p.id, { title: "eight" }, SID, "title too"));
    const row = w.store.get(p.id);
    assert.deepEqual([row.title, row.about], ["eight", "eight payments"]);
    for (const k of ["prompt", "prod", "due_at", "window_end", "session_id", "authorized_by"])
      assert.equal(row[k], before[k], k);
    const [one, two] = w.store.changes(p.id);
    assert.deepEqual(one.changes, [{ field: "about", from: "six payments", to: "eight payments" }]);
    assert.deepEqual([one.state, one.why, two.state], ["delivered", "the user answered", "done"]);
    // The session that runs it is not called another one.
    assert.deepEqual([one.own, one.ran], [false, true]);
  });

  /** An earlier job running elsewhere and one that starts as soon as it is over. */
  const chain = (w, o = {}) => {
    const a = ran(w, { title: "G10", session_id: OTHER });
    const b = w.add({ after: [a.id], asap: true, windowEnd: T0 + 300 * MIN, ...o });
    return [a, b];
  };

  test("as soon as: starts within a minute of the earlier job's end, once", async () => {
    const w = world();
    const [a, b] = chain(w);
    const r = w.runner();
    const two = w.runner({ owner: "boot:2:2" });
    w.now += 10 * MIN;
    await r.tick();
    assert.equal(w.store.get(b.id).state, "pending");
    w.store.close(a.id, "done", "early", SID);
    await r.tick();
    // A short pause after the end, in the look and in the claim.
    assert.match(w.store.get(b.id).wait_reason, /ended just now/);
    assert.equal(w.store.claim(b.id, "boot:1:1"), false);
    w.now += 31_000;
    await Promise.all([r.tick(), two.tick(), r.tick(), two.tick()]);
    await new Promise((f) => setTimeout(f, 20));
    assert.equal(w.store.get(b.id).state, "delivered");
    assert.equal(w.sent.length, 1);
    assert.equal(w.store.events(b.id).filter((e) => e.event === "delivered").length, 1);
    assert.match(file(b), /Due: as soon as the earlier jobs below are over/);
  });

  test("as soon as: not before its window, missed past it", async () => {
    const w = world();
    const [a, b] = chain(w, { due: T0 + 60 * MIN, windowEnd: T0 + 90 * MIN });
    const r = w.runner();
    w.store.close(a.id, "done", "early", SID);
    w.now += 59 * MIN;
    await r.tick();
    assert.equal(w.sent.length, 0);
    w.now += MIN;
    await r.tick();
    assert.equal(w.store.get(b.id).state, "delivered");
    db.exec("DELETE FROM scheduled_jobs");
    const v = world();
    const [, d] = chain(v, { windowEnd: T0 + 90 * MIN });
    v.now += 91 * MIN;
    await v.runner().tick();
    assert.equal(v.store.get(d.id).state, "missed");
    assert.equal(v.sent.length, 0);
  });

  test("a failure lets it start, and it is told, unless only-if-done", async () => {
    const w = world();
    const [a, b] = chain(w);
    w.store.close(a.id, "failed", "undone", SID);
    w.now += MIN;
    await w.runner().tick();
    assert.match(file(b), /G10\): failed\. undone/);
    assert.equal(w.store.get(b.id).state, "delivered");
  });

  for (const [how, end] of [
    ["failed", (w, a) => w.store.close(a.id, "failed", "undone", SID)],
    ["cancelled", (w, a) => w.store.cancel(a.id, "user")],
    ["missed", (w, a) => ((w.now = T0 + 31 * MIN), w.store.expire())],
  ])
    test(`only-if-done: held after an earlier job ${how}, says why, then missed`, async () => {
      const w = world();
      const a = how === "failed" ? ran(w, { title: "G10" }) : w.add({ title: "G10" });
      const b = w.add({ after: [a.id], onlyIfDone: true, windowEnd: T0 + 300 * MIN });
      assert.equal(kind(w, b), null);
      end(w, a);
      assert.equal(w.store.get(a.id).state, how);
      w.now += 2 * MIN;
      w.live[0].status = "idle";
      const r = w.runner();
      await r.tick();
      assert.equal(w.store.claim(b.id, "boot:1:1"), false);
      const row = w.store.get(b.id);
      assert.equal(row.state, "pending");
      assert.match(row.wait_reason, new RegExp(`G10\\) ended ${how}`));
      assert.equal(kind(w, b), "held");
      w.now = T0 + 301 * MIN;
      await r.tick();
      assert.match(w.store.get(b.id).result, new RegExp(`G10\\) ended ${how}`));
      assert.equal(kind(w, b), "missed");
      assert.equal(w.sent.length, 0);
    });

  test("only-if-done: the reason is there when the service was down all window", () => {
    const w = world();
    const a = ran(w, { title: "G10" });
    const b = w.add({ after: [a.id], onlyIfDone: true });
    w.store.close(a.id, "failed", "no", SID);
    w.now += 31 * MIN;
    w.store.expire();
    assert.match(w.store.get(b.id).result, /G10\) ended failed/);
  });

  test("only-if-done: starts after a done, also one with a question; Run now lifts it", async () => {
    const w = world();
    const [a, b] = chain(w, { onlyIfDone: true });
    w.store.close(a.id, "done", "ok", SID, "And?");
    w.now += MIN;
    await w.runner().tick();
    assert.equal(w.store.get(b.id).state, "delivered");
    db.exec("DELETE FROM scheduled_jobs");
    const v = world();
    const [c, d] = chain(v, { onlyIfDone: true });
    v.store.close(c.id, "failed", "no", SID);
    v.now += MIN;
    assert.ok(v.store.runNow(d.id, 30 * MIN, "user"));
    await v.runner().tick();
    assert.equal(v.store.get(d.id).state, "delivered");
  });

  test("every change keeps who, why, old and new, and the job file tells its agent", async () => {
    const w = world();
    const a = w.add({ session_id: OTHER, due: T0 + 600 * MIN, windowEnd: T0 + 700 * MIN });
    const j = w.add({ created_by: SID, after: [a.id], windowEnd: T0 + 30 * MIN });
    const end = new Date(T0 + 180 * MIN).toISOString();
    assert.ok(w.store.edit(j.id, { window_end: end, title: "t" }, OTHER, "long release"));
    assert.ok(w.store.edit(j.id, { prompt: "do that" }, SID));
    assert.ok(w.store.edit(j.id, { title: "t" }, SID));
    assert.ok(w.store.runNow(j.id, 30 * MIN, "user"));
    const list = w.store.changes(j.id);
    assert.deepEqual(
      list.map((c) => [c.event, c.by, c.own, c.why]),
      [
        ["edited", OTHER, false, "long release"],
        ["edited", SID, true, null],
        ["run now", "user", false, null],
      ]
    );
    assert.deepEqual(list[0].changes, [
      {
        field: "window end",
        from: showWhen(T0 + 30 * MIN),
        to: showWhen(T0 + 180 * MIN),
      },
    ]);
    assert.deepEqual(list[1].changes, [{ field: "prompt", from: "do it", to: "do that" }]);
    assert.ok(list[2].changes.some((c) => c.field === "after" && c.from === `job ${a.id}`));
    await w.runner().tick();
    const f = file(j);
    assert.match(f, /## Changed since it was scheduled/);
    assert.match(
      f,
      /Changed by another session \(22222222\)\. Why: long release\n  - window end: /
    );
    assert.match(f, /Changed by the session that scheduled it\n  - prompt: do it -> do that/);
    assert.match(f, /\("run now"\) by the user/);
    const k = w.add({ session_id: OTHER });
    assert.doesNotMatch(jobFile(k, [], w.store.changes(k.id)), /Changed since/);
    assert.ok(w.store.cancel(k.id, OTHER, "not needed"));
    assert.equal(w.store.changes(k.id)[0].why, "not needed");
  });

  test("a refused change leaves no entry", () => {
    const w = world();
    const j = ran(w);
    assert.equal(w.store.edit(j.id, { title: "x" }, SID, "y"), false);
    assert.equal(w.store.cancel(j.id, SID, "y"), false);
    assert.equal(w.store.runNow(j.id, MIN, SID), false);
    assert.deepEqual(w.store.changes(j.id), []);
  });

  test("a database from before: no question, no changes, its log still reads", () => {
    const old = new db.constructor(":memory:");
    const { migrate } = require("../lib/job-store");
    migrate(old);
    for (const c of ["question", "answer", "answered_at", "asap", "only_if_done"])
      old.exec(`ALTER TABLE scheduled_jobs DROP COLUMN ${c}`);
    old.exec(`ALTER TABLE scheduled_job_events DROP COLUMN data;
      INSERT INTO scheduled_jobs (title, prompt, due_at, window_start, window_end, state, created_by,
        created_at, finished_at) VALUES ('old','p','a','a','b','done','user','a','a');
      INSERT INTO scheduled_job_events (job_id, at, event, detail)
        VALUES (1, 'a', 'edited', 'due_at by x')`);
    const snapshot = old.prepare("SELECT * FROM scheduled_jobs").get();
    migrate(old);
    const store = createJobStore(old);
    const row = store.get(1);
    for (const [k, v] of Object.entries(snapshot)) assert.equal(row[k], v, k);
    assert.equal(attention(row, undefined, T0, store.heldWhy(row)), null);
    assert.deepEqual(store.changes(1), []);
    assert.equal(store.events(1)[0].detail, "due_at by x");
    assert.deepEqual([row.asap, row.only_if_done, row.question], [0, 0, null]);
    old.close();
  });
});

describe("timers inside sessions", () => {
  const { createTimerReader, cronTime } = require("../lib/session-timers");
  beforeEach(() => db.exec("DELETE FROM scheduled_jobs"));
  const file = path.join(TMP, "timers.jsonl");
  let n = 0;
  const at = (min) => new Date(T0 + min * MIN).toISOString();
  const entry = (o) => fs.appendFileSync(file, JSON.stringify(o) + "\n");
  const call = (name, input, result, min, extra = {}) => {
    const id = `toolu_${++n}`;
    entry({
      type: "assistant",
      timestamp: at(min),
      message: { content: [{ type: "tool_use", id, name, input }] },
      ...extra,
    });
    entry({
      type: "user",
      timestamp: at(min),
      message: { content: [{ type: "tool_result", tool_use_id: id, is_error: result === null }] },
      toolUseResult: result ?? undefined,
      ...extra,
    });
  };
  const create = (id, min, due, o = {}) =>
    call(
      "CronCreate",
      { cron: "7 4 24 11 *", prompt: `prompt of ${id}`, recurring: false },
      { id, recurring: false, nextFireAt: T0 + due * MIN, ...o },
      min
    );
  const reader = () => createTimerReader(() => file);
  beforeEach(() => fs.writeFileSync(file, ""));

  test("set, deleted, fired, failed calls, and only what was added since", () => {
    const r = reader();
    create("aaaa", 1, 120);
    create("bbbb", 2, 60);
    assert.deepEqual(
      r.pending(SID).map((t) => [t.id, t.due, t.prompt]),
      [
        ["bbbb", T0 + 60 * MIN, "prompt of bbbb"],
        ["aaaa", T0 + 120 * MIN, "prompt of aaaa"],
      ]
    );
    call("CronDelete", { id: "aaaa" }, null, 3);
    assert.equal(r.stateOf(SID, "aaaa"), "set");
    call("CronDelete", { id: "aaaa" }, { id: "aaaa" }, 4);
    entry({
      type: "system",
      subtype: "scheduled_task_fire",
      taskId: "bbbb",
      timestamp: at(60),
    });
    assert.deepEqual(r.pending(SID), []);
    assert.equal(r.stateOf(SID, "aaaa"), "deleted");
    assert.equal(r.stateOf(SID, "bbbb"), "fired");
    assert.equal(r.stateOf(SID, "none"), "unknown");
    assert.equal(createTimerReader(() => null).stateOf(SID, "aaaa"), "unknown");
  });

  test("a half-written line waits; a shorter file is read again", () => {
    const r = reader();
    create("aaaa", 1, 120);
    const whole = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, whole.slice(0, -20));
    assert.deepEqual(r.pending(SID), []);
    fs.appendFileSync(file, whole.slice(-20));
    assert.equal(r.pending(SID).length, 1);
    fs.writeFileSync(file, "");
    assert.deepEqual(r.pending(SID), []);
  });

  test("text that only talks about timers, and subagents, are not timers", () => {
    entry({
      type: "user",
      timestamp: at(1),
      message: { content: 'say {"name":"CronCreate"} and "scheduled_task_fire"' },
    });
    call("CronCreate", { cron: "1 1 1 1 *", prompt: "x" }, { id: "cccc" }, 1, {
      isSidechain: true,
    });
    entry({ type: "api-request-blob", x: '"name":"CronCreate"' });
    assert.deepEqual(reader().pending(SID), []);
  });

  test("after a reopen a timer is unsure until the log shows it again", () => {
    const r = reader();
    create("aaaa", 1, 120);
    create("bbbb", 1, 130);
    assert.deepEqual(
      r.pending(SID, T0 + 10 * MIN).map((t) => t.sure),
      [false, false]
    );
    entry({
      type: "attachment",
      timestamp: at(11),
      attachment: {
        type: "session_cron_carry",
        tasks: [{ id: "aaaa", cron: "7 4 24 11 *", prompt: "p", recurring: false }],
      },
    });
    assert.deepEqual(
      r.pending(SID, T0 + 10 * MIN).map((t) => [t.id, t.sure, t.due]),
      [
        ["aaaa", true, T0 + 120 * MIN],
        ["bbbb", false, T0 + 130 * MIN],
      ]
    );
    call("CronList", {}, { jobs: [{ id: "aaaa", cron: "7 4 24 11 *", recurring: false }] }, 12);
    assert.equal(r.stateOf(SID, "bbbb"), "gone");
    assert.equal(r.stateOf(SID, "aaaa"), "set");
  });

  test("works out when a pinned cron is due, also over the new year", () => {
    assert.equal(cronTime("7 4 24 11 *", T0), new Date(2026, 10, 24, 4, 7).getTime());
    assert.equal(cronTime("7 4 2 1 *", T0), new Date(2027, 0, 2, 4, 7).getTime());
    assert.equal(cronTime("*/5 * * * *", T0), null);
    assert.equal(cronTime("7 4 31 2 *", T0), null);
  });

  for (const [state, want, why] of [
    ["set", "pending", /still set and would run this too/],
    ["unknown", "pending", /can't tell whether/],
    ["fired", "failed", /already ran this/],
    ["deleted", "delivered", null],
    ["gone", "delivered", null],
  ])
    test(`a job made from a timer that is ${state}: ${want}`, async () => {
      const w = world();
      const j = w.add({ replaces: `${SID}:aaaa` });
      await w.runner({ timers: { stateOf: () => state } }).tick();
      const row = w.store.get(j.id);
      assert.equal(row.state, want);
      assert.equal(w.sent.length, want === "delivered" ? 1 : 0);
      if (why) assert.match(row.wait_reason || row.result, why);
    });

  test("a timer that fires between the look and the start still stops the job", async () => {
    const w = world();
    const j = w.add({ replaces: `${SID}:aaaa` });
    const states = ["deleted", "deleted", "fired"];
    let i = 0;
    const r = w.runner({
      timers: { stateOf: () => states[Math.min(i, 2)] },
      afterClaim: async () => {
        i = 2;
      },
    });
    await r.tick();
    assert.equal(w.store.get(j.id).state, "failed");
    assert.equal(w.sent.length, 0);
  });
});

const {
  createBackgroundReader,
  personWrote,
  personReplied,
  startedWork,
} = require("../lib/session-background");

describe("sessions of finished jobs", () => {
  beforeEach(() => db.exec("DELETE FROM scheduled_jobs"));
  const NEW = "99999999-0000-0000-0000-000000000000";
  /** A job that ran in a session started for it, in a world where that session is open and idle. */
  async function ran(over = {}, job = {}) {
    const w = world(over);
    const j = w.add({ session_id: null, cwd: os.tmpdir(), ...job });
    const r = w.runner();
    await r.tick();
    const id = job.session_id || NEW;
    w.live = [{ pid: 20, start: "2", sessionId: id, status: "idle" }];
    return { w, j, r, id };
  }
  /** Let time pass over several passes. */
  async function pass(w, r, times = 6) {
    for (let i = 0; i < times; i++) {
      w.now += 20_000;
      await r.tick();
    }
  }
  const row = (w, j) => w.store.get(j.id);

  test("is closed once done, quiet and untouched, and that is not presence", async () => {
    const { w, j, r } = await ran();
    fs.rmSync(process.env.CCAM_PRESENCE_FILE, { force: true });
    assert.ok(w.store.close(j.id, "done", "ok", NEW));
    await pass(w, r, 1);
    assert.equal(w.exits ?? 0, 0, "not before its last words are out");
    await pass(w, r);
    assert.equal(w.exits, 1);
    assert.equal(row(w, j).end_session, "ended");
    assert.equal(row(w, j).result, "ok");
    assert.ok(!fs.existsSync(process.env.CCAM_PRESENCE_FILE));
    await pass(w, r);
    assert.equal(w.exits, 1);
  });

  test("stays after a failure, a question, or in a session that was there before", async () => {
    const failed = await ran();
    failed.w.store.close(failed.j.id, "failed", "no", NEW);
    await pass(failed.w, failed.r);
    assert.equal(failed.w.exits ?? 0, 0);
    const asks = await ran();
    asks.w.store.close(asks.j.id, "done", "ok", NEW, "which?");
    await pass(asks.w, asks.r);
    assert.equal(asks.w.exits ?? 0, 0);
    const old = await ran({}, { session_id: SID });
    old.w.store.close(old.j.id, "done", "ok", SID);
    await pass(old.w, old.r);
    assert.equal(old.w.exits ?? 0, 0);
    assert.equal(row(old.w, old.j).end_session, null);
  });

  test("a job done before this existed is left alone", async () => {
    const { w, j, r } = await ran();
    w.store.close(j.id, "done", "ok", NEW);
    db.exec("UPDATE scheduled_jobs SET end_session = NULL");
    await pass(w, r);
    assert.equal(w.exits ?? 0, 0);
  });

  test("stays when a person wrote in it", async () => {
    const { w, j, r } = await ran({ wrote: true });
    w.store.close(j.id, "done", "ok", NEW);
    await pass(w, r);
    assert.equal(w.exits ?? 0, 0);
    assert.match(row(w, j).end_session, /you wrote in it/);
  });

  test("waits while it works, asks, holds a draft, runs something, is on screen or has a job", async () => {
    for (const block of [
      (w) => (w.live[0].status = "busy"),
      (w) => (w.live[0].status = null),
      (w) => (w.question = { q: 1 }),
      (w) => (w.input = "my draft"),
      (w) => (w.background = ["a background command"]),
      (w) => (w.onScreen = true),
      (w) => (w.mode = true),
      (w) => w.add({ session_id: NEW, due: w.now + 60 * MIN, windowEnd: w.now + 90 * MIN }),
    ]) {
      db.exec("DELETE FROM scheduled_jobs");
      const { w, j, r } = await ran();
      w.store.close(j.id, "done", "ok", NEW);
      block(w);
      await pass(w, r);
      assert.equal(w.exits ?? 0, 0, String(block));
      assert.equal(row(w, j).end_session, "wait", String(block));
    }
  });

  test("has to stay quiet: work in between starts the wait over", async () => {
    const { w, j, r } = await ran();
    w.store.close(j.id, "done", "ok", NEW);
    w.now += 60_000;
    await r.tick();
    w.live[0].status = "busy";
    w.now += 15_000;
    await r.tick();
    w.live[0].status = "idle";
    w.now += 15_000;
    await r.tick();
    assert.equal(w.exits ?? 0, 0);
    await pass(w, r, 2);
    assert.equal(w.exits, 1);
  });

  test("Enter is not pressed when the input holds more than /exit", async () => {
    const { w, j, r } = await ran();
    w.store.close(j.id, "done", "ok", NEW);
    w.extra = "wait, ";
    await pass(w, r);
    assert.equal(w.exits ?? 0, 0);
    assert.equal(w.input, "wait, /exit");
    assert.match(row(w, j).end_session, /held something else/);
  });

  test("never stops background work: the exit question is answered no", async () => {
    const { w, j, r } = await ran({ exitWorks: false, plain: "❯ 1. Exit and stop tasks" });
    w.store.close(j.id, "done", "ok", NEW);
    await pass(w, r, 20);
    assert.ok(w.escaped);
    assert.equal(w.live.length, 1);
    assert.equal(w.exits, 3);
    assert.match(row(w, j).end_session, /did not close/);
  });

  test("a job that still watches something is not done, and later jobs wait for it", async () => {
    const { w, j, r } = await ran();
    w.background = ["first real text"];
    const at = { items: w.background, pid: 20, start: "2" };
    assert.ok(w.store.watch(j.id, "released", NEW, null, at));
    assert.equal(row(w, j).state, "delivered");
    assert.equal(row(w, j).result, "released");
    const next = w.add({ session_id: SID, after: [j.id] });
    const after = w.store.after(w.store.get(next.id));
    assert.equal(after[0].over, false);
    // Quiet for hours is expected.
    assert.equal(attention(row(w, j), undefined, w.now + 5 * 3600_000), null);
    await pass(w, r);
    assert.equal(row(w, j).state, "delivered");
    w.live[0].status = "busy";
    w.background = ["second text", "a background command"];
    await pass(w, r, 1);
    assert.deepEqual(JSON.parse(row(w, j).watching).items, ["first real text"]);
    w.live[0].status = "idle";
    w.background = ["second text"];
    await pass(w, r, 1);
    assert.deepEqual(JSON.parse(row(w, j).watching).items, ["second text"]);
    w.background = [];
    await pass(w, r, 1);
    assert.equal(row(w, j).state, "delivered", "the agent still gets to report what it saw");
    await pass(w, r, 3);
    assert.equal(row(w, j).state, "done");
    assert.equal(row(w, j).result, "released");
    assert.equal(row(w, j).watching, null);
    assert.equal(row(w, j).end_session, "wait");
  });

  test("its agent can report again when the watcher ends", async () => {
    const { w, j } = await ran();
    w.store.watch(j.id, "released", NEW, null, { items: ["x"], pid: 20, start: "2" });
    assert.ok(w.store.close(j.id, "done", "released, first text seen", NEW));
    assert.equal(row(w, j).result, "released, first text seen");
    assert.equal(row(w, j).watching, null);
  });

  test("a watcher lost with its session is said, also when the session came back", async () => {
    for (const live of [[], [{ pid: 30, start: "9", sessionId: NEW, status: "idle" }]]) {
      db.exec("DELETE FROM scheduled_jobs");
      const { w, j, r } = await ran();
      w.store.watch(j.id, "released", NEW, null, { items: ["x text"], pid: 20, start: "2" });
      w.live = live;
      await pass(w, r, 3);
      assert.equal(row(w, j).state, "done");
      assert.match(
        row(w, j).result,
        /released\n\(The session stopped before this ended: x text\.\)/
      );
    }
  });

  test("a question while watching still shows", async () => {
    const { w, j } = await ran();
    w.store.watch(j.id, "ok", NEW, "which?", { items: ["x"], pid: 20, start: "2" });
    assert.equal(attention(row(w, j), undefined, w.now).kind, "question");
  });

  test("a question leaves Needs you while the agent works on the reply, and returns if left open", async () => {
    for (const how of ["done", "failed", "watching"]) {
      const { w, j } = await ran();
      if (how === "watching")
        w.store.watch(j.id, "ok", NEW, "which?", { items: ["x"], pid: 20, start: "2" });
      else w.store.close(j.id, how, "ok", NEW, "which?");
      const asked = w.now;
      const kind = (session, wroteAt) => {
        const replied = (since) => wroteAt > since;
        const r = row(w, j);
        return attention(r, session, w.now, null, onReply(r, session, replied))?.kind ?? null;
      };
      const working = { status: "active", awaiting_input_since: null };
      const stopped = {
        status: "active",
        awaiting_reason: "stop",
        awaiting_input_since: new Date(asked + 2 * MIN).toISOString(),
      };
      assert.equal(kind(working, asked - MIN), "question", "its own turn, before any reply");
      assert.equal(kind(working, asked + MIN), null, "working on the reply");
      assert.equal(kind(stopped, asked + MIN), "question", "turn over, still open");
      assert.equal(kind({ ...working, status: "completed" }, asked + MIN), "question", "ended");
      assert.equal(kind(undefined, asked + MIN), "question", "no session");
      assert.deepEqual(
        w.store.questionsFor(NEW).map((q) => q.id),
        [j.id]
      );
      w.store.answered(j.id, "that one", NEW);
      assert.equal(kind(stopped, asked + MIN), null);
      assert.deepEqual(w.store.questionsFor(NEW), []);
    }
  });
});

describe("background work of a session", () => {
  const file = path.join(TMP, "bg", "abc.jsonl");
  const write = (entries) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  };
  const use = (id, name, input) => ({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name, input }] },
  });
  const over = (id, status) => ({
    type: "user",
    origin: { kind: "task-notification" },
    message: {
      content: `<task-notification>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>`,
    },
  });
  const live = { pid: 10, sessionId: "abc" };
  const reader = (o) => createBackgroundReader({ transcriptFile: () => file }, o);

  test("names what still runs, without the command that asks", () => {
    write([
      use("a", "Bash", { run_in_background: true, description: "Wait for CI" }),
      use("b", "Monitor", { description: "First real text" }),
      over("a", "completed"),
    ]);
    assert.deepEqual(startedWork(file), ["First real text"]);
    const r = reader({ shells: () => [501, process.pid], startOf: () => 1000 });
    assert.deepEqual(r.items(live, { caller: process.pid }), ["First real text"]);
    assert.deepEqual(reader({ shells: () => [] }).items(live), []);
  });

  test("what ran before the job does not count", () => {
    write([]);
    const r = reader({ shells: () => [501], startOf: () => 10_000 });
    assert.deepEqual(r.items(live, { since: 20_000 }), []);
    assert.deepEqual(r.items(live, { since: 9_000 }), ["a background command"]);
  });

  test("a subagent that is writing counts", () => {
    write([]);
    const dir = path.join(TMP, "bg", "abc", "subagents");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "agent-1.jsonl"), "{}\n");
    const r = reader({ shells: () => [] });
    assert.deepEqual(r.items(live), ["a subagent"]);
    assert.deepEqual(reader({ shells: () => [], now: () => Date.now() + 600_000 }).items(live), []);
    fs.rmSync(dir, { recursive: true });
  });

  test("a subagent that reported its end does not count, one paused on its own work does", () => {
    const dir = path.join(TMP, "bg", "abc", "subagents");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "agent-a1.jsonl"), "{}\n");
    const note = (status, summary, extra = "", ms = 1000) => ({
      type: "user",
      origin: { kind: "task-notification" },
      timestamp: new Date(Date.now() + ms).toISOString(),
      message: {
        content: `<task-notification>\n<task-id>a1</task-id>\n<status>${status}</status>\n<summary>${summary}</summary>${extra}\n</task-notification>`,
      },
    });
    const r = reader({ shells: () => [] });
    write([note("completed", 'Agent "w" completed')]);
    assert.deepEqual(r.items(live), [], "reported done after its last write");
    write([
      note(
        "completed",
        'Agent "w" is waiting on its own background work',
        "\n<note>This agent stopped with background work of its own still running.</note>"
      ),
    ]);
    assert.deepEqual(r.items(live), ["a subagent"], "paused, not done");
    write([note("completed", 'Agent "w" completed', "", -60_000)]);
    assert.deepEqual(r.items(live), ["a subagent"], "wrote again after its report");
    fs.rmSync(dir, { recursive: true });
  });

  test("finds real child shells of a process", async () => {
    const { spawn } = require("node:child_process");
    const { commandShells } = require("../lib/session-background");
    const kid = spawn("/bin/sh", ["-c", ": /shell-snapshots/; sleep 5; :"]);
    const other = spawn("/bin/sleep", ["5"]);
    await new Promise((r) => setTimeout(r, 200));
    const found = commandShells(process.pid);
    assert.ok(found.includes(kid.pid));
    assert.ok(!found.includes(other.pid));
    kid.kill();
    other.kill();
  });

  test("tells a person's words from injected ones", () => {
    const user = (content, o = {}) => ({ type: "user", message: { content }, ...o });
    const injected = [
      user('<scheduled-job id="1">x</scheduled-job>', { origin: { kind: "human" } }),
      over("a", "completed"),
      user("Base directory for this skill", { isMeta: true }),
      user("This session is being continued from a previous conversation"),
      user("Another Claude session sent a message", { origin: { kind: "peer" } }),
      user([{ type: "tool_result", content: "x" }]),
    ];
    write(injected);
    assert.equal(personWrote(file), false);
    write([...injected, user("ok thanks", { origin: { kind: "human" } })]);
    assert.equal(personWrote(file), true);
    write([...injected, user([{ type: "text", text: "look" }])]);
    assert.equal(personWrote(file), true);
    assert.equal(personWrote(path.join(TMP, "nope.jsonl")), true);
    const queued = (prompt, kind, commandMode) => ({
      type: "attachment",
      attachment: { type: "queued_command", prompt, commandMode, origin: { kind } },
    });
    write([queued("<task-notification>x", "task-notification", "task-notification")]);
    assert.equal(personWrote(file), false);
    write([queued("also this", "human", "prompt")]);
    assert.equal(personWrote(file), true, "typed while it worked");
  });

  test("tells a person's words from Codex's own in a Codex rollout", () => {
    const T = Date.parse("2026-11-26T09:16:28Z");
    const msg = (role, text, min = 0) => ({
      timestamp: new Date(T + min * 60_000).toISOString(),
      type: "response_item",
      payload: { type: "message", role, content: [{ type: "input_text", text }] },
    });
    const codex = [
      { type: "session_meta", payload: { id: "x" } },
      msg("developer", "<permissions instructions>"),
      msg("user", "# AGENTS.md instructions for /x\n\n<INSTRUCTIONS>"),
      msg("user", "<environment_context>\n  <cwd>/x</cwd>"),
      msg("user", '<scheduled-job id="1">Read it</scheduled-job>'),
      msg("assistant", "done"),
    ];
    write(codex);
    assert.equal(personWrote(file), false);
    write([...codex, msg("user", "now the tests", 2)]);
    assert.equal(personWrote(file), true);
    assert.equal(personReplied(file, T), true);
    assert.equal(personReplied(file, T + 5 * 60_000), false);
  });

  test("tells whether a person replied since a time", () => {
    const T = Date.parse("2026-11-25T09:16:28Z");
    const said = (content, min) => ({
      type: "user",
      message: { content },
      origin: { kind: "human" },
      timestamp: new Date(T + min * 60_000).toISOString(),
    });
    write([said("go", -20)]);
    assert.equal(personReplied(file, T), false, "only before");
    write([said("go", -20), said("<task-notification>x</task-notification>", 1)]);
    assert.equal(personReplied(file, T), false, "only a notification since");
    write([said("go", -20), said("yes, add it", 2)]);
    assert.equal(personReplied(file, T), true);
    assert.equal(personReplied(file, T + 5 * 60_000), false, "a later question");
    assert.equal(personReplied(file, NaN), false);
    assert.equal(personReplied(path.join(TMP, "nope.jsonl"), T), false);
    assert.equal(personReplied(null, T), false);
  });
});

describe("the ccam-job command while the dashboard restarts", () => {
  const { spawn } = require("node:child_process");
  const http = require("node:http");
  const CMD = path.join(__dirname, "../../bin/ccam-job.js");
  /** Run the command against a port; { code, out }. */
  const run = (port, args, retryMs) =>
    new Promise((resolve) => {
      const p = spawn(process.execPath, [CMD, ...args], {
        env: {
          ...process.env,
          CCAM_URL: `http://127.0.0.1:${port}`,
          DASHBOARD_TOKEN: "x",
          CCAM_JOB_RETRY_MS: String(retryMs),
        },
      });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (out += d));
      p.on("close", (code) => resolve({ code, out }));
    });
  /** A port nobody listens on. */
  const freePort = () =>
    new Promise((resolve) => {
      const s = http.createServer().listen(0, "127.0.0.1", () => {
        const { port } = s.address();
        s.close(() => resolve(port));
      });
    });

  test("a report is sent again until it answers, once", async () => {
    const port = await freePort();
    const got = [];
    const running = run(port, ["note", "7", "half way"], 20_000);
    await new Promise((r) => setTimeout(r, 1500));
    const server = http
      .createServer((req, res) => {
        got.push(`${req.method} ${req.url}`);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ job: { id: 7 } }));
      })
      .listen(port, "127.0.0.1");
    const { code, out } = await running;
    server.close();
    assert.equal(code, 0, out);
    assert.deepEqual(got, ["POST /api/jobs/7/note"]);
  });

  test("gives up after its time", async () => {
    const { code, out } = await run(await freePort(), ["done", "7", "ok"], 1500);
    assert.equal(code, 1);
    assert.match(out, /did not answer/);
  });

  test("adding or changing a job is never sent again", async () => {
    const port = await freePort();
    for (const args of [
      ["cancel", "7", "--why", "x"],
      ["add", "--at", "+60m", "--title", "t", "--about", "a", "--new", "--cwd", TMP].concat([
        "--prompt-file",
        __filename,
      ]),
    ]) {
      const at = Date.now();
      const { code } = await run(port, args, args[0] === "add" ? 60_000 : 1000);
      assert.equal(code, 1);
      assert.ok(Date.now() - at < 10_000, args[0]);
    }
  });

  test("an answer that is an error is not sent again", async () => {
    let n = 0;
    const server = http
      .createServer((_req, res) => {
        n++;
        res.statusCode = 500;
        res.end("{}");
      })
      .listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const { code } = await run(server.address().port, ["done", "7", "ok"], 20_000);
    server.close();
    assert.equal(code, 1);
    assert.equal(n, 1);
  });
});

describe("routes", () => {
  let server;
  let base;
  before(async () => {
    process.env.DASHBOARD_TOKEN = "job-test-token";
    const { createApp } = require("../index");
    server = createApp().listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}/api/jobs`;
  });
  after(() => {
    delete process.env.DASHBOARD_TOKEN;
    server.close();
  });
  const call = (method, p, body, headers = {}) =>
    fetch(base + p, {
      method,
      headers: {
        "Content-Type": "application/json",
        "x-dashboard-token": "job-test-token",
        ...headers,
      },
      body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const good = { title: "t", at: "+60m", prompt: "p", cwd: os.tmpdir() };

  test("needs the token and a known origin", async () => {
    assert.equal((await call("GET", "", null, { "x-dashboard-token": "" })).status, 401);
    assert.equal((await call("POST", "", good, { "x-dashboard-token": "bad" })).status, 401);
    assert.equal((await call("POST", "", good, { Origin: "https://evil.example" })).status, 403);
    assert.equal((await call("GET", "", null, { Origin: "https://evil.example" })).status, 403);
    assert.equal((await call("GET", "", null, { Origin: "http://localhost:4820" })).status, 200);
  });

  test("adds, edits, cancels and reports", async () => {
    const { status, body } = await call("POST", "", good);
    assert.equal(status, 201);
    const id = body.job.id;
    assert.equal(body.job.created_by, "user");
    assert.match(body.job.due_text, /Paris .*ET/);
    assert.equal(Date.parse(body.job.window_end) - Date.parse(body.job.due_at), 30 * MIN);
    const moved = await call("PATCH", `/${id}`, { at: "+120m" });
    assert.equal(
      Date.parse(moved.body.job.window_end) - Date.parse(moved.body.job.due_at),
      30 * MIN
    );
    assert.equal((await call("POST", `/${id}/done`, { result: "x" })).status, 409);
    assert.equal((await call("POST", `/${id}/cancel`)).status, 200);
    assert.equal((await call("POST", `/${id}/cancel`)).status, 409);
    assert.equal((await call("PATCH", `/${id}`, { title: "z" })).status, 409);
    assert.equal((await call("POST", `/${id}/run-now`)).status, 409);
    assert.deepEqual(
      (await call("GET", `/${id}`)).body.job.events.map((e) => e.event),
      ["added", "edited", "cancelled"]
    );
  });

  test("refuses bad input", async () => {
    for (const [over, want] of [
      [{ at: "2020-01-01 10:00 ET" }, /has passed/],
      [{ at: "2030-01-01 10:00" }, /no time zone/],
      [{ title: " " }, /title is required/],
      [{ prompt: "" }, /prompt is required/],
      [{ cwd: "/no/such/folder" }, /folder not found/],
      [{ cwd: "relative" }, /folder not found/],
      [{ windowEnd: "+0m" }, /window ends before/],
      [{ sessionId: "00000000-0000-0000-0000-000000000000" }, /no such Claude or Codex session/],
      [{ sessionId: "../../etc/passwd" }, /bad session id/],
    ]) {
      const r = await call("POST", "", { ...good, ...over });
      assert.ok(r.status >= 400 && r.status < 500, JSON.stringify(over));
      assert.match(r.body.error.message, want);
    }
    assert.equal((await call("GET", "/abc")).status, 404);
  });

  test("keeps what a job is about and shows it to other agents", async () => {
    const full = {
      ...good,
      about: "Renames the columns in mail.",
      ticket: "abc-1025",
      files: [__filename],
      prod: true,
      authorized: "ship it tonight",
    };
    const a = (await call("POST", "", full)).body.job;
    assert.equal(a.ticket, "ABC-1025");
    assert.equal(a.prod, true);
    assert.deepEqual(a.files, [__filename]);
    const b = (await call("POST", "", { ...good, after: [String(a.id)] })).body.job;
    assert.deepEqual(b.after, [{ id: a.id, title: "t", state: "pending", over: false }]);
    const shown = (await call("GET", `/${a.id}`)).body.job;
    assert.equal(shown.about, "Renames the columns in mail.");
    assert.equal(shown.before[0].id, b.id);
    assert.equal(shown.transcript, null);
    const e = await call("PATCH", `/${b.id}`, { after: [], about: "x" });
    assert.deepEqual(e.body.job.after, []);
    assert.equal((await call("PATCH", `/${a.id}`, { authorized: "" })).status, 400);
    assert.equal((await call("PATCH", `/${b.id}`, { prod: true })).status, 400);
    assert.equal((await call("PATCH", `/${a.id}`, { after: [b.id] })).status, 400);
    assert.equal((await call("PATCH", `/${a.id}`, { after: [a.id] })).status, 400);
    assert.equal((await call("POST", `/${a.id}/note`, { text: "hi" })).status, 409);
  });

  test("refuses bad new fields, and warns about what went wrong before", async () => {
    for (const [over, want] of [
      [{ prod: true }, /user's go/],
      [{ ticket: "soon" }, /looks like ABC/],
      [{ files: ["/no/such/file"] }, /file not found/],
      [{ files: ["relative.md"] }, /file not found/],
      [{ files: "x" }, /bad file list/],
      [{ after: [999999] }, /no such job/],
      [{ after: "x" }, /bad job list/],
      [{ about: "x".repeat(2001) }, /over 2000/],
    ]) {
      const r = await call("POST", "", { ...good, ...over });
      assert.equal(r.status, 400, JSON.stringify(over).slice(0, 60));
      assert.match(r.body.error.message, want);
    }
    const warn = async (o) => (await call("POST", "", { ...good, ...o })).body.warnings;
    assert.deepEqual(await warn({}), []);
    assert.match((await warn({ prompt: "run /tmp/x.py" }))[0], /under \/tmp/);
    assert.deepEqual(await warn({ prompt: "see /home/a/tmp/x" }), []);
  });

  test("moves a session's timers: lists them, asks the session once, copies time and prompt", async () => {
    const me = "77777777-2222-3333-4444-555555555555";
    const dir = process.env.CLAUDE_HOME;
    fs.mkdirSync(path.join(dir, "sessions"), { recursive: true });
    fs.mkdirSync(path.join(dir, "projects", "p"), { recursive: true });
    const stat = fs.readFileSync(`/proc/${process.pid}/stat`, "utf8");
    const started = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    fs.writeFileSync(
      path.join(dir, "sessions", `${process.pid}.json`),
      JSON.stringify({ pid: process.pid, sessionId: me, procStart: started, startedAt: 1 })
    );
    const log = path.join(dir, "projects", "p", `${me}.jsonl`);
    const due = Date.now() + 120 * MIN;
    const add = (id, o) =>
      fs.appendFileSync(
        log,
        JSON.stringify({
          type: "attachment",
          timestamp: new Date().toISOString(),
          attachment: {
            type: "session_cron_carry",
            tasks: [{ id, cron: "1 1 1 1 *", prompt: `do ${id}`, recurring: false, ...o }],
          },
        }) + "\n"
      );
    const move = () => call("POST", `/timers/${me}/move`);
    fs.writeFileSync(log, "");
    assert.equal((await move()).status, 409);
    add("soon", { nextFireAt: Date.now() + 5 * MIN });
    add("each", { recurring: true });
    assert.equal((await move()).status, 409);
    add("late", { nextFireAt: due });
    const mine = (await call("GET", "/timers")).body.sessions.find((s) => s.session_id === me);
    assert.deepEqual(
      mine.timers.map((t) => [t.id, t.movable, t.sure]),
      [
        ["soon", false, true],
        ["late", true, true],
        ["each", false, true],
      ]
    );
    const moved = await move();
    assert.equal(moved.status, 201);
    assert.equal(moved.body.job.kind, "move");
    assert.match(moved.body.job.prompt, /- late, [\s\S]*Leave these.*soon, each/);
    assert.equal((await move()).status, 409);
    const body = { title: "t", about: "a", sessionId: me, createdBy: me, fromTimer: "late" };
    const job = (await call("POST", "", body)).body.job;
    assert.equal(job.prompt, "do late");
    assert.equal(Date.parse(job.due_at), due);
    assert.equal(job.replaces, `${me}:late`);
    for (const [over, want] of [
      [{}, /already made from that timer/],
      [{ fromTimer: "each" }, /repeats/],
      [{ fromTimer: "nope" }, /not set in that session/],
      [{ createdBy: "" }, /session is required/],
    ]) {
      const r = await call("POST", "", { ...body, ...over });
      assert.ok(r.status >= 400 && r.status < 500);
      assert.match(r.body.error.message, want);
    }
    await call("POST", `/${job.id}/cancel`);
    assert.equal((await call("POST", "", body)).status, 201);
    const other = await call("POST", "/timers/00000000-0000-0000-0000-000000000000/move");
    assert.equal(other.status, 404);
    assert.equal((await call("GET", "/timers", null, { "x-dashboard-token": "" })).status, 401);
    fs.rmSync(dir, { recursive: true });
  });

  const ME = "33333333-2222-3333-4444-555555555555";
  const YOU = "44444444-2222-3333-4444-555555555555";

  test("as soon as: needs earlier jobs and a window, and can be edited", async () => {
    const a = (await call("POST", "", good)).body.job;
    const asap = { ...good, at: "after", after: [a.id], windowStart: "+1m", windowEnd: "+300m" };
    for (const [over, want] of [
      [{ after: [] }, /needs the earlier job/],
      [{ after: undefined }, /needs the earlier job/],
      [{ windowStart: undefined }, /needs the window/],
      [{ windowEnd: undefined }, /needs the window/],
      [{ windowStart: "+60m", windowEnd: "2020-01-01 10:00 ET" }, /window ends before/],
      [{ at: "+5m", after: [], onlyIfDone: true, windowStart: undefined }, /--only-if-done needs/],
    ]) {
      const r = await call("POST", "", { ...asap, ...over });
      assert.equal(r.status, 400, JSON.stringify(over));
      assert.match(r.body.error.message, want);
    }
    const j = (await call("POST", "", { ...asap, onlyIfDone: true })).body.job;
    assert.equal(j.asap, true);
    assert.equal(j.only_if_done, true);
    assert.equal(j.due_at, j.window_start);
    assert.match(j.due_text, new RegExp(`^after job ${a.id}, not before `));
    // A window that began already counts from now.
    const past = new Date(Math.floor(Date.now() / MIN) * MIN - 60 * MIN).toISOString();
    const k = (await call("POST", "", { ...asap, windowStart: past })).body.job;
    assert.ok(Date.parse(k.due_at) >= Date.now() - MIN);
    assert.equal(k.window_start, past);
    // A later start keeps the end; a clock time ends "as soon as".
    const later = (await call("PATCH", `/${j.id}`, { windowStart: "+20m" })).body.job;
    assert.equal(later.window_end, j.window_end);
    assert.equal(later.due_at, later.window_start);
    assert.equal((await call("PATCH", `/${j.id}`, { after: [] })).status, 400);
    const clock = (await call("PATCH", `/${j.id}`, { at: "+90m", after: [] })).body.job;
    assert.deepEqual([clock.asap, clock.only_if_done], [false, false]);
    assert.equal((await call("PATCH", `/${a.id}`, { onlyIfDone: true })).status, 400);
    const back = await call("PATCH", `/${j.id}`, {
      at: "after",
      after: [a.id],
      windowStart: "+1m",
      windowEnd: "+60m",
    });
    assert.equal(back.body.job.asap, true);
    assert.equal((await call("PATCH", `/${j.id}`, { at: "after" })).status, 400);
  });

  test("another session must say why it changes a job; the user and its owner need not", async () => {
    const add = async () => (await call("POST", "", { ...good, createdBy: ME })).body.job.id;
    const id = await add();
    for (const [method, p, body] of [
      ["PATCH", "", { title: "x" }],
      ["POST", "/cancel", {}],
      ["POST", "/run-now", {}],
    ]) {
      const r = await call(method, `/${id}${p}`, { ...body, createdBy: YOU });
      assert.equal(r.status, 400, p);
      assert.match(r.body.error.message, /scheduled by another session \(33333333\).*--why/);
    }
    assert.equal((await call("GET", `/${id}`)).body.job.state, "pending");
    const why = { createdBy: YOU, why: "the release moved" };
    const e = await call("PATCH", `/${id}`, { title: "moved", ...why });
    assert.equal(e.status, 200);
    assert.deepEqual(
      [e.body.job.last_change.by, e.body.job.last_change.own, e.body.job.last_change.why],
      [YOU, false, "the release moved"]
    );
    assert.deepEqual(e.body.job.last_change.changes, [{ field: "title", from: "t", to: "moved" }]);
    const shown = (await call("GET", `/${id}`)).body.job.events[1];
    assert.equal(shown.change.changes[0].to, "moved");
    assert.equal((await call("PATCH", `/${id}`, { title: "mine", createdBy: ME })).status, 200);
    assert.equal((await call("PATCH", `/${id}`, { title: "board" })).status, 200);
    assert.equal((await call("POST", `/${id}/cancel`, { ...why })).status, 200);
    assert.equal((await call("POST", `/${await add()}/cancel`)).status, 200);
    // A job the user added, changed by a session.
    const theirs = (await call("POST", "", good)).body.job.id;
    const r = await call("POST", `/${theirs}/cancel`, { createdBy: YOU });
    assert.match(r.body.error.message, /scheduled by the user: say why/);
  });

  test("reports with a question, answers it, and corrects the words", async () => {
    const { createJobStore: open } = require("../lib/job-store");
    const store = open(db);
    const start = async () => {
      const id = (await call("POST", "", { ...good, about: "six payments" })).body.job.id;
      db.prepare("UPDATE scheduled_jobs SET due_at = ?, window_start = ? WHERE id = ?").run(
        ...Array(2).fill(new Date(Date.now() - MIN).toISOString()),
        id
      );
      assert.ok(store.claim(id, "x"));
      assert.ok(store.delivered(id, "x", ME, ""));
      return id;
    };
    const pending = (await call("POST", "", good)).body.job.id;
    assert.match(
      (await call("POST", `/${pending}/revise`, { about: "x", why: "y" })).body.error.message,
      /use edit/
    );
    const id = await start();
    assert.equal((await call("POST", `/${id}/revise`, { about: "x" })).status, 400);
    assert.match(
      (await call("POST", `/${id}/revise`, { prompt: "x", why: "y" })).body.error.message,
      /only the title and the summary/
    );
    assert.equal(
      (await call("POST", `/${id}/revise`, { about: "six payments", why: "y" })).status,
      400
    );
    const v = await call("POST", `/${id}/revise`, {
      about: "eight payments",
      why: "asked",
      createdBy: ME,
    });
    assert.equal(v.body.job.about, "eight payments");
    assert.equal(v.body.job.last_change.state, "delivered");
    assert.equal((await call("POST", `/${id}/answered`, { text: "x" })).status, 409);
    const done = (await call("POST", `/${id}/done`, { result: "ok", ask: "Close it?" })).body.job;
    assert.equal(done.state, "done");
    assert.deepEqual(done.attention, { kind: "question", text: "Close it?" });
    assert.deepEqual([done.question_open, done.answering], [true, false]);
    const asks = async (s) => (await call("GET", `/questions?session=${s}`)).body.questions;
    assert.deepEqual(await asks(ME), [{ id, title: done.title, question: "Close it?" }]);
    assert.deepEqual(await asks("nobody-else"), []);
    assert.equal((await call("GET", "/questions")).status, 400);
    assert.ok((await call("GET", "")).body.jobs.find((j) => j.id === id).attention);
    const said = (await call("POST", `/${id}/answered`, { text: "yes", createdBy: ME })).body.job;
    assert.deepEqual([said.attention, said.answer, said.question_open], [null, "yes", false]);
    assert.equal((await call("POST", `/${id}/answered`, { text: "yes" })).status, 409);
    assert.equal((await call("POST", `/${id}/revise`, { title: "new", why: "y" })).status, 200);
    const two = await start();
    const f = (await call("POST", `/${two}/fail`, { result: "no", ask: "Undo?" })).body.job;
    assert.deepEqual([f.state, f.attention.kind], ["failed", "question"]);
    const gone = (await call("POST", `/${two}/dismiss`)).body.job;
    assert.deepEqual([gone.attention, gone.question_open], [null, false]);
    const three = await start();
    const plain = (await call("POST", `/${three}/done`, { result: "ok" })).body.job;
    assert.deepEqual([plain.attention, plain.question, plain.last_change], [null, null, null]);
    for (const p of ["revise", "answered"]) {
      assert.equal(
        (await call("POST", `/${id}/${p}`, {}, { "x-dashboard-token": "" })).status,
        401
      );
      assert.equal(
        (await call("POST", `/${id}/${p}`, {}, { Origin: "https://evil.example" })).status,
        403
      );
    }
  });

  test("does not mark the person as present", async () => {
    await call("POST", "", good);
    assert.ok(!fs.existsSync(process.env.CCAM_PRESENCE_FILE));
  });
});
