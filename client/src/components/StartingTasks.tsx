/**
 * @file StartingTasks.tsx
 * @description Tasks whose agent has not begun, for the Board: a window that stops at a question
 * before the agent runs (the shell's own start-up, or folder trust) has no session yet, so it would
 * be on no list. A tap opens its screen and keys on the New task page. A window is listed from its
 * second sighting, so a normal start does not flash here.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api } from "../lib/api";
import type { StartingWindow } from "../lib/api";

/** How often the list is read; a window still there on the next read has been waiting. */
const POLL_MS = 5000;

/** Page that shows a starting window. */
export function startingPath(key: string): string {
  return `/new?starting=${encodeURIComponent(key)}`;
}

/** "Waiting to start" on the Board; nothing when no task waits. */
export function StartingTasks() {
  const [windows, setWindows] = useState<StartingWindow[]>([]);
  const before = useRef(new Set<string>());

  useEffect(() => {
    let gone = false;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await api.terminal.starting();
        if (gone) return;
        setWindows(res.windows.filter((w) => before.current.has(w.key)));
        before.current = new Set(res.windows.map((w) => w.key));
      } catch {
        /* keep the last list */
      }
    };
    void load();
    const id = setInterval(() => void load(), POLL_MS);
    return () => {
      gone = true;
      clearInterval(id);
    };
  }, []);

  if (windows.length === 0) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
        Waiting to start <span className="text-gray-600">{windows.length}</span>
      </h3>
      {windows.map((w) => (
        <Link
          key={w.key}
          to={startingPath(w.key)}
          className="flex items-start justify-between gap-3 rounded-xl border border-amber-500/30 bg-surface-1 px-3.5 py-3 hover:bg-surface-2 transition-colors"
        >
          <div className="min-w-0">
            <div className="truncate text-[15px] font-medium text-gray-100">
              {w.prompt.split("\n")[0]?.trim() || "Resumed session"}
            </div>
            <div className="mt-0.5 truncate text-xs text-gray-500">
              {w.cwd.split("/").filter(Boolean).pop()} · not started yet, see what it is asking
            </div>
          </div>
          <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
            Not started
          </span>
        </Link>
      ))}
    </section>
  );
}
