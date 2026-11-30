/**
 * @file boardSessions.ts
 * @description Loads the Board's session list and keeps the last result in memory, so returning to
 * the Board paints at once instead of starting from "Loading…". The session page also loads it
 * ahead when Done is tapped.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { api } from "./api";
import { mergeFreshestById } from "./merge-by-id";
import { readOffline, writeOffline } from "./offlineCache";
import type { Session } from "./types";

let cache: Session[] | null = null;

/** The last loaded list, or null before the first load. */
export function cachedBoardSessions(): Session[] | null {
  if (cache) return cache;
  const saved = readOffline<Session[]>("board:sessions");
  return Array.isArray(saved) ? saved : null;
}

/** Load live sessions plus the most recent ended ones. */
export async function loadBoardSessions(): Promise<Session[]> {
  const [active, completed, error, abandoned] = await Promise.all([
    api.sessions.list({ status: "active", limit: 500, include_transient: true }),
    api.sessions.list({ status: "completed", limit: 100 }),
    api.sessions.list({ status: "error", limit: 50 }),
    api.sessions.list({ status: "abandoned", limit: 50 }),
  ]);
  cache = mergeFreshestById(
    active.sessions,
    completed.sessions,
    error.sessions,
    abandoned.sessions
  );
  writeOffline("board:sessions", cache);
  return cache;
}
