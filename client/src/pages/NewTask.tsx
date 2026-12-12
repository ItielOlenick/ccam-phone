/**
 * @file NewTask.tsx
 * @description Lean-mode "New task" page (`/new`): a prompt, a project folder and Claude or Codex.
 * Starting it opens the agent in a new window of the "tasks" tmux session on this machine (see
 * `server/lib/tmux-bridge.js`), the same way a terminal session runs here, so it keeps running
 * when the dashboard restarts, its questions and approvals can be answered from the session page,
 * and it can still be opened in a terminal. Model and effort (Claude) or model and reasoning
 * level (Codex) start from the dashboard's defaults. The task's session page opens once it is
 * recorded; a Codex task is known by its window until Codex opens its thread, and goes back to
 * the Board if that takes longer than about 30 s. If something asks a question
 * before the agent begins (the shell's own start-up, or trusting a new folder), the window's screen
 * and quick keys show here until it does (`/new?starting=<key>`, so a reload or the Board's
 * "Waiting to start" comes back to it), and so does the output of an agent that failed to start. Folders under /tmp are left out of the project chips, and
 * the build can name a folder picked first (`VITE_CCAM_DEFAULT_REPO`, a folder name) and one shortcut
 * button that fills a prompt for it (`VITE_CCAM_QUICK_TASK`, "Label|prompt").
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { Play } from "lucide-react";
import { api } from "../lib/api";
import { START_KEYS } from "../components/SessionReply";
import { PickChips } from "../components/PickChips";
import { ModelPicker } from "../components/ModelPicker";
import { CodexModelPicker } from "../components/CodexModelPicker";
import { useCodexCatalog } from "../lib/codexModels";
import { codeModeAllowed } from "../lib/claudeModels";
import {
  AttachButton,
  AttachmentChips,
  useAttachTextBox,
  useAttachments,
} from "../components/Attachments";
import type { CwdSuggestion } from "../lib/api";
import { useDraft } from "../lib/drafts";

/** Folder name picked first on this page, e.g. "my-app" for ~/repos/my-app. Build-time, optional. */
const DEFAULT_REPO = String(import.meta.env.VITE_CCAM_DEFAULT_REPO ?? "").trim();
/** One shortcut button for that folder, as "Label|prompt". Build-time, optional. */
const [QUICK_LABEL = "", QUICK_PROMPT = ""] = String(import.meta.env.VITE_CCAM_QUICK_TASK ?? "")
  .split("|")
  .map((s) => s.trim());
const isDefaultRepo = (f: CwdSuggestion) => !!DEFAULT_REPO && f.path.endsWith(`/${DEFAULT_REPO}`);

/** localStorage keys for the last folder and provider (a per-browser convenience). */
const LAST_CWD = "ccam_new_task_cwd";
const LAST_PROVIDER = "ccam_new_task_provider";

function readPref(key: string): string {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

/** New task form. */
export function NewTask() {
  const navigate = useNavigate();
  // Another page can fill the form in ("Ask an agent" on a job).
  const given = useLocation().state as { prompt?: string; cwd?: string } | null;
  // The typed prompt is kept in the browser until the task starts, so leaving the page keeps it.
  // A prompt handed over by another page is not saved, and leaves the saved one alone.
  const [draft, setDraft] = useDraft("new");
  const [handed, setHanded] = useState<string | null>(given?.prompt ?? null);
  const prompt = handed ?? draft;
  const setPrompt = (value: string) => (handed === null ? setDraft(value) : setHanded(value));
  const [cwd, setCwd] = useState(given?.cwd || readPref(LAST_CWD));
  const [provider, setProvider] = useState<"claude" | "codex">(
    readPref(LAST_PROVIDER) === "codex" ? "codex" : "claude"
  );
  const catalog = useCodexCatalog(provider === "codex");
  /**
   * A Claude model alias, thinking effort and Code Mode, starting from the dashboard's defaults
   * (Settings); empty model/effort is Claude's own default. A pick here is for this task only.
   */
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [codeMode, setCodeMode] = useState(false);
  /** A Codex model slug and reasoning level, from the dashboard's defaults; "" = Codex's own. */
  const [codex, setCodex] = useState({ model: "", effort: "" });
  const picked = useRef(false);
  useEffect(() => {
    let stale = false;
    api.defaults
      .get()
      .then((d) => {
        if (stale || picked.current) return;
        setModel(d.model);
        setEffort(d.effort);
        setCodeMode(d.codeMode);
        setCodex({ model: d.codexModel ?? "", effort: d.codexEffort ?? "" });
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, []);
  const pickWith =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      picked.current = true;
      set(v);
    };
  const [folders, setFolders] = useState<CwdSuggestion[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  // Attached files put a tag at the cursor ("[image 1]"), as in a chat; starting puts the path there.
  const att = useAttachments(useAttachTextBox(prompt, setPrompt, promptRef));
  /** A window whose agent has not begun or is not recorded yet (see StartingTasks). */
  const [params, setParams] = useSearchParams();
  const pending = params.get("starting");
  const [screen, setScreen] = useState("");
  const [state, setState] = useState<"starting" | "running" | "exited" | "gone" | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  /** Close without starting: asked once more, then under way. */
  const [closing, setClosing] = useState<"ask" | "busy" | null>(null);

  useEffect(() => {
    if (!pending) return;
    let left = false;
    setScreen("");
    setState(null);
    setReadError(null);
    setClosing(null);
    const tick = async () => {
      let now: "starting" | "running" | "exited" | "gone";
      let thread: string | undefined;
      try {
        const res = await api.terminal.get(pending, 40, true);
        if (left) return;
        now = res.state ?? "running";
        thread = res.sessionId;
        setScreen(res.screen);
        setReadError(null);
      } catch (err) {
        if (left) return;
        const message = err instanceof Error ? err.message : String(err);
        // Anything else (a restart, no network) may pass.
        if (!/not running in tmux/.test(message)) {
          setReadError(message);
          return;
        }
        setReadError(null);
        now = "gone";
      }
      setState(now);
      if (now === "starting" || now === "exited") return;
      // A new Codex task is known by its window until Codex opens its thread; then its page opens
      // once the dashboard has recorded it. Without a thread after about 30 s, the Board.
      let id = pending;
      if (pending.startsWith("window-")) {
        waited += 1;
        if (!thread) {
          if (waited > 15) navigate("/");
          return;
        }
        id = thread;
      }
      try {
        await api.sessions.get(id, { events: false });
        if (!left) navigate(`/sessions/${id}`, { replace: true });
      } catch {
        /* not recorded yet */
      }
    };
    let waited = 0;
    void tick();
    const id = setInterval(() => void tick(), 2000);
    return () => {
      left = true;
      clearInterval(id);
    };
  }, [pending, navigate]);

  const close = async () => {
    if (!pending) return;
    setClosing("busy");
    setError(null);
    try {
      await api.terminal.end(pending, pending.startsWith("window-") ? "codex" : "claude");
      navigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setClosing(null);
    }
  };

  const pressKey = async (key: string) => {
    if (!pending) return;
    setError(null);
    try {
      setScreen((await api.terminal.send(pending, { keys: [key] })).screen);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    api.run
      .cwds()
      .then((res) => {
        const items = res.items.filter(
          (f) => f.kind !== "dashboard" && !f.path.startsWith("/tmp/")
        );
        setFolders(items);
        setCwd(
          (c) =>
            c ||
            items.find(isDefaultRepo)?.path ||
            items.find((f) => f.kind === "recent")?.path ||
            items[0]?.path ||
            ""
        );
      })
      .catch(() => {
        /* the folder field still accepts a typed path */
      });
  }, []);

  const start = async () => {
    if (busy || !prompt.trim() || !cwd.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.terminal.spawn({
        provider,
        cwd: cwd.trim(),
        prompt: att.withPaths(prompt.trim()),
        ...(provider === "claude" && model ? { model } : {}),
        ...(provider === "claude" && effort ? { effort } : {}),
        ...(provider === "claude" ? { codeMode } : {}),
        ...(provider === "codex" && codex.model ? { model: codex.model } : {}),
        ...(provider === "codex" && codex.effort ? { effort: codex.effort } : {}),
      });
      writePref(LAST_CWD, cwd.trim());
      writePref(LAST_PROVIDER, provider);
      if (handed === null) setDraft("");
      if (!res.ready && res.key) {
        setBusy(false);
        setParams({ starting: res.key });
      } else navigate(res.sessionId ? `/sessions/${res.sessionId}` : "/");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  if (pending)
    return (
      <div className="mx-auto max-w-2xl space-y-3 animate-fade-in">
        <h2 className="text-xl font-semibold text-gray-100">
          {state === "exited" || state === "gone" ? "Not running" : "Starting…"}
        </h2>
        <p className="text-sm text-gray-400">
          {state === "exited"
            ? "The agent stopped before it began. This is the end of its terminal."
            : state === "gone"
              ? "Its window is closed, and no session was recorded. Start the task again."
              : state === "running"
                ? "The agent is open but has not begun. If it asks something, answer below; the task opens when it begins."
                : state === "starting"
                  ? "The agent has not started: its terminal is still starting up. If it asks something, answer below; the task opens when the agent begins."
                  : "Reading its terminal…"}
        </p>
        {readError && (
          <div className="text-sm text-rose-400">Its terminal can't be read: {readError}</div>
        )}
        {state !== "gone" && (
          <pre className="max-h-[55vh] overflow-auto rounded-lg border border-border bg-black px-2.5 py-2 font-mono text-[11px] leading-snug text-gray-200 whitespace-pre-wrap break-words">
            {screen.trim() ? screen.replace(/\s+$/, "") : "(nothing on its screen yet)"}
          </pre>
        )}
        {(state === "starting" || state === "running") && (
          <div className="flex flex-wrap gap-1.5 pb-0.5">
            {START_KEYS.map(([label, key]) => (
              <button
                key={key}
                type="button"
                onClick={() => void pressKey(key)}
                className="shrink-0 rounded-md border border-border bg-surface-1 px-3 py-1.5 text-xs font-medium text-gray-200"
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {state === "starting" &&
          (closing ? (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="mr-auto text-gray-300">Close it? The task will not run.</span>
              <button
                type="button"
                disabled={closing === "busy"}
                onClick={() => setClosing(null)}
                className="rounded-md border border-border px-2.5 py-1.5 text-gray-300 disabled:opacity-40"
              >
                Back
              </button>
              <button
                type="button"
                disabled={closing === "busy"}
                onClick={() => void close()}
                className="rounded-md bg-accent px-2.5 py-1.5 font-medium text-white disabled:opacity-40"
              >
                Yes, close
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setClosing("ask")}
              className="text-xs text-gray-400 underline"
            >
              Close without starting
            </button>
          ))}
        {error && <div className="text-sm text-rose-400">{error}</div>}
      </div>
    );

  return (
    <div className="mx-auto max-w-2xl space-y-4 animate-fade-in">
      <h2 className="text-xl font-semibold text-gray-100">New task</h2>

      {(() => {
        const repo = QUICK_LABEL && QUICK_PROMPT ? folders.find(isDefaultRepo) : undefined;
        return repo ? (
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => {
                setPrompt(QUICK_PROMPT);
                setCwd(repo.path);
                setProvider("claude");
              }}
              className="rounded-full border border-accent/40 bg-accent/10 px-3.5 py-1.5 text-sm text-gray-100"
            >
              {QUICK_LABEL}
            </button>
          </div>
        ) : null;
      })()}

      <textarea
        ref={promptRef}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void start();
        }}
        rows={6}
        autoFocus
        onPaste={att.onPaste}
        placeholder="What should the agent do? (paste images here)"
        className="w-full resize-y rounded-xl border border-border bg-surface-1 px-3.5 py-3 text-[15px] text-gray-100 placeholder:text-gray-600 focus:outline-none focus:ring-1 focus:ring-accent"
      />

      <div className="flex items-start gap-2">
        <AttachButton att={att} />
        <div className="min-w-0 flex-1 pt-3">
          <AttachmentChips att={att} />
        </div>
      </div>

      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">Project</div>
        <div className="flex flex-wrap gap-1.5">
          {folders.slice(0, 16).map((f) => (
            <button
              key={f.path}
              type="button"
              onClick={() => setCwd(f.path)}
              className={`rounded-full border px-3 py-1.5 text-sm ${
                cwd === f.path
                  ? "border-accent bg-accent/15 text-gray-100"
                  : "border-border bg-surface-1 text-gray-300"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <input
          value={cwd}
          onChange={(e) => setCwd(e.target.value)}
          placeholder="/home/…/repos/project"
          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 font-mono text-xs text-gray-300 focus:outline-none focus:ring-1 focus:ring-accent"
        />
      </div>

      {provider === "claude" && (
        <div className="space-y-3">
          <ModelPicker
            value={model}
            onPick={pickWith((id: string) => {
              setModel(id);
              if (!codeModeAllowed(id)) setCodeMode(false);
            })}
            none="Default"
          />
          <PickChips kind="Effort" value={effort} onPick={pickWith(setEffort)} none="Default" />
          <PickChips
            kind="Code Mode"
            value={codeMode ? "on" : "off"}
            onPick={pickWith((v: string) => setCodeMode(v === "on"))}
            disabled={!codeModeAllowed(model)}
          />
          {!codeModeAllowed(model) && (
            <p className="text-xs text-gray-500">Code Mode runs only on the newest models.</p>
          )}
          {codeMode && (
            <p className="text-xs text-gray-500">
              Claude writes and runs JavaScript that calls its tools (experimental). The chat keeps
              Code Mode for its whole life, including when it is continued later.
            </p>
          )}
        </div>
      )}

      {provider === "codex" && (
        <CodexModelPicker
          catalog={catalog}
          model={codex.model}
          effort={codex.effort}
          onPick={pickWith(setCodex)}
          none="Default"
        />
      )}

      <div className="flex items-center justify-between gap-3">
        <div className="flex rounded-lg border border-border p-0.5 text-sm">
          {(["claude", "codex"] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setProvider(p)}
              className={`rounded-md px-3 py-1.5 ${
                provider === p ? "bg-surface-2 text-gray-100" : "text-gray-400"
              }`}
            >
              {p === "claude" ? "Claude" : "Codex"}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void start()}
          disabled={busy || att.uploading > 0 || !prompt.trim() || !cwd.trim()}
          className="flex h-11 items-center gap-2 rounded-lg bg-accent px-5 text-sm font-medium text-white disabled:opacity-40"
        >
          <Play className="h-4 w-4" />
          {busy ? "Starting…" : "Start"}
        </button>
      </div>
      {error && <div className="text-sm text-rose-400">{error}</div>}
    </div>
  );
}
