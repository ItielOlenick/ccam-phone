/**
 * @file ConversationView.subagentModel.test.tsx
 * @description Tests that the conversation reports the model of the subagent on screen, and
 * nothing while the main agent is on screen.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ transcript: vi.fn(), transcripts: vi.fn() }));
vi.mock("../../../lib/api", () => ({
  api: { sessions: { transcripts: mocks.transcripts, transcript: mocks.transcript } },
}));
vi.mock("../../../lib/eventBus", () => ({
  eventBus: { subscribe: vi.fn(() => () => {}), onConnection: vi.fn(() => () => {}) },
}));

import { ConversationView } from "../ConversationView";

const reply = (text: string, model: string) => ({
  type: "assistant" as const,
  sender: "assistant" as const,
  timestamp: "2026-11-25T10:00:00.000Z",
  content: [{ type: "text" as const, text }],
  model,
});
const page = (messages: unknown[]) => ({
  messages,
  total: messages.length,
  first_line: 1,
  last_line: 5,
  has_more: false,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.transcripts.mockResolvedValue({
    transcripts: [
      { id: "main", name: "Main", type: "main", has_transcript: true },
      { id: "w1", name: "worker M1", type: "subagent", has_transcript: true },
    ],
  });
  mocks.transcript.mockImplementation((_id: string, q: { agent_id?: string }) =>
    Promise.resolve(
      q.agent_id === "w1"
        ? page([reply("sub", "claude-opus-5-5"), reply("stopped", "<synthetic>")])
        : page([reply("main", "claude-fable-5-2")])
    )
  );
});

it("reports the subagent's own model, never the main agent's, and null back on main", async () => {
  const onView = vi.fn();
  render(<ConversationView sessionId="s" onSubagentView={onView} />);
  await screen.findByText("main");
  expect(onView).toHaveBeenLastCalledWith(null);

  const picker = await screen.findByRole("combobox");
  fireEvent.change(picker, { target: { value: "w1" } });
  await waitFor(() =>
    expect(onView).toHaveBeenLastCalledWith({ sessionId: "s", model: "claude-opus-5-5" })
  );
  expect(onView).not.toHaveBeenCalledWith({ sessionId: "s", model: "claude-fable-5-2" });

  await screen.findByText("sub");
  // The picker is taken away while a transcript loads, so it is looked up again.
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "main" } });
  await waitFor(() => expect(onView).toHaveBeenLastCalledWith(null));
});
