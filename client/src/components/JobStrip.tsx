/**
 * @file JobStrip.tsx
 * @description The scheduled jobs of one session, one line each above its reply box: the one it is
 * running (with the agent's last note) and the next one, then how many more. Each opens the job.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { Link } from "react-router";
import { Clock } from "lucide-react";
import { JOB_TONE, isRunning, startsWhen, useJobs } from "../lib/jobs";

/** The running and the next job of a session, one line each. */
export function JobStrip({ sessionId }: { sessionId: string }) {
  const mine = useJobs().filter((j) => (j.ran_session_id ?? j.session_id) === sessionId);
  const running = mine.filter(isRunning);
  const coming = mine.filter((j) => j.state === "pending");
  const more = coming.length - 1;
  return [...running, ...coming.slice(0, 1)].map((j, i, shown) => (
    <div
      key={j.id}
      className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs ${JOB_TONE.box} ${JOB_TONE.text}`}
    >
      <Link to={`/jobs/${j.id}`} className="flex min-w-0 flex-1 items-center gap-1.5">
        <Clock className="h-3.5 w-3.5 shrink-0" />
        <span className="shrink-0 font-medium">
          {isRunning(j) ? `Running job ${j.id}` : `Job ${j.id} ${startsWhen(j)}`}
        </span>
        <span className="truncate text-gray-300">{(isRunning(j) && j.progress) || j.title}</span>
      </Link>
      {more > 0 && i === shown.length - 1 && (
        <Link to="/jobs" className="shrink-0 underline decoration-dotted">
          {more} more
        </Link>
      )}
    </div>
  ));
}
