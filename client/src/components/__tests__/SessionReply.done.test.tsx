/**
 * @file SessionReply.done.test.tsx
 * @description Done / Mark done: asks once on the page, goes to the Board at once, shows the
 * session under "Done today" while it ends, and reports on the Board when ending fails.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import { clearEnding } from "../../lib/sessionEnding";
import type { Session } from "../../lib/types";
import { Board } from "../../pages/Board";
import { SessionReply } from "../SessionReply";

vi.mock("../../lib/api", () => ({
  api: {
    run: { list: vi.fn() },
    jobs: { list: vi.fn(), timers: vi.fn() },
    sessions: { list: vi.fn(), markDone: vi.fn() },
    terminal: { get: vi.fn(), end: vi.fn(), spawn: vi.fn() },
  },
}));
vi.mock("../NotifyToggle", () => ({ NotifyToggle: () => null }));

const session = (status = "active") =>
  ({
    id: "a",
    name: "My task",
    status,
    provider: "claude",
    cwd: "/tmp",
    started_at: new Date().toISOString(),
    awaiting_input_since: new Date().toISOString(),
    awaiting_reason: "stop",
  }) as unknown as Session;

/** What the server lists; changed by a test when the session has ended. */
let listed: Session;
let finishEnd: () => void;
let failEnd: (message: string) => void;

function show() {
  return render(
    <MemoryRouter initialEntries={["/sessions/a"]}>
      <Routes>
        <Route path="/" element={<Board />} />
        <Route path="/sessions/:id" element={<SessionReply session={listed} />} />
      </Routes>
    </MemoryRouter>
  );
}

const board = () => screen.queryByRole("heading", { name: "Board" });
const group = (title: RegExp) =>
  screen.getByRole("button", { name: title }).closest("section") as HTMLElement;
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.resetAllMocks();
  clearEnding("a");
  window.scrollTo = vi.fn() as never;
  listed = session();
  vi.mocked(api.run.list).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.jobs.list).mockResolvedValue({ jobs: [] });
  vi.mocked(api.jobs.timers).mockResolvedValue({ sessions: [] });
  vi.mocked(api.sessions.list).mockImplementation(
    async (p?: { status?: string }) =>
      ({ sessions: p?.status === listed.status ? [listed] : [] }) as never
  );
  vi.mocked(api.terminal.get).mockResolvedValue({ pane: "%1", screen: "> " });
  vi.mocked(api.terminal.end).mockReturnValue(
    new Promise((resolve, reject) => {
      finishEnd = () => resolve({ ok: true });
      failEnd = (m) => reject(new Error(m));
    })
  );
  vi.mocked(api.sessions.markDone).mockResolvedValue({} as never);
});

describe("SessionReply Done", () => {
  it("goes to the Board at once, under Done today while it is still ending", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    expect(api.terminal.end).not.toHaveBeenCalled();
    click("Yes, done");
    expect(board()).toBeInTheDocument(); // the end request has not answered yet
    expect(api.terminal.end).toHaveBeenCalledWith("a", "claude");
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(within(group(/Done today/)).getByText("Ending…")).toBeInTheDocument();
    await act(async () => {}); // the Board's own load still lists it as live
    expect(within(group(/Done today/)).getByText("My task")).toBeInTheDocument();
    expect(screen.getByText("Nothing waiting on you.")).toBeInTheDocument();

    // Ended, but the server's list lags (Codex): still done, not back under Needs you.
    await act(async () => finishEnd());
    expect(within(group(/Done today/)).getByText("Done")).toBeInTheDocument();
  });

  it("reports on the Board when the agent does not exit, and puts it back under Needs you", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    click("Yes, done");
    await act(async () => failEnd("the agent did not exit"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "My task was not ended: the agent did not exit"
    );
    expect(within(group(/Needs you/)).getByText("My task")).toBeInTheDocument();
    click("Dismiss");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("drops a failure once the server lists the session as completed", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    click("Yes, done");
    listed = session("completed");
    await act(async () => failEnd("connection lost"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(within(group(/Done today/)).getByText("My task")).toBeInTheDocument();
  });

  it("stays on the session when cancelled", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    click("Cancel");
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
    expect(api.terminal.end).not.toHaveBeenCalled();
    expect(board()).not.toBeInTheDocument();
  });

  it("shows the session ending, with no second Done and no sending, if it is opened again", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    click("Yes, done");
    fireEvent.click(screen.getByText("My task"));
    expect(await screen.findByText("Ending…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Done" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "hi" } });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("asks before Mark done on a live session not in tmux", async () => {
    vi.mocked(api.terminal.get).mockRejectedValue(new Error("ENOTMUX"));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Mark done" }));
    expect(api.sessions.markDone).not.toHaveBeenCalled();
    click("Yes, done");
    expect(board()).toBeInTheDocument();
    expect(api.sessions.markDone).toHaveBeenCalledWith("a");
    await act(async () => {});
  });

  it("marks an ended session done without asking", async () => {
    listed = session("abandoned");
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Mark done" }));
    expect(board()).toBeInTheDocument();
    expect(api.sessions.markDone).toHaveBeenCalledWith("a");
    await act(async () => {});
  });
});
