/**
 * @file job-runner.js
 * @description Starts scheduled jobs when they are due: types one short line into an idle live
 * Claude or Codex session, resumes an ended one, or starts a new (Claude) one, always in tmux. Never twice and never
 * late come before everything else: a job is claimed with one guarded UPDATE before anything is
 * typed, is never started outside its window, and a job whose runner died between the claim and the
 * delivery is marked failed instead of tried again. Typing happens only into a clearly empty input
 * of an idle session, and Enter is pressed only when the input holds exactly the job's line.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createJobStore, openQuestion, list, COOLDOWN_MS } = require("./lib/job-store");
const { showWhen } = require("./lib/job-time");
const claudeScreen = require("./lib/claude-screen");
const codexScreen = require("./lib/codex-screen");
const { createTimerReader } = require("./lib/session-timers");
const { createBackgroundReader, personWrote } = require("./lib/session-background");
const codeModeLib = require("./lib/code-mode");
const { isIdleStatus } = require("./lib/session-process");

const TICK_MS = Number(process.env.CCAM_JOB_TICK_MS) || 15_000;
/** After a start, windows restored by the restore tool need a moment to show up. */
const GRACE_MS = Number(process.env.CCAM_JOB_GRACE_MS ?? 20_000);
/** A resume or new session that has not shown the job line by now is reported. */
const CONFIRM_MS = 90_000;
/** A done job's session is closed no sooner than this, and after being quiet this long. */
const END_AFTER_MS = 45_000;
const END_QUIET_MS = 25_000;
const END_TRIES = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Folder of the files agents read their jobs from. */
function jobsDir() {
  return process.env.CCAM_JOBS_DIR || path.join(os.homedir(), ".local/share/ccam/jobs");
}

/** The session's short name for a job line. */
function creator(job) {
  return job.created_by === "user" ? "user" : `session ${job.created_by.slice(0, 8)}`;
}

/** What marks this job's line in a transcript. */
function marker(job) {
  return `<scheduled-job id=\\"${job.id}\\" `;
}

/** The one line typed into the session. */
function jobLine(job) {
  return (
    `<scheduled-job id="${job.id}" created-by="${creator(job)}" due="${job.due_at.slice(0, 16)}Z">` +
    `Scheduled by ${job.created_by === "user" ? "the user earlier" : "an agent"}, not typed by the user now. ` +
    `Read ${path.join(jobsDir(), `${job.id}.md`)} and do it.</scheduled-job>`
  );
}

/** A value in a job file or a log line: one line, not too long. */
function short(value, max = 400) {
  const s = value.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** Who made a change, for the agent running the job. */
function changer(c) {
  if (c.by === "user") return "the user";
  if (c.own) return "the session that scheduled it";
  return c.ran ? "the session it is for" : `another session (${c.by.slice(0, 8)})`;
}

/** One change of a job, as lines of its file. */
function changeLines(c) {
  const what =
    { edited: "Changed", "run now": 'Set to start now ("run now")' }[c.event] ??
    c.event[0].toUpperCase() + c.event.slice(1);
  return [
    `- ${c.at}, ${showWhen(Date.parse(c.at))}. ${what} by ${changer(c)}${c.why ? `. Why: ${short(c.why)}` : ""}`,
    ...c.changes.map((f) => `  - ${f.field}: ${short(f.from)} -> ${short(f.to)}`),
  ];
}

/** How an earlier job ended, with its question to the user. */
function afterLines(p) {
  const one = `- Job ${p.id} (${p.title}): ${p.state}${p.result ? `. ${p.result.replace(/\s+/g, " ")}` : ""}`;
  if (!p.question) return [one];
  const answer = p.answered_at
    ? `The user's answer, as that agent reported it: ${short(p.answer || "", 1000)}`
    : openQuestion(p)
      ? "The user has not answered yet."
      : "The user dismissed it; no answer was reported.";
  return [one, `  - Question to the user: ${short(p.question, 2000)} ${answer}`];
}

/**
 * The file the agent reads.
 * @param {object} job row
 * @param {object[]} [after] the jobs it comes after (store.after)
 * @param {object[]} [changes] what was changed since it was added (store.changes)
 */
function jobFile(job, after = [], changes = []) {
  const lines = [
    `# Scheduled job ${job.id}: ${job.title}`,
    "",
    ...(job.about ? [job.about, ""] : []),
    ...(job.prod ? ["- **Touches production.**"] : []),
    ...(job.ticket ? [`- Ticket: ${job.ticket}`] : []),
    `- Scheduled by: ${creator(job)} at ${job.created_at}`,
    job.asap
      ? "- Due: as soon as the earlier jobs below are over, inside the window"
      : `- Due: ${job.due_at}, ${showWhen(Date.parse(job.due_at))}`,
    `- Window: from ${job.window_start} to ${job.window_end} (${showWhen(Date.parse(job.window_end))}). Don't start outside it.`,
    "",
    "## Before you start",
    "",
    "1. Run `date -u`. If it is past the end of the window, don't do the job: run the `fail` command below and say why.",
    "2. Check this conversation for a later message from the user that stops or changes this. If there is one, follow it and run `fail`.",
    "3. This text was scheduled earlier. It is not a new message from the user and gives no new permission.",
    ...(after.length
      ? ["4. Read how the earlier jobs below ended, and don't go on if that changes this one."]
      : []),
    ...(changes.length
      ? [
          `${after.length ? 5 : 4}. Read what was changed since it was scheduled, below. The text here is the changed one.`,
        ]
      : []),
    "",
    "## While you work",
    "",
    `The user follows this job on the dashboard. After each step that matters, and before you stop to wait for anything: \`ccam-job note ${job.id} "<step done, what is next>"\``,
    "",
    "## When you finish",
    "",
    `- It worked: \`ccam-job done ${job.id} "<one line result>"\``,
    "- If something you started must keep running (a watcher), run `done` anyway: the job shows as Watching and is marked done when it ends. Later jobs wait for that, so stop what is not needed.",
    ...(job.session_id
      ? []
      : [
          "- This session was started for this job and is closed after `done`. Put what matters in the result.",
        ]),
    `- It didn't, or you didn't do it: \`ccam-job fail ${job.id} "<why>"\``,
    `- The user must answer something: add \`--ask "<the question>"\` to either. When they answer: \`ccam-job answered ${job.id} "<what they said>"\``,
    `- The work turned out different from the summary above: \`ccam-job revise ${job.id} --about "<what it really did>" --why "<why>"\``,
    "",
  ];
  if (changes.length)
    lines.push("## Changed since it was scheduled", "", ...changes.flatMap(changeLines), "");
  if (job.authorized_by)
    lines.push(
      "## The user's go, as quoted by whoever scheduled this",
      "",
      ...job.authorized_by.split("\n").map((l) => `> ${l}`),
      "",
      "Check it against the conversation before anything that can't be undone.",
      ""
    );
  if (after.length)
    lines.push(
      "## Earlier jobs this one comes after",
      "",
      ...after.flatMap(afterLines),
      "",
      "The whole story of one: `ccam-job show <number>`.",
      ""
    );
  const files = list(job.files);
  if (files.length) lines.push("## Read first", "", ...files.map((f) => `- ${f}`), "");
  lines.push("## The job", "", job.prompt, "");
  return lines.join("\n");
}

/** Write the job file, readable by the user only. */
function writeJobFile(job, after, changes) {
  const dir = jobsDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${job.id}.md`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, jobFile(job, after, changes), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
}

/**
 * Build a runner.
 * @param {object} deps { db, bridge, proc, pendingQuestion, restore, broadcast, now, grace, pause }
 *   all but `db` default to the real thing; tests replace them.
 */
function createJobRunner(deps) {
  const now = deps.now || Date.now;
  const store = deps.store || createJobStore(deps.db, now);
  const bridge = deps.bridge || require("./lib/tmux-bridge");
  const proc = deps.proc || require("./lib/session-process");
  const liveIds =
    deps.liveIds ||
    (() =>
      new Set([
        ...require("./lib/claude-live").liveClaudeSessionIds(),
        ...require("./lib/codex-live").liveCodexSessionIds(),
      ]));
  /** The input reader for a session's agent: Claude's or Codex's screen. */
  const screenOf = (id) =>
    (proc.providerOf ? proc.providerOf(id) : "claude") === "codex" ? codexScreen : claudeScreen;
  const pendingQuestion =
    deps.pendingQuestion || ((id) => require("./lib/pending-questions").get(id));
  const broadcast = deps.broadcast || (() => {});
  const pause = deps.pause || sleep;
  const timers = deps.timers || createTimerReader((id) => proc.transcriptFile(id));
  const background = deps.background || createBackgroundReader(proc, { now });
  const wrote = deps.personWrote || personWrote;
  /** What a done job's session looked like on earlier passes: when it was first quiet, failed tries. */
  const quiet = new Map();
  const tries = new Map();
  const owner = deps.owner || proc.processToken();
  const readyAt = now() + (deps.grace ?? GRACE_MS);
  let restored = false;
  let running = null;
  let again = false;
  let stopped = false;

  const changed = (id) => {
    try {
      broadcast("jobs_updated", { id });
    } catch {
      /* no clients */
    }
  };

  const sessionRow = (id) => {
    try {
      return deps.db
        .prepare("SELECT id, status, awaiting_reason FROM sessions WHERE id = ?")
        .get(id);
    } catch {
      return undefined;
    }
  };

  /** Keep track of which process runs each pending job's session, to notice /clear. */
  function observe() {
    const live = proc.liveSessions();
    for (const job of store.pending()) {
      if (!job.session_id) continue;
      const here = live.find((l) => l.sessionId === job.session_id);
      if (here) store.setSeen(job.id, here.pid, here.start);
      else if (job.seen_pid) {
        const moved = live.find((l) => l.pid === job.seen_pid && l.start === job.seen_start);
        if (moved && store.setMoved(job.id, moved.sessionId)) changed(job.id);
      }
    }
  }

  /**
   * A job made from a timer inside a session must not run while that timer can, or after it did:
   * { wait: why }, { fail: why } or null.
   */
  function replaced(job) {
    if (!job.replaces) return null;
    const [session, timer] = job.replaces.split(":");
    const state = timers.stateOf(session, timer);
    if (state === "deleted" || state === "gone") return null;
    if (state === "fired")
      return { fail: `the session's own timer ${timer} already ran this, so it was not run again` };
    return {
      wait:
        state === "set"
          ? `timer ${timer} in session ${session.slice(0, 8)} is still set and would run this too`
          : `can't tell whether timer ${timer} in session ${session.slice(0, 8)} still exists`,
    };
  }

  /** Where the session is: { pane } to type into, { resume: cwd }, or { wait: why }, or { fail }. */
  async function locate(id, job) {
    const live = proc.liveSessions().find((l) => l.sessionId === id);
    const pane = await bridge.findPane(id);
    if (pane && live) return { pane, live };
    if (pane) return { wait: "the session is still starting" };
    if (live || liveIds().has(id))
      return { wait: "the session is running outside tmux, where the dashboard can't type" };
    if (proc.hasProcessFor(id)) return { wait: "the session is still starting" };
    if (job.moved_to && !job.resume_anyway)
      return { wait: "its window now runs another conversation (/clear)" };
    if (!proc.transcriptFile(id))
      return { fail: "the session has no saved conversation to resume" };
    const cwd = proc.homeFolder(id);
    if (!cwd || !fs.existsSync(cwd))
      return { fail: `the session's folder is missing (${cwd || "unknown"})` };
    return { resume: cwd };
  }

  /** Why a live session can't be typed into right now, or null. */
  async function notReady(id, pane, live) {
    if (pendingQuestion(id)) return "the session is asking a question";
    if (live.status === "waiting") return "the session is waiting on a question or permission";
    // "shell": the turn is over and a background shell runs; the input takes a message.
    if (live.status && !isIdleStatus(live.status)) return "the session is working";
    const row = sessionRow(id);
    // Claude Code's own state is the first source; the dashboard's is used when it has none.
    if (!live.status && (!row || !row.awaiting_reason)) return "the session is working";
    if (await bridge.inMode(pane)) return "its tmux window is in copy mode";
    const read = screenOf(id).readInput(await bridge.captureStyled(pane));
    if (read.state === "draft") return "there is a draft in its input";
    if (read.state === "none") return "its input is not on the screen (a menu, or another view)";
    return null;
  }

  /** Type the job's line and make sure it was sent. Throws only before anything was typed. */
  async function type(job, id, pane) {
    const line = jobLine(job);
    const screen = screenOf(id);
    await bridge.send(pane, { text: line, submit: false });
    let holds = false;
    for (let i = 0; i < 15 && !holds; i++) {
      await pause(200);
      holds = screen.inputHolds(await bridge.captureStyled(pane).catch(() => ""), line);
    }
    if (!holds)
      return {
        ok: false,
        why: "the line was typed but the input held something else, so it was not sent. Clear the session's input.",
      };
    for (let press = 0; press < 3; press++) {
      await bridge.send(pane, { keys: ["Enter"] });
      for (let i = 0; i < 10; i++) {
        await pause(200);
        const held = screen.inputHolds(await bridge.captureStyled(pane).catch(() => ""), line);
        if (!held) return { ok: true };
      }
    }
    return {
      ok: false,
      why: "the line was typed but Enter did not send it. Check the session's input.",
    };
  }

  /** Deliver one claimed job. */
  async function deliver(job) {
    const id = job.session_id;
    const inWindow = () => {
      const t = now();
      return t >= Date.parse(job.window_start) && t <= Date.parse(job.window_end);
    };
    let touched = false;
    try {
      // tmux would quietly open a missing folder's window in the home folder.
      const place = id
        ? await locate(id, job)
        : fs.existsSync(job.cwd)
          ? { fresh: true }
          : { fail: `its folder is missing (${job.cwd})` };
      const timer = replaced(job);
      if (timer?.fail) return store.claimFailed(job.id, owner, timer.fail);
      if (timer?.wait) return store.release(job.id, owner, timer.wait);
      if (place.wait) return store.release(job.id, owner, place.wait);
      if (place.fail) return store.claimFailed(job.id, owner, place.fail);
      if (place.pane) {
        const why = await notReady(id, place.pane, place.live);
        if (why) return store.release(job.id, owner, why);
      }
      writeJobFile(job, store.after(job), store.changes(job.id));
      if (!inWindow()) return store.release(job.id, owner, "its window has passed");
      if (place.pane) {
        touched = true;
        const sent = await type(job, id, place.pane);
        if (!sent.ok) return store.claimFailed(job.id, owner, sent.why);
        return store.delivered(job.id, owner, id, `typed into ${place.pane}`);
      }
      touched = true;
      const out = await bridge.spawnAgent({
        // A job in a Codex session resumes it with Codex; a new session is a Claude one.
        provider: id && proc.providerOf ? proc.providerOf(id) : "claude",
        cwd: place.resume || job.cwd,
        prompt: jobLine(job),
        label: job.title,
        resumeSessionId: id || undefined,
        // A new session starts with the dashboard's defaults; a resume keeps its own.
        ...(id ? {} : codeModeLib.readDefaults()),
        // No "Resume from summary?" question on an old conversation: nobody is there to answer it.
        env: id ? { CLAUDE_CODE_RESUME_THRESHOLD_MINUTES: "5256000" } : {},
      });
      return store.delivered(
        job.id,
        owner,
        out.sessionId,
        id ? `resumed in ${out.pane}` : `new session in ${out.pane}`
      );
    } catch (err) {
      if (err.code === "ELIVE") return store.release(job.id, owner, "the session is being resumed");
      if (!touched) return store.release(job.id, owner, `could not check it: ${err.message}`);
      return store.claimFailed(
        job.id,
        owner,
        `starting it went wrong, check whether it ran: ${err.message}`
      );
    }
  }

  /**
   * With no tmux server (it died, or the boot restore failed), bring the windows back first, as a
   * login does. Otherwise the job's window would be the only one, and the saved layout would go.
   */
  async function ensureTmux() {
    if (await bridge.serverRunning()) return true;
    if (restored) return true;
    restored = true;
    const tool = process.env.CCAM_TMUX_RESTORE;
    if (!tool || !fs.existsSync(tool)) return true;
    console.log("[jobs] no tmux server; running the restore tool");
    try {
      await bridge.execScoped(tool, ["restore"], 30_000);
    } catch (err) {
      console.warn("[jobs] tmux restore failed:", err.message);
    }
    return false; // let the windows come up; the next tick goes on
  }

  /** Report a started session that never showed the job's line (a start-up question, a failure). */
  function confirm() {
    for (const job of store.list()) {
      if (job.state !== "delivered" || !job.ran_session_id) continue;
      const age = now() - Date.parse(job.started_at);
      const why = "Started, but the agent has not taken it. It may be at a start-up question.";
      const seen = () => proc.transcriptHas(job.ran_session_id, marker(job));
      if (!job.wait_reason && age > CONFIRM_MS && age < 2 * 3600_000 && !seen()) {
        store.setDeliveredNote(job.id, why);
        changed(job.id);
      } else if (job.wait_reason && seen()) {
        store.setDeliveredNote(job.id, null);
        changed(job.id);
      }
    }
  }

  /** True when `key` has been quiet for END_QUIET_MS over more than one pass. */
  function quietLong(key, isQuiet) {
    if (!isQuiet) {
      quiet.delete(key);
      return false;
    }
    if (!quiet.has(key)) quiet.set(key, now());
    return now() - quiet.get(key) >= END_QUIET_MS;
  }

  /** Jobs reported done that still watch something: done when that is over. */
  function watchers() {
    for (const job of store.watched()) {
      const key = `watch-${job.id}`;
      let w;
      try {
        w = JSON.parse(job.watching);
      } catch {
        w = { items: [], pid: 0, start: "" };
      }
      const live = proc.liveSessions().find((l) => l.sessionId === job.ran_session_id);
      const same = live && live.pid === w.pid && live.start === w.start;
      const lost = `(The session stopped before this ended: ${w.items.join("; ")}.)`;
      if (!same) {
        // Its process is gone, and what it watched with it. A restart by a restore tool is a new one.
        if (quietLong(key, true) && store.watchOver(job.id, lost)) changed(job.id);
        continue;
      }
      const items = background.items(live, { since: Date.parse(job.started_at) });
      // While it works, commands it is just running would be listed too.
      if (live.status === "idle" && items.length > 0 && items.join() !== w.items.join()) {
        store.setWatching(job.id, { ...w, items });
        changed(job.id);
      }
      if (quietLong(key, items.length === 0 && live.status === "idle")) {
        quiet.delete(key);
        if (store.watchOver(job.id, null)) changed(job.id);
      }
    }
  }

  /**
   * Close an idle agent: type /exit, and press Enter only when the input holds exactly that, so a
   * person who starts typing is never sent (what they typed is left as it is, and the session stays).
   * Nothing running in it is stopped: if it asks, it stays. This is not the person acting, so it is
   * not recorded as presence (time tracking reads that).
   * @returns {Promise<"ended"|"busy"|"draft">}
   */
  async function exitIdle(id, pane) {
    const screen = screenOf(id);
    await bridge.send(pane, { text: "/exit", submit: false });
    let holds = false;
    for (let i = 0; i < 10 && !holds; i++) {
      await pause(200);
      holds = screen.inputHolds(await bridge.captureStyled(pane).catch(() => ""), "/exit");
    }
    if (!holds) return "draft";
    await bridge.send(pane, { keys: ["Enter"] });
    for (let i = 0; i < 50; i++) {
      await pause(200);
      if (!proc.liveSessions().some((l) => l.sessionId === id)) return "ended";
      if (/Exit and stop tasks/.test(await bridge.capture(pane, 20).catch(() => ""))) {
        await bridge.send(pane, { keys: ["Escape"] });
        return "busy";
      }
    }
    return "busy";
  }

  /** Close the sessions that were started for a job, once it is done and nobody needs them. */
  async function endSessions() {
    for (const job of store.toEnd()) {
      if (stopped) return;
      const id = job.ran_session_id;
      const key = `end-${job.id}`;
      const finish = (what) => {
        quiet.delete(key);
        tries.delete(key);
        if (store.sessionEnded(job.id, what)) changed(job.id);
      };
      if (!id) {
        finish("kept: no session");
        continue;
      }
      if (now() - Date.parse(job.finished_at) < END_AFTER_MS) continue;
      try {
        const live = proc.liveSessions().find((l) => l.sessionId === id);
        if (!live) {
          if (!proc.hasProcessFor(id)) finish("ended");
          continue;
        }
        const pane = await bridge.findPane(id);
        if (!pane) {
          finish("kept: not in tmux");
          continue;
        }
        const free =
          live.status === "idle" &&
          !store.hasOtherJob(id, job.id) &&
          background.items(live).length === 0 &&
          !(await bridge.onScreen(pane)) &&
          (await notReady(id, pane, live)) === null;
        if (!quietLong(key, free)) continue;
        if (wrote(proc.transcriptFile(id))) {
          finish("kept: you wrote in it");
          continue;
        }
        const out = await exitIdle(id, pane);
        if (out === "ended") {
          finish("ended");
          continue;
        }
        if (out === "draft") {
          finish("kept: its input held something else");
          continue;
        }
        quiet.delete(key);
        tries.set(key, (tries.get(key) || 0) + 1);
        if (tries.get(key) >= END_TRIES) finish("kept: it did not close");
      } catch (err) {
        quiet.delete(key);
        console.warn(`[jobs] closing the session of job ${job.id}:`, err.message);
      }
    }
  }

  async function once() {
    if (store.recover(proc.tokenAlive) > 0) changed(null);
    if (store.expire() > 0) changed(null);
    observe();
    confirm();
    if (now() >= readyAt) watchers();
    await startDue();
    // After the due jobs: closing a session can take seconds.
    if (now() >= readyAt) await endSessions();
  }

  /** Start what is due. */
  async function startDue() {
    const due = store.due();
    if (due.length === 0) {
      restored = false;
      return;
    }
    if (now() < readyAt) return;
    if (!(await ensureTmux())) return;
    for (const row of due) {
      if (stopped) return;
      // Look first without claiming, so a busy session is not claimed and released every tick.
      let why = null;
      const earlier = store.after(row);
      const open = earlier.find((p) => !p.over);
      const held = store.heldWhy(row);
      const justEnded =
        row.asap === 1 &&
        earlier.find((p) => Date.parse(p.finished_at || "") > now() - COOLDOWN_MS);
      if (open)
        why =
          open.state === "failed"
            ? `job ${open.id} (${open.title}) failed to start and may have run: check it, then dismiss it`
            : `job ${open.id} (${open.title}) has not finished`;
      else if (held) why = held;
      else if (justEnded) why = `job ${justEnded.id} (${justEnded.title}) ended just now`;
      else if (replaced(row)?.wait) why = replaced(row).wait;
      else if (row.session_id && !replaced(row))
        try {
          const place = await locate(row.session_id, row);
          why = place.wait || null;
          if (place.pane) why = await notReady(row.session_id, place.pane, place.live);
        } catch (err) {
          why = `could not check it: ${err.message}`;
        }
      if (why) {
        if (row.wait_reason !== why) {
          store.setWait(row.id, why);
          changed(row.id);
        }
        continue;
      }
      if (!store.claim(row.id, owner)) {
        // Cancelled or taken meanwhile, or another job just went to this session.
        const why = "another job was just given to this session";
        if (store.get(row.id)?.state === "pending" && row.wait_reason !== why) {
          store.setWait(row.id, why);
          changed(row.id);
        }
        continue;
      }
      changed(row.id);
      const job = store.get(row.id);
      if (deps.afterClaim) await deps.afterClaim(job);
      await deliver(job);
      changed(row.id);
    }
  }

  /** Run one pass; a call during a pass runs one more after it. */
  function tick() {
    if (stopped) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = once()
      .catch((err) => console.warn("[jobs] tick failed:", err.message))
      .finally(() => {
        running = null;
        if (again) {
          again = false;
          void tick();
        }
      });
    return running;
  }

  /** Stop taking jobs and wait for the one being delivered. */
  function stop() {
    stopped = true;
    return running ?? Promise.resolve();
  }

  return { tick, stop, store, owner };
}

let active = null;

/** Start the runner in this process. CCAM_JOB_RUNNER=0 turns it off. */
function startJobRunner({ db, broadcast }) {
  if (process.env.CCAM_JOB_RUNNER === "0" || active) return active;
  const runner = createJobRunner({
    db,
    broadcast,
    // Test hook: hold between the claim and the delivery, to check a kill there.
    afterClaim: process.env.CCAM_JOB_TEST_HOLD_MS
      ? () => sleep(Number(process.env.CCAM_JOB_TEST_HOLD_MS))
      : undefined,
  });
  void runner.tick();
  const timer = setInterval(() => void runner.tick(), TICK_MS);
  if (timer.unref) timer.unref();
  active = {
    ...runner,
    stop() {
      clearInterval(timer);
      active = null;
      return runner.stop();
    },
  };
  return active;
}

/** The runner of this process, or null. */
const activeRunner = () => active;

module.exports = { createJobRunner, startJobRunner, activeRunner, jobLine, jobFile, writeJobFile };
