/**
 * @file speech.ts
 * @description Plays an agent's reply as speech: one reply at a time, part by part (see
 * `speechText.ts`), each part fetched only while the one before it plays, so stopping early costs
 * less. One audio element is used for everything, because phones only let an element the person
 * started with a tap go on by itself.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useSyncExternalStore } from "react";
import { api } from "./api";
import { speechParts } from "./speechText";
import { DEFAULT_VOICE, VOICES, sampleOf } from "./speechVoices";

export interface SpeechState {
  /** The reply being heard (its markdown), or null. */
  text: string | null;
  status: "idle" | "loading" | "playing" | "paused";
  /** Part being heard, from 1, and how many there are. */
  part: number;
  parts: number;
  rate: number;
  voice: string;
  error: string | null;
}

export const RATES = [1, 1.25, 1.5, 2] as const;
const RATE_KEY = "ccam_speech_rate";
const VOICE_KEY = "ccam_speech_voice";
/** 0.05 s of silence, played inside the tap so the phone lets the element play later. */
const SILENCE =
  "data:audio/wav;base64,UklGRrQBAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YZABAACA" +
  "gICA".repeat(133);

function savedVoice(): string {
  try {
    const v = localStorage.getItem(VOICE_KEY);
    return VOICES.find((o) => o.key === v)?.key ?? DEFAULT_VOICE;
  } catch {
    return DEFAULT_VOICE;
  }
}

function savedRate(): number {
  try {
    const r = Number(localStorage.getItem(RATE_KEY));
    return (RATES as readonly number[]).includes(r) ? r : 1;
  } catch {
    return 1;
  }
}

const OFF = { text: null, status: "idle" as const, part: 0, parts: 0, error: null };
let state: SpeechState = { ...OFF, rate: savedRate(), voice: savedVoice() };
const listeners = new Set<() => void>();
let audio: HTMLAudioElement | null = null;
let queue: string[] = [];
let next: Promise<Blob> | null = null;
let url: string | null = null;
/** The current part is in the audio element. */
let ready = false;
/** Goes up with every start and stop, so a late answer for an earlier one is dropped. */
let turn = 0;

function set(patch: Partial<SpeechState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function fetchPart(i: number): Promise<Blob> {
  const p = api.speech(queue[i]!, state.voice);
  p.catch(() => {}); // reported when its turn comes
  return p;
}

function fail(err: unknown) {
  release();
  set({ ...OFF, error: err instanceof Error ? err.message : String(err) });
}

/** Let go of the audio and whatever is on its way. */
function release() {
  turn++;
  next = null;
  queue = [];
  ready = false;
  stopSample();
  audio?.pause();
  if (url) URL.revokeObjectURL(url);
  url = null;
}

async function playPart(i: number) {
  const mine = turn;
  ready = false;
  set({ status: "loading", part: i + 1 });
  try {
    const blob = await (next ?? fetchPart(i));
    if (mine !== turn || !audio) return;
    next = null;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(blob);
    audio.src = url;
    audio.defaultPlaybackRate = state.rate;
    audio.playbackRate = state.rate;
    ready = true;
    // Paused while it was loading: quiet until resumed.
    if (state.status === "paused") return;
    await audio.play();
    if (mine !== turn) return;
    set({ status: "playing" });
    if (i + 1 < queue.length) next = fetchPart(i + 1);
  } catch (err) {
    if (mine === turn) fail(err);
  }
}

function element(): HTMLAudioElement {
  if (audio) return audio;
  audio = new Audio();
  audio.addEventListener("ended", () => {
    // Only the end of a part, not of the silence played inside the tap.
    if (!ready || state.status !== "playing") return;
    if (state.part < queue.length) void playPart(state.part);
    else stopSpeech();
  });
  // The lock screen, a headset button or a phone call can pause and resume it too.
  audio.addEventListener("pause", () => {
    if (ready && state.status === "playing" && !audio!.ended) set({ status: "paused" });
  });
  audio.addEventListener("play", () => {
    if (!ready || state.status !== "paused") return;
    set({ status: "playing" });
    if (!next && state.part < queue.length) next = fetchPart(state.part);
  });
  return audio;
}

/** Start hearing a reply, replacing any other. Call it straight from a tap. */
export function startSpeech(text: string) {
  release();
  queue = speechParts(text);
  if (queue.length === 0) {
    set({ ...OFF, error: "There is nothing to read out in this message." });
    return;
  }
  const el = element();
  el.src = SILENCE;
  void el.play()?.catch(() => {});
  set({ ...OFF, text, parts: queue.length });
  void playPart(0);
}

export function pauseSpeech() {
  if (state.status !== "playing" && state.status !== "loading") return;
  set({ status: "paused" });
  audio?.pause();
}

export function resumeSpeech() {
  if (state.status !== "paused" || !audio) return;
  stopSample();
  if (ready) audio.play().catch(fail);
  else set({ status: "loading" }); // it plays when it arrives
}

export function stopSpeech() {
  release();
  set({ ...OFF });
}

/** The speed, for now and for later. */
export function setSpeechRate(rate: number) {
  if (audio) {
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
  }
  try {
    localStorage.setItem(RATE_KEY, String(rate));
  } catch {
    /* not remembered */
  }
  set({ rate });
}

/** Hear the replies in another voice from now on; one being heard goes on from its current part. */
export function setSpeechVoice(voice: string) {
  stopSample();
  if (voice === state.voice) return;
  try {
    localStorage.setItem(VOICE_KEY, voice);
  } catch {
    /* not remembered */
  }
  set({ voice });
  if (!state.text) return;
  // The same reply from the same part, dropping what was made in the old voice.
  turn++;
  next = null;
  audio?.pause();
  void playPart(state.part - 1);
}

let sample: HTMLAudioElement | null = null;
let sampleUrl: string | null = null;
let sampleTurn = 0;

/** Play a voice's sample, straight from a tap. Resolves when it plays; rejects when it can't. */
export async function playSample(key: string): Promise<void> {
  const voice = VOICES.find((v) => v.key === key);
  if (!voice) return;
  stopSample();
  const mine = sampleTurn;
  sample ??= new Audio();
  sample.src = SILENCE;
  void sample.play()?.catch(() => {});
  const blob = await api.speech(sampleOf(voice), key);
  if (mine !== sampleTurn) return;
  sampleUrl = URL.createObjectURL(blob);
  sample.src = sampleUrl;
  await sample.play();
}

export function stopSample() {
  sampleTurn++;
  sample?.pause();
  if (sampleUrl) URL.revokeObjectURL(sampleUrl);
  sampleUrl = null;
}

/** What is being heard. */
export function useSpeech(): SpeechState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state
  );
}
