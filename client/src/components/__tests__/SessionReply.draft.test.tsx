/**
 * @file SessionReply.draft.test.tsx
 * @description Tests that the reply box keeps its text across leaving the page, and that a sent
 * message is listed as not read yet from the moment it is sent.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import { allPendingSends, resetDraftsForTest, usePendingSends } from "../../lib/drafts";
import { takeBack } from "../../lib/outbox";
import type { Session } from "../../lib/types";
import { NewTask } from "../../pages/NewTask";
import { SessionReply } from "../SessionReply";

vi.mock("../../lib/api", () => ({
  api: {
    defaults: { get: vi.fn(), set: vi.fn() },
    run: { list: vi.fn(), cwds: vi.fn(), send: vi.fn() },
    jobs: { list: vi.fn(), timers: vi.fn() },
    sessions: { list: vi.fn(), get: vi.fn() },
    terminal: { codeMode: vi.fn(), get: vi.fn(), send: vi.fn(), spawn: vi.fn(), effort: vi.fn() },
  },
}));

const base = {
  id: "a",
  name: "My task",
  status: "active",
  provider: "claude",
  cwd: "/tmp",
  started_at: new Date().toISOString(),
};
const show = async (over: object = {}) => {
  const view = render(
    <MemoryRouter>
      <SessionReply session={{ ...base, ...over } as unknown as Session} />
    </MemoryRouter>
  );
  await act(async () => {});
  return view;
};
const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const sentTexts = () => vi.mocked(api.terminal.send).mock.calls.map((c) => c[1].text);
const sendsOf = () => allPendingSends().filter((p) => p.sessionId === "a");
const pending = (id = "a") =>
  renderHook(() => usePendingSends(id)).result.current.map((p) => p.text);

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  resetDraftsForTest();
  vi.mocked(api.run.list).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.run.cwds).mockResolvedValue({ items: [] });
  vi.mocked(api.jobs.list).mockResolvedValue({ jobs: [] });
  vi.mocked(api.jobs.timers).mockResolvedValue({ sessions: [] });
  vi.mocked(api.terminal.get).mockResolvedValue({ pane: "%1", screen: "esc to interrupt" });
  vi.mocked(api.terminal.send).mockResolvedValue({ ok: true, screen: "esc to interrupt" });
  vi.mocked(api.terminal.spawn).mockResolvedValue({ pane: "%2", sessionId: "a", ready: true });
  vi.mocked(api.defaults.get).mockResolvedValue({ model: "", effort: "", codeMode: false });
  vi.mocked(api.terminal.codeMode).mockResolvedValue({ codeMode: false });
});

describe("the reply box's text", () => {
  it("is still there after leaving the page and coming back", async () => {
    const first = await show();
    type("half a thought");
    first.unmount();
    await show();
    expect(box().value).toBe("half a thought");
  });

  it("belongs to its session", async () => {
    const first = await show();
    type("for a");
    first.unmount();
    const second = await show({ id: "b" });
    expect(box().value).toBe("");
    type("for b");
    second.unmount();
    await show();
    expect(box().value).toBe("for a");
  });

  it("is gone after it is sent", async () => {
    const first = await show();
    type("do it");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(sentTexts()).toEqual(["do it"]);
    expect(box().value).toBe("");
    first.unmount();
    await show();
    expect(box().value).toBe("");
  });
});

describe("a sent message", () => {
  it("is listed as not read yet before the send has finished, and the box empties", async () => {
    let finish: (v: { ok: true; screen: string }) => void = () => {};
    vi.mocked(api.terminal.send).mockReturnValue(new Promise((r) => (finish = r)));
    await show();
    type("steer left");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(pending()).toEqual(["steer left"]);
    expect(box().value).toBe("");
    await act(async () => finish({ ok: true, screen: "" }));
    expect(pending()).toEqual(["steer left"]);
  });

  it("stays in the conversation, not in the box, when it is refused", async () => {
    vi.mocked(api.terminal.send).mockRejectedValue(new Error("pane is gone"));
    await show();
    type("steer left");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(box().value).toBe("");
    expect(sendsOf()).toMatchObject([
      { text: "steer left", state: "failed", error: "pane is gone", canRetry: true },
    ]);
    // Put back on request, after what was typed meanwhile.
    type("more");
    act(() => takeBack(sendsOf()[0]!.id));
    expect(box().value).toBe("more\n\nsteer left");
    expect(sendsOf()).toEqual([]);
  });

  it("leaves the box free for the next one while it goes out, and they go in order", async () => {
    let finish: (v: { ok: true; screen: string }) => void = () => {};
    vi.mocked(api.terminal.send).mockReturnValueOnce(new Promise((r) => (finish = r)));
    await show();
    type("one");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    type("two");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(sentTexts()).toEqual(["one"]);
    expect(pending()).toEqual(["one", "two"]);
    await act(async () => finish({ ok: true, screen: "" }));
    expect(sentTexts()).toEqual(["one", "two"]);
  });

  it("keeps its place when the page is left while it goes out and the reply is lost", async () => {
    let lose: (e: Error) => void = () => {};
    vi.mocked(api.terminal.send).mockReturnValueOnce(new Promise((_, r) => (lose = r)));
    const first = await show();
    type("steer left");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    first.unmount();
    vi.useFakeTimers();
    await act(async () => lose(new TypeError("Failed to fetch")));
    vi.useRealTimers();
    await show();
    expect(box().value).toBe("");
    expect(pending()).toEqual(["steer left"]);
    expect(sendsOf()[0]!.state).toBe("sending");
    await act(async () => void window.dispatchEvent(new Event("online")));
    expect(sendsOf()[0]!.state).toBe("sent");
    const ids = vi.mocked(api.terminal.send).mock.calls.map((c) => c[1].sendId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it("can't start an ended session twice", async () => {
    vi.mocked(api.terminal.spawn).mockReturnValue(new Promise(() => {}));
    await show({ status: "completed" });
    type("go on");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    type("and this");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("is listed when it continues an ended session, but not when that stops at a question", async () => {
    await show({ status: "completed" });
    type("go on");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(pending()).toEqual(["go on"]);
    resetDraftsForTest();
    vi.mocked(api.terminal.spawn).mockResolvedValue({
      pane: "%2",
      sessionId: "a",
      ready: false,
      key: "k1",
    } as never);
    type("go on again");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(pending()).toEqual([]);
  });

  it("is not listed for a slash command", async () => {
    await show();
    type("/compact");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(sentTexts()).toEqual(["/compact"]);
    expect(pending()).toEqual([]);
  });
});

describe("the New task prompt", () => {
  const open = async (state?: object) => {
    const view = render(
      <MemoryRouter initialEntries={[{ pathname: "/new", state }]}>
        <NewTask />
      </MemoryRouter>
    );
    await act(async () => {});
    return view;
  };
  const prompt = () => screen.getAllByRole("textbox")[0] as HTMLTextAreaElement;

  it("is still there after leaving the page, until the task starts", async () => {
    const first = await open({ cwd: "/tmp" });
    fireEvent.change(prompt(), { target: { value: "build the thing" } });
    first.unmount();
    const second = await open({ cwd: "/tmp" });
    expect(prompt().value).toBe("build the thing");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Start" })));
    expect(vi.mocked(api.terminal.spawn).mock.calls[0]![0]).toMatchObject({
      prompt: "build the thing",
    });
    second.unmount();
    await open({ cwd: "/tmp" });
    expect(prompt().value).toBe("");
  });

  it("a prompt handed over by another page is used and leaves the saved one alone", async () => {
    const first = await open({ cwd: "/tmp" });
    fireEvent.change(prompt(), { target: { value: "my own draft" } });
    first.unmount();
    const second = await open({ cwd: "/tmp", prompt: "handed over" });
    expect(prompt().value).toBe("handed over");
    fireEvent.change(prompt(), { target: { value: "handed over, edited" } });
    second.unmount();
    await open({ cwd: "/tmp" });
    expect(prompt().value).toBe("my own draft");
  });
});
