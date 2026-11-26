/**
 * @file JobPage.tsx
 * @description One scheduled job (`/jobs/:id`): its card and actions, what it was told to do, the
 * user's go, the jobs before and after it, its log with the agent's notes and every change made to it, the conversations it ran
 * in and was scheduled from, and "Ask an agent", which fills in a new task about it.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { MessageCircleQuestion } from "lucide-react";
import { api } from "../lib/api";
import { ChangeList, JobAlert, JobCard, changeTitle } from "../components/ScheduledJobs";
import { JOB_TONE, jobTime, useJobs } from "../lib/jobs";
import type { JobDetail } from "../lib/jobs";

/** Words for the log. */
const EVENT: Record<string, string> = {
  added: "Scheduled",
  edited: "Changed",
  claimed: "Starting",
  released: "Put back, waiting",
  delivered: "Started",
  note: "Note",
  done: "Done",
  failed: "Failed",
  missed: "Missed",
  cancelled: "Cancelled",
  dismissed: "Dismissed",
  "run now": "Run now",
  revised: "Changed",
  answered: "Your answer",
  "late report": "Reported later",
  "session moved": "Its window moved to another conversation",
};

/** A titled part of the page. */
function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-400">{title}</h3>
      <div className="text-sm text-gray-300 break-words">{children}</div>
    </section>
  );
}

/** Links to other jobs. */
function JobLinks({ jobs }: { jobs: { id: number; title: string; state: string }[] }) {
  return jobs.map((j) => (
    <Link key={j.id} to={`/jobs/${j.id}`} className="block underline decoration-dotted">
      #{j.id} {j.title} <span className="text-gray-500">({j.state})</span>
    </Link>
  ));
}

/** The page. */
export function JobPage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const list = useJobs();
  const [job, setJob] = useState<JobDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    api.jobs
      .get(id)
      .then((r) => {
        if (gone) return;
        setJob(r.job);
        setError(null);
      })
      .catch((err) => !gone && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      gone = true;
    };
  }, [id, list]);

  if (!job || job.id !== id)
    return <div className="mx-auto max-w-2xl text-sm text-gray-400">{error ?? "Loading…"}</div>;

  const ask = () =>
    navigate("/new", {
      state: {
        prompt:
          `About scheduled job ${job.id} (${job.title}): first run \`ccam-job show ${job.id}\` and read ` +
          `what it was for, its log and its result. This is a question about it: don't run the job ` +
          `or redo its steps.\n\n`,
        cwd: job.cwd ?? undefined,
      },
    });
  return (
    <div className="mx-auto max-w-2xl space-y-5 animate-fade-in">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-gray-100">
          <Link to="/jobs" className="text-gray-500">
            Jobs
          </Link>{" "}
          <span className={JOB_TONE.icon}>#{job.id}</span>
        </h2>
        <button
          type="button"
          onClick={ask}
          className="flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-1 px-3 text-sm text-gray-200"
        >
          <MessageCircleQuestion className="h-4 w-4" />
          Ask an agent
        </button>
      </div>
      {error && <div className="text-sm text-rose-400">{error}</div>}
      {job.attention ? <JobAlert job={job} full /> : <JobCard job={job} full />}
      {job.authorized_by && (
        <Part title="Your go">
          <blockquote className="border-l-2 border-border pl-3 whitespace-pre-wrap">
            {job.authorized_by}
          </blockquote>
        </Part>
      )}
      <Part title="Window">
        {job.asap && (
          <>
            As soon as the jobs it comes after are over
            <br />
          </>
        )}
        {jobTime(job.window_start)}
        <br />
        to {jobTime(job.window_end)}
      </Part>
      {job.after.length > 0 && (
        <Part title="Comes after">
          <JobLinks jobs={job.after} />
          {job.only_if_done && "Starts only if all of them are done."}
        </Part>
      )}
      {job.before.length > 0 && (
        <Part title="Jobs waiting for it">
          <JobLinks jobs={job.before} />
        </Part>
      )}
      <Part title="Log">
        <ol className="space-y-1.5">
          {job.events.map((e, i) => (
            <li key={i} className={e.event === "note" ? JOB_TONE.text : undefined}>
              <span className="text-xs text-gray-500">{jobTime(e.at)}</span>
              <br />
              {e.change ? (
                <>
                  {changeTitle(e.change)}
                  <div className="text-gray-400">
                    <ChangeList change={e.change} full />
                  </div>
                </>
              ) : (
                <span className="whitespace-pre-wrap">
                  {EVENT[e.event] ?? e.event}
                  {e.detail && e.event !== "claimed" && e.event !== "added" && `: ${e.detail}`}
                </span>
              )}
            </li>
          ))}
        </ol>
      </Part>
      <Part title="What it was told">
        <pre className="max-h-96 overflow-auto rounded-lg border border-border bg-surface-1 px-3 py-2 text-xs whitespace-pre-wrap break-words">
          {job.prompt}
        </pre>
      </Part>
      {job.files.length > 0 && (
        <Part title="Files">
          {job.files.map((f) => (
            <div key={f} className="font-mono text-xs break-all">
              {f}
            </div>
          ))}
        </Part>
      )}
      <Part title="Scheduled by">
        {job.created_by === "user" ? (
          "You"
        ) : (
          <Link to={`/sessions/${job.created_by}`} className="underline decoration-dotted">
            {job.created_by_name || `Session ${job.created_by.slice(0, 8)}`}
          </Link>
        )}{" "}
        <span className="text-xs text-gray-500">{jobTime(job.created_at)}</span>
      </Part>
    </div>
  );
}
