/**
 * @file drafts.ts
 * @description What the user typed but the agent has not taken in yet, kept in this browser so it
 * survives leaving the page:
 *   - Drafts: the unsent text of a message box, per session (or "new" for the New task page).
 *   - Sent messages not yet read: a message is listed here from the moment it is sent until it
 *     shows up in the session's transcript, so the conversation can show it right away, dimmed.
 *     It is matched by its text (Claude Code's `pasted_content` wrapper aside) against a human
 *     message newer than the last one the page had
 *     seen when it was sent. One that never shows up (cancelled in the terminal) is dropped
 *     after two hours. `lib/outbox.ts` does the sending and keeps its `state` up to date.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useCallback, useEffect, useState } from "react";
import type { TranscriptMessage } from "./types";

const DRAFT_PREFIX = "ccam_draft:";
const SENDS_KEY = "ccam_pending_sends";
/** A sent message that never reached the transcript is forgotten after this long. */
const SEND_MAX_AGE_MS = 2 * 60 * 60 * 1000;
/** Without a transcript time to compare with, a message this much older than the send can't be it. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;
/** How much of the text is compared (the transcript shortens long messages). */
const MATCH_CHARS = 200;

/** The saved draft for a message box, or "". */
export function readDraft(key: string): string {
  try {
    return localStorage.getItem(DRAFT_PREFIX + key) || "";
  } catch {
    return "";
  }
}

/** Save a message box's draft; empty text removes it. */
export function writeDraft(key: string, text: string) {
  try {
    if (text) localStorage.setItem(DRAFT_PREFIX + key, text);
    else localStorage.removeItem(DRAFT_PREFIX + key);
  } catch {
    /* storage unavailable: the draft lives for this page only */
  }
  draftListeners.forEach((fn) => fn(key, text));
}

/** The boxes on screen, told when their text is changed from elsewhere. */
const draftListeners = new Set<(key: string, text: string) => void>();

/** Put text into a message box, after whatever is already typed there. */
export function addToDraft(key: string, text: string) {
  const typed = readDraft(key).trim();
  writeDraft(key, typed ? `${typed}\n\n${text}` : text);
}

/** A message box's text, saved under `key` as it is typed and loaded again for that key. */
export function useDraft(key: string): [string, (text: string) => void] {
  const [state, setState] = useState(() => ({ key, text: readDraft(key) }));
  let current = state;
  if (state.key !== key) {
    current = { key, text: readDraft(key) };
    setState(current);
  }
  useEffect(() => {
    const fn = (changed: string, text: string) => {
      if (changed === key) setState({ key, text });
    };
    draftListeners.add(fn);
    return () => {
      draftListeners.delete(fn);
    };
  }, [key]);
  const set = useCallback(
    (text: string) => {
      writeDraft(key, text);
      setState({ key, text });
    },
    [key]
  );
  return [current.text, set];
}

/** A message sent to a session that its transcript does not show yet. */
export interface PendingSend {
  id: string;
  sessionId: string;
  text: string;
  /** When it was sent, by this browser's clock (ms). */
  at: number;
  /** Timestamp of the newest transcript message seen when it was sent; null when none was. */
  after: string | null;
  /** Going out, out, or not sent. Absent is out. */
  state?: "sending" | "sent" | "failed";
  /** Why it was not sent. */
  error?: string;
  /** It is typed into a tmux pane, which can be asked again safely (see `lib/outbox.ts`). */
  canRetry?: boolean;
}

function load(): PendingSend[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SENDS_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    const cutoff = Date.now() - SEND_MAX_AGE_MS;
    return (raw as PendingSend[]).filter(
      (p) => p && typeof p.id === "string" && typeof p.text === "string" && p.at > cutoff
    );
  } catch {
    return [];
  }
}

let sends: PendingSend[] = load();
const listeners = new Set<() => void>();
/** Newest transcript timestamp seen per session, as reported by the conversation view. */
const latestSeen = new Map<string, string>();

function commit(next: PendingSend[]) {
  sends = next;
  try {
    if (next.length > 0) localStorage.setItem(SENDS_KEY, JSON.stringify(next));
    else localStorage.removeItem(SENDS_KEY);
  } catch {
    /* storage unavailable: kept for this page only */
  }
  listeners.forEach((fn) => fn());
}

/** Whether a sent text will appear in the transcript as a plain human message. */
export function showsAsMessage(text: string): boolean {
  return !!text.trim() && !text.trim().startsWith("/");
}

/** List a message as sent and not yet read. Returns its id, for {@link dropPendingSend}. */
export function addPendingSend(
  sessionId: string,
  text: string,
  over: Partial<PendingSend> = {}
): string {
  const id = newSendId();
  commit([
    ...sends,
    { id, sessionId, text, at: Date.now(), after: latestSeen.get(sessionId) ?? null, ...over },
  ]);
  return id;
}

/** An id for one delivery. */
export function newSendId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** One sent message, or undefined once it has arrived or was dropped. */
export function getPendingSend(id: string): PendingSend | undefined {
  return sends.find((p) => p.id === id);
}

/** All sent messages not read yet. */
export function allPendingSends(): PendingSend[] {
  return sends;
}

/** Change one sent message. */
export function updatePendingSend(id: string, change: Partial<PendingSend>) {
  if (getPendingSend(id)) commit(sends.map((p) => (p.id === id ? { ...p, ...change } : p)));
}

/** Forget a sent message (the send failed). */
export function dropPendingSend(id: string) {
  if (sends.some((p) => p.id === id)) commit(sends.filter((p) => p.id !== id));
}

function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, MATCH_CHARS);
}

function humanText(msg: TranscriptMessage): string | null {
  if (msg.type !== "user" || (msg.sender && msg.sender !== "user")) return null;
  const text = msg.content
    .filter((b) => b.type === "text" && b.text)
    .map((b) => b.text)
    .join("\n");
  // Claude Code wraps a pasted message (anything with more than one line) in a tag, and saves
  // a shell command typed after "!" as <bash-input>command</bash-input>.
  return text
    ? squash(text.replace(/<\/?pasted_content\b[^>]*>/g, " ").replace(/<\/?bash-input>/g, " "))
    : null;
}

/** The sent text as the transcript will hold it: a "!" shell command loses its "!". */
function sentText(text: string): string {
  return squash(text.trim().replace(/^!/, ""));
}

/**
 * Called by the conversation view with the transcript messages it holds: remembers the newest
 * timestamp, and forgets the sent messages that have arrived (each transcript message settles
 * at most one) or are too old.
 */
export function settlePendingSends(sessionId: string, messages: TranscriptMessage[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const ts = messages[i]?.timestamp;
    if (ts) {
      const seen = latestSeen.get(sessionId);
      if (!seen || ts > seen) latestSeen.set(sessionId, ts);
      break;
    }
  }
  const cutoff = Date.now() - SEND_MAX_AGE_MS;
  const used = new Set<number>();
  const next = sends.filter((p) => {
    if (p.at <= cutoff) return false;
    if (p.sessionId !== sessionId) return true;
    const want = sentText(p.text);
    const hit = messages.findIndex((m, i) => {
      if (used.has(i) || humanText(m) !== want) return false;
      if (!m.timestamp) return true;
      if (p.after) return m.timestamp > p.after;
      return Date.parse(m.timestamp) >= p.at - CLOCK_SKEW_MS;
    });
    if (hit < 0) return true;
    used.add(hit);
    return false;
  });
  if (next.length !== sends.length) commit(next);
}

/** The sent messages of a session that its transcript does not show yet, oldest first. */
export function usePendingSends(sessionId: string): PendingSend[] {
  const [, bump] = useState(0);
  useEffect(() => {
    const fn = () => bump((n) => n + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return sends.filter((p) => p.sessionId === sessionId);
}

/** Test helper: forget everything held in memory and in storage. */
export function resetDraftsForTest() {
  sends = [];
  latestSeen.clear();
  try {
    localStorage.removeItem(SENDS_KEY);
  } catch {
    /* nothing to clear */
  }
}
