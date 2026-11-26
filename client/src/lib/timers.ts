/**
 * @file timers.ts
 * @description Timers set inside open Claude sessions (CronCreate), for the Board, the Jobs page and
 * the session page: the list, kept in memory and reloaded with the jobs. They are not jobs: they are
 * gone when the session is closed, until they are moved to jobs.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api";
import { eventBus } from "./eventBus";

/** One timer inside a session. */
export interface SessionTimer {
  id: string;
  due_at: string | null;
  recurring: boolean;
  cron: string;
  prompt: string;
  /** False when the session was reopened since it was set: it may be gone. */
  sure: boolean;
  movable: boolean;
  /** The job already made from it. */
  job: number | null;
}

/** The timers of one open session. */
export interface SessionTimers {
  session_id: string;
  session_name: string | null;
  /** The open job that is moving them. */
  moving: number | null;
  timers: SessionTimer[];
}

let sessions: SessionTimers[] = [];
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;
let users = 0;
let stop: (() => void) | null = null;

/** Load the list; a call during a load shares it. */
export function loadTimers(): Promise<void> {
  loading ??= api.jobs
    .timers()
    .then((r) => {
      sessions = r.sessions;
      listeners.forEach((fn) => fn());
    })
    .catch((err) => console.error("timers: failed to load", err))
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Keep the list fresh while anything shows it. */
function start(): () => void {
  void loadTimers();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const off = eventBus.subscribe((msg) => {
    if (msg.type !== "jobs_updated" && msg.type !== "session_updated") return;
    timer ??= setTimeout(() => {
      timer = null;
      void loadTimers();
    }, 2000);
  });
  const every = setInterval(() => void loadTimers(), 30_000);
  return () => {
    off();
    clearInterval(every);
    if (timer) clearTimeout(timer);
  };
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Open sessions with timers, kept up to date while a component uses them. */
export function useSessionTimers(): SessionTimers[] {
  useEffect(() => {
    if (users++ === 0) stop = start();
    return () => {
      if (--users === 0) stop?.();
    };
  }, []);
  return useSyncExternalStore(subscribe, () => sessions);
}

/** Timers that are lost if the session is closed now: those that are not jobs yet. */
export function losable(s: SessionTimers | undefined): SessionTimer[] {
  return s ? s.timers.filter((t) => t.job === null) : [];
}
