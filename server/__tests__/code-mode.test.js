/**
 * @file code-mode.test.js
 * @description Tests for lib/code-mode.js and routes/defaults.js: telling a Code Mode chat from
 * its transcript, and saving the dashboard's defaults for a new task.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-codemode-"));
process.env.CLAUDE_HOME = path.join(dir, "claude");
process.env.DASHBOARD_DATA_DIR = path.join(dir, "data");
const codeMode = require("../lib/code-mode");

let server;
let base;
before(async () => {
  const app = require("express")();
  app.use(require("express").json());
  app.use("/d", require("../routes/defaults"));
  await new Promise((r) => (server = app.listen(0, "127.0.0.1", r)));
  base = `http://127.0.0.1:${server.address().port}/d`;
});
after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a chat is Code Mode when its transcript has the repl-mode row", () => {
  const proj = path.join(dir, "claude", "projects", "-p");
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(
    path.join(proj, "11111111-aaaa.jsonl"),
    '{"type":"user"}\n{"type":"repl-mode","replMode":true}\n'
  );
  fs.writeFileSync(path.join(proj, "22222222-aaaa.jsonl"), '{"type":"user"}\n');
  assert.equal(codeMode.sessionCodeMode("11111111-aaaa"), true);
  assert.equal(codeMode.sessionCodeMode("22222222-aaaa"), false);
  assert.equal(codeMode.sessionCodeMode("33333333-aaaa"), null);
  assert.equal(codeMode.sessionCodeMode("../etc"), null);
});

test("defaults: empty until saved, saved in parts, bad values refused", async () => {
  const get = async () => (await fetch(base)).json();
  const put = async (body) => {
    const res = await fetch(base, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const codex = { codexModel: "", codexEffort: "" };
  assert.deepEqual(await get(), { model: "", effort: "", codeMode: false, ...codex });
  assert.deepEqual((await put({ codeMode: true })).body, {
    model: "",
    effort: "",
    codeMode: true,
    ...codex,
  });
  assert.deepEqual((await put({ model: "sonnet", effort: "high" })).body, {
    model: "sonnet",
    effort: "high",
    codeMode: true,
    ...codex,
  });
  assert.equal((await put({ model: "gpt" })).status, 400);
  assert.equal((await put({ effort: "huge" })).status, 400);
  assert.equal((await put({ codeMode: "on" })).status, 400);
  assert.deepEqual(await get(), { model: "sonnet", effort: "high", codeMode: true, ...codex });
  assert.deepEqual((await put({ model: "" })).body.model, "");
});
