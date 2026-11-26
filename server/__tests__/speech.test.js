/**
 * @file speech.test.js
 * @description Tests for spoken replies: the route, the cache, the monthly limit and refusals, with
 * a fake ElevenLabs.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speech-"));
process.env.CCAM_SPEECH_CACHE = path.join(dir, "cache");
process.env.CCAM_SPEECH_KEY_FILE = path.join(dir, "key");
process.env.CCAM_SPEECH_MONTHLY_CREDITS = "100";
const speech = require("../lib/speech");

const realFetch = global.fetch;
let calls = [];
/** What the fake ElevenLabs answers next. */
let answer = () => new Response("mp3", { headers: { "character-cost": "10" } });
global.fetch = async (url, opts) => {
  if (!String(url).startsWith("https://api.elevenlabs.io/")) return realFetch(url, opts);
  calls.push({ url, body: JSON.parse(opts.body), key: opts.headers["xi-api-key"] });
  return answer();
};

const app = express();
app.use(express.json());
app.use("/api/speech", require("../routes/speech"));
let server;
const post = (body, headers = {}) =>
  realFetch(`http://127.0.0.1:${server.address().port}/api/speech`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

test.before(async () => {
  server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
});
test.after(() => {
  server.close();
  global.fetch = realFetch;
  fs.rmSync(dir, { recursive: true, force: true });
});
test.beforeEach(() => {
  calls = [];
  answer = () => new Response("mp3", { headers: { "character-cost": "10" } });
  fs.rmSync(process.env.CCAM_SPEECH_CACHE, { recursive: true, force: true });
  fs.writeFileSync(process.env.CCAM_SPEECH_KEY_FILE, "secret\n");
});

test("a text becomes audio once; hearing it again is free", async () => {
  const one = await post({ text: " Hello there. " });
  assert.equal(one.status, 200);
  assert.match(one.headers.get("content-type"), /^audio\/mpeg/);
  assert.equal(await one.text(), "mp3");
  assert.equal(await (await post({ text: "Hello there." })).text(), "mp3");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].key, "secret");
  assert.equal(calls[0].body.text, "Hello there.");
  assert.equal(speech.used(), 10);
});

test("a picked voice is used and kept apart from the others; an unknown one is refused", async () => {
  await post({ text: "Hi." });
  assert.equal((await post({ text: "Hi.", voice: "lily" })).status, 200);
  assert.equal((await post({ text: "Hi.", voice: "lily" })).status, 200);
  assert.deepEqual(
    calls.map((c) => /text-to-speech\/(\w+)/.exec(c.url)[1]),
    [speech.VOICES.callum, speech.VOICES.lily]
  );
  for (const voice of ["nobody", "toString", "", null, 5])
    assert.equal((await post({ text: "Hi.", voice })).status, 400);
  assert.equal(calls.length, 2);
});

test("the page offers the same voices", () => {
  const page = fs.readFileSync(
    path.join(__dirname, "../../client/src/lib/speechVoices.ts"),
    "utf8"
  );
  const keys = [...page.matchAll(/voice\("(?:Male|Female)", "(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(keys, Object.keys(speech.VOICES));
});

test("the same text asked for twice at once is paid for once", async () => {
  await Promise.all([speech.speak("Same."), speech.speak("Same.")]);
  assert.equal(calls.length, 1);
});

test("the monthly limit stops new audio, not audio already made, and starts over", async () => {
  answer = () => new Response("mp3", { headers: { "character-cost": "99" } });
  assert.equal((await post({ text: "First." })).status, 200);
  const over = await post({ text: "Second text." });
  assert.equal(over.status, 429);
  assert.match((await over.json()).error.message, /limit/);
  assert.equal((await post({ text: "First." })).status, 200);
  assert.equal(calls.length, 1);
  fs.writeFileSync(
    path.join(process.env.CCAM_SPEECH_CACHE, "usage.json"),
    JSON.stringify({ month: "2020-01", credits: 99 })
  );
  assert.equal((await post({ text: "Second text." })).status, 200);
});

test("calls in progress count against the limit", async () => {
  const texts = ["a", "b", "c", "d"].map((c) => c.repeat(200)); // 40 credits each
  const done = await Promise.allSettled(texts.map((t) => speech.speak(t)));
  assert.deepEqual(
    done.map((d) => d.status),
    ["fulfilled", "fulfilled", "rejected", "rejected"]
  );
});

test("bad text, no key, refusals and other origins", async () => {
  for (const text of ["", "  ", 5, undefined, "x".repeat(speech.MAX_CHARS + 1)])
    assert.equal((await post({ text })).status, 400);
  assert.equal((await post({ text: "Hi." }, { Origin: "https://evil.example" })).status, 403);
  assert.equal(calls.length, 0);

  answer = () =>
    Response.json({ detail: { status: "quota_exceeded", message: "x" } }, { status: 401 });
  const quota = await post({ text: "Hi." });
  assert.equal(quota.status, 429);
  assert.match((await quota.json()).error.message, /credits are used up/);

  answer = () => Response.json({ detail: { message: "voice not found" } }, { status: 404 });
  const bad = await post({ text: "Hi." });
  assert.equal(bad.status, 502);
  assert.match((await bad.json()).error.message, /voice not found/);

  answer = () => {
    throw new Error("offline");
  };
  assert.equal((await post({ text: "Hi." })).status, 502);
  assert.equal(speech.used(), 0, "failed calls cost nothing");

  fs.rmSync(process.env.CCAM_SPEECH_KEY_FILE);
  assert.equal((await post({ text: "Hi." })).status, 503);
});

test("audio nobody played for a week is deleted", async () => {
  await speech.speak("Old.");
  const [old] = fs.readdirSync(process.env.CCAM_SPEECH_CACHE).filter((f) => f.endsWith(".mp3"));
  const file = path.join(process.env.CCAM_SPEECH_CACHE, old);
  const then = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  fs.utimesSync(file, then, then);
  await speech.speak("New.");
  assert.equal(fs.existsSync(file), false);
});
