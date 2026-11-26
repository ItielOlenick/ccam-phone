/**
 * @file jobs.ts
 * @description Scheduled jobs for the Board and the session page: the list (kept in memory and
 * reloaded on `jobs_updated` and session events), which job a session shows, how a job's times are
 * shown (the home zone and Eastern, and how long until then), and how an edited time is sent. Jobs have one
 * color of their own (fuchsia, `JOB_TONE`) that nothing else on the dashboard uses.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api";
import { eventBus } from "./eventBus";
import type { WSMessage } from "./types";

/** Where a job is: see server/lib/job-store.js. */
export type JobState =
  | "pending"
  | "claimed"
  | "delivered"
  | "done"
  | "failed"
  | "missed"
  | "cancelled";

/** One scheduled job, as the server shows it. */
export interface Job {
  id: number;
  title: string;
  state: JobState;
  session_id: string | null;
  ran_session_id: string | null;
  session_name: string | null;
  cwd: string | null;
  prompt: string;
  due_at: string;
  window_start: string;
  window_end: string;
  started_at: string | null;
  finished_at: string | null;
  result: string | null;
  created_by: string;
  authorized_by: string | null;
  wait_reason: string | null;
  /** The conversation its window moved to (/clear), while the user has not chosen. */
  moved_to: string | null;
  dismissed_at: string | null;
  attention: {
    kind: "missed" | "failed" | "no_result" | "moved" | "held" | "question";
    text: string;
  } | null;
  /** What it does and why, for the user. */
  about: string | null;
  ticket: string | null;
  files: string[];
  /** Jobs that must be over before this one starts. */
  after: { id: number; title: string; state: JobState; over: boolean }[];
  /** Starts as soon as those are over, inside its window; `due_at` is the window's start. */
  asap: boolean;
  /** Starts only if those ended done. */
  only_if_done: boolean;
  /** Reported done, but this still runs in its session; done when it ends. */
  watching?: { items: string[]; since: string } | null;
  /** What the user must answer although the job ended, and what they said. */
  question: string | null;
  question_open: boolean;
  /** You wrote in its session after it asked, and the agent is working on that. */
  answering?: boolean;
  answer: string | null;
  answered_at: string | null;
  /** The last time somebody changed it after it was scheduled. */
  last_change: JobChange | null;
  prod: boolean;
  /** The agent's last progress note. */
  progress: string | null;
  progress_at: string | null;
  created_at: string;
  created_by_name: string | null;
}

/** A change to a job, with old and new values in words. */
export interface JobChange {
  at: string;
  event: string;
  by: string;
  by_name: string | null;
  /** Made by the session that scheduled the job. */
  own: boolean;
  /** Made by the session that runs it, or it is for. */
  ran: boolean;
  why: string | null;
  /** Where the job was then. */
  state: JobState;
  changes: { field: string; from: string; to: string }[];
}

/** One job with its log, for its own page. */
export interface JobDetail extends Job {
  events: { at: string; event: string; detail: string | null; change?: JobChange | null }[];
  before: { id: number; title: string; state: JobState }[];
  transcript: string | null;
  created_transcript: string | null;
}

/** The color of scheduled jobs, everywhere. */
export const JOB_TONE = {
  text: "text-fuchsia-300",
  icon: "text-fuchsia-400",
  pill: "bg-fuchsia-500/15 text-fuchsia-300",
  box: "border-fuchsia-500/30 bg-fuchsia-500/5",
  edge: "border-l-2 border-l-fuchsia-500",
};

/** Fields of an edit; times are text with a zone. */
export interface JobEdit {
  title?: string;
  at?: string;
  windowStart?: string;
  windowEnd?: string;
  prompt?: string;
  sessionId?: string;
  keepOld?: boolean;
}

/** "in 3 h 12 min", "now", or "5 min ago". */
export function fromNow(isoTime: string, now = Date.now()): string {
  const diff = Date.parse(isoTime) - now;
  const min = Math.round(Math.abs(diff) / 60_000);
  if (min === 0) return "now";
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  const span = d ? `${d} d${h ? ` ${h} h` : ""}` : h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
  return diff > 0 ? `in ${span}` : `${span} ago`;
}

/**
 * Link of a job's ticket in your tracker, or null. Set `VITE_CCAM_TICKET_URL` at build time to a
 * template with `{ticket}` in it, e.g. `https://linear.app/your-workspace/issue/{ticket}`. Without
 * it a ticket is shown as plain text.
 */
export function ticketUrl(ticket: string): string | null {
  const template = String(import.meta.env.VITE_CCAM_TICKET_URL ?? "");
  return template.includes("{ticket}")
    ? template.replace("{ticket}", encodeURIComponent(ticket))
    : null;
}

/**
 * The zone times are shown in first, and its short name. Build-time: `VITE_CCAM_HOME_ZONE` (an IANA
 * name; default: this browser's zone) and `VITE_CCAM_HOME_ZONE_LABEL` (default "local").
 */
export const HOME: string =
  String(import.meta.env.VITE_CCAM_HOME_ZONE ?? "").trim() ||
  Intl.DateTimeFormat().resolvedOptions().timeZone ||
  "UTC";
export const HOME_LABEL: string =
  String(import.meta.env.VITE_CCAM_HOME_ZONE_LABEL ?? "").trim() || "local";
export const ET = "America/New_York";

/** A time in one zone, for example "Wed 11/25 04:07". */
export function inZone(isoTime: string, zone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    month: "numeric",
    day: "numeric",
    hour: zone === ET ? "numeric" : "2-digit",
    minute: "2-digit",
    ...(zone === ET ? { hour12: true } : { hourCycle: "h23" as const }),
  })
    .format(new Date(isoTime))
    .replace(/,/g, "")
    .replace(/ /g, " ");
}

/** "Wed 11/25 03:07 local · Tue 11/24 9:07 PM ET" */
export function jobTime(isoTime: string): string {
  return `${inZone(isoTime, HOME)} ${HOME_LABEL} · ${inZone(isoTime, ET)} ET`;
}

/** The value of a datetime-local input showing this time in a zone. */
export function localInput(isoTime: string, zone: string): string {
  const p: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(isoTime)))
    p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

let jobs: Job[] = [];
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;
let stale = false;

/** Load the list; a call during a load loads once more after it. */
export function loadJobs(): Promise<void> {
  if (loading) {
    stale = true;
    return loading;
  }
  loading = api.jobs
    .list()
    .then((r) => {
      jobs = r.jobs;
      listeners.forEach((fn) => fn());
    })
    .catch((err) => console.error("jobs: failed to load", err))
    .finally(() => {
      loading = null;
      if (stale) {
        stale = false;
        void loadJobs();
      }
    });
  return loading;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The jobs to show, kept up to date while a component uses them. */
export function useJobs(): Job[] {
  useEffect(() => {
    void loadJobs();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = eventBus.subscribe((msg: WSMessage) => {
      if (msg.type !== "jobs_updated" && msg.type !== "session_updated") return;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        void loadJobs();
      }, 300);
    });
    const every = setInterval(() => void loadJobs(), 30_000);
    return () => {
      off();
      clearInterval(every);
      if (timer) clearTimeout(timer);
    };
  }, []);
  return useSyncExternalStore(subscribe, () => jobs);
}

/** Re-render when the list changes, without loading it. */
export function useLoadedJobs(): Job[] {
  return useSyncExternalStore(subscribe, () => jobs);
}

/** The next job waiting for a session, or null. */
export function nextJobFor(list: Job[], sessionId: string): Job | null {
  return list.find((j) => j.state === "pending" && j.session_id === sessionId) ?? null;
}

/** True while a job is being started or run. */
export function isRunning(j: Job): boolean {
  return j.state === "claimed" || (j.state === "delivered" && !j.dismissed_at);
}

/** The job a session shows: the one it runs, else its next one, else the last one it ran. */
export function jobFor(list: Job[], sessionId: string): Job | null {
  const mine = list.filter((j) => (j.ran_session_id ?? j.session_id) === sessionId);
  const last = mine
    .filter((j) => j.ran_session_id && (j.state === "done" || j.state === "failed"))
    .sort((a, b) => (b.finished_at ?? "").localeCompare(a.finished_at ?? ""))[0];
  return mine.find(isRunning) ?? nextJobFor(list, sessionId) ?? last ?? null;
}

/** The earlier jobs a job still waits for, as "#8, #9". */
export function waitsFor(j: Job): string {
  return j.after
    .filter((a) => !a.over)
    .map((a) => `#${a.id}`)
    .join(", ");
}

/** When a pending job starts, in a few words: "in 3 h 12 min", or "after #8". */
export function startsWhen(j: Job, now = Date.now()): string {
  if (!j.asap) return fromNow(j.due_at, now);
  const waits = waitsFor(j);
  if (waits) return `after ${waits}`;
  return Date.parse(j.due_at) > now ? fromNow(j.due_at, now) : "soon";
}

/** When a job is due, in both zones; for "as soon as" its window, with what it waits for. */
export function dueTime(j: Job): string {
  if (!j.asap) return jobTime(j.due_at);
  const ids = j.after.map((a) => `#${a.id}`).join(", ");
  if (j.state !== "pending") return `After ${ids} · ${jobTime(j.started_at ?? j.due_at)}`;
  return `As soon as ${ids} ${j.after.length > 1 ? "are" : "is"} over, from ${jobTime(j.window_start)}`;
}

/** A few words on a job for a session's row. */
export function jobBadge(j: Job): string {
  if (j.answering) return `Job ${j.id} on your reply`;
  if (j.watching) return `Job ${j.id} watching`;
  if (isRunning(j)) return `Running job ${j.id}`;
  if (j.state === "pending") return `Job ${j.id} ${startsWhen(j)}`;
  return `Job ${j.id} ${j.state}`;
}
