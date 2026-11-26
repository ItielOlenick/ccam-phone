/**
 * @file speech.js
 * @description Turns a piece of an agent's reply into spoken audio with ElevenLabs. Audio is kept on
 * disk for a week, so hearing the same text again costs nothing. The ElevenLabs credits are shared
 * with another product of the same account, so this stops at a monthly limit of its own
 * (`CCAM_SPEECH_MONTHLY_CREDITS`). The key is read from `CCAM_SPEECH_KEY_FILE`, by default
 * `~/.config/ccam/elevenlabs-key`; without it speech is off.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const API = "https://api.elevenlabs.io/v1/text-to-speech";
/** Longest text per call; the page splits a reply into parts below this. */
const MAX_CHARS = 1200;
const KEEP_MS = 7 * 24 * 3600 * 1000;
const TIMEOUT_MS = 45000;
/** Measured 2026-11-24 for eleven_v4_turbo: 0.2 credits a character. */
const CREDITS_PER_CHAR = 0.2;

/** The voices offered, by name: ElevenLabs' own (the same list as `client/src/lib/speechVoices.ts`). */
const VOICES = {
  callum: "N2lVS1w4EtoT3dr4eOWO",
  adam: "pNInz6obpgDQGcFmaJgB",
  brian: "nPczCjzI2devNBz1zQrb",
  daniel: "onwK4e9ZLuTAKqWW03F9",
  george: "JBFqnCBsd6RMkjVDRZzb",
  eric: "cjVigY5qzO86Huf0OWal",
  liam: "TX3LPaxmHKxFdv7VOQHJ",
  roger: "CwhRBWXzGAHq8TQ4Fs17",
  charlie: "IKne3meq5aSn9XLyUdCD",
  chris: "iP95p4xoKVk53GoZ742B",
  bill: "pqHfZKP75CvOlQylNhV4",
  will: "bIHbv24MWmeRgasZH58o",
  harry: "SOYHLrjzK2X1ezoPC6cr",
  river: "SAz9YHcvj6GT2YYXdXww",
  lily: "pFZP5JQG7iQjIQuC4Bku",
  sarah: "EXAVITQu4vr4xnSDxMaL",
  jessica: "cgSgspJ2msm6clMCkdW9",
  laura: "FGY2WhTYpPnrIDTdsKH5",
  alice: "Xb7hH8MSUJpSbSDYk0k2",
  matilda: "XrExE9yKIg1WjnnlVkGX",
  aria: "9BWtsMINqrJLrRacOk9x",
  rachel: "21m00Tcm4TlvDq8ikWAM",
};
const DEFAULT_VOICE = "callum";

const model = () => process.env.CCAM_SPEECH_MODEL || "eleven_v4_turbo";
const limit = () => Number(process.env.CCAM_SPEECH_MONTHLY_CREDITS) || 30000;
const keyFile = () =>
  process.env.CCAM_SPEECH_KEY_FILE || path.join(os.homedir(), ".config/ccam/elevenlabs-key");
const cacheDir = () =>
  process.env.CCAM_SPEECH_CACHE || path.join(os.homedir(), ".cache/ccam/speech");
const usageFile = () => path.join(cacheDir(), "usage.json");

const fail = (code, message) => Object.assign(new Error(message), { code });

function readKey() {
  try {
    return fs.readFileSync(keyFile(), "utf8").trim();
  } catch {
    return "";
  }
}

/** Credits used this calendar month (UTC). */
function used() {
  try {
    const u = JSON.parse(fs.readFileSync(usageFile(), "utf8"));
    return u.month === new Date().toISOString().slice(0, 7) ? Number(u.credits) || 0 : 0;
  } catch {
    return 0;
  }
}

function addUsed(credits) {
  const next = { month: new Date().toISOString().slice(0, 7), credits: used() + credits };
  fs.writeFileSync(usageFile(), JSON.stringify(next));
}

/** Delete audio nobody has played for a week. */
function prune() {
  for (const f of fs.readdirSync(cacheDir())) {
    const p = path.join(cacheDir(), f);
    if (f.endsWith(".mp3") && Date.now() - fs.statSync(p).mtimeMs > KEEP_MS) fs.rmSync(p);
  }
}

/** Why ElevenLabs refused, in words for the page. */
async function refusal(res) {
  const body = await res.json().catch(() => ({}));
  const d = body?.detail;
  const code = d?.status || d?.code || "";
  if (/quota/i.test(code)) return fail("EQUOTA", "the ElevenLabs credits are used up");
  const said = typeof d === "string" ? d : d?.message;
  return fail("ESPEECH", `ElevenLabs: ${String(said || `HTTP ${res.status}`).slice(0, 200)}`);
}

/** Cache key -> the call in progress, so the same text asked for twice is paid for once. */
const making = new Map();
/** Credits of the calls in progress, counted against the limit before they are known. */
let pending = 0;

async function make(text, voiceId, file) {
  const key = readKey();
  if (!key) throw fail("ENOKEY", "speech is not set up (no ElevenLabs key)");
  const estimate = Math.ceil(text.length * CREDITS_PER_CHAR);
  if (used() + pending + estimate > limit())
    throw fail("EQUOTA", `this month's limit for listening is used up (${limit()} credits)`);
  pending += estimate;
  try {
    const res = await fetch(`${API}/${voiceId}?output_format=mp3_44100_64`, {
      method: "POST",
      headers: { "xi-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ text, model_id: model() }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((err) => {
      throw fail("ESPEECH", `ElevenLabs could not be reached (${err.message})`);
    });
    if (!res.ok) throw await refusal(res);
    const audio = Buffer.from(await res.arrayBuffer());
    addUsed(Number(res.headers.get("character-cost")) || estimate);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, audio);
    fs.renameSync(tmp, file);
    prune();
    return audio;
  } finally {
    pending -= estimate;
  }
}

/**
 * Spoken audio for a text.
 * @param {string} text
 * @param {string} [voice] one of VOICES
 * @returns {Promise<Buffer>} MP3. Throws EBADTEXT, EBADVOICE, ENOKEY, EQUOTA or ESPEECH.
 */
async function speak(text, voice = DEFAULT_VOICE) {
  if (!Object.hasOwn(VOICES, voice)) throw fail("EBADVOICE", "unknown voice");
  const voiceId = VOICES[voice];
  const said = String(text || "").trim();
  if (!said) throw fail("EBADTEXT", "nothing to say");
  if (said.length > MAX_CHARS) throw fail("EBADTEXT", "text too long");
  fs.mkdirSync(cacheDir(), { recursive: true, mode: 0o700 });
  const id = crypto.createHash("sha256").update(`${voiceId}\n${model()}\n${said}`).digest("hex");
  const file = path.join(cacheDir(), `${id}.mp3`);
  try {
    const audio = fs.readFileSync(file);
    const now = new Date();
    fs.utimesSync(file, now, now);
    return audio;
  } catch {
    /* not made yet */
  }
  if (!making.has(id))
    making.set(
      id,
      make(said, voiceId, file).finally(() => making.delete(id))
    );
  return making.get(id);
}

module.exports = { speak, used, MAX_CHARS, VOICES };
