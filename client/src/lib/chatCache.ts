/**
 * @file chatCache.ts
 * @description Saved chat windows and session headers for the session page, on top of
 * offlineCache. A chat window keeps the newest messages with the transcript line cursors that
 * belong to them, so a reopened chat paints from the saved copy and asks the server only for lines
 * after the saved last line. Also starts the first transcript request early (while the session
 * header loads) so the two don't run one after the other.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { api } from "./api";
import { readOffline, writeOffline } from "./offlineCache";
import type { Agent, Session, TranscriptMessage, WorkflowRun } from "./types";

/** Rows kept per saved chat. Older rows load from the server when scrolled to. */
export const SAVED_CHAT_ROWS = 300;

/** A saved chat window: the newest messages and the transcript cursors that bound them. */
export interface SavedChat {
  messages: TranscriptMessage[];
  /** Transcript line of the first saved message (cursor for older history). */
  firstLine: number;
  /** Transcript line of the last saved message (cursor for new lines). */
  lastLine: number;
  hasMore: boolean;
  total: number;
}

/** Where a batch of messages starts in the shown list, and its first transcript line. */
export interface ChatBoundary {
  index: number;
  line: number;
}

/** Saved session header (the session page paints this before its request returns). */
export interface SavedSessionHeader {
  session: Session;
  agents: Agent[];
  workflows: WorkflowRun[];
}

// v2: copies saved before 11/30 e8972d32 can hold a wrong message total (the count of one
// catch-up batch), so they are not used.
const chatKey = (viewing: string) => `chat2:${viewing}`;
const headerKey = (sessionId: string) => `session:${sessionId}`;

export function readSavedChat(viewing: string): SavedChat | undefined {
  const saved = readOffline<SavedChat>(chatKey(viewing));
  if (!saved || !Array.isArray(saved.messages) || !(saved.lastLine > 0)) return undefined;
  return saved;
}

/**
 * Save the newest part of `messages`. Cutting is only allowed at a batch start, because that is
 * the only place whose transcript line is known; the smallest cut that keeps at most
 * {@link SAVED_CHAT_ROWS} rows is used (the newest batch alone when it is larger).
 */
export function saveChat(
  viewing: string,
  messages: TranscriptMessage[],
  boundaries: ChatBoundary[],
  state: { lastLine: number; hasMore: boolean; total: number }
): void {
  if (!(state.lastLine > 0) || messages.length === 0 || boundaries.length === 0) return;
  const valid = boundaries.filter((b) => b.index >= 0 && b.index < messages.length && b.line > 0);
  if (valid.length === 0) return;
  const cut =
    valid.find((b) => messages.length - b.index <= SAVED_CHAT_ROWS) ?? valid[valid.length - 1];
  if (!cut) return;
  writeOffline(chatKey(viewing), {
    messages: cut.index > 0 ? messages.slice(cut.index) : messages,
    firstLine: cut.line,
    lastLine: state.lastLine,
    hasMore: state.hasMore || cut.index > 0,
    total: state.total,
  } satisfies SavedChat);
}

export function readSavedHeader(sessionId: string): SavedSessionHeader | undefined {
  const saved = readOffline<SavedSessionHeader>(headerKey(sessionId));
  return saved?.session?.id ? saved : undefined;
}

export function saveHeader(sessionId: string, header: SavedSessionHeader): void {
  writeOffline(headerKey(sessionId), header);
}

type TranscriptPage = Awaited<ReturnType<typeof api.sessions.transcript>>;

const early = new Map<string, { at: number; promise: Promise<TranscriptPage> }>();
/** An early request is only reused while this fresh. */
const EARLY_MAX_AGE_MS = 10_000;

/**
 * Start loading the newest main-transcript window now, for a chat that has no saved copy. The
 * conversation view takes it with {@link takeEarlyTranscript} instead of asking again.
 */
export function startEarlyTranscript(sessionId: string): void {
  if (readSavedChat(`${sessionId}|main`)) return;
  // Defensive: some tests mock the api module without the transcript endpoint.
  if (typeof api.sessions?.transcript !== "function") return;
  const existing = early.get(sessionId);
  if (existing && Date.now() - existing.at < EARLY_MAX_AGE_MS) return;
  const promise = api.sessions.transcript(sessionId, { limit: 50 });
  promise.catch(() => early.delete(sessionId));
  early.set(sessionId, { at: Date.now(), promise });
}

/** The early request for this session's main transcript, once, if still fresh. */
export function takeEarlyTranscript(sessionId: string): Promise<TranscriptPage> | null {
  const hit = early.get(sessionId);
  early.delete(sessionId);
  if (!hit || Date.now() - hit.at > EARLY_MAX_AGE_MS) return null;
  return hit.promise;
}
