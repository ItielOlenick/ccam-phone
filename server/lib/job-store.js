/**
 * @file job-store.js
 * @description Scheduled jobs on disk (table `scheduled_jobs`, with a log in `scheduled_job_events`).
 * Every state change is one guarded UPDATE, so two runners, a cancel and a run-now can race and only
 * one wins. Allowed changes: pending to claimed, missed or cancelled; claimed to delivered, failed or
 * pending (pending only when nothing was typed or started); delivered to done or failed. A question to
 * the user is a column, not a state: a job with an open question is over for the jobs after it. Times
 * are ISO UTC with milliseconds, so they compare as text.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const { showWhen } = require("./job-time");

/** Between two jobs of one session, and after an earlier job ends before one "as soon as" it. */
const COOLDOWN_MS = 30_000;
const NO_RESULT_MS = 2 * 3600_000;

/** A note this recent means a stopped session is expected (it waits on something it named). */
const NOTE_QUIET_MS = 20 * 60_000;

/** Columns added after the first version; a database from before gets them on start. */
const ADDED = {
  about: "TEXT",
  ticket: "TEXT",
  // JSON arrays: paths to read, and jobs that must have finished first.
  files: "TEXT",
  after_ids: "TEXT",
  prod: "INTEGER NOT NULL DEFAULT 0",
  // The agent's last progress note.
  progress: "TEXT",
  progress_at: "TEXT",
  // 1 once an agent reported the outcome (a job the runner failed may still be running).
  reported: "INTEGER NOT NULL DEFAULT 0",
  // "<session>:<timer>": the timer inside a session this job was made from (session-timers.js).
  replaces: "TEXT",
  // 'move' for the job that moves a session's timers to jobs.
  kind: "TEXT",
  // What the user must answer although the job ended, and what they said.
  question: "TEXT",
  answer: "TEXT",
  answered_at: "TEXT",
  // When it was asked; null for a question from before this column (then when the job finished).
  asked_at: "TEXT",
  // 1: starts as soon as the jobs it comes after are over, inside its window (due_at is its start).
  asap: "INTEGER NOT NULL DEFAULT 0",
  // 1: does not start unless every job it comes after ended `done`.
  only_if_done: "INTEGER NOT NULL DEFAULT 0",
  // JSON { items, pid, start, since } while the agent reported it done but something it started in
  // its session still runs. The state stays 'delivered': it is done when that ends.
  watching: "TEXT",
  // The session started for this job, once it is done: 'wait' (to be closed), 'ended', 'kept: why'.
  end_session: "TEXT",
};

/** The same for the log. `data`: JSON of a change, { by, own, ran, why, state, changes: [{field, from, to}] }. */
const EVENTS_ADDED = { data: "TEXT" };

/**
 * SQL: is job `p` over, so a job that comes after it may start? A job the runner marked failed
 * counts only once an agent reported it or the user dismissed it: until then it may be running.
 */
const OVER = `(p.state IN ('done','cancelled','missed')
  OR (p.state = 'failed' AND (p.reported = 1 OR p.dismissed_at IS NOT NULL)))`;

/** SQL: has job row `j` a question the user has not answered or dismissed? */
const OPEN_QUESTION = "(question IS NOT NULL AND answered_at IS NULL AND dismissed_at IS NULL)";

/** Create the tables. Called from db.js with the other schema. */
function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      session_id TEXT,
      provider TEXT NOT NULL DEFAULT 'claude' CHECK(provider IN ('claude')),
      cwd TEXT,
      prompt TEXT NOT NULL,
      due_at TEXT NOT NULL,
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN
        ('pending','claimed','delivered','done','failed','missed','cancelled')),
      attempts INTEGER NOT NULL DEFAULT 0,
      claimed_at TEXT,
      claimed_by TEXT,
      started_at TEXT,
      finished_at TEXT,
      result TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      authorized_by TEXT,
      -- Why a due job has not started yet, shown on the Board.
      wait_reason TEXT,
      -- The session the job ran in (for a new-session job, the one it started).
      ran_session_id TEXT,
      -- The process last seen running session_id, and the session it moved to (/clear, /resume).
      seen_pid INTEGER,
      seen_start TEXT,
      moved_to TEXT,
      resume_anyway INTEGER NOT NULL DEFAULT 0,
      dismissed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_state ON scheduled_jobs(state, due_at);
    CREATE TABLE IF NOT EXISTS scheduled_job_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL REFERENCES scheduled_jobs(id) ON DELETE CASCADE,
      at TEXT NOT NULL,
      event TEXT NOT NULL,
      detail TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_scheduled_job_events_job ON scheduled_job_events(job_id, id);
  `);
  for (const [table, columns] of [
    ["scheduled_jobs", ADDED],
    ["scheduled_job_events", EVENTS_ADDED],
  ]) {
    const have = new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((c) => c.name)
    );
    for (const [name, type] of Object.entries(columns))
      if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

/** A JSON array column as an array. */
function list(text) {
  try {
    const v = JSON.parse(text || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** ISO UTC text for a time in ms. */
const iso = (ms) => new Date(ms).toISOString();

/** Has a job a question the user has not answered or dismissed? */
const openQuestion = (j) => Boolean(j.question && !j.answered_at && !j.dismissed_at);

/** Columns a change shows, by the name people know them under. */
const FIELD = {
  title: "title",
  about: "about",
  prompt: "prompt",
  due_at: "due",
  window_start: "window start",
  window_end: "window end",
  session_id: "session",
  cwd: "folder",
  authorized_by: "user's go",
  ticket: "ticket",
  files: "files to read",
  after_ids: "after",
  prod: "touches production",
  asap: "as soon as the earlier jobs are over",
  only_if_done: "only if the earlier jobs are done",
};

/** A column's value in words. */
function inWords(field, value) {
  if (["prod", "asap", "only_if_done"].includes(field)) return value ? "yes" : "no";
  if (field === "after_ids" || field === "files") {
    const items = list(value);
    if (items.length === 0) return "none";
    return items.map((v) => (field === "files" ? v : `job ${v}`)).join(", ");
  }
  if (value === null || value === undefined || value === "") return "none";
  if (["due_at", "window_start", "window_end"].includes(field)) return showWhen(Date.parse(value));
  return String(value);
}

/**
 * A logged change in words, or null when the entry holds none (other entries, and edits made before
 * changes kept their values).
 * @param {{at: string, event: string, data?: string|null}} e log entry
 */
function changeOf(e) {
  let d;
  try {
    d = JSON.parse(e.data || "null");
  } catch {
    return null;
  }
  if (!d) return null;
  return {
    at: e.at,
    event: e.event,
    by: d.by,
    // Made by the session that scheduled the job.
    own: d.own === true,
    // Made by the session that runs it (or, while pending, the one it is for).
    ran: d.ran === true,
    why: d.why || null,
    // Where the job was when this changed.
    state: d.state,
    changes: (d.changes || []).map((c) => ({
      field: FIELD[c.field] || c.field,
      from: inWords(c.field, c.from),
      to: inWords(c.field, c.to),
    })),
  };
}

/**
 * Job storage on an open database.
 * @param {object} db better-sqlite3 handle
 * @param {() => number} [now] clock, for tests
 */
function createJobStore(db, now = Date.now) {
  const get = (id) => db.prepare("SELECT * FROM scheduled_jobs WHERE id = ?").get(id) || null;
  const log = (id, event, detail = null, data = null) =>
    db
      .prepare(
        "INSERT INTO scheduled_job_events (job_id, at, event, detail, data) VALUES (?, ?, ?, ?, ?)"
      )
      .run(id, iso(now()), event, detail, data && JSON.stringify(data));

  /** Run one guarded UPDATE; true when it changed the job, which is then logged. */
  const change = (sql, params, id, event, detail) =>
    db.transaction(() => {
      if (db.prepare(sql).run(params).changes !== 1) return false;
      log(id, event, detail);
      return true;
    })();

  /**
   * The same for a change somebody asked for: the log also keeps the old and new values, who and
   * why. Old values are read under the write lock, so they are the ones that were replaced.
   */
  const changeBy = (sql, params, id, event, { by, why = null, detail }) =>
    db
      .transaction(() => {
        const old = get(id);
        if (!old || db.prepare(sql).run(params).changes !== 1) return false;
        const fresh = get(id);
        const changes = Object.keys(FIELD)
          .filter((f) => old[f] !== fresh[f])
          .map((f) => ({ field: f, from: old[f], to: fresh[f] }));
        // An edit that changed nothing is logged, but is not a change to show.
        const data =
          event === "edited" && changes.length === 0
            ? null
            : {
                by,
                own: by === old.created_by,
                ran: by === (old.ran_session_id ?? old.session_id),
                why,
                state: old.state,
                changes,
              };
        log(id, event, `${detail ?? by}${why ? `: ${why}` : ""}`, data);
        return true;
      })
      .immediate();

  /** The jobs a job comes after that did not end `done`, when it needs them to. */
  const blockedBy = (job) =>
    job.only_if_done
      ? db
          .prepare(
            `SELECT p.id, p.title, p.state FROM json_each(COALESCE(@ids, '[]')) a
             JOIN scheduled_jobs p ON p.id = a.value
             WHERE ${OVER} AND p.state <> 'done' ORDER BY p.id`
          )
          .all({ ids: job.after_ids })
      : [];
  const heldWhy = (job) => {
    const b = blockedBy(job)[0];
    return b
      ? `job ${b.id} (${b.title}) ended ${b.state}, and this starts only if it is done`
      : null;
  };

  return {
    get,

    /** Why this job will not start on its own: an earlier job it needs was not done. Or null. */
    heldWhy,

    events: (id) =>
      db
        .prepare(
          "SELECT at, event, detail, data FROM scheduled_job_events WHERE job_id = ? ORDER BY id"
        )
        .all(id),

    /** Changes made to a job after it was added, oldest first, in words (see changeOf). */
    changes: (id) =>
      db
        .prepare(
          `SELECT at, event, data FROM scheduled_job_events
           WHERE job_id = ? AND data IS NOT NULL ORDER BY id`
        )
        .all(id)
        .map(changeOf)
        .filter(Boolean),

    add(job) {
      return db.transaction(() => {
        const id = Number(
          db
            .prepare(
              `INSERT INTO scheduled_jobs (title, session_id, cwd, prompt, due_at, window_start,
                 window_end, created_by, created_at, authorized_by, about, ticket, files, after_ids,
                 prod, replaces, kind, asap, only_if_done)
               VALUES (@title, @session_id, @cwd, @prompt, @due_at, @window_start, @window_end,
                 @created_by, @created_at, @authorized_by, @about, @ticket, @files, @after_ids,
                 @prod, @replaces, @kind, @asap, @only_if_done)`
            )
            .run({
              title: job.title,
              session_id: job.session_id || null,
              cwd: job.cwd || null,
              prompt: job.prompt,
              due_at: iso(job.due),
              window_start: iso(job.windowStart ?? job.due),
              window_end: iso(job.windowEnd),
              created_by: job.created_by,
              created_at: iso(now()),
              authorized_by: job.authorized_by || null,
              about: job.about || null,
              ticket: job.ticket || null,
              files: job.files?.length ? JSON.stringify(job.files) : null,
              after_ids: job.after?.length ? JSON.stringify(job.after) : null,
              prod: job.prod ? 1 : 0,
              replaces: job.replaces || null,
              kind: job.kind || null,
              asap: job.asap ? 1 : 0,
              only_if_done: job.onlyIfDone ? 1 : 0,
            }).lastInsertRowid
        );
        log(id, "added", `due ${iso(job.due)}, until ${iso(job.windowEnd)}, by ${job.created_by}`);
        return get(id);
      })();
    },

    /** Jobs the Board and `list` show: open ones, undismissed problems, and the last day's rest. */
    list({ all = false } = {}) {
      const since = iso(now() - 24 * 3600_000);
      return db
        .prepare(
          `SELECT * FROM (SELECT * FROM scheduled_jobs
           WHERE @all = 1 OR state IN ('pending','claimed')
              OR (state IN ('delivered','failed','missed') AND dismissed_at IS NULL)
              OR ${OPEN_QUESTION}
              OR COALESCE(finished_at, created_at) >= @since
           ORDER BY due_at DESC, id DESC LIMIT 500) ORDER BY due_at, id`
        )
        .all({ all: all ? 1 : 0, since });
    },

    pending: () =>
      db.prepare("SELECT * FROM scheduled_jobs WHERE state = 'pending' ORDER BY due_at, id").all(),

    /** The jobs this one comes after, as { id, title, state, result, over, ... }. */
    after: (job) =>
      db
        .prepare(
          `SELECT p.id, p.title, p.state, p.result, p.question, p.answer, p.answered_at,
             p.dismissed_at, p.finished_at, ${OVER} AS over
           FROM json_each(COALESCE(@ids, '[]')) a JOIN scheduled_jobs p ON p.id = a.value
           ORDER BY p.due_at, p.id`
        )
        .all({ ids: job.after_ids })
        .map((p) => ({ ...p, over: p.over === 1 })),

    /** The jobs that come after this one. */
    before: (id) =>
      db
        .prepare(
          `SELECT id, title, state FROM scheduled_jobs j WHERE EXISTS
             (SELECT 1 FROM json_each(COALESCE(j.after_ids, '[]')) a WHERE a.value = ?)
           ORDER BY due_at, id`
        )
        .all(id),

    /** The job made from a timer that is open or ran, or undefined. */
    replacing: (replaces) =>
      db
        .prepare(
          `SELECT id, title, state FROM scheduled_jobs WHERE replaces = ?
             AND state NOT IN ('cancelled','missed') ORDER BY id DESC LIMIT 1`
        )
        .get(replaces),

    /** The open job moving a session's timers, or undefined. */
    moving: (sessionId) =>
      db
        .prepare(
          `SELECT id, state FROM scheduled_jobs WHERE kind = 'move' AND session_id = ?
             AND state IN ('pending','claimed','delivered') AND dismissed_at IS NULL
           ORDER BY id DESC LIMIT 1`
        )
        .get(sessionId),

    /** Open jobs for a session (or run in it), except one. */
    openFor: (sessionId, except) =>
      db
        .prepare(
          `SELECT id, title, due_at FROM scheduled_jobs
           WHERE id <> @except AND COALESCE(ran_session_id, session_id) = @sessionId
             AND state IN ('pending','claimed','delivered') AND dismissed_at IS NULL
           ORDER BY due_at, id`
        )
        .all({ sessionId, except }),

    /** Pending jobs that may start now. */
    due() {
      return db
        .prepare(
          `SELECT * FROM scheduled_jobs WHERE state = 'pending' AND due_at <= @t
             AND window_start <= @t AND @t <= window_end ORDER BY due_at, id`
        )
        .all({ t: iso(now()) });
    },

    /**
     * Take a due job. Refused while another job is being delivered to the same session, or just
     * was, so two jobs never land on one prompt; while a job it comes after is not over, or one it
     * needs was not done; and, for a job "as soon as", right after an earlier job ended.
     */
    claim(id, owner) {
      const t = now();
      return change(
        `UPDATE scheduled_jobs AS j SET state = 'claimed', claimed_at = @t, claimed_by = @owner,
           attempts = attempts + 1
         WHERE id = @id AND state = 'pending' AND due_at <= @t AND window_start <= @t
           AND @t <= window_end
           AND NOT EXISTS (SELECT 1 FROM scheduled_jobs o WHERE o.session_id = j.session_id
             AND o.id <> j.id AND (o.state = 'claimed' OR o.started_at > @recent))
           AND NOT EXISTS (SELECT 1 FROM json_each(COALESCE(j.after_ids, '[]')) a
             JOIN scheduled_jobs p ON p.id = a.value WHERE NOT ${OVER}
               OR (j.only_if_done = 1 AND p.state <> 'done')
               OR (j.asap = 1 AND p.finished_at > @recent))`,
        { id, owner, t: iso(t), recent: iso(t - COOLDOWN_MS) },
        id,
        "claimed",
        owner
      );
    },

    /** Give a claimed job back. Only when nothing was typed or started. */
    release: (id, owner, why) =>
      change(
        `UPDATE scheduled_jobs SET state = 'pending', claimed_at = NULL, claimed_by = NULL,
           wait_reason = @why WHERE id = @id AND state = 'claimed' AND claimed_by = @owner`,
        { id, owner, why },
        id,
        "released",
        why
      ),

    delivered: (id, owner, sessionId, how) =>
      change(
        `UPDATE scheduled_jobs SET state = 'delivered', started_at = @t, wait_reason = NULL,
           ran_session_id = @sessionId WHERE id = @id AND state = 'claimed' AND claimed_by = @owner`,
        { id, owner, sessionId, t: iso(now()) },
        id,
        "delivered",
        how
      ),

    /** A claimed job that could not be delivered. */
    claimFailed: (id, owner, why) =>
      change(
        `UPDATE scheduled_jobs SET state = 'failed', finished_at = @t, result = @why
         WHERE id = @id AND state = 'claimed' AND claimed_by = @owner`,
        { id, owner, why, t: iso(now()) },
        id,
        "failed",
        why
      ),

    /** Mark pending jobs whose window has passed. Returns how many. */
    expire() {
      const t = iso(now());
      let n = 0;
      for (const j of db
        .prepare("SELECT * FROM scheduled_jobs WHERE state='pending' AND window_end < ?")
        .all(t)) {
        const held = heldWhy(j) || j.wait_reason;
        const why = held
          ? `not started in its window: ${held}`
          : "not started in its window (the dashboard was not running, or the session was busy)";
        if (
          change(
            `UPDATE scheduled_jobs SET state = 'missed', finished_at = @t, result = @why
             WHERE id = @id AND state = 'pending' AND window_end < @t`,
            { id: j.id, t, why },
            j.id,
            "missed",
            why
          )
        )
          n++;
      }
      return n;
    },

    /** Jobs claimed by a process that is gone: it is unknown whether they ran, so they never rerun. */
    recover(alive) {
      let n = 0;
      for (const j of db.prepare("SELECT * FROM scheduled_jobs WHERE state = 'claimed'").all()) {
        if (alive(j.claimed_by)) continue;
        const why = "the service stopped while starting this; check whether it ran";
        if (
          change(
            `UPDATE scheduled_jobs SET state = 'failed', finished_at = @t, result = @why
             WHERE id = @id AND state = 'claimed' AND claimed_by IS @owner`,
            { id: j.id, owner: j.claimed_by, t: iso(now()), why },
            j.id,
            "failed",
            why
          )
        )
          n++;
      }
      return n;
    },

    cancel: (id, by, why) =>
      changeBy(
        `UPDATE scheduled_jobs SET state = 'cancelled', finished_at = @t
         WHERE id = @id AND state = 'pending'`,
        { id, t: iso(now()) },
        id,
        "cancelled",
        { by, why }
      ),

    /** Keep a job for its old conversation although its window moved on; it is resumed when due. */
    keepOld: (id, by, why) =>
      changeBy(
        `UPDATE scheduled_jobs SET resume_anyway = 1, wait_reason = NULL
         WHERE id = @id AND state = 'pending' AND moved_to IS NOT NULL AND resume_anyway = 0`,
        { id },
        id,
        "keep old conversation",
        { by, why }
      ),

    /** Change a pending job. `fields` holds only the columns to change. */
    edit(id, fields, by, why) {
      const allowed = [
        "title",
        "prompt",
        "due_at",
        "window_start",
        "window_end",
        "session_id",
        "cwd",
        "authorized_by",
        "about",
        "ticket",
        "files",
        "after_ids",
        "prod",
        "asap",
        "only_if_done",
      ];
      const cols = Object.keys(fields).filter((k) => allowed.includes(k));
      if (cols.length === 0) return false;
      // A change of session or time starts its checks over.
      const reset = cols.includes("session_id")
        ? ", seen_pid = NULL, seen_start = NULL, moved_to = NULL, resume_anyway = 0"
        : "";
      return changeBy(
        `UPDATE scheduled_jobs SET ${cols.map((c) => `${c} = @${c}`).join(", ")},
           wait_reason = NULL${reset} WHERE id = @id AND state = 'pending'`,
        { ...fields, id },
        id,
        "edited",
        { by, why, detail: `${cols.join(", ")} by ${by}` }
      );
    },

    /**
     * Correct what a job that started says about itself. Only the words for the user: what it ran
     * under (prompt, session, times, order, production, the user's go) stays.
     */
    revise(id, fields, by, why) {
      const cols = ["title", "about"].filter((k) => k in fields);
      if (cols.length === 0) return false;
      return changeBy(
        `UPDATE scheduled_jobs SET ${cols.map((c) => `${c} = @${c}`).join(", ")}
         WHERE id = @id AND state IN ('delivered','done','failed')`,
        { ...fields, id },
        id,
        "revised",
        { by, why, detail: `${cols.join(", ")} by ${by}` }
      );
    },

    /**
     * Make a pending job due now, with the default window. The runner still claims it.
     * It no longer waits for other jobs: the caller chose to start it now.
     * `resumeAnyway` answers "its window runs another conversation": use the old one, in a new window.
     */
    runNow(id, windowMs, by, resumeAnyway = false, why = null) {
      const t = now();
      return changeBy(
        `UPDATE scheduled_jobs SET due_at = @t, window_start = @t, window_end = @end,
           resume_anyway = MAX(resume_anyway, @anyway), wait_reason = NULL, after_ids = NULL,
           asap = 0, only_if_done = 0
         WHERE id = @id AND state = 'pending'`,
        { id, t: iso(t), end: iso(t + windowMs), anyway: resumeAnyway ? 1 : 0 },
        id,
        "run now",
        { by, why }
      );
    },

    /**
     * The agent's report on a delivered job. `question` is what the user must still answer; it
     * shows even if the job had been dismissed while it ran.
     */
    close: (id, state, result, by, question = null) =>
      change(
        `UPDATE scheduled_jobs SET state = @state, finished_at = @t, result = @result,
           wait_reason = NULL, reported = 1, question = @question, watching = NULL,
           asked_at = CASE WHEN @question IS NOT NULL THEN @t END,
           end_session = CASE WHEN @state = 'done' AND @question IS NULL AND session_id IS NULL
                              THEN 'wait' END,
           dismissed_at = CASE WHEN @question IS NULL THEN dismissed_at END
         WHERE id = @id AND state = 'delivered'`,
        { id, state, result, question, t: iso(now()) },
        id,
        state,
        `${result}${question ? `\nQuestion: ${question}` : ""} (by ${by})`
      ),

    /**
     * The agent reported it done, but something it started still runs: keep the result and wait.
     * @param {{ items: string[], pid: number, start: string }} w
     */
    watch: (id, result, by, question, w) =>
      change(
        `UPDATE scheduled_jobs SET result = @result, reported = 1, question = @question,
           asked_at = CASE WHEN @question IS NOT NULL THEN @t END,
           wait_reason = NULL, watching = @watching
         WHERE id = @id AND state = 'delivered'`,
        {
          id,
          result,
          question,
          t: iso(now()),
          watching: JSON.stringify({ ...w, since: iso(now()) }),
        },
        id,
        "watching",
        `${w.items.join("; ")}. Result: ${result} (by ${by})`
      ),

    /** Jobs reported done that still watch something. */
    watched: () =>
      db
        .prepare(
          "SELECT * FROM scheduled_jobs WHERE state = 'delivered' AND watching IS NOT NULL ORDER BY id"
        )
        .all(),

    /** What such a job watches now. */
    setWatching(id, w) {
      db.prepare(
        "UPDATE scheduled_jobs SET watching = ? WHERE id = ? AND state = 'delivered' AND watching IS NOT NULL"
      ).run(JSON.stringify(w), id);
    },

    /** Nothing is left to watch: done, with the result the agent gave. */
    watchOver: (id, text) =>
      change(
        `UPDATE scheduled_jobs SET state = 'done', finished_at = @t, watching = NULL,
           result = CASE WHEN @text IS NULL THEN result ELSE COALESCE(result, '') || char(10) || @text END,
           end_session = CASE WHEN question IS NULL AND session_id IS NULL THEN 'wait' END
         WHERE id = @id AND state = 'delivered' AND watching IS NOT NULL`,
        { id, text, t: iso(now()) },
        id,
        "done",
        text || "what it watched is over"
      ),

    /** Done jobs whose own session is still to be closed. */
    toEnd: () =>
      db
        .prepare(
          "SELECT * FROM scheduled_jobs WHERE state = 'done' AND end_session = 'wait' ORDER BY id"
        )
        .all(),

    /** Does another job run in this session, or is one due to? */
    hasOtherJob: (sessionId, id) =>
      Boolean(
        db
          .prepare(
            `SELECT 1 FROM scheduled_jobs WHERE id <> @id
               AND ((state IN ('pending','claimed') AND session_id = @sessionId)
                 OR (state = 'delivered' AND COALESCE(ran_session_id, session_id) = @sessionId))`
          )
          .get({ id, sessionId })
      ),

    /** Record what became of a done job's session. */
    sessionEnded: (id, what) =>
      change(
        `UPDATE scheduled_jobs SET end_session = @what WHERE id = @id AND end_session = 'wait'`,
        { id, what },
        id,
        "session",
        what
      ),

    /** A report on a job already marked failed (for example after a crash): kept as a note. */
    note: (id, text, question = null) =>
      change(
        `UPDATE scheduled_jobs SET result = COALESCE(result, '') || char(10) || @text, reported = 1,
           question = COALESCE(@question, question),
           asked_at = CASE WHEN @question IS NULL THEN asked_at ELSE @t END,
           answer = CASE WHEN @question IS NULL THEN answer END,
           answered_at = CASE WHEN @question IS NULL THEN answered_at END,
           dismissed_at = CASE WHEN @question IS NULL THEN dismissed_at END
         WHERE id = @id AND state = 'failed'`,
        { id, text, question, t: iso(now()) },
        id,
        "late report",
        `${text}${question ? `\nQuestion: ${question}` : ""}`
      ),

    /** Questions still open that this session asked, or that a job it scheduled asked. */
    questionsFor: (sessionId) =>
      db
        .prepare(
          `SELECT id, title, question FROM scheduled_jobs
           WHERE ${OPEN_QUESTION} AND (COALESCE(ran_session_id, session_id) = @sessionId
             OR created_by = @sessionId) ORDER BY id`
        )
        .all({ sessionId }),

    /** What the user said to a job's question. Also after it was dismissed, to keep the answer. */
    answered: (id, text, by) =>
      change(
        `UPDATE scheduled_jobs SET answer = @text, answered_at = @t
         WHERE id = @id AND question IS NOT NULL AND answered_at IS NULL`,
        { id, text, t: iso(now()) },
        id,
        "answered",
        `${text} (by ${by})`
      ),

    /** The agent's word on how a running job is going. Each one stays in the log. */
    progress: (id, text, by) =>
      change(
        `UPDATE scheduled_jobs SET progress = @text, progress_at = @t
         WHERE id = @id AND state = 'delivered'`,
        { id, text, t: iso(now()) },
        id,
        "note",
        `${text} (by ${by})`
      ),

    dismiss: (id) =>
      change(
        `UPDATE scheduled_jobs SET dismissed_at = @t WHERE id = @id AND dismissed_at IS NULL
           AND (state IN ('failed','missed','delivered') OR ${OPEN_QUESTION})`,
        { id, t: iso(now()) },
        id,
        "dismissed",
        null
      ),

    setWait(id, why) {
      db.prepare(
        `UPDATE scheduled_jobs SET wait_reason = @why
         WHERE id = @id AND state = 'pending' AND wait_reason IS NOT @why`
      ).run({ id, why });
    },

    /** A note on a delivered job that has not shown it started, or null to clear it. */
    setDeliveredNote(id, why) {
      db.prepare(
        "UPDATE scheduled_jobs SET wait_reason = ? WHERE id = ? AND state = 'delivered'"
      ).run(why, id);
    },

    /** Remember the process running a pending job's session. */
    setSeen(id, pid, start) {
      db.prepare(
        `UPDATE scheduled_jobs SET seen_pid = @pid, seen_start = @start, moved_to = NULL
         WHERE id = @id AND state = 'pending'
           AND (seen_pid IS NOT @pid OR seen_start IS NOT @start OR moved_to IS NOT NULL)`
      ).run({ id, pid, start });
    },

    /** That process now runs another conversation (/clear or /resume). */
    setMoved(id, to) {
      return change(
        `UPDATE scheduled_jobs SET moved_to = @to
         WHERE id = @id AND state = 'pending' AND moved_to IS NOT @to`,
        { id, to },
        id,
        "session moved",
        to
      );
    },
  };
}

/**
 * Is the agent working on what the user wrote in its session after the job asked its question?
 * The question then waits there, not for the user; it is back if the turn ends and it is still open.
 * @param {(since: number) => boolean} replied did a person write in that session after then?
 */
function onReply(job, session, replied) {
  if (!openQuestion(job) || session?.status !== "active" || session.awaiting_input_since)
    return false;
  return replied(Date.parse(job.asked_at || job.finished_at || ""));
}

/**
 * Why a job needs the user, or null.
 * @param {object} job row
 * @param {object|undefined} session the sessions row of the session it ran in
 * @param {number} now
 * @param {string|null} held why a pending job will not start on its own (store.heldWhy)
 * @param {boolean} answering the agent works on the user's reply to its question (onReply)
 * @returns {{ kind: "missed"|"failed"|"no_result"|"moved"|"held"|"question", text: string }|null}
 */
function attention(job, session, now = Date.now(), held = null, answering = false) {
  if (job.state === "pending" && job.moved_to && !job.resume_anyway)
    return {
      kind: "moved",
      text: "That window now runs another conversation (/clear). Choose which one the job is for.",
    };
  if (job.state === "pending" && held) return { kind: "held", text: `Not starting: ${held}.` };
  if (job.dismissed_at) return null;
  if (answering) return null;
  if (openQuestion(job)) return { kind: "question", text: job.question };
  // An answer says the user has seen how it ended.
  if (job.answered_at) return null;
  if (job.state === "missed" || job.state === "failed")
    return { kind: job.state, text: job.result || "" };
  // Reported, and quiet for as long as what it watches takes.
  if (job.state === "delivered" && job.watching) return null;
  if (job.state === "delivered") {
    const started = Date.parse(job.started_at);
    const noted = Date.parse(job.progress_at || "") || 0;
    if (now - noted < NOTE_QUIET_MS) return null;
    const stopped =
      session &&
      ((session.awaiting_reason === "stop" && Date.parse(session.awaiting_input_since) > started) ||
        (session.status !== "active" && now - started > COOLDOWN_MS));
    if (stopped) return { kind: "no_result", text: "The session stopped without a result yet." };
    if (now - Math.max(started, noted) > NO_RESULT_MS)
      return {
        kind: "no_result",
        text: noted ? "No word for 2 hours." : "No result after 2 hours.",
      };
    if (job.wait_reason) return { kind: "no_result", text: job.wait_reason };
  }
  return null;
}

module.exports = {
  migrate,
  createJobStore,
  attention,
  openQuestion,
  onReply,
  changeOf,
  iso,
  list,
  COOLDOWN_MS,
};
