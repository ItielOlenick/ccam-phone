/**
 * @file drafts.test.ts
 * @description Tests for saved message drafts and for sent messages waiting to show in the transcript.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addPendingSend,
  dropPendingSend,
  readDraft,
  resetDraftsForTest,
  settlePendingSends,
  showsAsMessage,
  useDraft,
  usePendingSends,
} from "../drafts";
import type { TranscriptMessage } from "../types";

const human = (text: string, timestamp: string | null, over: object = {}): TranscriptMessage => ({
  type: "user",
  sender: "user",
  timestamp,
  content: [{ type: "text", text }],
  ...over,
});
const pendingOf = (id: string) => renderHook(() => usePendingSends(id)).result.current;
const T0 = "2026-11-25T10:00:00.000Z";
const T1 = "2026-11-25T10:00:05.000Z";

beforeEach(() => {
  localStorage.clear();
  resetDraftsForTest();
  vi.useRealTimers();
});

describe("drafts", () => {
  it("keeps the text per box and gives it back to a new mount", () => {
    const first = renderHook(({ k }) => useDraft(k), { initialProps: { k: "a" } });
    act(() => first.result.current[1]("half a thought"));
    expect(first.result.current[0]).toBe("half a thought");
    first.unmount();
    expect(renderHook(() => useDraft("a")).result.current[0]).toBe("half a thought");
    expect(renderHook(() => useDraft("b")).result.current[0]).toBe("");
  });

  it("switches text with the key and forgets an emptied box", () => {
    const hook = renderHook(({ k }) => useDraft(k), { initialProps: { k: "a" } });
    act(() => hook.result.current[1]("for a"));
    hook.rerender({ k: "b" });
    expect(hook.result.current[0]).toBe("");
    act(() => hook.result.current[1]("for b"));
    hook.rerender({ k: "a" });
    expect(hook.result.current[0]).toBe("for a");
    act(() => hook.result.current[1](""));
    expect(readDraft("a")).toBe("");
    expect(localStorage.getItem("ccam_draft:a")).toBeNull();
    expect(readDraft("b")).toBe("for b");
  });
});

describe("sent messages not read yet", () => {
  it("lists a sent message for its session until the transcript has it", () => {
    settlePendingSends("a", [human("earlier", T0)]);
    addPendingSend("a", "do this  next\nplease");
    expect(pendingOf("a").map((p) => p.text)).toEqual(["do this  next\nplease"]);
    expect(pendingOf("b")).toEqual([]);
    settlePendingSends("a", [human("earlier", T0)]);
    expect(pendingOf("a")).toHaveLength(1);
    settlePendingSends("a", [human("earlier", T0), human("do this next please", T1)]);
    expect(pendingOf("a")).toEqual([]);
  });

  it("is not settled by the same words sent before it", () => {
    settlePendingSends("a", [human("continue", T0)]);
    addPendingSend("a", "continue");
    settlePendingSends("a", [human("continue", T0)]);
    expect(pendingOf("a")).toHaveLength(1);
    settlePendingSends("a", [human("continue", T0), human("continue", T1)]);
    expect(pendingOf("a")).toEqual([]);
  });

  it("settles two identical messages one transcript message each", () => {
    settlePendingSends("a", [human("earlier", T0)]);
    addPendingSend("a", "go");
    addPendingSend("a", "go");
    settlePendingSends("a", [human("earlier", T0), human("go", T1)]);
    expect(pendingOf("a")).toHaveLength(1);
    settlePendingSends("a", [human("go", T1), human("go", "2026-11-25T10:00:09.000Z")]);
    expect(pendingOf("a")).toEqual([]);
  });

  it("is not settled by an agent's or the system's message with the same text", () => {
    addPendingSend("a", "hello");
    const now = new Date().toISOString();
    settlePendingSends("a", [
      human("hello", now, { sender: "system" }),
      human("hello", now, { type: "assistant", sender: "assistant" }),
    ]);
    expect(pendingOf("a")).toHaveLength(1);
  });

  it("with no transcript seen yet, goes by the clock", () => {
    addPendingSend("a", "hello");
    settlePendingSends("a", [human("hello", new Date(Date.now() - 3_600_000).toISOString())]);
    expect(pendingOf("a")).toHaveLength(1);
    settlePendingSends("a", [human("hello", new Date().toISOString())]);
    expect(pendingOf("a")).toEqual([]);
  });

  it("is settled by a message of several lines, which Claude Code wraps as pasted", () => {
    const sent = "And this is relevant?\n\n[Acme prod] Shared links need a look\n\nEmail";
    settlePendingSends("a", [human("earlier", T0)]);
    addPendingSend("a", sent);
    // As typed while idle, and as queued while the agent worked.
    settlePendingSends("a", [
      human("earlier", T0),
      human(`\n\n<pasted_content id="ab4b">\n${sent}\n</pasted_content id="ab4b">\n`, T1),
    ]);
    expect(pendingOf("a")).toEqual([]);
    addPendingSend("a", sent);
    settlePendingSends("a", [
      human(
        `<pasted_content id="dad9">\n${sent}\n</pasted_content id="dad9">`,
        "2026-11-25T10:00:09.000Z"
      ),
    ]);
    expect(pendingOf("a")).toEqual([]);
  });

  it("is settled by a ! shell command, which Claude Code saves as bash-input", () => {
    const cmd = "sudo mkdir -p /mnt/win && ls /mnt/win";
    settlePendingSends("a", [human("earlier", T0)]);
    addPendingSend("a", `! ${cmd}`);
    settlePendingSends("a", [human("earlier", T0), human(`<bash-input> ${cmd}</bash-input>`, T1)]);
    expect(pendingOf("a")).toEqual([]);
  });

  it("matches a long message by its start", () => {
    const long = "x".repeat(20_000);
    addPendingSend("a", long);
    settlePendingSends("a", [human(long.slice(0, 10_240), new Date().toISOString())]);
    expect(pendingOf("a")).toEqual([]);
  });

  it("can be dropped, is saved in the browser, and is forgotten after two hours", () => {
    const id = addPendingSend("a", "one");
    addPendingSend("a", "two");
    dropPendingSend(id);
    expect(pendingOf("a").map((p) => p.text)).toEqual(["two"]);
    expect(JSON.parse(localStorage.getItem("ccam_pending_sends") || "[]")).toHaveLength(1);
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000 + 1000);
    settlePendingSends("b", []);
    expect(pendingOf("a")).toEqual([]);
    expect(localStorage.getItem("ccam_pending_sends")).toBeNull();
  });

  it("leaves slash commands out", () => {
    expect(showsAsMessage("/compact")).toBe(false);
    expect(showsAsMessage("  ")).toBe(false);
    expect(showsAsMessage("fix /tmp/x")).toBe(true);
  });
});
