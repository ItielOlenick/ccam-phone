/**
 * @file send-once.test.js
 * @description Tests that a delivery runs once per id, and can be tried again after it failed.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("../lib/send-once");

test("a repeat of the same id gets the first result, also while it is still running", async () => {
  let runs = 0;
  const fn = async () => {
    runs += 1;
    await new Promise((r) => setTimeout(r, 20));
    return runs;
  };
  assert.deepEqual(await Promise.all([once("s:1", fn), once("s:1", fn)]), [1, 1]);
  assert.equal(await once("s:1", fn), 1);
  assert.equal(runs, 1);
  assert.equal(await once("s:2", fn), 2);
});

test("a failed delivery can be tried again, and no id means every call runs", async () => {
  await assert.rejects(
    once("s:3", async () => {
      throw new Error("pane is gone");
    })
  );
  assert.equal(await once("s:3", async () => "ok"), "ok");
  let runs = 0;
  await once("", async () => (runs += 1));
  await once("", async () => (runs += 1));
  assert.equal(runs, 2);
});
