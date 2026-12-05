/**
 * @file Verifies that a reopened chat lands on its newest message: messages that arrived since
 * the saved copy, and content that grows after the first scroll, keep the list at the bottom
 * unless the reader has scrolled up.
 */
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptMessage } from "../../../lib/types";

const mocks = vi.hoisted(() => ({ transcript: vi.fn() }));

vi.mock("../../../lib/api", () => ({
  api: {
    sessions: {
      transcripts: vi.fn().mockResolvedValue({ transcripts: [] }),
      transcript: mocks.transcript,
    },
  },
}));

vi.mock("../../../lib/eventBus", () => ({
  eventBus: { subscribe: vi.fn(() => () => {}), onConnection: vi.fn(() => () => {}) },
}));

import { ConversationView } from "../ConversationView";
import { saveChat } from "../../../lib/chatCache";

const say = (text: string): TranscriptMessage => ({
  type: "assistant",
  sender: "assistant",
  timestamp: null,
  content: [{ type: "text", text }],
});

/** A scroll container whose height the test controls; scrollTop is a plain field. */
function fakeLayout(container: HTMLElement, height: { value: number }) {
  Object.defineProperties(container, {
    scrollHeight: { configurable: true, get: () => height.value },
    clientHeight: { configurable: true, value: 600 },
    scrollTop: { configurable: true, writable: true, value: 0 },
  });
}

let resizeCallbacks: Array<() => void> = [];
beforeEach(() => {
  resizeCallbacks = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        resizeCallbacks.push(cb);
      }
      observe() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  mocks.transcript.mockReset();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("ConversationView reopening a chat", () => {
  it("follows messages that came in since the saved copy down to the bottom", async () => {
    saveChat("s1|main", [say("Seen before")], [{ index: 0, line: 1 }], {
      lastLine: 10,
      hasMore: false,
      total: 1,
    });
    let release!: (v: unknown) => void;
    mocks.transcript.mockReturnValueOnce(new Promise((r) => (release = r)));

    render(<ConversationView sessionId="s1" />);
    await screen.findByText("Seen before");
    const container = screen.getByTestId("transcript-scroll-container");
    const height = { value: 1_000 };
    fakeLayout(container, height);
    // The saved copy is shown and scrolled to its bottom before the catch-up lands.
    await act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))));
    expect(container.scrollTop).toBe(1_000);

    height.value = 2_500; // the catch-up adds rows below
    await act(async () => {
      release({
        messages: [say("Arrived while away")],
        total: 1,
        first_line: 11,
        last_line: 12,
        has_more: false,
      });
    });
    await screen.findByText("Arrived while away");
    await waitFor(() => expect(container.scrollTop).toBe(2_500));
  });

  it("stays at the bottom when content grows, but not after the reader scrolled up", async () => {
    mocks.transcript.mockResolvedValueOnce({
      messages: [say("Reply with a code block")],
      total: 1,
      first_line: 1,
      last_line: 1,
      has_more: false,
    });
    render(<ConversationView sessionId="s2" />);
    await screen.findByText("Reply with a code block");
    const container = screen.getByTestId("transcript-scroll-container");
    const height = { value: 1_000 };
    fakeLayout(container, height);
    expect(resizeCallbacks.length).toBeGreaterThan(0);

    height.value = 1_800; // an image or code block finished laying out
    resizeCallbacks.forEach((cb) => cb());
    expect(container.scrollTop).toBe(1_800);

    container.scrollTop = 200; // the reader scrolls well up
    fireEvent.scroll(container);
    height.value = 2_400;
    resizeCallbacks.forEach((cb) => cb());
    expect(container.scrollTop).toBe(200);
  });
});
