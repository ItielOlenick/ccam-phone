/**
 * @file MessageList.leanMeta.test.tsx
 * @description Verifies that, in the phone (lean) chat, agent messages after the first in a run
 * tool calls included, keep the header line with their time and token counts, without the name.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import type { TranscriptMessage } from "../../../lib/types";

vi.mock("../../../lib/lean", () => ({ LEAN: true }));

import { MessageList } from "../MessageList";
import { fmt } from "../../../lib/format";
import { setShowTokens } from "../../../lib/chatPrefs";

function agent(partial: Partial<TranscriptMessage>): TranscriptMessage {
  return {
    type: "assistant",
    sender: "assistant",
    timestamp: "2026-12-05T14:42:00.000Z",
    content: [],
    ...partial,
  };
}

describe("MessageList — lean continued rows", () => {
  beforeEach(() => setShowTokens(true));
  afterEach(() => localStorage.clear());

  it("keeps time and tokens on every later agent row, tool calls included", () => {
    const messages: TranscriptMessage[] = [
      agent({
        usage: { input_tokens: 100, output_tokens: 10 },
        content: [{ type: "text", text: "First message" }],
      }),
      agent({
        usage: {
          input_tokens: 2,
          output_tokens: 1200,
          cache_read_input_tokens: 180000,
          cache_creation_input_tokens: 2000,
        },
        content: [{ type: "text", text: "Second message" }],
      }),
      agent({
        usage: { input_tokens: 183000, output_tokens: 50 },
        content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }],
      }),
      agent({
        usage: { input_tokens: 0, output_tokens: 0 },
        content: [{ type: "text", text: "Synthetic row" }],
      }),
    ];
    render(<MessageList messages={messages} loading={false} />);

    const headers = screen.getAllByTestId("message-header");
    const [, second, third, fourth] = headers as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    const shown = headers.filter((h) => !h.className.split(" ").includes("hidden"));
    // Every row keeps the line, the tool-only row 3 too.
    expect(headers).toHaveLength(4);
    expect(shown).toEqual(headers);
    // The name only on the first row of the run.
    expect(screen.getAllByText("Assistant")).toHaveLength(1);
    // Later message: its time and token counts.
    expect(second.textContent).toMatch(/\d\d:\d\d/);
    // Input, cache read, cache written and output each on their own.
    expect(within(second).getByText(/^↓/).textContent).toBe("↓ 2");
    expect(within(second).getByText(/^cache/).textContent).toBe(`cache ${fmt(180000)}`);
    expect(within(second).getByText(/^\+/).textContent).toBe(`+${fmt(2000)}`);
    expect(within(second).getByText(/^↑/)).toBeInTheDocument();
    expect(within(third).getByText(/^↑/)).toBeInTheDocument();
    // A row with no tokens keeps its time, without zero counts.
    expect(fourth.textContent).toMatch(/\d\d:\d\d/);
    expect(within(fourth).queryByText(/^↓/)).toBeNull();
  });

  it("hides every token count while the switch is off, keeping the time", () => {
    localStorage.clear();
    const messages: TranscriptMessage[] = [
      agent({
        usage: { input_tokens: 5, output_tokens: 10 },
        content: [{ type: "text", text: "First" }],
      }),
      agent({
        usage: { input_tokens: 2, output_tokens: 7, cache_read_input_tokens: 9000 },
        content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }],
      }),
    ];
    render(<MessageList messages={messages} loading={false} />);
    expect(screen.queryByText(/^↓/)).toBeNull();
    expect(screen.queryByText(/^cache/)).toBeNull();
    expect(screen.queryByText(/^↑/)).toBeNull();
    for (const h of screen.getAllByTestId("message-header")) {
      expect(h.textContent).toMatch(/\d\d:\d\d/);
    }
    // Turning it on shows them in place, without a reload.
    act(() => setShowTokens(true));
    expect(screen.getAllByText(/^↓/)).toHaveLength(2);
  });
});
