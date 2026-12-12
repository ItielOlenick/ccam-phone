/**
 * @file needs-you-push.test.js
 * @description Tests for the server-side "needs you" push: a finished turn is not pushed while the
 * session still has background work running, the turn that ends with nothing running is pushed, and
 * a push inside the 15 s gap is sent when the gap ends instead of being dropped.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

process.env.CCAM_PUSH_NEEDS_YOU = "1";

const { describe, it, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const push = require("../lib/needs-you-push");

describe("needs-you push", () => {
  let sent;
  let running;
  let sessions;
  let now;

  const session = (over) => ({ id: "s1", name: "Release", status: "active", ...over });
  const update = (over) => {
    const s = session(over);
    sessions.set(s.id, s);
    push.observe("session_updated", s);
  };

  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
    sent = [];
    running = [];
    sessions = new Map();
    now = 1_000_000;
    push._setDeps({
      now: () => now,
      send: async (title, body) => sent.push(body),
      getSession: (id) => sessions.get(id),
      background: () => running,
    });
  });
  afterEach(() => mock.timers.reset());

  const tick = (ms) => {
    now += ms;
    mock.timers.tick(ms);
  };

  it("never pushes a headless claude -p run (transcript entrypoint sdk-cli)", () => {
    const fs = require("node:fs");
    const os = require("node:os");
    const path = require("node:path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyp-"));
    const headless = path.join(dir, "h.jsonl");
    const chat = path.join(dir, "c.jsonl");
    fs.writeFileSync(headless, '{"type":"user","entrypoint":"sdk-cli","sessionId":"h"}\n');
    fs.writeFileSync(chat, '{"type":"user","entrypoint":"cli","sessionId":"c"}\n');
    try {
      update({ id: "h", awaiting_reason: "stop", transcript_path: headless });
      push.notifyQuestion("h");
      update({ id: "c", awaiting_reason: "stop", transcript_path: chat });
      assert.deepEqual(sent, ["Finished its turn. Your move."]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not push a finished turn while background work runs", () => {
    running = ["a subagent"];
    update({ awaiting_reason: "stop" });
    assert.deepEqual(sent, []);
  });

  it("pushes the turn that ends with nothing left running", () => {
    running = ["a background command"];
    update({ awaiting_reason: "stop" });
    tick(4_000);
    update({ awaiting_reason: null }); // the task-notification starts a new turn
    running = [];
    tick(1_000);
    update({ awaiting_reason: "stop" });
    assert.deepEqual(sent, ["Finished its turn. Your move."]);
  });

  it("pushes a permission prompt even while background work runs", () => {
    running = ["a subagent"];
    update({ awaiting_reason: "notification" });
    assert.deepEqual(sent, ["Needs your approval or answer"]);
  });

  it("sends a push held by the 15 s gap when the gap ends, not never", () => {
    update({ awaiting_reason: "notification" });
    update({ awaiting_reason: null });
    tick(5_000);
    update({ awaiting_reason: "stop" });
    assert.equal(sent.length, 1);
    tick(10_000);
    assert.deepEqual(sent, ["Needs your approval or answer", "Finished its turn. Your move."]);
  });

  it("drops a held push if the session went back to work", () => {
    update({ awaiting_reason: "notification" });
    update({ awaiting_reason: null });
    tick(5_000);
    update({ awaiting_reason: "stop" });
    update({ awaiting_reason: null });
    tick(10_000);
    assert.equal(sent.length, 1);
  });

  it("drops a held finished-turn push if background work started meanwhile", () => {
    update({ awaiting_reason: "notification" });
    update({ awaiting_reason: null });
    tick(5_000);
    update({ awaiting_reason: "stop" });
    running = ["a timer"];
    tick(10_000);
    assert.equal(sent.length, 1);
  });

  it("pushes a question right away", () => {
    running = ["a subagent"];
    sessions.set("s1", session({ awaiting_reason: null }));
    push.notifyQuestion("s1");
    assert.deepEqual(sent, ["Asking you a question"]);
  });
});
