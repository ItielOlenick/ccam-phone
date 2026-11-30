/**
 * @file outbox.test.ts
 * @description Tests that a message is asked again with the same id while the connection fails,
 * stops when it has arrived, and is marked as not sent otherwise.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { addPendingSend, allPendingSends, readDraft, resetDraftsForTest } from "../drafts";
import { settlePendingSends } from "../drafts";
import { resumeOutbox, retrySend, sendText, sendVia, takeBack } from "../outbox";

vi.mock("../api", () => ({ api: { terminal: { send: vi.fn() } } }));
const send = vi.mocked(api.terminal.send);
const lost = () => new TypeError("Failed to fetch");
const ok = { ok: true as const, screen: "s" };
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let n = 0;
/** A session of its own per test: sends of one session wait for each other. */
let sid = "";

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  localStorage.clear();
  resetDraftsForTest();
  sid = `s${n++}`;
});
afterEach(() => vi.useRealTimers());

it("asks again with the same id until it gets through", async () => {
  send.mockRejectedValueOnce(lost()).mockRejectedValueOnce(new Error("HTTP 502"));
  send.mockResolvedValue(ok);
  const done = sendText(sid, "hi");
  await tick(5000);
  expect(await done).toBe("s");
  expect(new Set(send.mock.calls.map((c) => c[1].sendId)).size).toBe(1);
  expect(send).toHaveBeenCalledTimes(3);
  expect(allPendingSends()[0]!.state).toBe("sent");
});

it("gives up a try that hangs and asks again", async () => {
  send.mockImplementationOnce(
    (_s, _b, signal) =>
      new Promise((_, no) =>
        signal!.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")))
      )
  );
  send.mockResolvedValue(ok);
  void sendText(sid, "hi");
  await tick(12_000);
  expect(allPendingSends()[0]!.state).toBe("sent");
});

it("is not asked again after it showed up in the chat", async () => {
  send.mockRejectedValue(lost());
  void sendText(sid, "hi");
  await tick(100);
  settlePendingSends(sid, [
    {
      type: "user",
      sender: "user",
      timestamp: new Date().toISOString(),
      content: [{ type: "text", text: "hi" }],
    },
  ]);
  await tick(120_000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(allPendingSends()).toEqual([]);
  expect(readDraft(sid)).toBe("");
});

it("is marked not sent when there is no connection, and can be tried again or taken back", async () => {
  send.mockRejectedValue(lost());
  void sendText(sid, "hi");
  await tick(90_000);
  // Still trying after a minute and a half on a bad connection.
  expect(allPendingSends()[0]!.state).toBe("sending");
  await tick(10 * 60_000);
  const p = allPendingSends()[0]!;
  expect(p).toMatchObject({ state: "failed", error: "no connection" });
  expect(readDraft(sid)).toBe("");
  send.mockResolvedValue(ok);
  expect(await retrySend(p.id)).toBe("s");
  expect(send.mock.lastCall![1].sendId).toBe(p.id);
  expect(allPendingSends()[0]!.state).toBe("sent");
  takeBack(p.id); // went out: stays
  expect(allPendingSends()).toHaveLength(1);
});

it("is not asked again after a refusal", async () => {
  send.mockRejectedValue(new Error("not running in tmux"));
  expect(await sendText(sid, "hi")).toBeNull();
  await tick(120_000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(allPendingSends()[0]).toMatchObject({ state: "failed", error: "not running in tmux" });
});

it("does not send a message that slept too long", async () => {
  send.mockRejectedValue(lost());
  void sendText(sid, "hi");
  await tick(10);
  vi.setSystemTime(Date.now() + 60 * 60 * 1000);
  window.dispatchEvent(new Event("online"));
  await tick(10);
  expect(send).toHaveBeenCalledTimes(1);
  expect(allPendingSends()[0]!.state).toBe("failed");
});

it("sends other ways once, and says when it may have arrived", async () => {
  const fn = vi.fn().mockRejectedValue(lost());
  await sendVia(sid, "go on", fn);
  await tick(120_000);
  expect(fn).toHaveBeenCalledTimes(1);
  expect(allPendingSends()[0]!.error).toMatch(/check the chat/);
  resetDraftsForTest();
  await sendVia(sid, "go on", async () => false);
  expect(allPendingSends()).toEqual([]);
});

it("after a reload finishes a recent one and marks the rest", async () => {
  send.mockResolvedValue(ok);
  const recent = addPendingSend(sid, "recent", { state: "sending", canRetry: true });
  addPendingSend(`${sid}b`, "old", {
    state: "sending",
    canRetry: true,
    at: Date.now() - 3_600_000,
  });
  addPendingSend(`${sid}c`, "resume", { state: "sending" });
  resumeOutbox();
  await tick(10);
  expect(send.mock.calls.map((c) => c[1])).toEqual([{ text: "recent", sendId: recent }]);
  expect(allPendingSends().map((p) => p.state)).toEqual(["sent", "failed", "failed"]);
});
