/**
 * @file Speech.test.tsx
 * @description Tests for hearing a reply: the Listen button, the player and how parts are fetched.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import { setSpeechRate, setSpeechVoice, stopSpeech } from "../../lib/speech";
import { VOICES } from "../../lib/speechVoices";
import { ListenButton, SpeechBar } from "../Speech";

vi.mock("../../lib/api", () => ({ api: { speech: vi.fn() } }));

const SENTENCE = "This is a sentence of some length that goes on. ";
const LONG = SENTENCE.repeat(28).trim(); // up to 250, 500 and 800: three parts
const el = () => {
  const played = vi.mocked(HTMLMediaElement.prototype.play).mock.contexts;
  return played[played.length - 1] as HTMLAudioElement;
};
const fire = (type: string) => act(async () => void el().dispatchEvent(new Event(type)));
const click = (name: string | RegExp, root: ReturnType<typeof within> = within(document.body)) =>
  act(async () => void fireEvent.click(root.getByRole("button", { name })));
const player = () => within(screen.getByRole("group", { name: "Player" }));
const show = (text = LONG) =>
  render(
    <>
      <ListenButton text={text} labeled />
      <SpeechBar />
    </>
  );

beforeEach(() => {
  localStorage.clear();
  vi.mocked(api.speech).mockReset();
  vi.mocked(api.speech).mockImplementation(async () => new Blob(["mp3"]));
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:part-${++n}`);
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  act(() => {
    stopSpeech();
    setSpeechRate(1);
    setSpeechVoice("callum");
  });
  vi.restoreAllMocks();
});

describe("hearing a reply", () => {
  it("fetches a part only when the one before it plays, and ends on its own", async () => {
    show();
    expect(screen.queryByRole("group", { name: "Player" })).toBeNull();
    await click("Listen");
    expect(player().getByText("1 of 3")).toBeInTheDocument();
    expect(api.speech).toHaveBeenCalledTimes(2);
    expect(el().src).toContain("blob:part-1");
    await fire("ended");
    expect(player().getByText("2 of 3")).toBeInTheDocument();
    expect(api.speech).toHaveBeenCalledTimes(3);
    await fire("ended");
    await fire("ended");
    expect(screen.queryByRole("group", { name: "Player" })).toBeNull();
    expect(api.speech).toHaveBeenCalledTimes(3);
    expect(
      vi
        .mocked(api.speech)
        .mock.calls.map((c) => c[0])
        .join(" ")
    ).toBe(LONG);
  });

  it("starts the sound inside the tap, before anything is fetched", async () => {
    vi.mocked(api.speech).mockReturnValue(new Promise(() => {}));
    show();
    fireEvent.click(screen.getByRole("button", { name: "Listen" }));
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    expect(el().src).toMatch(/^data:audio\/wav/);
    await fire("ended"); // the silence, not a part
    expect(player().getByText("1 of 3")).toBeInTheDocument();
  });

  it("pauses, resumes and stops; stopping fetches no more", async () => {
    show();
    await click("Listen");
    await click("Pause", player());
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    await click("Resume", player());
    await fire("play");
    expect(screen.getAllByRole("button", { name: "Pause" })).toHaveLength(2);
    await click("Stop");
    await fire("ended");
    expect(api.speech).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Listen" })).toBeInTheDocument();
  });

  it("stays quiet when paused while loading, and plays when resumed", async () => {
    let arrive: (b: Blob) => void = () => {};
    vi.mocked(api.speech).mockReturnValueOnce(new Promise((r) => (arrive = r)));
    show("Short.");
    await click("Listen");
    await click("Pause", player());
    await act(async () => arrive(new Blob(["mp3"])));
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1); // only the silence
    await click("Resume", player());
    await fire("play");
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
    expect(player().getByText("Reading")).toBeInTheDocument();
    expect(player().getByRole("button", { name: "Pause" })).toBeInTheDocument();
  });

  it("follows a pause from the lock screen", async () => {
    show();
    await click("Listen");
    await fire("pause");
    expect(player().getByRole("button", { name: "Resume" })).toBeInTheDocument();
    await fire("play");
    expect(player().getByRole("button", { name: "Pause" })).toBeInTheDocument();
  });

  it("drops a late answer after another reply was started", async () => {
    let late: (b: Blob) => void = () => {};
    vi.mocked(api.speech).mockReturnValueOnce(new Promise((r) => (late = r)));
    render(
      <>
        <ListenButton text="First one." labeled />
        <ListenButton text="Second one." labeled />
      </>
    );
    await act(
      async () => void fireEvent.click(screen.getAllByRole("button", { name: "Listen" })[0]!)
    );
    await click("Listen");
    expect(el().src).toContain("blob:part-1");
    await act(async () => late(new Blob(["old"])));
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Listen",
      "Pause",
    ]);
  });

  it("changes the speed now, for the next part and for later", async () => {
    show();
    await click("Listen");
    await click("Speed 1×");
    expect(el().playbackRate).toBe(1.25);
    await fire("ended");
    expect(el().playbackRate).toBe(1.25);
    expect(localStorage.getItem("ccam_speech_rate")).toBe("1.25");
    await click("Speed 1.25×");
    await click("Speed 1.5×");
    await click("Speed 2×");
    expect(el().playbackRate).toBe(1);
  });

  it("says why it can't be heard, and what has nothing to say", async () => {
    vi.mocked(api.speech).mockRejectedValue(new Error("the ElevenLabs credits are used up"));
    const { unmount } = show();
    await click("Listen");
    expect(screen.getByText(/the ElevenLabs credits are used up/)).toBeInTheDocument();
    await click("Dismiss");
    expect(screen.queryByText(/credits/)).toBeNull();
    unmount();
    show("---");
    await click("Listen");
    expect(screen.getByText(/nothing to read out/)).toBeInTheDocument();
  });

  it("stops when the page is left", async () => {
    const { unmount } = show();
    await click("Listen");
    unmount();
    show();
    expect(screen.getByRole("button", { name: "Listen" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Player" })).toBeNull();
  });
});

describe("choosing the voice", () => {
  const voices = () => vi.mocked(api.speech).mock.calls.map((c) => c[1]);

  it("pauses the reply and tries voices without making the reply again", async () => {
    show();
    await click("Listen");
    await click("Voice Callum");
    expect(player().getByRole("button", { name: "Resume" })).toBeInTheDocument();
    await click("Lily");
    await click("George");
    expect(voices()).toEqual(["callum", "callum", "lily", "george"]);
    expect(api.speech).toHaveBeenLastCalledWith(expect.stringContaining("I'm George"), "george");
    expect(player().getByText(/Warm storyteller/)).toBeInTheDocument();
    await click("Cancel");
    await fire("play");
    expect(screen.queryByRole("button", { name: "Lily" })).toBeNull();
    expect(player().getByRole("button", { name: "Voice Callum" })).toBeInTheDocument();
    expect(player().getByRole("button", { name: "Pause" })).toBeInTheDocument();
    expect(voices()).toHaveLength(4);
  });

  it("goes on from the same part in the confirmed voice, and remembers it", async () => {
    show();
    await click("Listen");
    await fire("ended");
    const part = vi.mocked(api.speech).mock.calls[1]![0];
    await click("Voice Callum");
    await click("Lily");
    vi.mocked(api.speech).mockClear();
    await click("Use Lily");
    expect(vi.mocked(api.speech).mock.calls[0]).toEqual([part, "lily"]);
    expect(voices()).toEqual(["lily", "lily"]);
    expect(player().getByText("2 of 3")).toBeInTheDocument();
    expect(player().getByRole("button", { name: "Pause" })).toBeInTheDocument();
    expect(localStorage.getItem("ccam_speech_voice")).toBe("lily");
  });

  it("makes nothing again when the same voice is confirmed, and stays paused on Cancel if it was", async () => {
    show();
    await click("Listen");
    await click("Pause", player());
    await click("Voice Callum");
    await click("Use Callum");
    expect(api.speech).toHaveBeenCalledTimes(2);
    await fire("play");
    await click("Pause", player());
    const plays = vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length;
    await click("Voice Callum");
    await click("Cancel");
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(plays);
    expect(player().getByRole("button", { name: "Resume" })).toBeInTheDocument();
  });

  it("drops a late sample after Cancel, and says why one can't play", async () => {
    show();
    await click("Listen");
    await click("Voice Callum");
    let late: (b: Blob) => void = () => {};
    vi.mocked(api.speech).mockReturnValueOnce(new Promise((r) => (late = r)));
    await click("Lily");
    vi.mocked(api.speech).mockRejectedValueOnce(new Error("limit used up"));
    await click("Adam");
    expect(player().getByText(/limit used up/)).toBeInTheDocument();
    const made = vi.mocked(URL.createObjectURL).mock.calls.length;
    await click("Cancel");
    await act(async () => late(new Blob(["old"])));
    expect(URL.createObjectURL).toHaveBeenCalledTimes(made);
  });

  it("offers each voice once", () => {
    expect(VOICES).toHaveLength(22);
    expect(new Set(VOICES.map((v) => v.key)).size).toBe(22);
  });
});
