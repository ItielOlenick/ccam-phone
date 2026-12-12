/**
 * @file SessionReply.tsx
 * @description Lean-mode reply box pinned to the bottom of Session Detail, so a session can be
 * answered from the page that shows it.
 *   - Live in a tmux pane on this machine: types replies into the pane. A question, approval or
 *     trust menu shows as buttons (`lib/askCard.ts`): Claude's questions from the agent's own
 *     AskUserQuestion input, other menus read off the screen (refreshed every few seconds while
 *     the page is visible). "Type my own answer" goes through the reply box. The raw screen with
 *     quick keys stays folded unless the agent asks something that isn't a menu.
 *     Works for Claude Code and Codex.
 *   - A conversation run started from the dashboard is live: the text goes to its stdin
 *     (queued by Claude Code if a turn is running), with a Stop button.
 *   - Ended: the text resumes it in a new window of the "tasks" tmux session
 *     (`claude --resume <id>` / `codex resume <id>`, with the same permission flags as terminal
 *     sessions here), after which it shows as live in tmux. Claude and Codex.
 *   - Live somewhere the dashboard can't reach: sending is blocked, because two processes on
 *     one session would conflict; "Continue here anyway" is for a terminal that died without a
 *     SessionEnd hook, after a confirm.
 *   - The typed text is kept in the browser per session (`lib/drafts.ts`), so it is still there
 *     after leaving the page. A sent message shows in the conversation at once, and stays there,
 *     marked Sending, Not read yet or Not sent, until the agent's transcript has it.
 *   - Model: Claude's model and effort; for Codex, Codex's own models (`~/.codex/models_cache.json`)
 *     and the reasoning levels the picked model takes. On a live Codex chat a pick goes through
 *     Codex's /model menu for this session only (`server/lib/codex-model-switch.js`); on an ended
 *     one it is used when it is continued.
 *   - Done / Mark done asks once on the page, then goes to the Board at once; the session ends in
 *     the background (`lib/sessionEnding.ts`) and a failure shows on the Board and here.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Check, Cpu, Loader2, Square, SquareTerminal, X, Zap } from "lucide-react";
import { useNavigate } from "react-router";
import { api } from "../lib/api";
import { startingPath } from "./StartingTasks";
import type { RunHandle } from "../lib/api";
import { eventBus } from "../lib/eventBus";
import { PickChips } from "./PickChips";
import { ModelPicker } from "./ModelPicker";
import { CodexModelPicker } from "./CodexModelPicker";
import { useCodexCatalog } from "../lib/codexModels";
import { SpeechBar } from "./Speech";
import { claudeModelOf, modelLabel } from "../lib/claudeModels";
import { AttachButton, AttachmentChips, useAttachTextBox, useAttachments } from "./Attachments";
import { loadBoardSessions } from "../lib/boardSessions";
import { hideChatChromeForTyping } from "../lib/chatChrome";
import { clearEnding, endSession, useEndings } from "../lib/sessionEnding";
import { JobStrip } from "./JobStrip";
import { SessionTimersLine } from "./SessionTimersCard";
import { losable, useSessionTimers } from "../lib/timers";
import { JOB_TONE, dueTime, nextJobFor, useJobs } from "../lib/jobs";
import { buildAskCard } from "../lib/askCard";
import { newSendId, readDraft, showsAsMessage, useDraft, usePendingSends } from "../lib/drafts";
import { isConnectionError, sendText, sendVia, typeOnce } from "../lib/outbox";
import { readOffline, writeOffline } from "../lib/offlineCache";
import type { AskCard, PendingQuestion } from "../lib/askCard";
import type { Session, WSMessage } from "../lib/types";

/** Run statuses that mean the process is still alive. */
const LIVE = new Set(["spawning", "running"]);
/** How often the tmux screen refreshes while the page is visible, in ms. */
const SCREEN_POLL_MS = 3000;
/** Quick keys for menus and questions: label and tmux key name. */
export const QUICK_KEYS: Array<[string, string]> = [
  ["1", "1"],
  ["2", "2"],
  ["3", "3"],
  ["4", "4"],
  ["↑", "Up"],
  ["↓", "Down"],
  ["Enter", "Enter"],
  ["Esc", "Escape"],
];

/** How long the agent must be asking with no card before its raw screen opens on its own. */
export const RAW_SCREEN_DELAY_MS = 4000;

/** Keys for a window whose agent has not begun: its shell may ask a yes/no question. */
export const START_KEYS: Array<[string, string]> = [["Y", "y"], ["N", "n"], ...QUICK_KEYS];

/** The live dashboard conversation run attached to this session, if any. */
function findLive(runs: RunHandle[], sessionId: string): RunHandle | null {
  return (
    runs.find(
      (r) =>
        r.mode === "conversation" &&
        LIVE.has(r.status) &&
        (r.sessionId === sessionId || r.resumeSessionId === sessionId)
    ) || null
  );
}

/**
 * Reply box for one session. With `viewingSubagent` the Model button says it is the main agent's:
 * a running subagent's model can't be changed from here.
 */
export function SessionReply({
  session,
  viewingSubagent = false,
}: {
  session: Session;
  viewingSubagent?: boolean;
}) {
  const navigate = useNavigate();
  const marked = useEndings().get(session.id);
  const ending = marked?.state === "ending";
  /** The Done confirm shown in place of the buttons: end the agent, or only tidy the dashboard. */
  const [confirming, setConfirming] = useState<"end" | "tidy" | null>(null);
  useEffect(() => setConfirming(null), [session.id]);
  const job = nextJobFor(useJobs(), session.id);
  const lost = losable(useSessionTimers().find((s) => s.session_id === session.id));
  const [runs, setRuns] = useState<RunHandle[]>([]);
  // The screen opens on its own when the agent is asking (a question, menu or approval);
  // otherwise it stays folded so the conversation above is readable.
  // A page opened without a connection still knows the session ran in tmux last time (sends then
  // wait in the outbox). Only that is saved, not the screen: an old menu must never be answered.
  const [screen, setScreen] = useState<string | null>(() =>
    readOffline<boolean>(`tmux:${session.id}`) ? "" : null
  );
  // A menu on screen (AskUserQuestion, permission or trust prompt) is shown as buttons; the
  // raw screen opens on its own only when the agent is asking something that isn't a menu.
  const [pendingQ, setPendingQ] = useState<PendingQuestion[] | null>(null);
  const menu = buildAskCard(pendingQ, screen);
  const menuOnScreen =
    menu !== null || /Enter to (?:select|confirm)|Esc to cancel/.test((screen || "").slice(-1500));
  const asking = session.awaiting_reason === "notification" || menuOnScreen;
  /** Index of the menu's free-text item ("Type something.") the reply box answers, if chosen. */
  const [freeText, setFreeText] = useState<number | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  // A message sent while it works waits in Claude's queue ("Queued · ctrl+x ctrl+s to send now").
  const queued = /ctrl\+x ctrl\+s to send now|edit queued messages/i.test(
    (screen || "").slice(-2500)
  );
  // Working: in tmux, read it off the live screen (Claude's "esc to interrupt" footer, Codex's
  // "Esc to interrupt"), which refreshes every few seconds; otherwise use the session state. A
  // narrow pane cuts the footer short ("esc to in…"), and a queued message means a turn is on.
  const working =
    !asking &&
    (screen !== null
      ? /esc to in(?:terrupt|t?…)/i.test(screen.slice(-600)) || queued
      : session.status === "active" && !session.awaiting_input_since);
  const rawAsking = screen !== null && asking && !menu;
  const [showScreen, setShowScreen] = useState(false);
  /** The screen was opened by the page, not by a tap: it closes again when a card takes over. */
  const autoOpened = useRef(false);
  // The session is marked asking a moment before the screen shows its menu, so the raw screen
  // opens only if no card appears within a few seconds (a prompt the card can't read).
  useEffect(() => {
    if (!rawAsking) return;
    const t = setTimeout(() => {
      autoOpened.current = true;
      setShowScreen(true);
    }, RAW_SCREEN_DELAY_MS);
    return () => clearTimeout(t);
  }, [rawAsking]);
  useEffect(() => {
    if (menu && autoOpened.current) {
      autoOpened.current = false;
      setShowScreen(false);
    }
  }, [menu]);
  // A free-text choice only holds while a menu with that item is on screen.
  useEffect(() => {
    if (freeText !== null && !menu?.items[freeText]?.freeText) setFreeText(null);
  }, [menu, freeText]);
  // Saved in the browser as it is typed, so leaving the page does not lose it.
  const [text, setText] = useDraft(session.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [override, setOverride] = useState(false);
  /** The model and effort rows are open. */
  const [picking, setPicking] = useState(false);
  /** The model switched to here; the recorded one follows with the next reply. */
  const [switched, setSwitched] = useState<string | null>(null);
  /** A model picked on a live chat, waiting for "Yes, switch" (like the Done confirm). */
  const [pendingModel, setPendingModel] = useState<string | null>(null);
  /** Model to continue an ended session on; empty keeps the conversation's own. */
  const [resumeModel, setResumeModel] = useState("");
  /** The thinking effort the live session last used or was set to; empty when not known. */
  const [effort, setEffort] = useState("");
  /** Effort to continue an ended session with; empty for Claude's default. */
  const [resumeEffort, setResumeEffort] = useState("");
  /** Whether this chat started in Code Mode (fixed for its life); null while not known. */
  const [codeMode, setCodeMode] = useState<boolean | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    setPicking(false);
    setSwitched(null);
    setResumeModel("");
    setEffort("");
    setResumeEffort("");
    setNote(null);
  }, [session.id]);
  // Files pasted or attached put a tag at the cursor ("[image 1]"); sending puts the file's path
  // there. The text is read through a ref because several tags can go in before a re-render.
  const textBox = useAttachTextBox(text, setText, textRef);
  const att = useAttachments(textBox);
  const screenRef = useRef<HTMLPreElement>(null);

  const refreshRuns = useCallback(async () => {
    try {
      const res = await api.run.list();
      setRuns(res.items);
    } catch {
      /* keep the last known runs */
    }
  }, []);

  const refreshScreen = useCallback(async () => {
    try {
      const res = await api.terminal.get(session.id, 60);
      setScreen(res.screen);
      setPendingQ(res.question?.questions ?? null);
      writeOffline(`tmux:${session.id}`, true);
    } catch (err) {
      // No answer says nothing about tmux: keep what is shown until the server says otherwise.
      if (isConnectionError(err)) return;
      writeOffline(`tmux:${session.id}`, false);
      setScreen(null); // not in tmux (or tmux unavailable)
    }
  }, [session.id]);

  useEffect(() => {
    void refreshRuns();
    const off = eventBus.subscribe((msg: WSMessage) => {
      if (msg.type === "run_status" || msg.type === "session_updated") void refreshRuns();
    });
    return off;
  }, [refreshRuns]);

  // Poll the tmux screen while the session is live and the page is visible.
  const active = session.status === "active";
  useEffect(() => {
    if (!active) {
      setScreen(null);
      return;
    }
    void refreshScreen();
    const tick = setInterval(() => {
      if (document.visibilityState === "visible") void refreshScreen();
    }, SCREEN_POLL_MS);
    return () => clearInterval(tick);
  }, [active, refreshScreen]);

  // Keep the screen scrolled to its newest line.
  useEffect(() => {
    const el = screenRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [screen, showScreen]);

  const live = findLive(runs, session.id);
  const inTmux = !live && active && screen !== null;
  const elsewhere = !live && !inTmux && active && !override;
  const isCodex = session.provider === "codex";
  /** A message is starting this session again; a second one would start it twice. */
  const starting =
    usePendingSends(session.id).some((p) => p.state === "sending" && !p.canRetry) && !inTmux;
  /** A live Codex chat's model and level, read when the Model panel opens. */
  const [codexNow, setCodexNow] = useState<{ model: string; effort: string } | null>(null);
  const codexCatalog = useCodexCatalog(isCodex && picking);
  useEffect(() => {
    if (!picking || !inTmux || !isCodex) return;
    let stale = false;
    setCodexNow(null);
    api.terminal
      .codexSettings(session.id)
      .then((r) => !stale && setCodexNow({ model: r.model ?? "", effort: r.effort ?? "" }))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [picking, inTmux, isCodex, session.id]);
  useEffect(() => {
    if (!picking || !inTmux || isCodex) return;
    let stale = false;
    api.terminal
      .effort(session.id)
      .then((r) => !stale && setEffort(r.effort))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [picking, inTmux, isCodex, session.id]);
  useEffect(() => {
    if (!picking || isCodex) return;
    let stale = false;
    setCodeMode(null);
    api.terminal
      .codeMode(session.id)
      .then((r) => !stale && setCodeMode(r.codeMode))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [picking, isCodex, session.id]);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  /**
   * Send the box's text. A message is listed in the conversation at once and goes out on its own
   * (`lib/outbox.ts`), also when this page is left; the box empties and is free for the next one.
   * A menu answer or slash command is not listed, so when it fails its text comes back here.
   */
  const send = () => {
    const msg = att.withPaths(text.trim()).trim();
    if (!msg || ending || busy || starting) return;
    const typed = text;
    const answering = inTmux && menu !== null && freeText !== null;
    if (!answering && showsAsMessage(msg)) {
      setText("");
      att.clear();
      setError(null);
      const sent = inTmux
        ? sendText(session.id, msg).then((shown) => {
            if (shown === null || gone.current) return;
            setScreen(shown || null);
            setTimeout(() => void refreshScreen(), 700);
          })
        : sendVia(session.id, msg, () => deliver(msg));
      void sent.then(refreshRuns);
      return;
    }
    void run(async () => {
      setText("");
      try {
        // Answering a menu's "Type something." item: move to it first, then type the answer.
        if (answering) {
          await api.terminal.send(session.id, { keys: menu.items[freeText]?.keys ?? [] });
          await new Promise((r) => setTimeout(r, 300));
        }
        if (inTmux) {
          const res = await typeOnce(session.id, msg, newSendId());
          setFreeText(null);
          if (res) setScreen(res.screen || null);
          setTimeout(() => void refreshScreen(), 700);
        } else {
          await deliver(msg);
        }
      } catch (err) {
        if (!readDraft(session.id)) setText(typed);
        throw err;
      }
      att.clear();
      void refreshRuns();
    });
  };

  /** Send `msg` to a session that isn't in tmux. False if it stopped before the agent. */
  const deliver = async (msg: string): Promise<boolean> => {
    if (live) {
      await api.run.send(live.id, msg);
      return true;
    }
    if (!session.cwd) throw new Error("This session has no working directory recorded.");
    const res = await api.terminal.spawn({
      provider: isCodex ? "codex" : "claude",
      cwd: session.cwd,
      prompt: msg,
      resumeSessionId: session.id,
      ...(resumeModel ? { model: resumeModel } : {}),
      ...(resumeEffort ? { effort: resumeEffort } : {}),
    });
    clearEnding(session.id);
    const parked = !res.ready && res.key;
    if (!gone.current) {
      if (resumeModel && !isCodex) setSwitched(resumeModel);
      setResumeModel("");
      setResumeEffort("");
      setPicking(false);
      // Stopped at something before the agent: its page shows what.
      if (parked) void navigate(startingPath(res.key!));
      else {
        setOverride(false);
        void refreshScreen();
      }
    }
    return !parked;
  };

  const pressKey = (key: string) => pressKeys([key]);
  const pressKeys = (keys: string[]) =>
    run(async () => {
      const res = await api.terminal.send(session.id, { keys });
      setScreen(res.screen);
      setTimeout(() => void refreshScreen(), 700);
    });

  /** A tap on a menu item: free text goes through the reply box, the rest is answered now. */
  const choose = (m: AskCard, index: number) => {
    const item = m.items[index];
    if (!item) return;
    if (item.freeText) {
      setFreeText(index);
      textRef.current?.focus();
      return;
    }
    void pressKeys(item.keys);
  };

  /** Ask before marking done; the Board's list loads meanwhile so it is ready on arrival. */
  const askDone = (kind: "end" | "tidy") => {
    void loadBoardSessions().catch(() => {});
    setConfirming(kind);
  };

  /** Go to the Board now and mark the session done in the background. */
  const finish = (kind: "end" | "tidy") => {
    setConfirming(null);
    void endSession(session, () =>
      kind === "end"
        ? api.terminal.end(session.id, isCodex ? "codex" : "claude")
        : api.sessions.markDone(session.id)
    );
    void navigate("/", { state: { fromDone: true } });
  };

  const recorded = claudeModelOf(session.model);
  const ended = !inTmux && !live && !elsewhere;
  const canPick = !ending && !confirming && (inTmux || ended);
  /** A Codex pick: on a live chat it switches now (both in one go), else it is for the resume. */
  const pickCodex = (p: { model: string; effort: string }) => {
    setNote(null);
    if (!inTmux) {
      setResumeModel(p.model);
      setResumeEffort(p.effort);
      return;
    }
    void run(async () => {
      const res = await api.terminal.codexSwitch(session.id, {
        ...(p.model ? { model: p.model } : {}),
        ...(p.effort ? { effort: p.effort } : {}),
      });
      setNote(res.message);
      const now = await api.terminal.codexSettings(session.id).catch(() => null);
      setCodexNow(now ? { model: now.model ?? "", effort: now.effort ?? "" } : p);
      void refreshScreen();
    });
  };
  const pick = (model: string) => {
    setNote(null);
    if (!inTmux) {
      setResumeModel(model);
      return;
    }
    setPendingModel(model === (switched ?? recorded) ? null : model);
  };
  /** Switch the live chat to the model waiting for confirmation. */
  const switchModel = (model: string) => {
    setPendingModel(null);
    void run(async () => {
      const res = await api.terminal.model(session.id, model);
      setSwitched(model);
      setNote(res.message);
      void refreshScreen();
    });
  };
  const pickEffort = (level: string) => {
    setNote(null);
    if (!inTmux) {
      setResumeEffort(level);
      return;
    }
    void run(async () => {
      const res = await api.terminal.setEffort(session.id, level);
      setEffort(level);
      setNote(res.message);
      void refreshScreen();
    });
  };
  const modelButton = canPick && (
    <button
      type="button"
      aria-expanded={picking}
      aria-label={viewingSubagent ? "Main model" : "Model"}
      title={viewingSubagent ? "Main model" : "Model"}
      disabled={busy}
      onClick={() => {
        setPicking((p) => !p);
        setNote(null);
      }}
      className={`${TOOL_BTN} ${picking ? "border-accent/60 text-gray-100" : ""}`}
    >
      <Cpu className="h-4 w-4" />
      <span className="hidden sm:inline">{viewingSubagent ? "Main model" : "Model"}</span>
    </button>
  );

  // The reply box grows with its text (one line when empty), up to 40% of the screen.
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.4))}px`;
  }, [text]);

  const stop = () =>
    run(async () => {
      if (live) await api.run.kill(live.id);
      void refreshRuns();
    });

  return (
    <div className="sticky bottom-0 z-20 -mx-3 space-y-2 border-t border-border bg-surface-0/95 px-3 py-2.5 backdrop-blur sm:mx-0 sm:rounded-xl sm:border">
      <SpeechBar key={session.id} />
      <JobStrip sessionId={session.id} />
      <SessionTimersLine sessionId={session.id} />
      <div className="flex items-center justify-between gap-2 text-xs">
        {ending ? (
          <span className="inline-flex items-center gap-1.5 text-gray-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Ending…
          </span>
        ) : confirming ? (
          <>
            <span className="text-gray-300">
              {job && (
                <span className={`block ${JOB_TONE.text}`}>
                  {job.asap ? `Job ${job.id}: ${dueTime(job)}.` : `A job is due ${dueTime(job)}.`}{" "}
                  It starts this session again then.
                </span>
              )}
              {lost.length > 0 && confirming === "end" && (
                <span className="block text-amber-300">
                  {lost.length === 1 ? "A timer" : `${lost.length} timers`} inside this session will
                  not run if it is closed. Move {lost.length === 1 ? "it" : "them"} to jobs first.
                </span>
              )}
              {confirming === "end"
                ? working
                  ? "Stop the running turn and end the agent?"
                  : "End the agent? Sending a message picks it up again."
                : "Only tidies the dashboard. If the agent is still running, its next activity brings it back."}
            </span>
            {/* Cancel sits where Done was, so a double tap doesn't confirm. */}
            <div className="flex shrink-0 gap-1.5">
              <button
                type="button"
                onClick={() => setConfirming(null)}
                className="rounded-md border border-border px-2.5 py-1.5 text-gray-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => finish(confirming)}
                className="rounded-md bg-accent px-2.5 py-1.5 font-medium text-white"
              >
                Yes, done
              </button>
            </div>
          </>
        ) : inTmux ? (
          // One line: the agent's state, then small tool buttons (text labels from sm up).
          <>
            <span className="min-w-0 flex-1 truncate">
              {working ? (
                <span className="inline-flex items-center gap-1.5 font-medium text-violet-300">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> Working…
                </span>
              ) : asking ? (
                <span className="font-medium text-amber-300">Asking you</span>
              ) : (
                <span className="text-emerald-400">Waiting for you</span>
              )}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {/* Only useful with a message waiting in Claude's queue: cuts the turn and sends it. */}
              {working && queued && (
                <button
                  type="button"
                  disabled={busy}
                  aria-label="Send now"
                  title="Send now (Ctrl+X Ctrl+S): end the current turn and send your queued message"
                  onClick={() => void pressKeys(["C-x", "C-s"])}
                  className={`${TOOL_BTN} border-accent bg-accent/20 text-gray-100`}
                >
                  <Zap className="h-4 w-4" />
                  <span className="hidden sm:inline">Send now</span>
                </button>
              )}
              {modelButton}
              <button
                type="button"
                aria-label="Screen"
                title={showScreen ? "Hide the screen" : "Show the screen"}
                aria-pressed={showScreen}
                onClick={() => {
                  autoOpened.current = false;
                  setShowScreen((s) => !s);
                }}
                className={`${TOOL_BTN} ${showScreen ? "border-accent/60 text-gray-100" : ""}`}
              >
                <SquareTerminal className="h-4 w-4" />
                <span className="hidden sm:inline">Screen</span>
              </button>
              <button
                type="button"
                aria-label="Done"
                title="Done: end the agent"
                disabled={busy}
                onClick={() => askDone("end")}
                className={TOOL_BTN}
              >
                <Check className="h-4 w-4" />
                <span className="hidden sm:inline">Done</span>
              </button>
            </div>
          </>
        ) : live ? (
          <>
            <span className="text-emerald-400">Running here · replies go straight to it</span>
            <button
              type="button"
              onClick={() => void stop()}
              className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-gray-300"
            >
              <Square className="h-3 w-3" /> Stop
            </button>
          </>
        ) : elsewhere ? (
          <>
            <span className="text-gray-400">Live, but not in a tmux pane here.</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => askDone("tidy")}
              className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-gray-300 disabled:opacity-40"
            >
              <Check className="h-3 w-3" /> Mark done
            </button>
            <button
              type="button"
              onClick={() => {
                if (
                  window.confirm(
                    "Only do this if that session is gone. Running two processes on one session will conflict. Continue here?"
                  )
                )
                  setOverride(true);
              }}
              className="text-gray-500 underline"
            >
              Continue here anyway
            </button>
          </>
        ) : (
          <>
            <span className="text-gray-400">Not running. Sending picks it up again.</span>
            <div className="flex shrink-0 gap-1.5">
              {modelButton}
              {session.status !== "completed" && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => (active || job ? askDone("tidy") : finish("tidy"))}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-gray-300 disabled:opacity-40"
                >
                  <Check className="h-3 w-3" /> Mark done
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {picking && canPick && isCodex && (
        <div className="space-y-2.5 rounded-xl border border-border bg-surface-1 p-2.5">
          <CodexModelPicker
            catalog={codexCatalog}
            model={inTmux ? (codexNow?.model ?? "") : resumeModel}
            effort={inTmux ? (codexNow?.effort ?? "") : resumeEffort}
            onPick={pickCodex}
            none={inTmux ? undefined : "Same as before"}
            disabled={busy || (inTmux && (working || asking || codexNow === null))}
          />
          <div className="text-xs text-gray-400">
            {inTmux
              ? working || asking
                ? "You can switch when it is waiting for you."
                : busy
                  ? "Switching…"
                  : "This chat only. A model tap takes that model's default level."
              : "Used when you send the next message. This chat only."}
          </div>
        </div>
      )}
      {picking && canPick && !isCodex && (
        <div className="space-y-2.5 rounded-xl border border-border bg-surface-1 p-2.5">
          <ModelPicker
            value={inTmux ? (switched ?? recorded) : resumeModel}
            onPick={pick}
            none={inTmux ? undefined : "Same as before"}
            disabled={busy || (inTmux && (working || asking))}
            latestOnly={codeMode === true}
          />
          {inTmux && pendingModel && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-accent/40 bg-accent/10 px-2.5 py-2 text-xs">
              <span className="text-gray-200">
                Switch to {modelLabel(pendingModel)}? The next reply reads the whole chat again, so
                it is slower and uses more tokens.
              </span>
              <div className="flex shrink-0 gap-1.5">
                <button
                  type="button"
                  onClick={() => setPendingModel(null)}
                  className="rounded-md border border-border px-2.5 py-1.5 text-gray-300"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy || working || asking}
                  onClick={() => switchModel(pendingModel)}
                  className="rounded-md bg-accent px-2.5 py-1.5 font-medium text-white disabled:opacity-40"
                >
                  Yes, switch
                </button>
              </div>
            </div>
          )}
          <PickChips
            kind="Effort"
            value={inTmux ? effort : resumeEffort}
            onPick={pickEffort}
            none={inTmux ? undefined : "Default"}
            disabled={busy || (inTmux && (working || asking))}
          />
          {!isCodex && codeMode !== null && (
            <div className="space-y-1">
              <PickChips
                kind="Code Mode"
                value={codeMode ? "on" : "off"}
                onPick={() => {}}
                disabled
              />
              <div className="text-xs text-gray-500">
                Set when the chat started and kept for its whole life, also when it is continued.
                Start a new task to use the other mode.
              </div>
            </div>
          )}
          {viewingSubagent && (
            <div className="text-xs text-amber-300">
              This is the main agent&apos;s model. The subagent you are viewing keeps its own.
            </div>
          )}
          <div className="text-xs text-gray-400">
            {inTmux
              ? working || asking
                ? "You can switch when it is waiting for you."
                : busy
                  ? "Switching…"
                  : "This chat only."
              : "Used when you send the next message. This chat only. Effort is not kept from before."}
          </div>
        </div>
      )}
      {note && <div className="text-xs text-emerald-400">{note}</div>}

      {inTmux && menu && (
        <MenuCard
          menu={menu}
          busy={busy}
          freeText={freeText}
          onChoose={(i) => choose(menu, i)}
          onCancel={() => void pressKey("Escape")}
        />
      )}

      {inTmux && showScreen && (
        <>
          <pre
            ref={screenRef}
            className="max-h-[38vh] overflow-auto rounded-lg border border-border bg-black px-2.5 py-2 font-mono text-[11px] leading-snug text-gray-200 whitespace-pre"
          >
            {screen?.replace(/\s+$/, "")}
          </pre>
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            {QUICK_KEYS.map(([label, key]) => (
              <button
                key={key}
                type="button"
                disabled={busy}
                onClick={() => void pressKey(key)}
                className="shrink-0 rounded-md border border-border bg-surface-1 px-3 py-1.5 text-xs font-medium text-gray-200 disabled:opacity-40"
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}

      {!elsewhere && <AttachmentChips att={att} />}
      {!elsewhere && (
        <div className="flex items-end gap-2">
          {/* Paperclip inside the box, as in WhatsApp and Telegram. */}
          {/* One line is 42px + the 1px border = 44px, the send button's height, so the clip,
              the text and the send button share a center line; more lines grow upward. */}
          <div className="flex min-w-0 flex-1 items-end rounded-[22px] border border-border bg-surface-1 pl-1 focus-within:border-accent/60">
            <AttachButton att={att} inline />
            <textarea
              ref={textRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={att.onPaste}
              onFocus={hideChatChromeForTyping}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
              }}
              rows={1}
              placeholder={
                freeText !== null
                  ? "Type your answer…"
                  : inTmux || live
                    ? "Reply or steer…"
                    : "Continue this session…"
              }
              // Grows with what is typed (see the effect above), up to 40% of the screen.
              className="block h-[42px] min-h-[42px] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-[9px] pl-0.5 pr-4 text-[15px] leading-6 text-gray-100 placeholder:text-gray-600 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={send}
            disabled={
              busy ||
              starting ||
              ending ||
              att.uploading > 0 ||
              (!text.trim() && att.files.length === 0)
            }
            aria-label="Send"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-white disabled:opacity-40"
          >
            <ArrowUp className="h-5 w-5" />
          </button>
        </div>
      )}
      {marked?.state === "failed" && (
        <div className="text-xs text-rose-400">Not ended: {marked.error}</div>
      )}
      {error && <div className="text-xs text-rose-400">{error}</div>}
    </div>
  );
}

/** Small tool button of the reply bar: an icon on phones, icon and label from `sm` up. */
const TOOL_BTN =
  "inline-flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-full border border-border px-2.5 text-gray-300 disabled:opacity-40";

/** The agent's question or approval menu, read off its screen, as buttons. */
function MenuCard({
  menu,
  busy,
  freeText,
  onChoose,
  onCancel,
}: {
  menu: AskCard;
  busy: boolean;
  freeText: number | null;
  onChoose: (index: number) => void;
  onCancel: () => void;
}) {
  return (
    <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-2.5">
      {menu.title && (
        <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-300/80">
          {menu.title}
        </div>
      )}
      {menu.question.length > 0 && (
        <div className="max-h-[22vh] overflow-auto whitespace-pre-wrap break-words text-[13px] leading-snug text-gray-200">
          {menu.question.join("\n")}
        </div>
      )}
      <div className="space-y-1.5">
        {menu.items.map((item, i) => {
          const picked = freeText === i || item.checked === true;
          return (
            <button
              key={`${i}-${item.label}`}
              type="button"
              disabled={busy}
              onClick={() => onChoose(i)}
              className={`flex w-full items-start gap-2 rounded-lg border px-3 py-2 text-left text-sm disabled:opacity-50 ${
                picked
                  ? "border-accent bg-accent/15 text-gray-100"
                  : "border-border bg-surface-1 text-gray-200"
              }`}
            >
              {item.checked !== null && (
                <span
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                    item.checked ? "border-accent bg-accent text-white" : "border-gray-500"
                  }`}
                >
                  {item.checked && <Check className="h-3 w-3" />}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block break-words">{item.label}</span>
                {item.detail && (
                  <span className="mt-0.5 block break-words text-xs text-gray-400">
                    {item.detail}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between text-xs text-gray-500">
        <span>
          {menu.multi
            ? "Tap to tick, then Submit."
            : freeText !== null
              ? "Type below and send."
              : ""}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-gray-300 disabled:opacity-40"
        >
          <X className="h-3 w-3" /> Esc
        </button>
      </div>
    </div>
  );
}
