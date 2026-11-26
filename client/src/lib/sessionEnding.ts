/**
 * @file sessionEnding.ts
 * @description Sessions the user marked done, tracked while the server ends them, so Done can go
 * to the Board at once. Ending an agent takes a second or more (10 s at most); until the session
 * list catches up the Board shows the session under "Done today", and a failure shows there too.
 * An entry goes away when the server lists the session as completed or the user dismisses or
 * resumes it.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useSyncExternalStore } from "react";
import type { Session } from "./types";

/** How long an ended session is shown as done while the server still lists it as live. */
const CATCH_UP_MS = 2 * 60 * 1000;

/** One session being marked done. */
export interface Ending {
  session: Session;
  state: "ending" | "ended" | "failed";
  /** When it was marked done, in ms. */
  at: number;
  error?: string;
}

let endings: ReadonlyMap<string, Ending> = new Map();
const listeners = new Set<() => void>();

function update(change: (m: Map<string, Ending>) => void) {
  const next = new Map(endings);
  change(next);
  endings = next;
  listeners.forEach((fn) => fn());
}

/**
 * Mark a session done in the background.
 * @param session The session as shown when the user marked it done.
 * @param end Ends it; rejects when the agent did not exit.
 */
export async function endSession(session: Session, end: () => Promise<unknown>): Promise<void> {
  const entry: Ending = { session, state: "ending", at: Date.now() };
  update((m) => m.set(session.id, entry));
  let result: Ending;
  try {
    await end();
    result = { ...entry, state: "ended", at: Date.now() };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    result = { ...entry, state: "failed", error };
  }
  // Dropped meanwhile: the server already lists it as completed, so there is nothing to report.
  if (endings.get(session.id) === entry) update((m) => m.set(session.id, result));
}

/** Forget a session (failure dismissed, or the session was picked up again). */
export function clearEnding(id: string): void {
  if (endings.has(id)) update((m) => m.delete(id));
}

/** Drop the entries the server's session list has caught up with. */
export function settleEndings(sessions: Session[]): void {
  const done = sessions.filter((s) => s.status === "completed" && endings.has(s.id));
  if (done.length > 0) update((m) => done.forEach((s) => m.delete(s.id)));
}

/** True while the entry should be shown as done even though the server lists it as live. */
export function showsAsDone(e: Ending | undefined, now: number): boolean {
  if (!e || e.state === "failed") return false;
  return e.state === "ending" || now - e.at < CATCH_UP_MS;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The sessions being marked done, by id. */
export function useEndings(): ReadonlyMap<string, Ending> {
  return useSyncExternalStore(subscribe, () => endings);
}
