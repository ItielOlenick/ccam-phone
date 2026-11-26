/**
 * @file SessionTimersCard.tsx
 * @description Timers set inside an open session, with "Move to jobs": a card for the Board and the
 * Jobs page, and one line for the session page. Their edge is dashed in the jobs' color: work that
 * will run, but is not a job yet and is gone if the session is closed.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useState } from "react";
import { Link } from "react-router";
import { ArrowRightLeft, ChevronDown, ChevronRight, Timer } from "lucide-react";
import { api } from "../lib/api";
import { JOB_TONE, fromNow, jobTime, loadJobs } from "../lib/jobs";
import { loadTimers, losable, useSessionTimers } from "../lib/timers";
import type { SessionTimer, SessionTimers } from "../lib/timers";

const BTN =
  "rounded-md border border-border px-2.5 py-1.5 text-xs text-gray-300 disabled:opacity-40";

/** The first words of a timer's prompt. */
function gist(t: SessionTimer): string {
  return t.prompt.replace(/\s+/g, " ").trim().slice(0, 140) || t.cron;
}

/** "Move to jobs", asked once more before it starts; the job that does it, once it has. */
function Move({ s }: { s: SessionTimers }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = s.timers.filter((t) => t.movable).length;
  const move = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.jobs.moveTimers(s.session_id);
      setAsking(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      void loadTimers();
      void loadJobs();
    }
  };
  if (s.moving !== null)
    return (
      <Link to={`/jobs/${s.moving}`} className={`text-xs underline ${JOB_TONE.text}`}>
        Moving them: job {s.moving}
      </Link>
    );
  if (n === 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5 text-xs">
      {error && <span className="mr-auto text-rose-400">{error}</span>}
      {asking ? (
        <>
          <span className="mr-auto text-gray-300">
            The agent makes {n === 1 ? "it a job" : `these ${n} jobs`} when it is idle.
          </span>
          <button type="button" className={BTN} onClick={() => setAsking(false)}>
            Back
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void move()}
            className="rounded-md bg-accent px-2.5 py-1.5 font-medium text-white disabled:opacity-40"
          >
            Yes, move
          </button>
        </>
      ) : (
        <button
          type="button"
          className={`inline-flex items-center gap-1 ${BTN}`}
          onClick={() => setAsking(true)}
        >
          <ArrowRightLeft className="h-3 w-3" />
          Move to jobs
        </button>
      )}
    </div>
  );
}

/** One session's timers. */
function Card({ s }: { s: SessionTimers }) {
  const [open, setOpen] = useState(false);
  const first = s.timers.find((t) => t.due_at);
  return (
    <div className="space-y-2 rounded-xl border border-dashed border-fuchsia-500/40 bg-surface-1 px-3.5 py-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="block w-full text-left"
      >
        <span className="flex items-center gap-2">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-gray-500" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-gray-500" />
          )}
          <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-gray-100">
            {s.session_name || `Session ${s.session_id.slice(0, 8)}`}
          </span>
        </span>
        <span className="mt-0.5 block truncate pl-[22px] text-xs text-gray-400">
          {s.timers.length === 1 ? "1 timer" : `${s.timers.length} timers`}
          {first?.due_at && `, first ${fromNow(first.due_at)}`}
        </span>
      </button>
      <ul className="space-y-1.5" hidden={!open}>
        {s.timers.map((t) => (
          <li key={t.id} className="text-[13px] text-gray-300 break-words">
            <div className="text-xs text-gray-400">
              {t.due_at ? (
                <>
                  {jobTime(t.due_at)}
                  <span className={JOB_TONE.text}> · {fromNow(t.due_at)}</span>
                </>
              ) : (
                `Repeats (${t.cron})`
              )}
              {t.job !== null && (
                <Link to={`/jobs/${t.job}`} className={`ml-1.5 underline ${JOB_TONE.text}`}>
                  now job {t.job}
                </Link>
              )}
              {!t.sure && <span className="text-amber-300"> · may be gone, check</span>}
            </div>
            <div className="truncate">{gist(t)}</div>
          </li>
        ))}
      </ul>
      <Move s={s} />
    </div>
  );
}

/** Every open session that holds timers. */
export function SessionTimersGroup() {
  const list = useSessionTimers();
  if (list.length === 0) return null;
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400">
        <Timer className={`h-3.5 w-3.5 ${JOB_TONE.icon}`} />
        Timers inside sessions
        <span className="text-gray-600">{list.reduce((n, s) => n + s.timers.length, 0)}</span>
      </h3>
      <p className="text-xs text-gray-500">Not jobs yet. They need their session to stay open.</p>
      {list.map((s) => (
        <Card key={s.session_id} s={s} />
      ))}
    </section>
  );
}

/** One session's timers as a line above its reply box. */
export function SessionTimersLine({ sessionId }: { sessionId: string }) {
  const s = useSessionTimers().find((x) => x.session_id === sessionId);
  const left = losable(s);
  const first = left.find((t) => t.due_at);
  if (!s || left.length === 0) return null;
  return (
    <div className="space-y-1.5 rounded-md border border-dashed border-fuchsia-500/40 px-2.5 py-1.5 text-xs">
      <div className={`flex items-center gap-1.5 ${JOB_TONE.text}`}>
        <Timer className="h-3.5 w-3.5 shrink-0" />
        <Link to="/jobs" className="min-w-0 truncate">
          {left.length === 1 ? "1 timer" : `${left.length} timers`} in this session
          {first?.due_at && `, first ${fromNow(first.due_at)}`}
        </Link>
      </div>
      <Move s={s} />
    </div>
  );
}
