/**
 * @file ScheduledJobs.tsx
 * @description Scheduled jobs on the Board: cards for the "Scheduled" group (time in the home zone and
 * Eastern, session, state, and Run now, Edit and Cancel, each confirmed on the card) and alerts for
 * "Needs you" (missed, failed, no result yet, a question, held by an earlier job that was not done, or
 * a window that now runs another conversation). A card says what the job is about, whether it touches
 * production, what it waits for, the agent's last note and the last change somebody made to it. On lists each is folded to a row with one line of text and opens on a tap; the job's own
 * page shows everything. Jobs have their own color (`JOB_TONE`).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { ChevronDown, ChevronRight, Clock, ShieldAlert } from "lucide-react";
import { api } from "../lib/api";
import {
  ET,
  HOME,
  HOME_LABEL,
  JOB_TONE,
  dueTime,
  fromNow,
  inZone,
  isRunning,
  jobTime,
  loadJobs,
  localInput,
  startsWhen,
  ticketUrl,
  waitsFor,
} from "../lib/jobs";
import type { Job, JobChange, JobState } from "../lib/jobs";

const CHIP: Record<JobState, { label: string; tone: string }> = {
  pending: { label: "Scheduled", tone: JOB_TONE.pill },
  claimed: { label: "Starting…", tone: "bg-amber-500/15 text-amber-300" },
  delivered: { label: "Running", tone: "bg-violet-500/15 text-violet-300" },
  done: { label: "Done", tone: "bg-emerald-500/15 text-emerald-300" },
  failed: { label: "Failed", tone: "bg-rose-500/15 text-rose-300" },
  missed: { label: "Missed", tone: "bg-rose-500/15 text-rose-300" },
  cancelled: { label: "Cancelled", tone: "bg-gray-500/15 text-gray-400" },
};

const ALERT: Record<NonNullable<Job["attention"]>["kind"], string> = {
  missed: "Missed",
  failed: "Failed",
  no_result: "No result yet",
  moved: "Which conversation?",
  held: "Held",
  question: "Question",
};

const BTN =
  "rounded-md border border-border px-2.5 py-1.5 text-xs text-gray-300 disabled:opacity-40";
const PRIMARY =
  "rounded-md bg-accent px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-40";
const FIELD =
  "w-full rounded-md border border-border bg-surface-2 px-2.5 py-2 text-sm text-gray-100";

/** Run an action, then reload; its error shows on the card. */
function useAction(): {
  busy: boolean;
  error: string | null;
  run: (fn: () => Promise<unknown>) => Promise<boolean>;
} {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
      void loadJobs();
    }
  };
  return { busy, error, run };
}

/** The session a job is for, as a link. */
function Where({ job }: { job: Job }) {
  const id = job.ran_session_id ?? job.session_id;
  if (!id) return <span className="truncate">New session in {job.cwd?.split("/").pop()}</span>;
  return (
    <Link to={`/sessions/${id}`} className="truncate underline decoration-dotted">
      {job.session_name || `Session ${id.slice(0, 8)}`}
    </Link>
  );
}

/** Production, the ticket, and the jobs it comes after. */
export function JobTags({ job }: { job: Job }) {
  const waits = job.state === "pending" ? job.after.filter((a) => !a.over) : [];
  if (!job.prod && !job.ticket && waits.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
      {job.prod && (
        <span className="inline-flex items-center gap-1 rounded bg-orange-500/15 px-1.5 py-0.5 font-medium text-orange-300">
          <ShieldAlert className="h-3 w-3" />
          Production
        </span>
      )}
      {job.ticket &&
        (ticketUrl(job.ticket) ? (
          <a
            href={ticketUrl(job.ticket) ?? undefined}
            target="_blank"
            rel="noreferrer"
            className="rounded bg-surface-3 px-1.5 py-0.5 text-gray-300 underline decoration-dotted"
          >
            {job.ticket}
          </a>
        ) : (
          <span className="rounded bg-surface-3 px-1.5 py-0.5 text-gray-300">{job.ticket}</span>
        ))}
      {waits.map((a) => (
        <Link key={a.id} to={`/jobs/${a.id}`} className={`rounded px-1.5 py-0.5 ${JOB_TONE.pill}`}>
          after #{a.id}
        </Link>
      ))}
    </div>
  );
}

/** A job's chip: its state, or why it isn't moving. */
export function jobChip(job: Job): { label: string; tone: string } {
  if (job.attention?.kind === "question")
    return {
      label: job.state === "failed" ? "Failed, question" : ALERT.question,
      tone:
        job.state === "failed" ? "bg-rose-500/15 text-rose-300" : "bg-amber-500/15 text-amber-300",
    };
  if (job.attention)
    return { label: ALERT[job.attention.kind], tone: "bg-rose-500/15 text-rose-300" };
  if (job.answering) return { label: "On your reply", tone: "bg-violet-500/15 text-violet-300" };
  if (job.state === "pending" && job.wait_reason)
    return { label: "Due, waiting", tone: "bg-amber-500/15 text-amber-300" };
  if (job.watching) return { label: "Watching", tone: "bg-sky-500/15 text-sky-300" };
  if (job.state === "delivered" && job.dismissed_at)
    return { label: "No result", tone: "bg-gray-500/15 text-gray-400" };
  return CHIP[job.state];
}

/** The one line a folded job shows: how it ended, how it is going, or when it is due. */
function jobLine(job: Job): string {
  if (job.attention) return job.attention.text;
  if (job.answering) return `Question: ${job.question}`;
  if (job.watching) return `Watching: ${job.watching.items.join("; ")}`;
  if (isRunning(job)) return job.progress || `Started ${fromNow(job.started_at ?? job.due_at)}`;
  if (job.state !== "pending") return job.result || inZone(job.due_at, HOME);
  const waits = waitsFor(job);
  if (job.asap)
    return waits
      ? `As soon as ${waits} ${waits.includes(",") ? "are" : "is"} over · until ${inZone(job.window_end, HOME)} ${HOME_LABEL}`
      : `Earlier jobs are over, starts ${startsWhen(job)}`;
  return [
    `${inZone(job.due_at, HOME)} ${HOME_LABEL}`,
    fromNow(job.due_at),
    ...(waits ? [`after ${waits}`] : []),
  ].join(" · ");
}

/** A job's row: number, title, production mark, chip and one line. Opens and folds the card. */
function FoldRow({ job, open, onToggle }: { job: Job; open: boolean; onToggle: () => void }) {
  const chip = jobChip(job);
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="block w-full text-left"
    >
      <span className="flex items-center gap-2">
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-gray-500" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-gray-500" />
        )}
        <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-gray-100">
          <span className={`mr-1.5 font-normal ${JOB_TONE.icon}`}>#{job.id}</span>
          {job.title}
        </span>
        {job.prod && (
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-orange-300" aria-label="Production" />
        )}
        <Chip chip={chip} />
      </span>
      {!open && (
        <span className="mt-0.5 block truncate pl-[22px] text-xs text-gray-400">
          {jobLine(job)}
        </span>
      )}
    </button>
  );
}

/** A state chip. */
function Chip({ chip }: { chip: { label: string; tone: string } }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${chip.tone}`}
    >
      <Clock className="h-3 w-3" />
      {chip.label}
    </span>
  );
}

/** Tags, time and session; on the job's own page with its title and chip. */
function Head({ job, full }: { job: Job; full: boolean }) {
  return (
    <>
      {full && (
        <div className="flex items-start justify-between gap-3">
          <div className="text-[15px] font-medium text-gray-100 break-words">
            <span className={`mr-1.5 font-normal ${JOB_TONE.icon}`}>#{job.id}</span>
            {job.title}
          </div>
          <Chip chip={jobChip(job)} />
        </div>
      )}
      <JobTags job={job} />
      <div className="mt-1 text-xs text-gray-400">
        {dueTime(job)}
        {job.asap && job.state === "pending" && ` until ${jobTime(job.window_end)}`}
        {job.state === "pending" &&
          job.attention?.kind !== "held" &&
          !(job.asap && waitsFor(job)) && (
            <span className={JOB_TONE.text}> · {startsWhen(job)}</span>
          )}
      </div>
      {job.state === "pending" && job.only_if_done && (
        <div className="mt-0.5 text-xs text-gray-400">
          Only if {job.after.map((a) => `#${a.id}`).join(", ")}{" "}
          {job.after.length > 1 ? "are" : "is"} done
        </div>
      )}
      <div className="mt-0.5 flex gap-1.5 text-xs text-gray-500">
        <Where job={job} />
      </div>
    </>
  );
}

const CHANGED: Record<string, string> = {
  "run now": "Run now",
  cancelled: "Cancelled",
  "keep old conversation": "Kept for its old conversation",
};

/** Who changed a job, and when relative to its run. */
export function changeTitle(c: JobChange): string {
  const what =
    CHANGED[c.event] ??
    (c.event !== "revised"
      ? "Changed"
      : c.state === "delivered"
        ? "Changed while running"
        : "Changed after it ended");
  if (c.by === "user") return `${what} by you`;
  const name = c.by_name || `session ${c.by.slice(0, 8)}`;
  return `${what} by ${name}${c.own || c.ran ? "" : " (another session)"}`;
}

/** A change's reason and its old and new values; long texts fold. */
export function ChangeList({ change, full }: { change: JobChange; full: boolean }) {
  return (
    <>
      {change.why && <div className={oneLine(full)}>Why: {change.why}</div>}
      {change.changes.map((f) =>
        f.from.length + f.to.length > 240 ? (
          full ? (
            <details key={f.field}>
              <summary className="cursor-pointer">{f.field} changed</summary>
              <div className="mt-1 space-y-1 border-l border-border pl-2 break-words whitespace-pre-wrap">
                <div>Before: {f.from}</div>
                <div>Now: {f.to}</div>
              </div>
            </details>
          ) : (
            <div key={f.field}>{f.field} changed</div>
          )
        ) : (
          <div key={f.field} className="break-words">
            {f.field}: {f.from} → {f.to}
          </div>
        )
      )}
    </>
  );
}

/** The last change made to a job. */
function LastChange({ job, full }: { job: Job; full: boolean }) {
  const c = job.last_change;
  if (!c) return null;
  return (
    <div className="mt-2 border-l-2 border-border pl-2 text-xs text-gray-400">
      <div className="text-gray-300">
        {changeTitle(c)}, {fromNow(c.at)}
      </div>
      <ChangeList change={c} full={full} />
    </div>
  );
}

/** The edit form: time in either zone, window length, prompt. */
function EditForm({ job, onClose }: { job: Job; onClose: () => void }) {
  const [zone, setZone] = useState(HOME);
  const start = localInput(job.due_at, zone);
  const [at, setAt] = useState(start);
  const minutes = Math.round((Date.parse(job.window_end) - Date.parse(job.due_at)) / 60_000);
  const [window, setWindow] = useState(String(minutes));
  const [title, setTitle] = useState(job.title);
  const [prompt, setPrompt] = useState(job.prompt);
  const { busy, error, run } = useAction();
  const pickZone = (next: string) => {
    // Untouched, the same moment is shown in the other zone; an edited time is kept as typed.
    if (at === start) setAt(localInput(job.due_at, next));
    setZone(next);
  };
  const save = () =>
    run(() =>
      api.jobs.edit(job.id, {
        ...(title !== job.title ? { title } : {}),
        ...(prompt !== job.prompt ? { prompt } : {}),
        ...(at !== start
          ? {
              [job.asap ? "windowStart" : "at"]:
                `${at.replace("T", " ")} ${zone === ET ? "ET" : HOME}`,
            }
          : {}),
        ...(at !== start || window !== String(minutes) ? { windowEnd: `+${window}m` } : {}),
      })
    ).then((ok) => ok && onClose());
  return (
    <div className="mt-3 space-y-2.5 border-t border-border pt-3 text-xs text-gray-400">
      <label className="block space-y-1">
        <span>Title</span>
        <input className={FIELD} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="flex gap-2">
        <label className="min-w-0 flex-1 space-y-1">
          <span>{job.asap ? "Not before" : "Time"}</span>
          <input
            type="datetime-local"
            className={FIELD}
            value={at}
            onChange={(e) => setAt(e.target.value)}
          />
        </label>
        <label className="w-24 shrink-0 space-y-1">
          <span>Zone</span>
          <select className={FIELD} value={zone} onChange={(e) => pickZone(e.target.value)}>
            <option value={HOME}>{HOME_LABEL}</option>
            <option value={ET}>ET</option>
          </select>
        </label>
      </div>
      <label className="block space-y-1">
        <span>
          {job.asap
            ? "May start up to this many minutes after that"
            : "May start up to this many minutes late"}
        </span>
        <input
          type="number"
          min={1}
          max={1440}
          inputMode="numeric"
          className={FIELD}
          value={window}
          onChange={(e) => setWindow(e.target.value)}
        />
      </label>
      <label className="block space-y-1">
        <span>Prompt</span>
        <textarea
          rows={5}
          className={FIELD}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      {error && <div className="text-rose-400">{error}</div>}
      <div className="flex justify-end gap-1.5">
        <button type="button" className={BTN} onClick={onClose}>
          Close
        </button>
        <button type="button" className={PRIMARY} disabled={busy} onClick={() => void save()}>
          Save
        </button>
      </div>
    </div>
  );
}

/** A question with Cancel and a confirm button, in place of a card's buttons. */
function Ask({
  text,
  yes,
  busy,
  onNo,
  onYes,
}: {
  text: ReactNode;
  yes: string;
  busy: boolean;
  onNo: () => void;
  onYes: () => void;
}) {
  return (
    <div className="mt-3 flex items-center justify-between gap-2 text-xs">
      <span className="text-gray-300">{text}</span>
      <div className="flex shrink-0 gap-1.5">
        <button type="button" className={BTN} onClick={onNo}>
          Back
        </button>
        <button type="button" className={PRIMARY} disabled={busy} onClick={onYes}>
          {yes}
        </button>
      </div>
    </div>
  );
}

/** One job: folded to a row on lists, all of it with `full`. */
export function JobCard({ job, full = false }: { job: Job; full?: boolean }) {
  const [unfolded, setUnfolded] = useState(false);
  const open = full || unfolded;
  const [mode, setMode] = useState<"run" | "cancel" | "edit" | null>(null);
  const { busy, error, run } = useAction();
  const waits = job.after.filter((a) => !a.over);
  const act = (fn: () => Promise<unknown>) => void run(fn).then((ok) => ok && setMode(null));
  return (
    <div
      className={`rounded-xl border border-border bg-surface-1 px-3.5 py-3 ${JOB_TONE.edge} ${
        isRunning(job) ? JOB_TONE.box : ""
      }`}
    >
      {!full && <FoldRow job={job} open={open} onToggle={() => setUnfolded((v) => !v)} />}
      {open && <Head job={job} full={full} />}
      {open && <JobStory job={job} full={full} />}
      {open && job.state === "pending" && job.wait_reason && (
        <div className={`mt-1.5 text-[13px] text-amber-300/90 ${oneLine(full)}`}>
          Waiting: {job.wait_reason}. Not started after {jobTime(job.window_end)}.
        </div>
      )}
      {open && <Outcome job={job} full={full} />}
      {open && <LastChange job={job} full={full} />}
      {error && <div className="mt-2 text-xs text-rose-400">{error}</div>}
      {open && !full && job.state !== "pending" && (
        <div className="mt-2 flex justify-end">
          <Details job={job} />
        </div>
      )}
      {open &&
        job.state === "pending" &&
        (mode === "run" ? (
          <Ask
            text={
              waits.length > 0
                ? `Job ${waits.map((a) => a.id).join(", ")} isn't finished. Start this anyway?`
                : "Start it now?"
            }
            yes="Yes, run now"
            busy={busy}
            onNo={() => setMode(null)}
            onYes={() => act(() => api.jobs.runNow(job.id))}
          />
        ) : mode === "cancel" ? (
          <Ask
            text="Cancel this job?"
            yes="Yes, cancel it"
            busy={busy}
            onNo={() => setMode(null)}
            onYes={() => act(() => api.jobs.cancel(job.id))}
          />
        ) : mode === "edit" ? (
          <EditForm job={job} onClose={() => setMode(null)} />
        ) : (
          <div className="mt-3 flex flex-wrap justify-end gap-1.5">
            {!full && <Details job={job} />}
            <button type="button" className={BTN} onClick={() => setMode("run")}>
              Run now
            </button>
            <button type="button" className={BTN} onClick={() => setMode("edit")}>
              Edit
            </button>
            <button type="button" className={BTN} onClick={() => setMode("cancel")}>
              Cancel
            </button>
          </div>
        ))}
    </div>
  );
}

/** One line on lists, all of it on the job's page. */
function oneLine(full: boolean): string {
  return full ? "break-words whitespace-pre-wrap" : "truncate";
}

/** Opens the job's page. */
function Details({ job }: { job: Job }) {
  return (
    <Link to={`/jobs/${job.id}`} className={BTN}>
      Details
    </Link>
  );
}

/** How a job ended, and the question it left with its answer. */
function Outcome({ job, full }: { job: Job; full: boolean }) {
  const asks = job.attention?.kind === "question";
  return (
    <>
      {job.result && job.state !== "pending" && (
        <div className={`mt-1.5 text-[13px] text-gray-400 ${oneLine(full)}`}>{job.result}</div>
      )}
      {job.question && !asks && (
        <div className={`mt-1.5 text-[13px] text-gray-300 ${oneLine(full)}`}>
          Question: {job.question}
        </div>
      )}
      {job.answer && (
        <div className={`mt-1.5 text-[13px] text-gray-300 ${oneLine(full)}`}>
          Your answer: {job.answer}
        </div>
      )}
    </>
  );
}

/** What the job is about, and how it is going. */
function JobStory({ job, full }: { job: Job; full: boolean }) {
  return (
    <>
      {job.about && (
        <div className={`mt-1.5 text-[13px] text-gray-300 ${oneLine(full)}`}>{job.about}</div>
      )}
      {job.watching && (
        <div className={`mt-1.5 text-[13px] text-sky-300 ${oneLine(full)}`}>
          Watching: {job.watching.items.join("; ")}
          <span className="text-gray-500"> · {fromNow(job.watching.since)}</span>
        </div>
      )}
      {isRunning(job) && !job.watching && job.progress && (
        <div className={`mt-1.5 text-[13px] ${JOB_TONE.text} ${oneLine(full)}`}>
          {job.progress}
          {job.progress_at && <span className="text-gray-500"> · {fromNow(job.progress_at)}</span>}
        </div>
      )}
    </>
  );
}

/** One job that needs the user. */
export function JobAlert({ job, full = false }: { job: Job; full?: boolean }) {
  const [unfolded, setUnfolded] = useState(false);
  const open = full || unfolded;
  const [confirming, setConfirming] = useState<"cancel" | "run" | null>(null);
  const { busy, error, run } = useAction();
  const a = job.attention;
  if (!a) return null;
  const asks = a.kind === "question" && job.state !== "failed";
  return (
    <div
      role="alert"
      className={`rounded-xl border px-3.5 py-3 ${JOB_TONE.edge} ${
        asks ? "border-amber-500/30 bg-amber-500/5" : "border-rose-500/30 bg-rose-500/5"
      }`}
    >
      {!full && <FoldRow job={job} open={open} onToggle={() => setUnfolded((v) => !v)} />}
      {open && <Head job={job} full={full} />}
      {open && <JobStory job={job} full={full} />}
      {open && a.kind === "question" && <Outcome job={job} full={full} />}
      {open && (
        <div
          className={`mt-1.5 text-[13px] ${
            a.kind === "question"
              ? "text-amber-200 break-words whitespace-pre-wrap"
              : `text-rose-200/90 ${a.kind === "held" ? "break-words" : oneLine(full)}`
          }`}
        >
          {a.text}
          {a.kind === "held" && ` Missed after ${jobTime(job.window_end)}.`}
        </div>
      )}
      {open && <LastChange job={job} full={full} />}
      {error && <div className="mt-2 text-xs text-rose-400">{error}</div>}
      {!open ? null : confirming ? (
        <Ask
          text={confirming === "run" ? "Start it now anyway?" : "Cancel this job?"}
          yes={confirming === "run" ? "Yes, run now" : "Yes, cancel it"}
          busy={busy}
          onNo={() => setConfirming(null)}
          onYes={() =>
            void run(() =>
              confirming === "run" ? api.jobs.runNow(job.id) : api.jobs.cancel(job.id)
            ).then((ok) => ok && setConfirming(null))
          }
        />
      ) : (
        <div className="mt-3 flex flex-wrap justify-end gap-1.5">
          {!full && <Details job={job} />}
          {a.kind === "held" ? (
            <>
              <button type="button" className={BTN} onClick={() => setConfirming("cancel")}>
                Cancel job
              </button>
              <button type="button" className={BTN} onClick={() => setConfirming("run")}>
                Run now
              </button>
            </>
          ) : a.kind === "moved" ? (
            <>
              <button type="button" className={BTN} onClick={() => setConfirming("cancel")}>
                Cancel job
              </button>
              <button
                type="button"
                className={BTN}
                disabled={busy}
                onClick={() => void run(() => api.jobs.edit(job.id, { keepOld: true }))}
              >
                Old one, in a new window
              </button>
              <button
                type="button"
                className={PRIMARY}
                disabled={busy || !job.moved_to}
                onClick={() =>
                  void run(() => api.jobs.edit(job.id, { sessionId: job.moved_to ?? "" }))
                }
              >
                The new one
              </button>
            </>
          ) : (
            <button
              type="button"
              className={BTN}
              disabled={busy}
              onClick={() => void run(() => api.jobs.dismiss(job.id))}
            >
              Dismiss
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Whether the Scheduled group was left folded, on this device. */
const FOLDED = "ccam_scheduled_folded";
function readFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED) === "1";
  } catch {
    return false;
  }
}
function writeFolded(v: boolean) {
  try {
    localStorage.setItem(FOLDED, v ? "1" : "0");
  } catch {
    /* storage unavailable */
  }
}

/** The Board's "Scheduled" group: open jobs, then the last day's finished ones, folded. */
export function ScheduledGroup({ jobs }: { jobs: Job[] }) {
  const [open, setOpen] = useState(false);
  const [folded, setFolded] = useState(() => readFolded());
  const toggle = () => {
    writeFolded(!folded);
    setFolded(!folded);
  };
  const live = jobs.filter(
    (j) =>
      !j.attention &&
      (j.answering ||
        j.state === "pending" ||
        j.state === "claimed" ||
        (j.state === "delivered" && !j.dismissed_at))
  );
  const finished = jobs
    .filter((j) => !j.attention && !live.includes(j))
    .sort((a, b) => (b.finished_at ?? "").localeCompare(a.finished_at ?? ""));
  if (live.length === 0 && finished.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide">
        <button
          type="button"
          aria-expanded={!folded}
          onClick={toggle}
          className="flex items-center gap-1.5 uppercase"
        >
          {folded ? (
            <ChevronRight className="h-3.5 w-3.5 text-gray-500" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-gray-500" />
          )}
          <Clock className={`h-3.5 w-3.5 ${JOB_TONE.icon}`} />
          <span className={JOB_TONE.text}>Scheduled</span>
          <span className="text-gray-600">{live.length}</span>
        </button>
        <Link to="/jobs" className="ml-auto font-normal normal-case text-gray-500 underline">
          All jobs
        </Link>
      </h2>
      <div className="space-y-2" hidden={folded}>
        {live.map((j) => (
          <JobCard key={j.id} job={j} />
        ))}
        {finished.length > 0 && (
          <>
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              className="flex items-center gap-1 text-xs text-gray-500"
            >
              {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              Finished jobs {finished.length}
            </button>
            {open && finished.map((j) => <JobCard key={j.id} job={j} />)}
          </>
        )}
      </div>
    </section>
  );
}
