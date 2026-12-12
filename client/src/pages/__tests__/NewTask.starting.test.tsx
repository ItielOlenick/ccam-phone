/**
 * @file NewTask.starting.test.tsx
 * @description A task whose agent has not begun: the New task page shows its terminal and keys (or
 * why it can't be read), opens the session once it begins, and the Board lists it meanwhile.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StartingTasks } from "../../components/StartingTasks";
import { api } from "../../lib/api";
import { NewTask } from "../NewTask";

vi.mock("../../lib/api", () => ({
  api: {
    defaults: { get: vi.fn(), set: vi.fn() },
    run: { cwds: vi.fn() },
    sessions: { get: vi.fn() },
    terminal: {
      codeMode: vi.fn(),
      get: vi.fn(),
      send: vi.fn(),
      end: vi.fn(),
      spawn: vi.fn(),
      starting: vi.fn(),
    },
  },
}));

const ASK = "[oh-my-zsh] Would you like to update? [Y/n]";
const get = vi.mocked(api.terminal.get);
const known = vi.mocked(api.sessions.get);

const open = (at: string) =>
  render(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route path="/new" element={<NewTask />} />
        <Route path="/sessions/:id" element={<div>session page</div>} />
        <Route path="/" element={<div>board page</div>} />
      </Routes>
    </MemoryRouter>
  );
const tick = (ms = 2000) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.mocked(api.run.cwds).mockResolvedValue({ items: [] });
  vi.mocked(api.defaults.get).mockResolvedValue({ model: "", effort: "", codeMode: false });
  vi.mocked(api.terminal.codeMode).mockResolvedValue({ codeMode: false });
});
afterEach(() => vi.useRealTimers());

describe("a task that has not started", () => {
  it("shows the question, answers it and opens the session when it begins", async () => {
    get.mockResolvedValue({ pane: "%1", screen: ASK, state: "starting" });
    known.mockResolvedValue({} as never); // a resumed session is known all along
    vi.mocked(api.terminal.send).mockResolvedValue({ ok: true, screen: `${ASK} n` });
    open("/new?starting=abc");
    await tick();
    expect(screen.getByText(ASK)).toBeInTheDocument();
    expect(screen.getByText(/has not started/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("N"));
    await tick(0);
    expect(api.terminal.send).toHaveBeenCalledWith("abc", { keys: ["n"] });
    expect(screen.queryByText("session page")).toBeNull();
    get.mockResolvedValue({ pane: "%1", screen: "agent", state: "running" });
    await tick();
    expect(screen.getByText("session page")).toBeInTheDocument();
  });

  it("says why the terminal can't be read, and recovers", async () => {
    get.mockRejectedValue(new Error("HTTP 502"));
    open("/new?starting=abc");
    await tick();
    expect(screen.getByText(/can't be read: HTTP 502/)).toBeInTheDocument();
    get.mockResolvedValue({ pane: "%1", screen: ASK, state: "starting" });
    await tick();
    expect(screen.getByText(ASK)).toBeInTheDocument();
    expect(screen.queryByText(/can't be read/)).toBeNull();
  });

  it("shows the output of an agent that failed, without keys", async () => {
    get.mockResolvedValue({ pane: "%1", screen: "[agent exited with code 3]", state: "exited" });
    open("/new?starting=abc");
    await tick();
    expect(screen.getByText(/exited with code 3/)).toBeInTheDocument();
    expect(screen.queryByText("Enter")).toBeNull();
  });

  it("goes to the page when a start is not ready, and says when the window is gone", async () => {
    vi.mocked(api.terminal.spawn).mockResolvedValue({
      pane: "%1",
      sessionId: "abc",
      key: "abc",
      ready: false,
    });
    get.mockRejectedValue(new Error("not running in tmux"));
    known.mockRejectedValue(new Error("not found"));
    render(
      <MemoryRouter
        initialEntries={[{ pathname: "/new", state: { prompt: "do it", cwd: "/home/x" } }]}
      >
        <Routes>
          <Route path="/new" element={<NewTask />} />
        </Routes>
      </MemoryRouter>
    );
    await tick(0);
    fireEvent.click(screen.getByText("Start"));
    await tick();
    expect(screen.getByText(/Its window is closed/)).toBeInTheDocument();
  });

  it("closes it without starting, asked once more", async () => {
    get.mockResolvedValue({ pane: "%1", screen: ASK, state: "starting" });
    vi.mocked(api.terminal.end).mockResolvedValue({ ok: true });
    open("/new?starting=abc");
    await tick();
    fireEvent.click(screen.getByText("Close without starting"));
    expect(api.terminal.end).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Yes, close"));
    await tick(0);
    expect(api.terminal.end).toHaveBeenCalledWith("abc", "claude");
    expect(screen.getByText("board page")).toBeInTheDocument();
  });

  it("a Codex task opens its session once Codex opened its thread and it is recorded", async () => {
    get.mockResolvedValue({ pane: "%1", screen: ASK, state: "starting" });
    known.mockRejectedValue(new Error("not found"));
    open("/new?starting=window-143");
    await tick();
    expect(screen.getByText(ASK)).toBeInTheDocument();
    get.mockResolvedValue({ pane: "%1", screen: "codex", state: "running", sessionId: "cx-1" });
    await tick();
    expect(screen.queryByText("session page")).toBeNull();
    expect(known).toHaveBeenLastCalledWith("cx-1", { events: false });
    known.mockResolvedValue({} as never);
    await tick();
    expect(screen.getByText("session page")).toBeInTheDocument();
  });

  it("a Codex task whose thread doesn't show goes to the Board after about 30 s", async () => {
    get.mockResolvedValue({ pane: "%1", screen: "codex", state: "running" });
    open("/new?starting=window-143");
    await tick(20_000);
    expect(screen.queryByText("board page")).toBeNull();
    await tick(14_000);
    expect(screen.getByText("board page")).toBeInTheDocument();
  });

  it("the Board lists it from its second sighting and links to it", async () => {
    vi.mocked(api.terminal.starting).mockResolvedValue({
      windows: [{ key: "abc", prompt: "/tmp/handoff.md\nmore", cwd: "/home/x/ccam" }],
    });
    render(
      <MemoryRouter>
        <StartingTasks />
      </MemoryRouter>
    );
    await tick(0);
    expect(screen.queryByText("/tmp/handoff.md")).toBeNull();
    await tick(5000);
    expect(screen.getByText("/tmp/handoff.md").closest("a")).toHaveAttribute(
      "href",
      "/new?starting=abc"
    );
    vi.mocked(api.terminal.starting).mockResolvedValue({ windows: [] });
    await tick(5000);
    expect(screen.queryByText("/tmp/handoff.md")).toBeNull();
  });
});
