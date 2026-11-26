/**
 * @file presence-mark.test.js
 * @description Tests for lib/presence-mark.js: the file it writes for time tracking, input checks,
 * and the off switch.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { mark } = require("../lib/presence-mark");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "presence-"));
const file = path.join(dir, "sub", "ccam.json");

test("writes ts, session and kind", () => {
  process.env.CCAM_PRESENCE_FILE = file;
  const before = Math.floor(Date.now() / 1000);
  assert.equal(mark("82fbc80f-1234-5678-9abc-def012345678", "send"), true);
  const rec = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(rec.session, "82fbc80f-1234-5678-9abc-def012345678");
  assert.equal(rec.kind, "send");
  assert.ok(rec.ts >= before);
});

test("rejects a bad session id and an unknown kind", () => {
  process.env.CCAM_PRESENCE_FILE = file;
  mark("../../etc/passwd", "rm");
  const rec = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(rec.session, null);
  assert.equal(rec.kind, "ui");
});

test("empty CCAM_PRESENCE_FILE turns it off", () => {
  process.env.CCAM_PRESENCE_FILE = "";
  assert.equal(mark("82fbc80f-1234", "ui"), false);
  delete process.env.CCAM_PRESENCE_FILE;
});
