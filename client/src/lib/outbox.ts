/**
 * @file outbox.ts
 * @description Sends messages independently of the page they were typed on, so leaving it or a
 * dropped phone connection neither loses a message nor sends it twice.
 *   - A message typed into a tmux pane carries an id the server types only once, so when the reply
 *     is lost it is simply asked again (at most every 30 s, sooner when the phone is back online or
 *     the page is back in front) until it is {@link MAX_AGE_MS} old.
 *   - Other sends (continuing an ended session, a dashboard run) are tried once.
 *   - What can't be sent stays in the conversation as "Not sent"; it is never put back in the box
 *     on its own, where it would look as if it had not been sent at all.
 * Messages of one session go out in order.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { api } from "./api";
import {
  addPendingSend,
  addToDraft,
  allPendingSends,
  dropPendingSend,
  getPendingSend,
  updatePendingSend,
} from "./drafts";

/** Waits before each new try, in ms. */
const RETRY_MS = [1000, 2000, 4000, 8000, 15_000, 30_000];
/** One try is given up, and asked again, after this long. */
const TRY_MS = 10_000;
/**
 * A message older than this is not sent any more without the user asking for it. Long enough to
 * ride out a patchy mobile connection (writing while on the move).
 */
const MAX_AGE_MS = 10 * 60 * 1000;

const NO_CONNECTION = "no connection";
const MAYBE = "the connection dropped, so check the chat before sending it again";

/** Whether an error is about the connection (it may have arrived) rather than a refusal. */
export function isConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return true;
  // fetch failed, a cut-off reply, or our own time limit; the proxy while the server restarts.
  return (
    ["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(err.name) ||
    /^HTTP 50[234]$/.test(err.message)
  );
}

/** Wait, or less when the connection or the page comes back. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const visible = () => document.visibilityState === "visible" && done();
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      document.removeEventListener("visibilitychange", visible);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener("online", done);
    document.addEventListener("visibilitychange", visible);
  });
}

async function tryOnce(sessionId: string, text: string, sendId: string) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), TRY_MS);
  try {
    return await api.terminal.send(sessionId, { text, sendId }, stop.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Type a text into a session's pane once, asking again while the connection fails. */
export async function typeOnce(
  sessionId: string,
  text: string,
  sendId: string,
  wanted: () => boolean = () => true,
  /** Keep asking at the longest wait instead of giving up; `wanted` decides when to stop. */
  keepTrying = false
): Promise<{ ok: true; screen: string } | null> {
  for (let i = 0; ; i++) {
    if (!wanted()) return null;
    try {
      return await tryOnce(sessionId, text, sendId);
    } catch (err) {
      if (!isConnectionError(err)) throw err;
      const wait = RETRY_MS[i] ?? (keepTrying ? RETRY_MS[RETRY_MS.length - 1] : undefined);
      if (wait === undefined) throw new Error(NO_CONNECTION);
      await pause(wait);
    }
  }
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The last send of each session, so the next one waits for it. */
const queues = new Map<string, Promise<unknown>>();
function inOrder<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(sessionId) ?? Promise.resolve()).then(fn, fn);
  queues.set(
    sessionId,
    next.catch(() => {})
  );
  return next;
}

/** Type a listed message into its pane. Resolves to the screen, or null when it wasn't sent. */
function push(id: string): Promise<string | null> {
  const first = getPendingSend(id);
  if (!first) return Promise.resolve(null);
  return inOrder(first.sessionId, async () => {
    try {
      const res = await typeOnce(
        first.sessionId,
        first.text,
        id,
        () => {
          // It has shown up in the chat meanwhile, or the user took it back.
          const now = getPendingSend(id);
          if (now?.state !== "sending") return false;
          // The phone slept: what it was about may be long over.
          if (Date.now() - now.at > MAX_AGE_MS) throw new Error(NO_CONNECTION);
          return true;
        },
        true
      );
      if (res) updatePendingSend(id, { state: "sent" });
      return res?.screen ?? null;
    } catch (err) {
      updatePendingSend(id, { state: "failed", error: reason(err) });
      return null;
    }
  });
}

/** Send a message to a session that runs in tmux. */
export function sendText(sessionId: string, text: string): Promise<string | null> {
  return push(addPendingSend(sessionId, text, { state: "sending", canRetry: true }));
}

/**
 * Send a message some other way, once. `fn` returns false when the message did not go to the agent
 * (it is taken off the list).
 */
export async function sendVia(sessionId: string, text: string, fn: () => Promise<boolean>) {
  const id = addPendingSend(sessionId, text, { state: "sending" });
  try {
    if (await fn()) updatePendingSend(id, { state: "sent" });
    else dropPendingSend(id);
  } catch (err) {
    updatePendingSend(id, {
      state: "failed",
      error: isConnectionError(err) ? MAYBE : reason(err),
    });
  }
}

/** Try a message that was not sent again. */
export function retrySend(id: string): Promise<string | null> {
  if (getPendingSend(id)?.state !== "failed") return Promise.resolve(null);
  updatePendingSend(id, { state: "sending", error: undefined, at: Date.now() });
  return push(id);
}

/** Put a message that was not sent back into its box to change it. */
export function takeBack(id: string) {
  const p = getPendingSend(id);
  if (p?.state !== "failed") return;
  dropPendingSend(id);
  addToDraft(p.sessionId, p.text);
}

/** After the page was reloaded or closed mid-send: finish what is recent, mark the rest. */
export function resumeOutbox() {
  for (const p of allPendingSends()) {
    if (p.state !== "sending") continue;
    if (p.canRetry && Date.now() - p.at < MAX_AGE_MS) void push(p.id);
    else updatePendingSend(p.id, { state: "failed", error: p.canRetry ? NO_CONNECTION : MAYBE });
  }
}
