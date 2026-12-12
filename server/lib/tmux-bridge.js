/**
 * @file tmux-bridge.js
 * @description Finds the tmux pane that runs a given Claude Code or Codex session and lets the
 * dashboard read its screen and type into it, so a session that lives in a terminal can be
 * answered from the phone. Claude Code writes each live interactive session to
 * `~/.claude/sessions/<pid>.json` ({ pid, sessionId }); the pane is found by walking that pid's
 * parent chain up to a tmux pane's shell pid. A Codex session's process is the one holding its
 * thread writer lock (`codex-live.js`); a snapshot file of the tmux panes and their agents, when
 * CCAM_TMUX_STATE_FILE names one, is the last fallback.
 * Every tmux call uses execFile with an argument array (no shell).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const codexLive = require("./codex-live");

const TMUX = process.env.CCAM_TMUX_BIN || "tmux";
/** Keys the dashboard may send by name, besides literal text. */
const ALLOWED_KEYS = new Set([
  // Claude Code's chat:sendNow (Ctrl+X then Ctrl+S): ends the turn and sends what is queued.
  "C-x",
  "C-s",
  "Enter",
  "Escape",
  "Tab",
  "BTab",
  "Up",
  "Down",
  "Left",
  "Right",
  "Space",
  "BSpace",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "y",
  "n",
]);
const SESSION_ID_RE = /^[A-Za-z0-9-]{8,}$/;
/** The key of a window started for a new Codex task (`windowKey`), named after its pane. */
const WINDOW_KEY_RE = /^window-\d+$/;
/** A model alias ("opus") or full id ("claude-opus-4-8"); an effort level ("xhigh"). */
const MODEL_RE = /^[a-z][a-z0-9-]{1,40}$/;
/** A Codex model slug ("gpt-6.1-sol"). */
const CODEX_MODEL_RE = /^[a-z][a-z0-9.-]{1,40}$/;
const EFFORT_RE = /^[a-z]{2,20}$/;
const MAX_TEXT = 20000;

/** sessionId -> pane for agents started by spawnAgent in this process. */
const spawned = new Map();

/** Run tmux with arguments; resolves stdout, rejects on a non-zero exit. */
function tmux(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      TMUX,
      args,
      { timeout: 5000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          err.message = `${err.message} ${stderr || ""}`.trim();
          reject(err);
        } else resolve(stdout);
      }
    );
    if (input !== undefined) {
      child.stdin.end(input);
    }
  });
}

/** Parent pid of a process, or null. */
function parentPid(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    return Number.isFinite(ppid) && ppid > 0 ? ppid : null;
  } catch {
    return null;
  }
}

/** Foreground commands that mean a pane is back at its shell prompt (the agent exited). */
const SHELLS = new Set(["zsh", "bash", "sh", "fish", "dash"]);

/**
 * pane shell pid -> pane id for every tmux pane on the default server, plus the panes whose
 * foreground process is something other than a shell (an agent is running in them).
 */
async function panesByPid() {
  const out = await tmux([
    "list-panes",
    "-a",
    "-F",
    "#{pane_pid} #{pane_id} #{pane_current_command}",
  ]);
  const map = new Map();
  map.busy = new Set();
  for (const line of out.split("\n")) {
    const [pid, pane, cmd] = line.trim().split(" ");
    if (pid && pane) map.set(Number(pid), pane);
    if (pane && cmd && !SHELLS.has(cmd)) map.busy.add(pane);
  }
  return map;
}

/**
 * The task window a process is, or null. A window opened by startAgent runs `<shell> -lic <script>`
 * until the agent exits; after a failure it execs a plain login shell, so it no longer matches. The
 * ids and prompt are read from the environment it was started with, so this holds across restarts
 * of the dashboard.
 * @returns {{ sessionId: string, prompt: string, cwd: string }|null}
 */
function taskWindow(pid) {
  try {
    const argv = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    if (argv[1] !== "-lic" || !String(argv[2]).includes("CCAM_SESSION_ID")) return null;
    const env = {};
    for (const line of fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")) {
      const at = line.indexOf("=");
      if (at > 0) env[line.slice(0, at)] = line.slice(at + 1);
    }
    return {
      sessionId: env.CCAM_SESSION_ID || "",
      prompt: env.CCAM_PROMPT || "",
      cwd: fs.readlinkSync(`/proc/${pid}/cwd`),
    };
  } catch {
    return null;
  }
}

/** The id a task window goes by: its session's, or one made from the pane (new Codex tasks). */
function windowKey(task, pane) {
  return task.sessionId || `window-${pane.slice(1)}`;
}

/** Started from the dashboard, and still in the shell's start-up: the agent has not begun. */
function isStarting(pid, pane, panes) {
  if (panes.busy.has(pane)) return false;
  const task = taskWindow(pid);
  return task && sessionsInPane(pane, panes).size === 0 ? task : false;
}

/** Codex windows seen past their start-up; a menu there later is the conversation's own. */
const begun = new Set();

/**
 * True when a Codex screen ends in a menu's footer ("enter continue · esc skip", "enter continue ·
 * esc back"). Codex 0.177 prints its header before asking "Trust this folder?", so the header does
 * not mean it has begun: it has once it opened its thread (see taskWindows).
 */
function codexMenu(screen) {
  const lines = screen.split("\n").filter((l) => l.trim());
  return /\benter (to )?(continue|confirm)\b|\besc (to )?(skip|back)\b/i.test(
    lines.slice(-3).join("\n")
  );
}

/**
 * Every task window: `phase` is "shell" while the shell's own start-up runs (an oh-my-zsh question
 * stops there), "menu" while a new Codex task is at one of Codex's own start-up menus (an update),
 * and "agent" once the agent runs. Claude's start-up questions count as "agent": its session is not
 * recorded until it begins.
 * @returns {Promise<Array<{ key: string, sessionId: string, pane: string, prompt: string,
 *   cwd: string, phase: "shell"|"menu"|"agent" }>>}
 */
async function taskWindows() {
  let panes;
  try {
    panes = await panesByPid();
  } catch {
    return []; // no tmux server
  }
  const out = [];
  for (const [pid, pane] of panes) {
    const task = taskWindow(pid);
    if (!task) continue;
    let phase = isStarting(pid, pane, panes) ? "shell" : "agent";
    // A new Codex task is starting until Codex has opened its thread in the pane; a menu before
    // that (update, folder trust) is a start-up question, one after it the conversation's own.
    if (phase === "agent" && !task.sessionId && !begun.has(pane)) {
      if (sessionsInPane(pane, panes).size > 0) begun.add(pane);
      else if (codexMenu(await capture(pane, 40).catch(() => ""))) phase = "menu";
    }
    out.push({ key: windowKey(task, pane), pane, phase, ...task });
  }
  return out;
}

/**
 * What a session's window is doing: "starting" (before the agent, see taskWindows), "running",
 * "exited" (the agent stopped and left its window open on a shell) or null when it has no window.
 * @param {string} key a session id, or a window key from taskWindows
 * @returns {Promise<{ pane: string, state: "starting"|"running"|"exited" }|null>}
 */
async function windowState(key) {
  const started = (await taskWindows()).find((w) => w.key === key && w.phase !== "agent");
  if (started) return { pane: started.pane, state: "starting" };
  const pane = await findPane(key);
  if (pane) return { pane, state: "running" };
  const left = spawned.get(key);
  if (!left) return null;
  const panes = await panesByPid().catch(() => null);
  if (!panes || ![...panes.values()].includes(left)) return null;
  // Not a window that /clear moved to another conversation.
  return sessionsInPane(left, panes).size === 0 && !panes.busy.has(left)
    ? { pane: left, state: "exited" }
    : null;
}

/** Live Claude Code session pid for a session id, from ~/.claude/sessions/*.json. */
function claudePid(sessionId) {
  const dir = path.join(process.env.CLAUDE_HOME || path.join(os.homedir(), ".claude"), "sessions");
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f));
  } catch {
    return null;
  }
  for (const f of files) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      if (d.sessionId === sessionId && d.pid && fs.existsSync(`/proc/${d.pid}`)) return d.pid;
    } catch {
      /* unreadable or half-written file */
    }
  }
  return null;
}

/** The session a live Claude process runs now (it changes after /clear and /resume), or null. */
function sessionOfPid(pid) {
  const home = process.env.CLAUDE_HOME || path.join(os.homedir(), ".claude");
  try {
    const d = JSON.parse(fs.readFileSync(path.join(home, "sessions", `${pid}.json`), "utf8"));
    return d.sessionId || null;
  } catch {
    // A Codex process: the thread whose writer lock it holds.
    return codexLive.sessionOfCodexPid(pid);
  }
}

/** Sessions running in a pane, from the live Claude and Codex processes under it. */
function sessionsInPane(pane, panes) {
  const dir = path.join(process.env.CLAUDE_HOME || path.join(os.homedir(), ".claude"), "sessions");
  const ids = new Set();
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f));
  } catch {
    /* no Claude sessions: Codex ones are still looked for */
  }
  for (const f of files) {
    const pid = Number(f.slice(0, -5));
    if (!fs.existsSync(`/proc/${pid}`)) continue;
    for (let p = pid, hops = 0; p && hops < 20; p = parentPid(p), hops++) {
      if (!panes.has(p)) continue;
      if (panes.get(p) === pane) ids.add(sessionOfPid(pid));
      break;
    }
  }
  for (const l of codexLive.liveCodexProcesses()) {
    for (let p = l.pid, hops = 0; p && hops < 20; p = parentPid(p), hops++) {
      if (!panes.has(p)) continue;
      if (panes.get(p) === pane) ids.add(l.sessionId);
      break;
    }
  }
  ids.delete(null);
  return ids;
}

/**
 * The Codex session a pane runs, once Codex has opened its thread (a new Codex task has no id up
 * front). The pane is then also known by that id, like a Claude task.
 * @param {string} pane
 * @returns {Promise<string|null>}
 */
async function codexSessionOf(pane) {
  let panes;
  try {
    panes = await panesByPid();
  } catch {
    return null;
  }
  const live = new Set(codexLive.liveCodexProcesses().map((l) => l.sessionId));
  const id = [...sessionsInPane(pane, panes)].find((x) => live.has(x)) || null;
  if (id) spawned.set(id, pane);
  return id;
}

/**
 * Pane id from a tmux snapshot file (covers Codex), or null. CCAM_TMUX_STATE_FILE names the file:
 * JSON `{ sessions: [{ windows: [{ panes: [{ pane_id, agent: { id, pid } }] }] }] }`.
 */
function paneFromSnapshot(sessionId) {
  const file = process.env.CCAM_TMUX_STATE_FILE;
  if (!file) return null;
  try {
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const s of state.sessions || [])
      for (const w of s.windows || [])
        for (const p of w.panes || [])
          if (
            p.agent &&
            p.agent.id === sessionId &&
            fs.existsSync(`/proc/${p.agent.pid}`) &&
            (sessionOfPid(p.agent.pid) ?? sessionId) === sessionId
          )
            return p.pane_id;
  } catch {
    /* no snapshot */
  }
  return null;
}

/**
 * Find the tmux pane running this session.
 * @param {string} sessionId
 * @returns {Promise<string|null>} pane id such as "%64", or null when not in tmux.
 */
async function findPane(sessionId) {
  if (!SESSION_ID_RE.test(String(sessionId || ""))) return null;
  let panes;
  try {
    panes = await panesByPid();
  } catch {
    return null; // no tmux server
  }
  // Started from the dashboard: known before the agent has written its session file (it may be
  // stopped at a start-up question such as folder trust).
  const started = spawned.get(sessionId);
  if (started && panes.busy.has(started)) {
    // After /clear the window runs another conversation, so it is no longer this session's.
    // A window key (a new Codex task, before its thread is known) names the window itself,
    // so it stays the window's once Codex has opened its thread there.
    const here = sessionsInPane(started, panes);
    if (here.size === 0 || here.has(sessionId) || WINDOW_KEY_RE.test(sessionId)) return started;
    spawned.delete(sessionId);
  }
  // Still in its shell's start-up: the shell itself may be asking something.
  for (const [pid, pane] of panes) {
    if (panes.busy.has(pane)) continue;
    const task = isStarting(pid, pane, panes);
    if (task && windowKey(task, pane) === sessionId) return pane;
  }
  const pid = claudePid(sessionId) || codexLive.codexPid(sessionId);
  if (pid) {
    for (let p = pid, hops = 0; p && hops < 20; p = parentPid(p), hops++) {
      if (panes.has(p)) return panes.get(p);
    }
  }
  const snap = paneFromSnapshot(sessionId);
  return snap && [...panes.values()].includes(snap) ? snap : null;
}

/** The visible screen of a pane plus some scrollback, as plain text. */
async function capture(pane, lines = 80) {
  return tmux(["capture-pane", "-p", "-J", "-t", pane, "-S", `-${Math.max(0, lines)}`]);
}

/**
 * Type into a pane: literal text (pasted, so newlines don't submit early) and/or named keys.
 * @param {string} pane
 * @param {{ text?: string, submit?: boolean, keys?: string[] }} input
 */
async function send(pane, { text, submit = true, keys = [] }) {
  if (typeof text === "string" && text.length > 0) {
    if (text.length > MAX_TEXT)
      throw Object.assign(new Error("text too long"), { code: "ETOOLONG" });
    const buf = `ccam-${process.pid}-${Date.now()}`;
    await tmux(["load-buffer", "-b", buf, "-"], text);
    await tmux(["paste-buffer", "-p", "-d", "-b", buf, "-t", pane]);
    if (submit) {
      await new Promise((r) => setTimeout(r, 150));
      await tmux(["send-keys", "-t", pane, "Enter"]);
    }
  }
  for (const k of keys) {
    if (!ALLOWED_KEYS.has(k))
      throw Object.assign(new Error(`key not allowed: ${k}`), { code: "EBADKEY" });
    await tmux(["send-keys", "-t", pane, k]);
  }
}

/** Press `s` in Claude's model list or effort scale, or Codex's level list: "use this session only" (see model-switch.js, codex-model-switch.js). */
async function pressSessionOnly(pane) {
  await tmux(["send-keys", "-t", pane, "s"]);
}

/** The visible screen of a pane with its colors and text attributes (SGR codes), unjoined. */
async function captureStyled(pane) {
  return tmux(["capture-pane", "-p", "-e", "-t", pane]);
}

/** True while the pane is in a tmux mode (copy mode), where typed text does not reach the agent. */
async function inMode(pane) {
  const out = await tmux(["display-message", "-p", "-t", pane, "#{pane_in_mode}"]);
  return out.trim() !== "0";
}

/** True when a tmux server is running. */
async function serverRunning() {
  try {
    await tmux(["list-sessions", "-F", "#{session_name}"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The environment for a tmux server started from here. Every later window inherits it, so it must
 * not carry the service's own settings (NODE_ENV=production would change how npm behaves).
 */
function loginEnv() {
  const keep =
    /^(HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TZ|PATH|TERM|XDG_\w+|DBUS_SESSION_BUS_ADDRESS)$/;
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => keep.test(k)));
}

/** Run a command and resolve when it exits 0. */
function exec(file, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, env: loginEnv() }, (err) => (err ? reject(err) : resolve()));
  });
}

/**
 * Run a command in its own systemd scope. A tmux server started directly by the dashboard service
 * would live in the service's cgroup, and restarting the service would kill every agent in it.
 * Falls back to running it directly where systemd-run is missing.
 */
async function execScoped(file, args, timeout = 15_000) {
  if (process.env.CCAM_NO_SYSTEMD_SCOPE !== "1") {
    const probe = "systemd-run";
    const opts = ["--user", "--scope", "--collect", "--quiet", "--"];
    try {
      await exec(probe, [...opts, "/bin/true"], 5000);
      return exec(probe, [...opts, file, ...args], timeout);
    } catch {
      /* no user systemd here */
    }
  }
  return exec(file, args, timeout);
}

/** tmux session that holds the agents started from the dashboard, one window each. */
const TASKS_SESSION = process.env.CCAM_TMUX_SESSION || "tasks";

/** Short window name: project folder plus the first words of the prompt. */
function windowName(cwd, prompt) {
  const words = String(prompt || "")
    .replace(/[^A-Za-z0-9 ]+/g, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .join("-")
    .toLowerCase();
  return [path.basename(cwd), words].filter(Boolean).join(":").slice(0, 30) || "task";
}

/**
 * Start Claude Code or Codex in a new window of the "tasks" tmux session, the same way a
 * terminal session runs here (claude --dangerously-skip-permissions, codex --yolo). The pane
 * runs a login shell that starts the agent, so a tmux save-and-restore tool treats it like any
 * other pane. When the agent exits cleanly the window closes; after a non-zero exit it stays
 * open on a shell showing the exit code. The prompt and ids reach the shell through
 * environment variables, never through the command text.
 * `model` is a Claude model alias; without it Claude uses its default, or on a resume the
 * conversation's own model. `effort` is a Claude effort level; without it Claude uses its default,
 * on a resume too.
 * @param {{ provider?: "claude"|"codex", cwd: string, prompt?: string, resumeSessionId?: string,
 *   model?: string, effort?: string, env?: Record<string, string>, label?: string }} opts
 * @returns {Promise<{ pane: string, sessionId: string|null, key: string }>} sessionId is known up
 *   front for Claude (new sessions get --session-id, resumes keep theirs); null for a new Codex
 *   session, whose window goes by `key`.
 */
async function spawnAgent(opts) {
  const id = opts.resumeSessionId;
  if (!id) return startAgent(opts);
  // Two processes on one conversation must never happen, so one resume at a time per session.
  const err = () =>
    Object.assign(new Error("this session is already being resumed"), { code: "ELIVE" });
  if (resuming.has(id)) throw err();
  resuming.add(id);
  try {
    if (spawned.has(id) && (await findPane(id))) throw err();
    return await startAgent(opts);
  } finally {
    resuming.delete(id);
  }
}

/** Session ids being resumed right now. */
const resuming = new Set();

/** The work of spawnAgent. `env` adds variables for the new window, `label` names it. */
async function startAgent({
  provider = "claude",
  cwd,
  prompt = "",
  resumeSessionId,
  model = "",
  effort = "",
  codeMode = false,
  env = {},
  label,
}) {
  if (model && !(provider === "codex" ? CODEX_MODEL_RE : MODEL_RE).test(model))
    throw Object.assign(new Error("bad model"), { code: "EBADMODEL" });
  if (effort && !EFFORT_RE.test(effort))
    throw Object.assign(new Error("bad effort level"), { code: "EBADEFFORT" });
  if (prompt.length > MAX_TEXT)
    throw Object.assign(new Error("text too long"), { code: "ETOOLONG" });
  if (resumeSessionId && !SESSION_ID_RE.test(resumeSessionId))
    throw Object.assign(new Error("bad session id"), { code: "EBADID" });
  const sessionId =
    provider === "claude" ? resumeSessionId || crypto.randomUUID() : resumeSessionId || null;
  const promptArg = prompt ? ' "$p"' : "";
  const modelArg = (model ? ' --model "$m"' : "") + (effort ? ' --effort "$e"' : "");
  // Codex takes the reasoning level as a config value; its TOML string is quoted in the shell.
  const codexArgs =
    (model ? ' -m "$m"' : "") + (effort ? ' -c "model_reasoning_effort=\\"$e\\""' : "");
  // No "Update available" menu in front of it either.
  const codex = "command codex --yolo -c check_for_update_on_startup=false";
  let agent;
  if (provider === "claude") {
    agent = resumeSessionId
      ? `command claude --dangerously-skip-permissions --resume "$id"${modelArg}${promptArg}`
      : `command claude --dangerously-skip-permissions --session-id "$id"${modelArg}${promptArg}`;
  } else if (provider === "codex") {
    // Never stopped at "Trust this folder?": Codex trusts per folder since 0.177.
    try {
      require("./codex-trust").trust([cwd]);
    } catch (err) {
      console.warn("[codex-trust] could not trust", cwd, err.message);
    }
    agent = resumeSessionId
      ? `${codex} resume${codexArgs} "$id"${promptArg}`
      : `${codex}${codexArgs}${promptArg}`;
  } else {
    throw Object.assign(new Error(`unknown provider: ${provider}`), { code: "EBADPROVIDER" });
  }
  // Code Mode is fixed for a chat's life: a resume takes the transcript's own mode (a Code Mode
  // chat can't be resumed without it), a new chat the caller's choice. See lib/code-mode.js.
  const codeOn =
    provider === "claude" &&
    (resumeSessionId
      ? require("./code-mode").sessionCodeMode(resumeSessionId) === true
      : !!codeMode);
  const codeEnv = codeOn ? { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1" } : {};
  const shell = process.env.SHELL || "/bin/bash";
  // A clean exit closes the window; after a failure it stays open on a shell so the error
  // can be read.
  const script =
    `p="$CCAM_PROMPT"; id="$CCAM_SESSION_ID"; m="$CCAM_MODEL"; e="$CCAM_EFFORT"; ` +
    `unset CCAM_PROMPT CCAM_SESSION_ID CCAM_MODEL CCAM_EFFORT${
      provider === "claude" && !codeOn ? " CLAUDE_CODE_EXPERIMENTAL_CODE_MODE" : ""
    }; ${agent}; ` +
    `rc=$?; [ "$rc" -eq 0 ] && exit 0; echo; echo "[agent exited with code $rc]"; exec ${shell} -l`;
  try {
    await tmux(["has-session", "-t", `=${TASKS_SESSION}`]);
  } catch {
    const create = ["new-session", "-d", "-s", TASKS_SESSION, "-n", "home", "-c", os.homedir()];
    if (await serverRunning()) await tmux(create);
    else await execScoped(TMUX, create);
  }
  const out = await tmux([
    "new-window",
    "-d",
    "-P",
    "-F",
    "#{pane_id}",
    "-t",
    `=${TASKS_SESSION}:`,
    "-c",
    cwd,
    "-n",
    windowName(cwd, label || prompt),
    "-e",
    `CCAM_PROMPT=${prompt}`,
    "-e",
    `CCAM_SESSION_ID=${sessionId || ""}`,
    "-e",
    `CCAM_MODEL=${model}`,
    "-e",
    `CCAM_EFFORT=${effort}`,
    // No oh-my-zsh update question in front of the agent: nobody is at that terminal.
    "-e",
    "DISABLE_AUTO_UPDATE=true",
    ...Object.entries({ ...codeEnv, ...env }).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
    shell,
    "-lic",
    script,
  ]);
  const pane = out.trim();
  const key = windowKey({ sessionId }, pane);
  spawned.set(key, pane);
  return { pane, sessionId, key };
}

/** Is the pane's window the one a person has open in a terminal right now? */
async function onScreen(pane) {
  const n = await tmux(["display-message", "-p", "-t", pane, "#{window_active_clients}"]);
  return Number(n.trim()) > 0;
}

/** Close a task window whose agent has not begun, without answering what it asks. */
async function closeWindow(pane) {
  const session = (await tmux(["display-message", "-p", "-t", pane, "#{session_name}"])).trim();
  if (session !== TASKS_SESSION) throw new Error("not a task window");
  await tmux(["kill-window", "-t", pane]);
}

/**
 * End the agent in a pane the way a user would: Escape (stops a running turn), then /exit for
 * Claude or /quit for Codex, answering Claude's "background work is running" question with
 * "Exit and stop tasks". Waits up to 10 s for the pane to return to its shell, then closes
 * the window if it belongs to the "tasks" session (windows the user opened are left open).
 * @param {string} pane
 * @param {"claude"|"codex"} provider
 * @returns {Promise<boolean>} true when the agent exited.
 */
async function endAgent(pane, provider = "claude") {
  /** True once the pane is gone or back at its shell (its "tasks" window is closed then). */
  const exited = async () => {
    const panes = await panesByPid();
    if (![...panes.values()].includes(pane)) return true;
    if (panes.busy.has(pane)) return false;
    const session = (await tmux(["display-message", "-p", "-t", pane, "#{session_name}"])).trim();
    if (session === TASKS_SESSION) await tmux(["kill-window", "-t", pane]).catch(() => {});
    return true;
  };
  const before = await panesByPid();
  const wasBusy = before.busy.has(pane);
  // Its shell is still starting: there is no agent to end, and a key could answer its question.
  const shellPid = [...before].find(([, p]) => p === pane)?.[0];
  if (shellPid && isStarting(shellPid, pane, before)) return exited();
  await tmux(["send-keys", "-t", pane, "Escape"]);
  await new Promise((r) => setTimeout(r, 400));
  // Escape alone exits a start-up question (folder trust). Don't type /exit into the shell then.
  if (wasBusy && (await exited())) return true;
  try {
    await send(pane, { text: provider === "codex" ? "/quit" : "/exit" });
  } catch (err) {
    if (await exited()) return true; // it exited while the command was being typed
    throw err;
  }
  let confirmed = false;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    // Claude asks before exiting with background work running; the default (1) is
    // "Exit and stop tasks", which is what Done means.
    if (!confirmed && /Exit and stop tasks/.test(await capture(pane, 20).catch(() => ""))) {
      confirmed = true;
      await tmux(["send-keys", "-t", pane, "Enter"]).catch(() => {});
      continue;
    }
    if (await exited()) return true;
  }
  return false;
}

module.exports = {
  codexSessionOf,
  findPane,
  taskWindows,
  windowState,
  closeWindow,
  onScreen,
  capture,
  captureStyled,
  inMode,
  serverRunning,
  execScoped,
  send,
  pressSessionOnly,
  spawnAgent,
  endAgent,
  ALLOWED_KEYS,
  TASKS_SESSION,
};
