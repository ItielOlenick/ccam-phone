/**
 * @file Board.tsx
 * @description Lean-mode home page (`/` when `VITE_CCAM_LEAN=1`): one phone-first list of agent
 * sessions grouped by what they need from the user. "Needs you" holds live sessions waiting on
 * the user (a question or permission prompt first, then finished turns and interruptions),
 * "Working" holds live sessions running a turn, "Done today" holds sessions that ended today,
 * "Done earlier" (collapsed) the most recent ones that ended before today, and "Idle" (collapsed) holds live sessions untouched for a day or sitting at an empty prompt. Each
 * card opens the session. The list reloads on session WebSocket events and once a minute, and
 * paints from the last loaded list on return. A session just marked done shows under "Done today"
 * while it ends (`lib/sessionEnding.ts`); one that could not be ended shows a notice on top.
 * Scheduled jobs have their own group (`components/ScheduledJobs.tsx`); one that needs the user is
 * listed first under "Needs you", and a session that runs, waits for or ran a job says so in the
 * jobs' color. Tasks whose agent has not begun come first (`components/StartingTasks.tsx`).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router";
import { ChevronDown, ChevronRight, Clock, Loader2, Play, RefreshCw, X } from "lucide-react";
import { NotifyToggle } from "../components/NotifyToggle";
import { JobAlert, ScheduledGroup } from "../components/ScheduledJobs";
import { StartingTasks } from "../components/StartingTasks";
import { SessionTimersGroup } from "../components/SessionTimersCard";
import { eventBus } from "../lib/eventBus";
import { cachedBoardSessions, loadBoardSessions } from "../lib/boardSessions";
import { clearEnding, settleEndings, showsAsDone, useEndings } from "../lib/sessionEnding";
import type { Ending } from "../lib/sessionEnding";
import { JOB_TONE, isRunning, jobBadge, jobFor, dueTime, useJobs } from "../lib/jobs";
import type { Job } from "../lib/jobs";
import { timeAgo } from "../lib/format";
import { isSessionAwaitingInput, sessionAwaitingReason } from "../lib/types";
import type { AwaitingReason, Session, SessionStatus, WSMessage } from "../lib/types";

/** A live session untouched for longer than this moves from "Needs you" to "Idle". */
const STALE_MS = 24 * 60 * 60 * 1000;

/** Short label and color for each waiting reason. */
const REASON: Record<AwaitingReason, { label: string; tone: string; rank: number }> = {
  notification: { label: "Asking you", tone: "bg-amber-500/15 text-amber-300", rank: 0 },
  interrupted: { label: "Interrupted", tone: "bg-rose-500/15 text-rose-300", rank: 1 },
  stop: { label: "Turn finished", tone: "bg-sky-500/15 text-sky-300", rank: 2 },
  session_start: { label: "Empty prompt", tone: "bg-gray-500/15 text-gray-400", rank: 3 },
};

/** Labels for sessions that ended. */
const ENDED: Partial<Record<SessionStatus, { label: string; tone: string }>> = {
  completed: { label: "Done", tone: "bg-emerald-500/15 text-emerald-300" },
  error: { label: "Error", tone: "bg-rose-500/15 text-rose-300" },
  abandoned: { label: "Abandoned", tone: "bg-gray-500/15 text-gray-400" },
};

/** Most recent activity time of a session, in ms. */
function lastAt(s: Session): number {
  return Date.parse(s.last_activity || s.ended_at || s.started_at) || 0;
}

/** True when the timestamp falls on today's local date. */
function isToday(ms: number): boolean {
  return new Date(ms).toDateString() === new Date().toDateString();
}

/** Last path segment of a working directory, for a compact project label. */
function project(cwd: string | null): string {
  if (!cwd) return "";
  const parts = cwd.split("/").filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

/** One session row: title, project, age, status chip and the latest task line. */
function Row({ s, ending, job }: { s: Session; ending?: Ending; job?: Job | null }) {
  const reason = sessionAwaitingReason(s);
  // The entry goes away once the server lists it as completed, so this only covers the gap.
  const chip = ending
    ? ending.state === "ending"
      ? { label: "Ending…", tone: "bg-gray-500/15 text-gray-400" }
      : ENDED.completed
    : s.status === "active"
      ? reason
        ? REASON[reason]
        : { label: "Working", tone: "bg-violet-500/15 text-violet-300" }
      : ENDED[s.status];
  // Injected system text (task notifications, command wrappers) starts with a tag; skip it.
  const firstLine = (s.prompt_preview || "").split("\n")[0]?.trim() ?? "";
  const preview = firstLine.startsWith("<") ? "" : firstLine;
  return (
    <Link
      to={`/sessions/${s.id}`}
      className={`block rounded-xl border border-border bg-surface-1 px-3.5 py-3 hover:bg-surface-2 transition-colors ${
        job && (job.state === "pending" || isRunning(job)) ? JOB_TONE.edge : ""
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[15px] font-medium text-gray-100">
            <span className="truncate">{s.name || preview || s.id.slice(0, 8)}</span>
          </div>
          <div className="mt-0.5 text-xs text-gray-500 truncate">
            {[
              project(s.cwd),
              s.provider && s.provider !== "claude" ? s.provider : null,
              timeAgo(new Date(lastAt(s)).toISOString()),
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
          {job && (
            <span
              title={`${job.title}, due: ${dueTime(job)}`}
              className={`mt-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${JOB_TONE.pill}`}
            >
              <Clock className="h-3 w-3" aria-hidden />
              {jobBadge(job)}
            </span>
          )}
        </div>
        {chip && (
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${chip.tone}`}
          >
            {chip.label === "Ending…" && <Loader2 className="h-3 w-3 animate-spin" />}
            {chip.label === "Working" && (
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-violet-400 opacity-75" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-violet-400" />
              </span>
            )}
            {chip.label}
          </span>
        )}
      </div>
      {preview && s.name && (
        <div className="mt-1.5 text-[13px] text-gray-400 line-clamp-2 break-words">{preview}</div>
      )}
    </Link>
  );
}

/** A titled group of rows; empty groups render nothing unless `showEmpty` is set. */
function Group({
  title,
  items,
  collapsible = false,
  showEmpty,
  endings,
  jobs,
  alerts = [],
}: {
  title: string;
  items: Session[];
  jobs: Job[];
  /** Jobs that need the user, listed before the sessions. */
  alerts?: Job[];
  endings?: ReadonlyMap<string, Ending>;
  collapsible?: boolean;
  showEmpty?: string;
}) {
  const [open, setOpen] = useState(!collapsible);
  if (items.length === 0 && alerts.length === 0 && !showEmpty) return null;
  return (
    <section className="space-y-2">
      <button
        type="button"
        onClick={() => collapsible && setOpen((o) => !o)}
        className="flex w-full items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400"
      >
        {collapsible &&
          (open ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          ))}
        {title}
        <span className="text-gray-600">{items.length + alerts.length}</span>
      </button>
      {open &&
        (items.length + alerts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-3.5 py-3 text-sm text-gray-500">
            {showEmpty}
          </div>
        ) : (
          <div className="space-y-2">
            {alerts.map((j) => (
              <JobAlert key={`job-${j.id}`} job={j} />
            ))}
            {items.map((s) => (
              <Row key={s.id} s={s} ending={endings?.get(s.id)} job={jobFor(jobs, s.id)} />
            ))}
          </div>
        ))}
    </section>
  );
}

/** Lean home page: sessions grouped by what they need from the user. */
export function Board() {
  const [sessions, setSessions] = useState<Session[]>(() => cachedBoardSessions() ?? []);
  const endings = useEndings();
  const jobs = useJobs();
  const { state: navState } = useLocation();
  // Coming from Done on a long conversation, start at the top.
  const fromDone = Boolean((navState as { fromDone?: boolean } | null)?.fromDone);
  useLayoutEffect(() => {
    if (fromDone) window.scrollTo(0, 0);
  }, [fromDone]);
  const [loading, setLoading] = useState(() => cachedBoardSessions() === null);
  const [now, setNow] = useState(() => Date.now());
  /** The last load failed: what is shown is the saved list and may be behind. */
  const [offline, setOffline] = useState(false);

  const load = useCallback(async () => {
    try {
      const list = await loadBoardSessions();
      setSessions(list);
      settleEndings(list);
      setNow(Date.now());
      setOffline(false);
    } catch (err) {
      console.error("Board: failed to load sessions", err);
      setOffline(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const tick = setInterval(() => void load(), 60_000);
    // Reload when the page comes back into view (the live connection may have dropped).
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    const onOnline = () => void load();
    window.addEventListener("online", onOnline);
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const off = eventBus.subscribe((msg: WSMessage) => {
      if (msg.type === "session_created" || msg.type === "session_updated") {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => void load(), 400);
      }
    });
    return () => {
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      if (debounce) clearTimeout(debounce);
      off();
    };
  }, [load]);

  // Without a connection, try again sooner than the one-minute refresh.
  useEffect(() => {
    if (!offline) return;
    const retry = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 10_000);
    return () => clearInterval(retry);
  }, [offline, load]);

  // Reload when a session finished ending, or could not be ended.
  const settled = [...endings.values()].filter((e) => e.state !== "ending").length;
  useEffect(() => {
    if (settled > 0) void load();
  }, [settled, load]);

  const groups = useMemo(() => {
    const needs: Session[] = [];
    const working: Session[] = [];
    const idle: Session[] = [];
    const done: Session[] = [];
    const earlier: Session[] = [];
    // A session being ended is listed even before the first load.
    const listed = new Set(sessions.map((s) => s.id));
    const extra = [...endings.values()].map((e) => e.session).filter((s) => !listed.has(s.id));
    for (const s of [...sessions, ...extra]) {
      const at = lastAt(s);
      if (s.status !== "completed" && showsAsDone(endings.get(s.id), now)) {
        done.push(s);
      } else if (s.status === "active") {
        const reason = sessionAwaitingReason(s);
        // Its turn is over, but a job it reported done still watches something there.
        const watches =
          reason !== "notification" &&
          jobs.some((j) => j.watching && !j.attention && j.ran_session_id === s.id);
        if (!isSessionAwaitingInput(s) || watches) working.push(s);
        else if (reason === "session_start" || now - at > STALE_MS) idle.push(s);
        else needs.push(s);
      } else if (isToday(Date.parse(s.ended_at || "") || at)) {
        done.push(s);
      } else {
        earlier.push(s);
      }
    }
    const byRecent = (a: Session, b: Session) => lastAt(b) - lastAt(a);
    const rank = (s: Session) => {
      const r = sessionAwaitingReason(s);
      return r ? REASON[r].rank : 9;
    };
    needs.sort((a, b) => rank(a) - rank(b) || byRecent(a, b));
    working.sort(byRecent);
    idle.sort(byRecent);
    const doneAt = (s: Session) => endings.get(s.id)?.at ?? lastAt(s);
    done.sort((a, b) => doneAt(b) - doneAt(a));
    earlier.sort(byRecent);
    return { needs, working, idle, done, earlier: earlier.slice(0, 50) };
  }, [sessions, endings, now, jobs]);
  const failed = [...endings.values()].filter((e) => e.state === "failed");

  return (
    <div className="mx-auto max-w-2xl space-y-6 animate-fade-in">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-xl font-semibold text-gray-100">Board</h2>
          {offline && (
            <span
              data-testid="board-offline"
              className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-md px-2 py-0.5"
            >
              No connection · may be behind
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <NotifyToggle />
          <button
            type="button"
            onClick={() => void load()}
            aria-label="Refresh"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-surface-1 text-gray-300"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>
          <Link
            to="/new"
            className="flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-medium text-white"
          >
            <Play className="h-4 w-4" />
            New task
          </Link>
        </div>
      </div>
      {failed.map((e) => (
        <div
          key={e.session.id}
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/5 px-3.5 py-3 text-sm text-rose-300"
        >
          <Link to={`/sessions/${e.session.id}`} className="min-w-0 flex-1 break-words">
            <span className="font-medium">{e.session.name || e.session.id.slice(0, 8)}</span> was
            not ended: {e.error}
          </Link>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => clearEnding(e.session.id)}
            className="-m-1 shrink-0 p-1"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
      <StartingTasks />
      <Group
        title="Needs you"
        items={groups.needs}
        jobs={jobs}
        alerts={jobs.filter((j) => j.attention)}
        showEmpty={
          offline && sessions.length === 0
            ? "No connection. Trying again…"
            : loading
              ? "Loading…"
              : "Nothing waiting on you."
        }
      />
      <Group title="Working" items={groups.working} jobs={jobs} />
      <ScheduledGroup jobs={jobs} />
      <SessionTimersGroup />
      <Group title="Done today" items={groups.done} jobs={jobs} endings={endings} />
      <Group title="Idle" items={groups.idle} jobs={jobs} collapsible />
      <Group title="Done earlier" items={groups.earlier} jobs={jobs} collapsible />
    </div>
  );
}
