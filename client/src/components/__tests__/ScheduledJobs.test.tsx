/**
 * @file ScheduledJobs.test.tsx
 * @description Scheduled jobs on the Board and the session page: every state and action, the alerts
 * under "Needs you", the badge on a session with a job, Done's warning about it, the Jobs page, a
 * job's own page, and the row in a conversation where a job started.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The home zone is read when lib/jobs loads, so it is set before the imports below.
vi.hoisted(() => {
  vi.stubEnv("VITE_CCAM_HOME_ZONE", "Europe/Paris");
  vi.stubEnv("VITE_CCAM_HOME_ZONE_LABEL", "Paris");
});
import { api } from "../../lib/api";
import {
  dueTime,
  fromNow,
  jobFor,
  jobTime,
  loadJobs,
  localInput,
  startsWhen,
  HOME,
  ET,
} from "../../lib/jobs";
import type { Job, JobChange, JobDetail } from "../../lib/jobs";
import { loadTimers } from "../../lib/timers";
import type { SessionTimer, SessionTimers } from "../../lib/timers";
import type { Session } from "../../lib/types";
import { Board } from "../../pages/Board";
import { JobPage } from "../../pages/JobPage";
import { Jobs } from "../../pages/Jobs";
import { MessageList } from "../conversation/MessageList";
import { changeTitle } from "../ScheduledJobs";
import { SessionReply } from "../SessionReply";

vi.mock("../../lib/api", () => ({
  api: {
    run: { list: vi.fn() },
    sessions: { list: vi.fn(), markDone: vi.fn() },
    terminal: { get: vi.fn(), end: vi.fn(), spawn: vi.fn() },
    jobs: {
      list: vi.fn(),
      all: vi.fn(),
      timers: vi.fn(),
      moveTimers: vi.fn(),
      get: vi.fn(),
      edit: vi.fn(),
      runNow: vi.fn(),
      cancel: vi.fn(),
      dismiss: vi.fn(),
    },
  },
}));
vi.mock("../NotifyToggle", () => ({ NotifyToggle: () => null }));

const job = (over: Partial<Job> = {}): Job => ({
  id: 1,
  title: "Release 12",
  state: "pending",
  session_id: "a",
  ran_session_id: null,
  session_name: "My task",
  cwd: null,
  prompt: "do it",
  due_at: "2026-11-25T02:07:00.000Z",
  window_start: "2026-11-25T02:07:00.000Z",
  window_end: "2026-11-25T02:37:00.000Z",
  started_at: null,
  finished_at: null,
  result: null,
  created_by: "user",
  authorized_by: null,
  wait_reason: null,
  moved_to: null,
  dismissed_at: null,
  attention: null,
  about: null,
  ticket: null,
  files: [],
  after: [],
  asap: false,
  only_if_done: false,
  question: null,
  question_open: false,
  answer: null,
  answered_at: null,
  last_change: null,
  prod: false,
  progress: null,
  progress_at: null,
  created_at: "2026-11-24T18:00:00.000Z",
  created_by_name: null,
  ...over,
});
const session = {
  id: "a",
  name: "My task",
  status: "active",
  provider: "claude",
  cwd: "/tmp",
  started_at: new Date().toISOString(),
  awaiting_input_since: new Date().toISOString(),
  awaiting_reason: "stop",
} as unknown as Session;

/** What a page passed to the new task form. */
function Given() {
  return <div>{(useLocation().state as { prompt: string }).prompt}</div>;
}

/** Open every folded card. */
const unfold = () =>
  act(async () => {
    document
      .querySelectorAll<HTMLElement>('[aria-expanded="false"]')
      .forEach((b) => b.closest(".rounded-xl") && b.click());
  });

async function show(jobs: Job[], at = "/", open = true) {
  vi.mocked(api.jobs.list).mockResolvedValue({ jobs });
  render(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route path="/" element={<Board />} />
        <Route path="/sessions/:id" element={<SessionReply session={session} />} />
        <Route path="/jobs" element={<Jobs />} />
        <Route path="/jobs/:id" element={<JobPage />} />
        <Route path="/new" element={<Given />} />
      </Routes>
    </MemoryRouter>
  );
  await act(() => loadJobs());
  await act(() => loadTimers());
  if (open) await unfold();
}
const timer = (over: Partial<SessionTimer> = {}): SessionTimer => ({
  id: "fe64253d",
  due_at: "2026-11-24T02:07:00.000Z",
  recurring: false,
  cron: "7 2 24 11 *",
  prompt: "ABC-1025 prod release",
  sure: true,
  movable: true,
  job: null,
  ...over,
});
const held = (timers: SessionTimer[], over: Partial<SessionTimers> = {}) =>
  vi.mocked(api.jobs.timers).mockResolvedValue({
    sessions: [{ session_id: "a", session_name: "My task", moving: null, timers, ...over }],
  });
const click = (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.run.list).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.jobs.timers).mockResolvedValue({ sessions: [] });
  vi.mocked(api.jobs.moveTimers).mockResolvedValue({ job: job() });
  vi.mocked(api.sessions.list).mockImplementation(
    async (p?: { status?: string }) =>
      ({ sessions: p?.status === "active" ? [session] : [] }) as never
  );
  vi.mocked(api.terminal.get).mockResolvedValue({ pane: "%1", screen: "> " });
  for (const f of ["edit", "runNow", "cancel", "dismiss"] as const)
    vi.mocked(api.jobs[f]).mockResolvedValue({ job: job() });
});

describe("scheduled jobs", () => {
  it("shows times in the home zone and Eastern", () => {
    expect(jobTime("2026-11-25T02:07:00.000Z")).toBe(
      "Wed 11/25 03:07 Paris · Tue 11/24 9:07 PM ET"
    );
    expect(localInput("2026-11-25T02:07:00.000Z", HOME)).toBe("2026-11-25T03:07");
    expect(localInput("2026-11-25T02:07:00.000Z", ET)).toBe("2026-11-24T21:07");
  });

  it("lists a pending job, marks its session, and confirms Run now and Cancel", async () => {
    await show([job()]);
    const card = screen.getByText("Release 12").closest(".rounded-xl") as HTMLElement;
    expect(within(card).getByText(/03:07 Paris · Tue 11\/24 9:07 PM ET/)).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "My task" })).toHaveAttribute(
      "href",
      "/sessions/a"
    );
    expect(screen.getByText(/^Job 1 (in|\d)/)).toBeInTheDocument();
    await click("Run now");
    expect(api.jobs.runNow).not.toHaveBeenCalled();
    await click("Yes, run now");
    expect(api.jobs.runNow).toHaveBeenCalledWith(1);
    await click("Cancel");
    expect(api.jobs.cancel).not.toHaveBeenCalled();
    await click("Back");
    await click("Cancel");
    await click("Yes, cancel it");
    expect(api.jobs.cancel).toHaveBeenCalledWith(1);
  });

  it("edits the time in the chosen zone, the window and the prompt", async () => {
    await show([job()]);
    await click("Edit");
    fireEvent.change(screen.getByLabelText("Zone"), { target: { value: ET } });
    expect(screen.getByLabelText("Time")).toHaveValue("2026-11-24T21:07");
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "2026-11-24T22:00" } });
    fireEvent.change(screen.getByLabelText(/minutes late/), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "do that" } });
    await click("Save");
    expect(api.jobs.edit).toHaveBeenCalledWith(1, {
      prompt: "do that",
      at: "2026-11-24 22:00 ET",
      windowEnd: "+45m",
    });
  });

  it("keeps the form open and shows why an edit was refused", async () => {
    vi.mocked(api.jobs.edit).mockRejectedValue(new Error("can't edit it: the job is claimed"));
    await show([job()]);
    await click("Edit");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "x" } });
    await click("Save");
    expect(screen.getByText("can't edit it: the job is claimed")).toBeInTheDocument();
  });

  it("shows why a due job waits, and every other state", async () => {
    await show([
      job({ wait_reason: "there is a draft in its input" }),
      job({ id: 2, title: "B", state: "claimed" }),
      job({ id: 3, title: "C", state: "delivered" }),
      job({ id: 4, title: "D", state: "done", result: "shipped" }),
      job({ id: 5, title: "E", state: "cancelled" }),
      job({ id: 6, title: "F", state: "missed", dismissed_at: "2026-11-25T03:00:00.000Z" }),
      job({ id: 7, title: "G", state: "delivered", dismissed_at: "2026-11-25T03:00:00.000Z" }),
    ]);
    expect(screen.getByText("Due, waiting")).toBeInTheDocument();
    expect(screen.getByText(/there is a draft in its input/)).toBeInTheDocument();
    expect(screen.getByText("Starting…")).toBeInTheDocument();
    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(screen.queryByText("shipped")).not.toBeInTheDocument();
    await click(/Finished jobs 4/);
    await unfold();
    expect(screen.getByText("shipped")).toBeInTheDocument();
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByText("No result")).toBeInTheDocument();
    expect(screen.getByText("Missed")).toBeInTheDocument();
  });

  it("puts missed, failed and unanswered jobs under Needs you until dismissed", async () => {
    await show([
      job({ state: "missed", attention: { kind: "missed", text: "not started in its window" } }),
      job({ id: 2, title: "B", state: "failed", attention: { kind: "failed", text: "check it" } }),
      job({
        id: 3,
        title: "C",
        state: "delivered",
        attention: { kind: "no_result", text: "No result after 2 hours." },
      }),
    ]);
    const needs = screen.getByRole("button", { name: /Needs you/ }).closest("section")!;
    expect(within(needs).getAllByRole("alert")).toHaveLength(3);
    expect(within(needs).getByText("No result yet")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(needs).getAllByRole("button", { name: "Dismiss" })[1]!);
    });
    expect(api.jobs.dismiss).toHaveBeenCalledWith(2);
  });

  it("shows what a reported job still watches, and not under Needs you", async () => {
    await show([
      job({
        state: "delivered",
        ran_session_id: "a",
        result: "released",
        progress: "old note",
        watching: { items: ["first real text"], since: "2026-11-25T03:00:00.000Z" },
      }),
    ]);
    expect(screen.getAllByText("Watching").length).toBeGreaterThan(0);
    expect(screen.getByText(/Watching: first real text/)).toBeInTheDocument();
    expect(screen.getByText("released")).toBeInTheDocument();
    expect(screen.queryByText("old note")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const working = screen.getByRole("button", { name: /^Working/ }).closest("section")!;
    expect(within(working).getByText("My task")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Needs you/ })).toHaveTextContent("Needs you0");
  });

  it("asks which conversation after /clear", async () => {
    await show([
      job({ moved_to: "b", attention: { kind: "moved", text: "another conversation" } }),
    ]);
    await click("The new one");
    expect(api.jobs.edit).toHaveBeenCalledWith(1, { sessionId: "b" });
    await click("Old one, in a new window");
    expect(api.jobs.edit).toHaveBeenCalledWith(1, { keepOld: true });
    await click("Cancel job");
    await click("Yes, cancel it");
    expect(api.jobs.cancel).toHaveBeenCalledWith(1);
  });

  it("shows a ticket as plain text when no ticket link is set", async () => {
    await show([job({ id: 4, ticket: "ABC-1025" })]);
    expect(screen.getByText("ABC-1025")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "ABC-1025" })).not.toBeInTheDocument();
  });

  it("says what a job is about, that it touches production, and what it waits for", async () => {
    vi.stubEnv("VITE_CCAM_TICKET_URL", "https://linear.app/your-workspace/issue/{ticket}");
    await show([
      job({
        id: 4,
        about: "Renames the columns in mail.",
        prod: true,
        ticket: "ABC-1025",
        after: [
          { id: 2, title: "A", state: "delivered", over: false },
          { id: 3, title: "B", state: "done", over: true },
        ],
      }),
    ]);
    expect(screen.getByText("Renames the columns in mail.")).toBeInTheDocument();
    expect(screen.getByText("Production")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "ABC-1025" })).toHaveAttribute(
      "href",
      "https://linear.app/your-workspace/issue/ABC-1025"
    );
    expect(screen.getByRole("link", { name: "after #2" })).toHaveAttribute("href", "/jobs/2");
    expect(screen.queryByText("after #3")).not.toBeInTheDocument();
    await click("Run now");
    expect(screen.getByText(/Job 2 isn't finished. Start this anyway\?/)).toBeInTheDocument();
  });

  it("marks jobs, and only jobs, in their color", async () => {
    await show([job({ state: "delivered", ran_session_id: "a", progress: "step 3 of 7" })]);
    const row = screen.getByText("Running job 1").closest("a")!;
    expect(row.className).toContain("border-l-fuchsia-500");
    expect(screen.getByText("step 3 of 7")).toBeInTheDocument();
    cleanup();
    await show([]);
    expect(document.body.innerHTML).not.toContain("fuchsia");
  });

  it("picks the job a session shows: running, then next, then last", () => {
    const done = job({ id: 1, state: "done", ran_session_id: "a", finished_at: "1" });
    const later = job({ id: 2, state: "failed", ran_session_id: "a", finished_at: "2" });
    const next = job({ id: 3 });
    const running = job({ id: 4, state: "delivered", ran_session_id: "a" });
    expect(jobFor([done, later, next, running], "a")?.id).toBe(4);
    expect(jobFor([done, later, next], "a")?.id).toBe(3);
    expect(jobFor([done, later], "a")?.id).toBe(2);
    expect(jobFor([done], "b")).toBeNull();
    // A new-session job shows on the session it started.
    expect(jobFor([job({ session_id: null, state: "claimed" })], "a")).toBeNull();
  });

  it("says how long until a job", () => {
    const t = Date.parse("2026-11-25T02:07:00.000Z");
    expect(fromNow("2026-11-25T02:07:00.000Z", t - 192 * 60_000)).toBe("in 3 h 12 min");
    expect(fromNow("2026-11-25T02:07:00.000Z", t - 26 * 3600_000)).toBe("in 1 d 2 h");
    expect(fromNow("2026-11-25T02:07:00.000Z", t + 5 * 60_000)).toBe("5 min ago");
    expect(fromNow("2026-11-25T02:07:00.000Z", t)).toBe("now");
  });

  it("shows a session's jobs above its reply box", async () => {
    await show(
      [
        job({ state: "delivered", ran_session_id: "a", progress: "step 3 of 7" }),
        job({ id: 2, title: "Next one" }),
        job({ id: 3, title: "Elsewhere", session_id: "b" }),
        job({ id: 4, title: "Third" }),
        job({ id: 5, title: "Fourth" }),
      ],
      "/sessions/a"
    );
    expect(screen.getByText("step 3 of 7").closest("a")).toHaveAttribute("href", "/jobs/1");
    expect(screen.getByText("Next one").closest("a")).toHaveAttribute("href", "/jobs/2");
    expect(screen.queryByText("Elsewhere")).not.toBeInTheDocument();
    expect(screen.queryByText("Third")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "2 more" })).toHaveAttribute("href", "/jobs");
  });

  it("lists every job on the Jobs page and searches them", async () => {
    vi.mocked(api.jobs.all).mockResolvedValue({
      jobs: [
        job({ id: 1, title: "Old release", state: "done", result: "shipped", ticket: "ABC-9" }),
        job({ id: 2, title: "Tonight" }),
        job({ id: 3, title: "Now", state: "delivered" }),
        job({ id: 4, title: "Broke", state: "failed", attention: { kind: "failed", text: "x" } }),
      ],
    });
    await show([], "/jobs");
    const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual(["Needs you 1", "Running 1", "Coming up 1", "Finished 1"]);
    fireEvent.change(screen.getByLabelText("Search jobs"), { target: { value: "abc-9" } });
    expect(screen.getByText("Old release")).toBeInTheDocument();
    expect(screen.queryByText("Tonight")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search jobs"), { target: { value: "zzz" } });
    expect(screen.getByText("No job matches.")).toBeInTheDocument();
  });

  it("tells a job's whole story on its page, and hands it to an agent", async () => {
    const full: JobDetail = {
      ...job({
        id: 12,
        state: "done",
        about: "Renames the columns.",
        authorized_by: "ship it tonight",
        created_by: "bbbb1111-x",
        files: ["/home/x/tasks.md"],
        result: "all live",
      }),
      events: [
        { at: "2026-11-25T02:07:00.000Z", event: "note", detail: "step 1 done" },
        { at: "2026-11-25T02:30:00.000Z", event: "done", detail: "all live" },
      ],
      before: [{ id: 13, title: "Stuck texts", state: "pending" }],
      transcript: null,
      created_transcript: null,
    };
    vi.mocked(api.jobs.get).mockResolvedValue({ job: full });
    await show([], "/jobs/12");
    for (const t of ["ship it tonight", "Note: step 1 done", "do it", "/home/x/tasks.md"])
      expect(screen.getByText(t, { exact: false })).toBeInTheDocument();
    expect(screen.getByText(/Stuck texts/).closest("a")).toHaveAttribute("href", "/jobs/13");
    expect(screen.getByText("Session bbbb1111")).toHaveAttribute("href", "/sessions/bbbb1111-x");
    await click("Ask an agent");
    expect(screen.getByText(/ccam-job show 12/)).toBeInTheDocument();
  });

  it("says why a job's page could not load", async () => {
    vi.mocked(api.jobs.get).mockRejectedValue(new Error("no such job"));
    await show([], "/jobs/99");
    expect(screen.getByText("no such job")).toBeInTheDocument();
  });

  it("links the row where a job started in a conversation", async () => {
    vi.mocked(api.jobs.list).mockResolvedValue({ jobs: [job()] });
    await act(() => loadJobs());
    const text = '<scheduled-job id="1" created-by="user" due="x">Read it</scheduled-job>';
    render(
      <MemoryRouter>
        <MessageList
          loading={false}
          messages={[{ type: "user", timestamp: null, content: [{ type: "text", text }] }] as never}
        />
      </MemoryRouter>
    );
    const row = screen.getByText(/Scheduled job 1 started here · Release 12/).closest("a")!;
    expect(row).toHaveAttribute("href", "/jobs/1");
    expect(row.className).toContain("fuchsia");
  });

  it("shows timers inside a session and moves them after asking", async () => {
    held([
      timer(),
      timer({
        id: "x",
        recurring: true,
        due_at: null,
        cron: "0 * * * *",
        movable: false,
        prompt: "hourly",
      }),
    ]);
    await show([]);
    const card = screen.getByText("ABC-1025 prod release").closest(".rounded-xl") as HTMLElement;
    expect(card.className).toContain("border-dashed");
    expect(within(card).getByText(/03:07 Paris/)).toBeInTheDocument();
    expect(within(card).getByText(/Repeats \(0 \* \* \* \*\)/)).toBeInTheDocument();
    await click("Move to jobs");
    expect(api.jobs.moveTimers).not.toHaveBeenCalled();
    await click("Back");
    await click("Move to jobs");
    expect(screen.getByText(/makes it a job when it is idle/)).toBeInTheDocument();
    await click("Yes, move");
    expect(api.jobs.moveTimers).toHaveBeenCalledWith("a");
  });

  it("shows a move in progress, a timer that is a job already, and one that may be gone", async () => {
    held([timer({ job: 9, movable: false }), timer({ id: "y", sure: false })], { moving: 7 });
    await show([]);
    expect(screen.getByText("Moving them: job 7")).toHaveAttribute("href", "/jobs/7");
    expect(screen.getByText("now job 9")).toHaveAttribute("href", "/jobs/9");
    expect(screen.getByText(/may be gone, check/)).toBeInTheDocument();
    expect(screen.queryByText("Move to jobs")).not.toBeInTheDocument();
  });

  it("keeps the question open and says why a move was refused", async () => {
    vi.mocked(api.jobs.moveTimers).mockRejectedValue(new Error("that session is closed"));
    held([timer()]);
    await show([]);
    await click("Move to jobs");
    await click("Yes, move");
    expect(screen.getByText("that session is closed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Yes, move" })).toBeInTheDocument();
  });

  it("warns on Done that timers will not run, only for those that are not jobs", async () => {
    held([timer(), timer({ id: "y" }), timer({ id: "z", job: 9, movable: false })]);
    await show([], "/sessions/a");
    expect(screen.getByText(/2 timers in this session/)).toBeInTheDocument();
    await click("Done");
    expect(screen.getByText(/2 timers inside this session will not run/)).toBeInTheDocument();
    cleanup();
    held([timer({ job: 9, movable: false })]);
    await show([], "/sessions/a");
    expect(screen.queryByText(/in this session/)).not.toBeInTheDocument();
    await click("Done");
    expect(screen.queryByText(/will not run/)).not.toBeInTheDocument();
  });

  it("folds each job to a row with one line, and opens it on a tap", async () => {
    await show(
      [
        job({
          about: "Long words about it.",
          prod: true,
          after: [{ id: 8, title: "A", state: "pending", over: false }],
        }),
        job({ id: 2, title: "Runs", state: "delivered", progress: "step 3 of 7" }),
        job({ id: 3, title: "Broke", state: "failed", attention: { kind: "failed", text: "why" } }),
      ],
      "/",
      false
    );
    expect(screen.queryByText("Long words about it.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run now" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
    const line = screen.getByText(/^Wed 11\/25 03:07 Paris · .* · after #8$/);
    expect(line.className).toContain("truncate");
    expect(screen.getByText("step 3 of 7").className).toContain("truncate");
    expect(screen.getByText("why").className).toContain("truncate");
    expect(screen.getByLabelText("Production")).toBeInTheDocument();
    await click(/Release 12/);
    expect(screen.getByText("Long words about it.").className).toContain("truncate");
    expect(screen.getByRole("link", { name: "Details" })).toHaveAttribute("href", "/jobs/1");
    await click(/Release 12/);
    expect(screen.queryByText("Long words about it.")).not.toBeInTheDocument();
    await click(/Broke/);
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });

  it("folds the whole group, and remembers it", async () => {
    await show([job()], "/", false);
    await click(/Scheduled ?1/);
    expect(screen.getByText("Release 12")).not.toBeVisible();
    cleanup();
    await show([job()], "/", false);
    expect(screen.getByText("Release 12")).not.toBeVisible();
    await click(/Scheduled ?1/);
    expect(screen.getByText("Release 12")).toBeVisible();
    localStorage.clear();
  });

  it("folds a session's timers, with Move to jobs still at hand", async () => {
    held([timer()]);
    await show([], "/", false);
    expect(screen.getByText("ABC-1025 prod release")).not.toBeVisible();
    expect(screen.getByText(/^1 timer, first/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Move to jobs" })).toBeVisible();
    await click(/My task.*1 timer/);
    expect(screen.getByText("ABC-1025 prod release")).toBeVisible();
  });

  it("shows all of a job on its own page", async () => {
    const full = {
      ...job({ state: "done", about: "All of it.", result: "Every word." }),
      events: [],
      before: [],
      transcript: null,
      created_transcript: null,
    };
    vi.mocked(api.jobs.get).mockResolvedValue({ job: full });
    await show([], "/jobs/1", false);
    expect(screen.getByText("All of it.").className).not.toContain("truncate");
    expect(screen.getByText("Every word.").className).not.toContain("truncate");
  });

  it("puts a done job with a question under Needs you, with its result, until dismissed", async () => {
    await show([
      job({
        state: "done",
        result: "All live.",
        question: "Close the ticket?",
        question_open: true,
        attention: { kind: "question", text: "Close the ticket?" },
      }),
    ]);
    const card = screen.getByRole("alert");
    expect(within(card).getByText("Question")).toBeInTheDocument();
    expect(within(card).getByText("All live.")).toBeInTheDocument();
    expect(within(card).getAllByText("Close the ticket?")).toHaveLength(1);
    await click("Dismiss");
    expect(api.jobs.dismiss).toHaveBeenCalledWith(1);
  });

  it("shows a question the agent is on as that, not as an alert", async () => {
    await show([
      job({ state: "done", question: "Close it?", question_open: true, answering: true }),
    ]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("On your reply")).toBeInTheDocument();
    expect(screen.getByText("Question: Close it?")).toBeInTheDocument();
    expect(screen.queryByText(/Finished jobs/)).not.toBeInTheDocument();
  });

  it("says a job failed as well when it left a question", async () => {
    await show(
      [
        job({
          state: "failed",
          question: "Undo it?",
          question_open: true,
          attention: { kind: "question", text: "Undo it?" },
        }),
      ],
      "/",
      false
    );
    expect(screen.getByText("Failed, question")).toBeInTheDocument();
    expect(screen.getByText("Undo it?")).toBeInTheDocument();
  });

  it("shows an answered question with its answer, and no alert", async () => {
    await show([
      job({ state: "done", question: "Close it?", answer: "yes", answered_at: "2026-11-25" }),
    ]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await click(/Finished jobs 1/);
    await unfold();
    expect(screen.getByText("Question: Close it?")).toBeInTheDocument();
    expect(screen.getByText("Your answer: yes")).toBeInTheDocument();
  });

  it("says 'after job' instead of a time for a job that starts when others end", async () => {
    const asap = job({
      id: 9,
      asap: true,
      only_if_done: true,
      after: [{ id: 8, title: "A", state: "delivered", over: false }],
    });
    await show([asap], "/", false);
    expect(
      screen.getByText("As soon as #8 is over · until Wed 11/25 03:37 Paris")
    ).toBeInTheDocument();
    expect(screen.getByText("Job 9 after #8")).toBeInTheDocument();
    await unfold();
    expect(screen.getByText(/^As soon as #8 is over, from .*03:07.* until .*03:37/)).toBeVisible();
    expect(screen.getByText(/Only if #8 is done/)).toBeInTheDocument();
    await click("Edit");
    fireEvent.change(screen.getByLabelText("Not before"), {
      target: { value: "2026-11-25T05:00" },
    });
    await click("Save");
    expect(api.jobs.edit).toHaveBeenCalledWith(9, {
      windowStart: "2026-11-25 05:00 Europe/Paris",
      windowEnd: "+30m",
    });
    const t = Date.parse("2026-11-25T02:10:00.000Z");
    const over = { ...asap, after: [{ ...asap.after[0]!, over: true }] };
    expect(startsWhen(over, t)).toBe("soon");
    expect(startsWhen(over, t - 63 * 60_000)).toBe("in 1 h");
    expect(dueTime({ ...over, state: "done", started_at: "2026-11-25T03:07:00.000Z" })).toBe(
      "After #8 · Wed 11/25 04:07 Paris · Tue 11/24 10:07 PM ET"
    );
  });

  it("shows why a job is held, and lets the user run or cancel it", async () => {
    await show([
      job({ attention: { kind: "held", text: "Not starting: job 8 (A) ended failed." } }),
    ]);
    const card = screen.getByRole("alert");
    expect(within(card).getByText("Held")).toBeInTheDocument();
    expect(within(card).getByText(/ended failed\. Missed after Wed 11\/25 03:37/)).toBeVisible();
    expect(within(card).queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
    await click("Run now");
    expect(api.jobs.runNow).not.toHaveBeenCalled();
    await click("Yes, run now");
    expect(api.jobs.runNow).toHaveBeenCalledWith(1);
    await click("Cancel job");
    await click("Yes, cancel it");
    expect(api.jobs.cancel).toHaveBeenCalledWith(1);
  });

  it("shows who changed a job, from what to what, on the card and in the log", async () => {
    const change: JobChange = {
      at: "2026-11-24T22:10:13.000Z",
      event: "edited",
      by: "a1b2c3d4-x",
      by_name: "Email session",
      own: false,
      ran: false,
      why: "the release is long",
      state: "pending",
      changes: [
        { field: "window end", from: "04:37", to: "07:00" },
        { field: "prompt", from: "old ".repeat(90), to: "new ".repeat(90) },
      ],
    };
    await show([job({ last_change: change })]);
    expect(screen.getByText(/Changed by Email session \(another session\)/)).toBeInTheDocument();
    expect(screen.getByText("window end: 04:37 → 07:00")).toBeInTheDocument();
    expect(screen.getByText("Why: the release is long")).toBeInTheDocument();
    expect(screen.getByText("prompt changed")).toBeInTheDocument();
    cleanup();
    const revised = { ...change, event: "revised", state: "delivered" as const, own: true };
    vi.mocked(api.jobs.get).mockResolvedValue({
      job: {
        ...job({ state: "done", last_change: revised }),
        events: [
          { at: change.at, event: "edited", detail: "window_end by a1b2", change },
          { at: change.at, event: "edited", detail: "due_at by a1b2c3d4", change: null },
        ],
        before: [],
        transcript: null,
        created_transcript: null,
      },
    });
    await show([], "/jobs/1");
    expect(screen.getByText(/^Changed while running by Email session,/)).toBeInTheDocument();
    const log = screen.getByText("Log").closest("section")!;
    expect(within(log).getByText("window end: 04:37 → 07:00")).toBeInTheDocument();
    expect(within(log).getByText(/Before: old old/)).toBeInTheDocument();
    // An edit from before changes kept their values still shows its line.
    expect(within(log).getByText("Changed: due_at by a1b2c3d4")).toBeInTheDocument();
    for (const [c, want] of [
      [{ ...change, by: "user" }, "Changed by you"],
      [{ ...change, ran: true }, /^Changed by Email session$/],
      [
        { ...revised, state: "done" as const, by_name: null },
        /^Changed after it ended by session a1b2c3d4$/,
      ],
      [{ ...change, event: "cancelled", by: "user" }, "Cancelled by you"],
    ] as const)
      expect(changeTitle(c)).toMatch(want);
  });

  it("warns on Done when a job is due", async () => {
    await show([job()], "/sessions/a");
    await click("Done");
    expect(screen.getByText(/A job is due Wed 11\/25 03:07 Paris/)).toBeInTheDocument();
    expect(api.terminal.end).not.toHaveBeenCalled();
  });
});
