/**
 * @file Jobs.tsx
 * @description Every scheduled job (`/jobs`): the ones that need the user, running, coming (by day)
 * and finished (newest first, by day), and timers still inside sessions, with a search over titles, summaries, tickets and results.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { api } from "../lib/api";
import { JobAlert, JobCard } from "../components/ScheduledJobs";
import { SessionTimersGroup } from "../components/SessionTimersCard";
import { HOME, isRunning, useJobs } from "../lib/jobs";
import type { Job } from "../lib/jobs";

/** "Tue 11/24", in the home zone. */
function day(isoTime: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: HOME,
    weekday: "short",
    month: "numeric",
    day: "numeric",
  })
    .format(new Date(isoTime))
    .replace(",", "");
}

/** Jobs grouped by day, in the order given. */
function byDay(jobs: Job[], when: (j: Job) => string): [string, Job[]][] {
  const out: [string, Job[]][] = [];
  for (const j of jobs) {
    const d = day(when(j));
    const last = out[out.length - 1];
    if (last && last[0] === d) last[1].push(j);
    else out.push([d, [j]]);
  }
  return out;
}

const endOf = (j: Job) => j.finished_at ?? j.started_at ?? j.due_at;

/** The jobs page. */
export function Jobs() {
  const open = useJobs();
  const [all, setAll] = useState<Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // The short list reloads on its own; the full one follows it.
  useEffect(() => {
    let gone = false;
    api.jobs
      .all()
      .then((r) => {
        if (gone) return;
        setAll(r.jobs);
        setError(null);
      })
      .catch((err) => !gone && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      gone = true;
    };
  }, [open]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (all ?? []).filter(
      (j) =>
        !q ||
        [`#${j.id}`, j.title, j.about, j.ticket, j.result, j.question, j.session_name]
          .filter(Boolean)
          .join("\n")
          .toLowerCase()
          .includes(q)
    );
    const needs = list.filter((j) => j.attention);
    const rest = list.filter((j) => !j.attention);
    const running = rest.filter((j) => isRunning(j) || j.answering);
    const coming = rest.filter((j) => j.state === "pending");
    const finished = rest
      .filter((j) => !running.includes(j) && !coming.includes(j))
      .sort((a, b) => endOf(b).localeCompare(endOf(a)));
    return { needs, running, coming, finished };
  }, [all, query]);

  const section = (title: string, jobs: Job[], when?: (j: Job) => string) =>
    jobs.length > 0 && (
      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
          {title} <span className="text-gray-600">{jobs.length}</span>
        </h3>
        {(when ? byDay(jobs, when) : [["", jobs] as [string, Job[]]]).map(([d, items]) => (
          <div key={d} className="space-y-2">
            {d && <div className="text-xs text-gray-500">{d}</div>}
            {items.map((j) =>
              j.attention ? <JobAlert key={j.id} job={j} /> : <JobCard key={j.id} job={j} />
            )}
          </div>
        ))}
      </section>
    );

  return (
    <div className="mx-auto max-w-2xl space-y-6 animate-fade-in">
      <h2 className="text-xl font-semibold text-gray-100">Jobs</h2>
      <label className="flex items-center gap-2 rounded-lg border border-border bg-surface-1 px-3 py-2">
        <Search className="h-4 w-4 text-gray-500" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search jobs"
          aria-label="Search jobs"
          className="min-w-0 flex-1 bg-transparent text-sm text-gray-100 placeholder:text-gray-600 focus:outline-none"
        />
      </label>
      {error && <div className="text-sm text-rose-400">{error}</div>}
      {section("Needs you", groups.needs)}
      {section("Running", groups.running)}
      {section("Coming up", groups.coming, (j) => j.due_at)}
      {!query && <SessionTimersGroup />}
      {section("Finished", groups.finished, endOf)}
      {all && Object.values(groups).every((g) => g.length === 0) && (
        <div className="rounded-xl border border-dashed border-border px-3.5 py-3 text-sm text-gray-500">
          {query ? "No job matches." : "No jobs yet."}
        </div>
      )}
    </div>
  );
}
