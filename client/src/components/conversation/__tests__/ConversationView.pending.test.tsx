/**
 * @file ConversationView.pending.test.tsx
 * @description Tests that a message sent from the reply box shows in the conversation at once,
 * marked as not read yet, and turns into a regular message when the transcript has it.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptResult } from "../../../lib/types";

const mocks = vi.hoisted(() => ({
  transcript: vi.fn(),
  handlers: new Set<(message: { type: string; data: { id?: string } }) => void>(),
}));

vi.mock("../../../lib/api", () => ({
  api: {
    sessions: {
      transcripts: vi.fn().mockResolvedValue({ transcripts: [] }),
      transcript: mocks.transcript,
    },
  },
}));

vi.mock("../../../lib/eventBus", () => ({
  eventBus: {
    subscribe: vi.fn((handler: (message: { type: string; data: { id?: string } }) => void) => {
      mocks.handlers.add(handler);
      return () => mocks.handlers.delete(handler);
    }),
    onConnection: vi.fn(() => () => {}),
  },
}));

import { addPendingSend, resetDraftsForTest } from "../../../lib/drafts";
import { ConversationView } from "../ConversationView";

const page = (messages: TranscriptResult["messages"], last: number) => ({
  messages,
  total: messages.length,
  first_line: 1,
  last_line: last,
  has_more: false,
});
const reply = {
  type: "assistant" as const,
  sender: "assistant" as const,
  timestamp: "2026-11-25T10:00:00.000Z",
  content: [{ type: "text" as const, text: "Working on it" }],
};
const row = (text: string) => screen.getByText(text).closest("[data-pending], .relative");
const update = () =>
  act(async () => {
    for (const handler of mocks.handlers) handler({ type: "session_updated", data: { id: "s" } });
  });

beforeEach(() => {
  localStorage.clear();
  resetDraftsForTest();
});
afterEach(() => {
  mocks.transcript.mockReset();
  mocks.handlers.clear();
});

describe("a message sent from the reply box", () => {
  it("shows at once as not read yet, then as a regular message once the transcript has it", async () => {
    mocks.transcript.mockResolvedValueOnce(page([reply], 10));
    render(<ConversationView sessionId="s" />);
    await screen.findByText("Working on it");
    expect(screen.queryByText("Not read yet")).toBeNull();

    mocks.transcript.mockResolvedValue(page([], 10));
    act(() => void addPendingSend("s", "steer left"));
    expect(screen.getByText("steer left")).toBeInTheDocument();
    expect(screen.getByText("Not read yet")).toBeInTheDocument();
    expect(row("steer left")).toHaveAttribute("data-pending", "true");

    // Nothing new in the transcript: it stays as it is.
    await update();
    expect(screen.getByText("Not read yet")).toBeInTheDocument();

    mocks.transcript.mockResolvedValueOnce(
      page(
        [
          {
            type: "user",
            sender: "user",
            timestamp: "2026-11-25T10:01:00.000Z",
            content: [{ type: "text", text: "steer left" }],
          },
        ],
        12
      )
    );
    await update();
    // Generous wait: under a loaded test run the default second was not always enough.
    await waitFor(() => expect(screen.queryByText("Not read yet")).toBeNull(), { timeout: 3000 });
    expect(screen.getAllByText("steer left")).toHaveLength(1);
    expect(row("steer left")).not.toHaveAttribute("data-pending");
  });

  it("is still shown after leaving the page and coming back, and only on its own session", async () => {
    // Like the server: asked for lines after the saved copy, there are none.
    mocks.transcript.mockImplementation((_id: string, params?: { after?: number }) =>
      Promise.resolve(params?.after ? page([], 10) : page([reply], 10))
    );
    addPendingSend("s", "steer left");
    const first = render(<ConversationView sessionId="s" />);
    await screen.findByText("steer left");
    first.unmount();
    const other = render(<ConversationView sessionId="other" />);
    await screen.findByText("Working on it");
    expect(screen.queryByText("steer left")).toBeNull();
    other.unmount();
    render(<ConversationView sessionId="s" />);
    await screen.findByText("steer left");
    expect(screen.getByText("Not read yet")).toBeInTheDocument();
  });

  it("shows in a conversation that has no messages yet", async () => {
    mocks.transcript.mockResolvedValue(page([], 0));
    addPendingSend("s", "first words");
    render(<ConversationView sessionId="s" />);
    await screen.findByText("first words");
    expect(screen.queryByText("No conversation records found.")).toBeNull();
  });
});
