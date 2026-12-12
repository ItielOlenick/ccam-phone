/**
 * @file jobs.js
 * @description HTTP routes for scheduled jobs (see `job-runner.js`), used by the Board and by the
 * `ccam-job` command:
 *   GET   /api/jobs[?all=1]          -> { jobs } open jobs, undismissed problems, the last day's rest
 *   GET   /api/jobs/:id              -> { job } with its log
 *   GET   /api/jobs/questions?session=ID -> { questions } open ones of its jobs (job-question-hook.js)
 *   GET   /api/jobs/timers           -> { sessions } timers set inside open sessions
 *   POST  /api/jobs/timers/:session/move -> { job } have the session move its timers to jobs
 *   POST  /api/jobs                  { title, at, prompt, windowStart?, windowEnd?, sessionId? | cwd,
 *                                      authorized?, createdBy?, about?, ticket?, files?, after?, prod?,
 *                                      onlyIfDone?, fromTimer? }
 *                                    -> { job, warnings }; at "after" = as soon as the `after` jobs are
 *                                    over, with windowStart and windowEnd
 *   PATCH /api/jobs/:id              { title?, at?, windowStart?, windowEnd?, prompt?, sessionId?,
 *                                      authorized?, keepOld?, about?, ticket?, files?, after?, prod?,
 *                                      onlyIfDone?, createdBy?, why? } (pending jobs only)
 *   POST  /api/jobs/:id/run-now      { resumeAnyway?, createdBy?, why? }
 *   POST  /api/jobs/:id/cancel       { createdBy?, why? }
 *                                    (these three need `why` from a session that did not add the job)
 *   POST  /api/jobs/:id/dismiss
 *   POST  /api/jobs/:id/revise       { title?, about?, why } (jobs that started)
 *   POST  /api/jobs/:id/done | /fail { result, ask? } (the agent's report, and its question)
 *   POST  /api/jobs/:id/answered     { text } (what the user said to that question)
 *   POST  /api/jobs/:id/note         { text } (how a running job is going)
 * Scheduling a prompt is the same power as typing into an agent, so these routes sit behind the
 * dashboard token and the same origin check as /api/terminal. Nothing here is recorded as the
 * person's presence: agents use these routes too.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const { Router } = require("express");
const fs = require("node:fs");
const path = require("node:path");
const { db, stmts } = require("../db");
const { originGuard } = require("../lib/origin-guard");
const {
  createJobStore,
  attention,
  changeOf,
  openQuestion,
  onReply,
  iso,
  list,
} = require("../lib/job-store");
const { parseWhen, showWhen } = require("../lib/job-time");
const proc = require("../lib/session-process");
const { createTimerReader } = require("../lib/session-timers");
const { createBackgroundReader, personReplied } = require("../lib/session-background");
const { broadcast } = require("../websocket");

const router = Router();
router.use(originGuard);

const store = createJobStore(db);
const background = createBackgroundReader(proc);
const timers = createTimerReader((id) => proc.transcriptFile(id));
const WINDOW_MS = 30 * 60_000;
/** A timer due sooner than this is left alone: moving it could race it. */
const MOVE_MARGIN_MS = 10 * 60_000;
const MAX_PROMPT = 100_000;
const SESSION_ID_RE = /^[A-Za-z0-9-]{8,80}$/;

function fail(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

/** A trimmed string field, within `max`. */
function text(value, name, max, required = true) {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s && required) throw fail(400, "EEMPTY", `${name} is required`);
  if (s.length > max) throw fail(400, "ETOOLONG", `${name} is over ${max} characters`);
  return s;
}

function sessionRow(id) {
  try {
    return (id && stmts.getSession.get(id)) || undefined;
  } catch {
    return undefined;
  }
}

/** Paths an agent should read for the job: they must exist now. */
function readFiles(value) {
  if (!Array.isArray(value) || value.length > 20) throw fail(400, "EBADFILE", "bad file list");
  return value.map((v) => {
    const f = text(v, "file", 1000);
    if (!path.isAbsolute(f) || /[\r\n]/.test(f) || !fs.existsSync(f))
      throw fail(400, "EBADFILE", `file not found: ${f.replace(/\s+/g, " ")}`);
    return f;
  });
}

/** Earlier jobs this one waits for. Only lower numbers, so jobs can't wait for each other. */
function afterJobs(value, ownId = Infinity) {
  if (!Array.isArray(value) || value.length > 20) throw fail(400, "EBADAFTER", "bad job list");
  return [
    ...new Set(
      value.map((v) => {
        const id = Number(v);
        if (!Number.isInteger(id) || id < 1 || !store.get(id))
          throw fail(400, "EBADAFTER", `no such job: ${String(v).slice(0, 40)}`);
        if (id >= ownId) throw fail(400, "EBADAFTER", "a job can only come after an earlier one");
        return id;
      })
    ),
  ];
}

/** A ticket number, or "". */
function ticketOf(value) {
  const t = text(value, "ticket", 40, false).toUpperCase();
  if (t && !/^[A-Z][A-Z0-9]*-\d+$/.test(t))
    throw fail(400, "EBADTICKET", "a ticket looks like ABC-1025");
  return t;
}

/** A job that touches production needs the user's own words. */
function checkProd(prod, authorized) {
  if (prod && !authorized)
    throw fail(400, "ENOGO", "a production job needs the user's go, quoted (--authorized)");
}

/**
 * Why a change was made. A session that did not schedule the job must say; the user need not.
 * A session can still change any job: "Move to jobs" and a session that takes over need to.
 */
function whyOf(job, body) {
  const why = text(body.why, "why", 1000, false).replace(/\s+/g, " ") || null;
  const by = who(body);
  if (!why && by !== "user" && by !== job.created_by)
    throw fail(
      400,
      "ENOWHY",
      `job ${job.id} was scheduled by ${
        job.created_by === "user"
          ? "the user"
          : `another session (${sessionRow(job.created_by)?.name || job.created_by.slice(0, 8)})`
      }: say why you change it (--why). The job and the user are told.`
    );
  return why;
}

/** A change for the Board and the command: its entry in words, with the session's name. */
function changeView(c) {
  return { ...c, by_name: c.by === "user" ? null : sessionRow(c.by)?.name || null };
}

/** When a job is due, in words. */
function dueText(job, after) {
  if (!job.asap || job.state !== "pending")
    return showWhen(Date.parse((job.asap && job.started_at) || job.due_at));
  const open = after.filter((p) => !p.over);
  const from = showWhen(Date.parse(job.window_start));
  return open.length
    ? `after job ${open.map((p) => p.id).join(", ")}, not before ${from}`
    : `earlier jobs are over, not before ${from}`;
}

/** Things that are allowed but have gone wrong before. */
function warningsFor(job) {
  const out = [];
  const texts = [job.prompt, ...list(job.files)].join("\n");
  if (/(^|[\s"'`(=])\/tmp\//.test(texts))
    out.push("it names files under /tmp, which may be gone when it runs");
  const before = job.session_id
    ? store.openFor(job.session_id, job.id).filter((o) => !list(job.after_ids).includes(o.id))
    : [];
  for (const o of before.filter((b) => b.id < job.id && b.due_at <= job.due_at))
    out.push(
      `job ${o.id} (${o.title}) is for the same session. If it stops to wait, this one could start in the middle of it: use --after ${o.id}`
    );
  return out;
}

/** The timer a job is made from: set, one-shot, in an open session, and not taken already. */
function timerOf(sessionId, timerId) {
  const id = text(timerId, "timer", 40);
  const live = proc.liveSessions().find((l) => l.sessionId === sessionId);
  const t = timers.pending(sessionId, live?.startedAt).find((x) => x.id === id);
  if (!t) throw fail(404, "ENOTIMER", `timer ${id} is not set in that session`);
  if (t.recurring || !t.due)
    throw fail(400, "ERECURRING", "a timer that repeats can't be a job: jobs run once");
  const taken = store.replacing(`${sessionId}:${id}`);
  if (taken) throw fail(409, "ETAKEN", `job ${taken.id} was already made from that timer`);
  return t;
}

/** What the session is asked to do when the user presses "Move to jobs". */
function movePrompt(list, skipped) {
  const when = (t) => `${new Date(t.due).toISOString().slice(0, 16)}Z, ${showWhen(t.due)}`;
  return [
    'The user pressed "Move to jobs" for this session in the dashboard: make each timer below a job, so it survives this session. Read ' +
      (process.env.CCAM_JOBS_GUIDE || path.join(__dirname, "../../docs/SCHEDULED-JOBS.md")) +
      " first.",
    "",
    "Run CronList. Work only on timers it still shows. For each, soonest first:",
    "",
    '1. `ccam-job add --from-timer <id> --title "..." --about "..."` and what fits it: --ticket, --file (the task file), --after <job> for every earlier one it must wait for (the new job numbers), --window-end late enough for those (leave it out for the normal 30 minutes, never less) but not past a limit its prompt names. The time and the prompt are copied from the timer; don\'t retype them. It runs in this session, like the timer would.',
    "2. If it touches production: --prod, and in --authorized the user's own words from this conversation or the prompt, quoted exactly. If you can't find them, don't move that timer and say so.",
    "3. Check it with `ccam-job show <number>`, then CronDelete that timer at once, before the next one. If CronDelete fails, `ccam-job cancel` the new job.",
    "",
    "The job won't start while its timer still exists, or if the timer already ran. Don't run any of the work now, and don't change what it does.",
    "",
    "Timers:",
    ...list.map((t) => `- ${t.id}, ${when(t)}: ${t.prompt.replace(/\s+/g, " ").slice(0, 160)}`),
    ...(skipped.length
      ? [
          "",
          `Leave these (they repeat, or are due too soon): ${skipped.map((t) => t.id).join(", ")}`,
        ]
      : []),
    "",
    "At the end run CronList and `ccam-job list`. Close this job with the list: timer, new job number, time; and any you left, with why.",
  ].join("\n");
}

/** A job as the Board and the command show it. */
function view(job, now = Date.now()) {
  const ranIn = job.ran_session_id || job.session_id;
  const s = sessionRow(ranIn);
  const after = store.after(job);
  const last = store.changes(job.id).pop();
  const answering = onReply(job, s, (t) => personReplied(proc.transcriptFile(ranIn), t));
  return {
    id: job.id,
    title: job.title,
    state: job.state,
    session_id: job.session_id,
    ran_session_id: job.ran_session_id,
    session_name: s?.name || null,
    cwd: job.cwd,
    prompt: job.prompt,
    due_at: job.due_at,
    due_text: dueText(job, after),
    window_start: job.window_start,
    window_end: job.window_end,
    window_end_text: showWhen(Date.parse(job.window_end)),
    attempts: job.attempts,
    claimed_at: job.claimed_at,
    started_at: job.started_at,
    finished_at: job.finished_at,
    result: job.result,
    created_by: job.created_by,
    created_at: job.created_at,
    authorized_by: job.authorized_by,
    wait_reason: job.wait_reason,
    moved_to: job.resume_anyway ? null : job.moved_to,
    dismissed_at: job.dismissed_at,
    attention: attention(
      job,
      s,
      now,
      job.state === "pending" ? store.heldWhy(job) : null,
      answering
    ),
    answering,
    about: job.about,
    ticket: job.ticket,
    files: list(job.files),
    after: after.map(({ id, title, state, over }) => ({ id, title, state, over })),
    asap: job.asap === 1,
    only_if_done: job.only_if_done === 1,
    question: job.question,
    question_open: openQuestion(job),
    answer: job.answer,
    answered_at: job.answered_at,
    last_change: last ? changeView(last) : null,
    prod: job.prod === 1,
    progress: job.progress,
    progress_at: job.progress_at,
    replaces: job.replaces,
    kind: job.kind,
    watching: watchingOf(job),
    created_by_name: job.created_by === "user" ? null : sessionRow(job.created_by)?.name || null,
  };
}

/** What a job reported done still watches: { items, since }, or null. */
function watchingOf(job) {
  if (job.state !== "delivered" || !job.watching) return null;
  try {
    const w = JSON.parse(job.watching);
    return { items: w.items, since: w.since };
  } catch {
    return null;
  }
}

/** What the session that ran a job still has running, as { items, pid, start }, or null. */
function backgroundOf(job, caller) {
  const live = proc.liveSessions().find((l) => l.sessionId === job.ran_session_id);
  if (!live) return null;
  // A session can have other work of its own; only what was started during the job counts.
  const items = background.items(live, { caller, since: Date.parse(job.started_at) });
  return items.length > 0 ? { items, pid: live.pid, start: live.start } : null;
}

/** A known Claude or Codex session id, or an error. */
function knownSession(value) {
  const id = text(value, "session", 80);
  if (!SESSION_ID_RE.test(id)) throw fail(400, "EBADID", "bad session id");
  const row = sessionRow(id);
  if (row?.provider && row.provider !== "claude" && row.provider !== "codex")
    throw fail(400, "EBADPROVIDER", "only Claude and Codex sessions can be scheduled");
  const live = proc.liveSessions().some((l) => l.sessionId === id);
  if (!live && !proc.transcriptFile(id))
    throw fail(404, "ENOSESSION", "no such Claude or Codex session on this machine");
  return id;
}

/** An existing folder, resolved. */
function folder(value) {
  const cwd = text(value, "folder", 4096);
  try {
    if (!path.isAbsolute(cwd)) throw new Error();
    const real = fs.realpathSync(cwd);
    if (!fs.statSync(real).isDirectory()) throw new Error();
    return real;
  } catch {
    throw fail(400, "EBADCWD", "folder not found");
  }
}

/** Check a job's three times against each other and the clock. */
function checkTimes({ due, windowStart, windowEnd }, now) {
  if (due < now) throw fail(400, "EBADTIME", `that time has passed: ${showWhen(due)}`);
  if (windowStart > due) throw fail(400, "EBADTIME", "the window starts after the job is due");
  if (windowEnd <= due) throw fail(400, "EBADTIME", "the window ends before the job is due");
}

/** A window end: a full time, or "+45m" counted from the due time. */
function parseEnd(value, due) {
  return value === undefined || value === null || value === ""
    ? due + WINDOW_MS
    : parseWhen(value, due);
}

/** The times of a job that starts as soon as its earlier jobs are over: due from its window's start. */
function asapTimes(windowStart, windowEnd, now) {
  if (!windowStart || !windowEnd)
    throw fail(
      400,
      "EBADTIME",
      'starting "after" needs the window: from when and until when it may start (--window-start, --window-end)'
    );
  const start = parseWhen(windowStart, now);
  const due = Math.max(start, now);
  return { due, windowStart: start, windowEnd: parseEnd(windowEnd, due) };
}

/** Waiting for earlier jobs needs earlier jobs. */
function checkAfter({ asap, onlyIfDone, after }) {
  if (after.length > 0) return;
  if (asap) throw fail(400, "EBADAFTER", 'starting "after" needs the earlier job (--after <job>)');
  if (onlyIfDone)
    throw fail(400, "EBADAFTER", "--only-if-done needs the earlier job (--after <job>)");
}

function who(body) {
  const v = typeof body.createdBy === "string" ? body.createdBy : "";
  return SESSION_ID_RE.test(v) ? v : "user";
}

function getJob(req) {
  const id = Number(req.params.id);
  const job = Number.isInteger(id) && id > 0 ? store.get(id) : null;
  if (!job) throw fail(404, "ENOTFOUND", "no such job");
  return job;
}

/** Tell open pages, and let the runner look now instead of at its next tick. */
function changed(id) {
  broadcast("jobs_updated", { id });
  void require("../job-runner").activeRunner()?.tick();
}

/** Wrap a handler: errors become JSON with their status. */
const handle = (fn) => (req, res) => {
  try {
    fn(req, res);
  } catch (err) {
    const status = err.status || (err.code === "EBADTIME" ? 400 : 500);
    res.status(status).json({ error: { code: err.code || "EJOB", message: err.message } });
  }
};

/** 409 when a job is no longer in a state that allows the action. */
function conflict(id, action) {
  const job = store.get(id);
  throw fail(409, "ESTATE", `can't ${action}: the job is ${job ? job.state : "gone"}`);
}

router.get(
  "/",
  handle((req, res) => {
    const now = Date.now();
    res.json({ jobs: store.list({ all: req.query.all === "1" }).map((j) => view(j, now)) });
  })
);

router.get(
  "/questions",
  handle((req, res) => {
    const id = text(req.query.session, "session", 80);
    res.json({ questions: store.questionsFor(id) });
  })
);

/** Timers of one live session, split into those that can be moved and the rest. */
function timersOf(live, now) {
  const all = timers
    .pending(live.sessionId, live.startedAt)
    .map((t) => ({ ...t, job: store.replacing(`${live.sessionId}:${t.id}`) || null }));
  const movable = all.filter(
    (t) => !t.recurring && t.due && t.due > now + MOVE_MARGIN_MS && !t.job
  );
  return { all, movable };
}

router.get(
  "/timers",
  handle((_req, res) => {
    const now = Date.now();
    const seen = new Set();
    const sessions = [];
    for (const live of proc.liveSessions()) {
      if (seen.has(live.sessionId)) continue;
      seen.add(live.sessionId);
      const { all, movable } = timersOf(live, now);
      if (all.length === 0) continue;
      const moving = store.moving(live.sessionId);
      sessions.push({
        session_id: live.sessionId,
        session_name: sessionRow(live.sessionId)?.name || null,
        moving: moving?.id ?? null,
        timers: all.map((t) => ({
          id: t.id,
          due_at: t.due ? iso(t.due) : null,
          recurring: t.recurring,
          cron: t.cron,
          prompt: t.prompt.slice(0, 4000),
          sure: t.sure,
          movable: movable.includes(t),
          job: t.job?.id ?? null,
        })),
      });
    }
    res.json({ sessions });
  })
);

router.post(
  "/timers/:session/move",
  handle((req, res) => {
    const id = knownSession(req.params.session);
    const now = Date.now();
    const live = proc.liveSessions().find((l) => l.sessionId === id);
    if (!live) throw fail(409, "ENOTLIVE", "that session is closed");
    const { all, movable } = timersOf(live, now);
    if (movable.length === 0) throw fail(409, "ENOTIMER", "it has no timer that can be moved");
    const busy = store.moving(id);
    if (busy) throw fail(409, "EMOVING", `job ${busy.id} is already moving them`);
    const n = movable.length === 1 ? "1 timer" : `${movable.length} timers`;
    const job = store.add({
      kind: "move",
      title: `Move ${n} to jobs`,
      about: "Turns the timers inside this session into jobs, so they run even if it is closed.",
      prompt: movePrompt(
        movable,
        all.filter((t) => !movable.includes(t) && !t.job)
      ),
      due: now,
      windowEnd: Math.min(now + WINDOW_MS, movable[0].due - MOVE_MARGIN_MS / 2),
      session_id: id,
      created_by: "user",
      authorized_by: 'Pressed "Move to jobs" in the dashboard.',
    });
    changed(job.id);
    res.status(201).json({ job: view(job) });
  })
);

router.get(
  "/:id",
  handle((req, res) => {
    const job = getJob(req);
    res.json({
      job: {
        ...view(job),
        events: store.events(job.id).map((e) => {
          const c = changeOf(e);
          return { at: e.at, event: e.event, detail: e.detail, change: c && changeView(c) };
        }),
        // Where another agent can read what happened.
        transcript: proc.transcriptFile(job.ran_session_id || job.session_id || ""),
        created_transcript: proc.transcriptFile(job.created_by),
        before: store.before(job.id),
      },
    });
  })
);

router.post(
  "/",
  handle((req, res) => {
    const body = req.body || {};
    const title = text(body.title, "title", 200).replace(/\s+/g, " ");
    const now = Date.now();
    const session_id = body.sessionId ? knownSession(body.sessionId) : null;
    // A timer's owner is the session that asks, also when the job goes somewhere else.
    const owner = body.fromTimer ? knownSession(body.createdBy) : null;
    const timer = owner ? timerOf(owner, body.fromTimer) : null;
    const prompt = timer && !body.prompt ? timer.prompt : text(body.prompt, "prompt", MAX_PROMPT);
    const asap = body.at === "after";
    const times = () => {
      const due = timer && !body.at ? timer.due : parseWhen(body.at, now);
      const windowStart = body.windowStart ? parseWhen(body.windowStart, now) : due;
      return { due, windowStart, windowEnd: parseEnd(body.windowEnd, due) };
    };
    const { due, windowStart, windowEnd } = asap
      ? asapTimes(body.windowStart, body.windowEnd, now)
      : times();
    checkTimes({ due, windowStart, windowEnd }, now);
    const afterIds = body.after === undefined ? [] : afterJobs(body.after);
    const onlyIfDone = body.onlyIfDone === true;
    checkAfter({ asap, onlyIfDone, after: afterIds });
    const cwd = session_id ? null : folder(body.cwd);
    const authorized_by = text(body.authorized, "authorized", 4000, false) || null;
    checkProd(body.prod === true, authorized_by);
    const job = store.add({
      about: text(body.about, "about", 2000, false),
      ticket: ticketOf(body.ticket),
      files: body.files === undefined ? [] : readFiles(body.files),
      after: afterIds,
      asap,
      onlyIfDone,
      prod: body.prod === true,
      replaces: timer ? `${owner}:${timer.id}` : null,
      title,
      prompt,
      due,
      windowStart,
      windowEnd,
      session_id,
      cwd,
      created_by: who(body),
      authorized_by,
    });
    changed(job.id);
    res.status(201).json({ job: view(job), warnings: warningsFor(job) });
  })
);

router.patch(
  "/:id",
  handle((req, res) => {
    const job = getJob(req);
    const body = req.body || {};
    if (job.state !== "pending") conflict(job.id, "edit it");
    const why = whyOf(job, body);
    const fields = {};
    if (body.title !== undefined)
      fields.title = text(body.title, "title", 200).replace(/\s+/g, " ");
    if (body.prompt !== undefined) fields.prompt = text(body.prompt, "prompt", MAX_PROMPT);
    if (body.authorized !== undefined)
      fields.authorized_by = text(body.authorized, "authorized", 4000, false) || null;
    if (body.sessionId !== undefined) fields.session_id = knownSession(body.sessionId);
    if (body.about !== undefined) fields.about = text(body.about, "about", 2000, false) || null;
    if (body.ticket !== undefined) fields.ticket = ticketOf(body.ticket) || null;
    if (body.files !== undefined) fields.files = JSON.stringify(readFiles(body.files));
    if (body.after !== undefined) fields.after_ids = JSON.stringify(afterJobs(body.after, job.id));
    if (body.prod !== undefined) fields.prod = body.prod === true ? 1 : 0;
    checkProd(
      fields.prod ?? job.prod,
      "authorized_by" in fields ? fields.authorized_by : job.authorized_by
    );
    if (body.onlyIfDone !== undefined) fields.only_if_done = body.onlyIfDone === true ? 1 : 0;
    const asap = body.at !== undefined ? body.at === "after" : job.asap === 1;
    if (body.at !== undefined) fields.asap = asap ? 1 : 0;
    const afterIds = list("after_ids" in fields ? fields.after_ids : job.after_ids);
    // Without earlier jobs there is nothing it could need.
    if (body.after !== undefined && afterIds.length === 0 && body.onlyIfDone === undefined)
      fields.only_if_done = 0;
    checkAfter({
      asap,
      onlyIfDone: (fields.only_if_done ?? job.only_if_done) === 1,
      after: afterIds,
    });
    if (body.at === "after") {
      const now = Date.now();
      const t = asapTimes(body.windowStart, body.windowEnd, now);
      checkTimes(t, now);
      fields.due_at = iso(t.due);
      fields.window_start = iso(t.windowStart);
      fields.window_end = iso(t.windowEnd);
    } else if (
      body.at !== undefined ||
      body.windowEnd !== undefined ||
      body.windowStart !== undefined
    ) {
      const now = Date.now();
      const oldDue = Date.parse(job.due_at);
      // "As soon as" is due from the start of its window.
      const due =
        body.at !== undefined
          ? parseWhen(body.at, now)
          : asap && body.windowStart !== undefined
            ? Math.max(now, parseWhen(body.windowStart, now))
            : oldDue;
      // Without a new end, the window keeps its length, or for "as soon as" its end.
      const windowEnd =
        body.windowEnd !== undefined
          ? parseEnd(body.windowEnd, due)
          : asap
            ? Date.parse(job.window_end)
            : due + (Date.parse(job.window_end) - oldDue);
      const windowStart =
        body.windowStart !== undefined
          ? parseWhen(body.windowStart, now)
          : due - Math.max(0, oldDue - Date.parse(job.window_start));
      if (body.at !== undefined) checkTimes({ due, windowStart, windowEnd }, now);
      else if (windowEnd <= now || windowEnd <= due || windowStart > due)
        throw fail(400, "EBADTIME", "that window has passed or doesn't hold the due time");
      fields.due_at = iso(due);
      fields.window_start = iso(windowStart);
      fields.window_end = iso(windowEnd);
    }
    if (body.keepOld === true) {
      if (!store.keepOld(job.id, who(body), why)) conflict(job.id, "keep the old conversation");
    } else if (Object.keys(fields).length === 0) throw fail(400, "EEMPTY", "nothing to change");
    if (Object.keys(fields).length > 0 && !store.edit(job.id, fields, who(body), why))
      conflict(job.id, "edit it");
    changed(job.id);
    res.json({ job: view(store.get(job.id)) });
  })
);

router.post(
  "/:id/run-now",
  handle((req, res) => {
    const job = getJob(req);
    const body = req.body || {};
    if (job.state !== "pending") conflict(job.id, "run it now");
    const why = whyOf(job, body);
    if (!store.runNow(job.id, WINDOW_MS, who(body), body.resumeAnyway === true, why))
      conflict(job.id, "run it now");
    changed(job.id);
    res.json({ job: view(store.get(job.id)) });
  })
);

router.post(
  "/:id/cancel",
  handle((req, res) => {
    const job = getJob(req);
    const body = req.body || {};
    if (job.state !== "pending") conflict(job.id, "cancel it");
    if (!store.cancel(job.id, who(body), whyOf(job, body))) conflict(job.id, "cancel it");
    changed(job.id);
    res.json({ job: view(store.get(job.id)) });
  })
);

router.post(
  "/:id/dismiss",
  handle((req, res) => {
    const job = getJob(req);
    if (!store.dismiss(job.id)) conflict(job.id, "dismiss it");
    changed(job.id);
    res.json({ job: view(store.get(job.id)) });
  })
);

router.post(
  "/:id/note",
  handle((req, res) => {
    const job = getJob(req);
    const body = req.body || {};
    const note = text(body.text, "note", 1000).replace(/\s+/g, " ");
    if (!store.progress(job.id, note, who(body))) conflict(job.id, "add a note");
    changed(job.id);
    res.json({ job: view(store.get(job.id)) });
  })
);

router.post(
  "/:id/revise",
  handle((req, res) => {
    const job = getJob(req);
    const body = req.body || {};
    if (job.state === "pending") throw fail(409, "ESTATE", "it has not started: use edit");
    if (!["delivered", "done", "failed"].includes(job.state)) conflict(job.id, "revise it");
    const extra = Object.keys(body).filter(
      (k) => !["title", "about", "why", "createdBy"].includes(k) && body[k] !== undefined
    );
    if (extra.length)
      throw fail(
        400,
        "EFIXED",
        `only the title and the summary of a started job can change, not ${extra.join(", ")}: the rest is what it ran under`
      );
    const why = text(body.why, "why", 1000).replace(/\s+/g, " ");
    const fields = {};
    if (body.title !== undefined)
      fields.title = text(body.title, "title", 200).replace(/\s+/g, " ");
    if (body.about !== undefined) fields.about = text(body.about, "about", 2000);
    if (!Object.keys(fields).some((k) => fields[k] !== job[k]))
      throw fail(400, "EEMPTY", "nothing to change");
    if (!store.revise(job.id, fields, who(body), why)) conflict(job.id, "revise it");
    changed(job.id);
    res.json({ job: view(store.get(job.id)) });
  })
);

router.post(
  "/:id/answered",
  handle((req, res) => {
    const job = getJob(req);
    const body = req.body || {};
    const said = text(body.text, "answer", 4000);
    if (!job.question) throw fail(409, "ENOQUESTION", "that job has no question");
    if (!store.answered(job.id, said, who(body)))
      throw fail(409, "ESTATE", "its question is already answered");
    changed(job.id);
    res.json({ job: view(store.get(job.id)) });
  })
);

for (const [route, state] of [
  ["done", "done"],
  ["fail", "failed"],
])
  router.post(
    `/:id/${route}`,
    handle((req, res) => {
      const job = getJob(req);
      const result = text((req.body || {}).result, "result", 4000);
      const ask = text((req.body || {}).ask, "question", 2000, false) || null;
      const by = who(req.body || {});
      // Only the session that runs it can say what it still watches.
      const watch =
        state === "done" && by === job.ran_session_id
          ? backgroundOf(job, Number((req.body || {}).pid) || 0)
          : null;
      if (watch && store.watch(job.id, result, by, ask, watch)) {
        changed(job.id);
        return res.json({ job: view(store.get(job.id)) });
      }
      if (!store.close(job.id, state, result, by, ask)) {
        // A crash may have marked it failed although it ran; keep what the agent says.
        if (!store.note(job.id, `${state} reported later: ${result}`, ask))
          conflict(job.id, "close it");
      }
      changed(job.id);
      res.json({ job: view(store.get(job.id)) });
    })
  );

module.exports = router;
