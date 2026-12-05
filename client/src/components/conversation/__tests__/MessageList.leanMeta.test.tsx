/**
 * @file MessageList.leanMeta.test.tsx
 * @description Verifies that, in the phone (lean) chat, agent messages after the first in a run
 * keep the header line with their time and token counts (without the name), and tool-only rows don't.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { TranscriptMessage } from "../../../lib/types";

vi.mock("../../../lib/lean", () => ({ LEAN: true }));

import { MessageList } from "../MessageList";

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
  it("keeps time and tokens on each later agent message, not on tool-only rows", () => {
    const messages: TranscriptMessage[] = [
      agent({
        usage: { input_tokens: 100, output_tokens: 10 },
        content: [{ type: "text", text: "First message" }],
      }),
      agent({
        usage: { input_tokens: 182000, output_tokens: 1200 },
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
    const [, second, , fourth] = headers as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    const shown = headers.filter((h) => !h.className.split(" ").includes("hidden"));
    // Rows 1, 2 and 4 keep the line; the tool-only row 3 doesn't.
    expect(headers).toHaveLength(4);
    expect(shown).toEqual([headers[0], second, fourth]);
    // The name only on the first row of the run.
    expect(screen.getAllByText("Assistant")).toHaveLength(1);
    // Later message: its time and token counts.
    expect(second.textContent).toMatch(/\d\d:\d\d/);
    expect(within(second).getByText(/^↓/)).toBeInTheDocument();
    expect(within(second).getByText(/^↑/)).toBeInTheDocument();
    // A row with no tokens keeps its time, without zero counts.
    expect(fourth.textContent).toMatch(/\d\d:\d\d/);
    expect(within(fourth).queryByText(/^↓/)).toBeNull();
  });
});
