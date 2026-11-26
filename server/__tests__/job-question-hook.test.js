/**
 * @file job-question-hook.test.js
 * @description The prompt hook that reminds an agent of a job's open question: what it says, and that it
 * stays silent for injected texts, for no question and when the dashboard fails or does not answer.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

const HOOK = path.join(__dirname, "../../scripts/job-question-hook.js");

describe("the job question hook", () => {
  let server, url, reply, asked;
  before(async () => {
    server = http.createServer((req, res) => {
      asked.push([req.url, req.headers["x-dashboard-token"]]);
      if (reply === "hang") return;
      res.statusCode = reply === "error" ? 500 : 200;
      res.end(JSON.stringify(reply === "error" ? {} : { questions: reply }));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });

  const run = (input, base = url) =>
    new Promise((resolve) => {
      asked = [];
      const p = spawn(process.execPath, [HOOK], {
        env: { ...process.env, CCAM_URL: base, DASHBOARD_TOKEN: "tok" },
      });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => resolve({ out, err, code }));
      p.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
    });
  const silent = { out: "", err: "", code: 0 };
  const Q = [{ id: 25, title: "Card header", question: "Add the\nwatch?" }];

  test("adds the open question and the command that closes it", async () => {
    reply = Q;
    const r = await run({ session_id: "s-12345678", prompt: "yes, add it" });
    assert.equal(r.code, 0);
    const o = JSON.parse(r.out).hookSpecificOutput;
    assert.equal(o.hookEventName, "UserPromptSubmit");
    assert.match(o.additionalContext, /Job 25 \(Card header\): Add the watch\?/);
    assert.match(o.additionalContext, /ccam-job answered 25 /);
    assert.deepEqual(asked, [["/api/jobs/questions?session=s-12345678", "tok"]]);
  });

  test("says nothing otherwise", async () => {
    reply = [];
    assert.deepEqual(await run({ session_id: "s", prompt: "hi" }), silent);
    reply = Q;
    const note = { session_id: "s", prompt: "<task-notification>x</task-notification>" };
    assert.deepEqual(await run(note), silent);
    assert.equal(asked.length, 0);
    assert.deepEqual(await run("not json"), silent);
    reply = "error";
    assert.deepEqual(await run({ session_id: "s", prompt: "hi" }), silent);
    assert.deepEqual(await run({ session_id: "s", prompt: "hi" }, "http://127.0.0.1:9"), silent);
    reply = "hang";
    const t = Date.now();
    assert.deepEqual(await run({ session_id: "s", prompt: "hi" }), silent);
    assert.ok(Date.now() - t < 3000);
  });
});
