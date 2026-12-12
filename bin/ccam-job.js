#!/usr/bin/env node
/**
 * @file ccam-job.js
 * @description The `ccam-job` command: agents and the user schedule, change and report jobs that the
 * dashboard starts at a set time (see `server/job-runner.js`). It talks to the running dashboard and
 * reads the token from its file without printing it.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const HELP = `ccam-job: start a prompt in an agent session at a set time, once, never late

  ccam-job add --at "2026-11-24 21:07 ET" --title "..." --about "..." --prompt-file FILE
               [--session ID | --new --cwd DIR] [--window-end TIME|+45m] [--window-start TIME]
               [--ticket ABC-1025] [--file PATH]... [--after JOB]...
               [--only-if-done] [--prod] [--authorized "the user's own words"]
  ccam-job add --at after --after JOB [--after JOB]... --window-start TIME --window-end TIME [...]
                                 start as soon as those jobs are over, inside the window
  ccam-job add --from-timer ID --title "..." --about "..." [...]
                                 make a job of a timer in this session (CronCreate); its time and
                                 prompt are copied. Then CronDelete it: the job won't start before.
  ccam-job list [--all] [--ticket ABC-1025]
  ccam-job show ID               what a job was about, how it went, where to read the rest
  ccam-job note ID "text"        say how a job you are running is going
  ccam-job done ID "result" [--ask "question"]      report a job you ran, and what the user must
  ccam-job fail ID "why" [--ask "question"]         still answer (it shows under Needs you)
                                 (done waits while the session still has a watcher running)
  ccam-job answered ID "what the user said"         closes that question
  ccam-job revise ID [--title "..."] [--about "..."] --why "..."
                                 correct what a started or finished job says it does
  ccam-job edit ID [any option of add; --after none clears it] [--why "..."]
  ccam-job run-now ID [--why "..."]     (also stops it waiting for other jobs)
  ccam-job cancel ID [--why "..."]

--about is for the user: what this does and why, in a sentence or two, in plain words.
--after waits until that job is over, however it ended; the job is told how. Give it a window long
enough. Without it, a job for the same session can start while an earlier one waits on something.
Name every job it must wait for, not only the last: a cancelled or missed job counts as over.
--only-if-done: not if an earlier job ended any other way than done. It then shows under Needs you
and is missed at the end of its window, unless the user runs it (--no-only-if-done clears it).
--why is required to edit, cancel or run-now a job another session or the user scheduled. The job's
agent and the user see it, with the old and new values.
--prod marks a job that touches production, and needs the user's go in --authorized.
--file names what to read first (a task file). --prompt-file - reads the prompt from standard input.

Times need a zone: "2026-11-24 21:07 ET", "2026-11-25 03:07 Europe/Paris", "2026-11-25T02:07Z", or +10m.
Without --session or --new the job goes to the session you run this from. The window ends 30 minutes
after the due time unless you say otherwise; a job never starts outside its window.

An open session gets the job only while it is idle in tmux with an empty input: no draft, question
or menu. Until then the job waits, and is missed if its window ends. An ended session is resumed.
Use --new when it must start on time and needs nothing from this conversation; the prompt must then
say everything. Files the prompt names must last until it runs: not a session scratchpad or /tmp.

The user follows jobs on the dashboard (Board and Jobs). Guide: ${process.env.CCAM_JOBS_GUIDE || path.join(__dirname, "../docs/SCHEDULED-JOBS.md")}`;

function die(message) {
  console.error(`ccam-job: ${message}`);
  process.exit(1);
}

/** Split arguments into positionals and --options. */
function parseArgs(argv) {
  const flags = new Set(["new", "all", "json", "help", "prod", "only-if-done", "no-only-if-done"]);
  const lists = new Set(["file", "after"]);
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h") out.help = true;
    else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = a.slice(2, eq > 0 ? eq : undefined);
      if (flags.has(name)) {
        out[name] = true;
        continue;
      }
      if (eq < 0 && i + 1 >= argv.length) die(`${a} needs a value`);
      const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (lists.has(name)) (out[name] ||= []).push(value);
      else out[name] = value;
    } else out._.push(a);
  }
  return out;
}

/** The dashboard token, or "". */
function token() {
  if (process.env.DASHBOARD_TOKEN) return process.env.DASHBOARD_TOKEN;
  const file =
    process.env.DASHBOARD_TOKEN_FILE || path.join(os.homedir(), ".config/ccam/dashboard-token");
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

// The session this runs in. Codex first: a Codex started from a Claude shell inherits Claude's id.
const caller = process.env.CODEX_THREAD_ID || process.env.CLAUDE_CODE_SESSION_ID || "";

/** Reports that may be sent again: a repeat changes nothing, or is only a second line in the log. */
const REPEATABLE = /^\/\d+\/(?:done|fail|note|answered)$/;
const RETRY_MS = Number(process.env.CCAM_JOB_RETRY_MS ?? 30_000);

/** Nothing was listening: the dashboard is restarting, and the request did not reach it. */
const refused = (err) => err?.cause?.code === "ECONNREFUSED";

async function api(method, pathname, body) {
  const base = (process.env.CCAM_URL || "http://127.0.0.1:4820").replace(/\/+$/, "");
  const until = Date.now() + RETRY_MS;
  // Reading and reporting are tried again while the dashboard restarts; adding or changing a job is not.
  const again = method === "GET" || REPEATABLE.test(pathname);
  let res;
  for (;;) {
    try {
      res = await fetch(`${base}/api/jobs${pathname}`, {
        method,
        headers: { "Content-Type": "application/json", "x-dashboard-token": token() },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      break;
    } catch (err) {
      if (!again || !refused(err) || Date.now() >= until)
        die(`the dashboard did not answer at ${base} (systemctl --user status ccam)`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) die(data?.error?.message || `HTTP ${res.status}`);
  return data;
}

function prompt(file) {
  if (file === undefined) return undefined;
  try {
    return fs.readFileSync(file === "-" ? 0 : file, "utf8");
  } catch (err) {
    return die(`can't read ${file}: ${err.message}`);
  }
}

/** One line, not too long. */
function short(value, max = 500) {
  const s = value.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}… (all of it: show --json)` : s;
}

/** Who made a change. */
function changer(c) {
  if (c.by === "user") return "the user";
  const name = `session ${c.by.slice(0, 8)}${c.by_name ? ` (${c.by_name})` : ""}`;
  if (c.own) return `${name}, which scheduled it`;
  return c.ran ? `${name}, which it is for` : `${name}, another session`;
}

/** A change in lines: who, why, then old and new values. */
function changeText(c, indent) {
  const when = {
    delivered: ", while running",
    done: ", after it ended",
    failed: ", after it ended",
  };
  return [
    `by ${changer(c)}${(c.event === "revised" && when[c.state]) || ""}${c.why ? `. Why: ${c.why}` : ""}`,
    ...c.changes.map((f) => `${indent}${f.field}: ${short(f.from)} -> ${short(f.to)}`),
  ].join("\n");
}

/** Where a job goes, in words. */
function target(j) {
  if (j.session_id)
    return `session ${j.session_id.slice(0, 8)}${j.session_name ? ` (${j.session_name})` : ""}`;
  return `new session in ${j.cwd}`;
}

function line(j) {
  const note = j.attention
    ? `  ! ${j.attention.text}`
    : j.wait_reason
      ? `  (${j.wait_reason})`
      : "";
  const tags = [j.prod && "PROD", j.ticket].filter(Boolean).join(" ");
  return `${String(j.id).padStart(4)}  ${j.state.padEnd(9)}  ${j.due_text}  ${tags ? `${tags}: ` : ""}${j.title}  [${target(j)}]${note}`;
}

function details(j) {
  const rows = [
    ["job", `${j.id} ${j.title}`],
    ["about", j.about],
    ["state", `${j.state}${j.prod ? ", touches production" : ""}`],
    ["ticket", j.ticket],
    ["due", j.due_text],
    ["until", j.window_end_text],
    ["for", target(j)],
    ["by", j.created_by + (j.created_by_name ? ` (${j.created_by_name})` : "")],
    ["after", (j.after || []).map((p) => `job ${p.id} ${p.title} (${p.state})`).join("; ")],
    ["", j.only_if_done && "starts only if all of those are done"],
    ["before", (j.before || []).map((p) => `job ${p.id} ${p.title} (${p.state})`).join("; ")],
    [
      "replaces",
      j.replaces && `timer ${j.replaces.split(":")[1]} in session ${j.replaces.slice(0, 8)}`,
    ],
    ["read", (j.files || []).join("  ")],
    ["user's go", j.authorized_by],
    ["waiting", j.wait_reason],
    ["attention", j.attention && j.attention.text],
    ["ran in", j.ran_session_id],
    ["last note", j.progress && `${j.progress} (${j.progress_at})`],
    ["result", j.result],
    ["question", j.question && `${j.question}${j.question_open ? " (open)" : ""}`],
    ["answer", j.answer && `${j.answer} (${j.answered_at})`],
    [
      "changed",
      j.last_change &&
        `${j.last_change.event} ${j.last_change.at} ${changeText(j.last_change, " ".repeat(11))}`,
    ],
    ["log of", j.transcript && `the conversation it runs in: ${j.transcript}`],
    ["", j.created_transcript && `the conversation that scheduled it: ${j.created_transcript}`],
  ];
  return rows
    .filter(([, v]) => v)
    .map(([k, v]) => `${k.padEnd(10)} ${v}`)
    .join("\n");
}

/** The options add and edit share. */
function extra(args) {
  return {
    about: args.about,
    ticket: args.ticket,
    files: args.file?.map((f) => path.resolve(f)),
    after: args.after?.filter((a) => a !== "none"),
    prod: args.prod,
    onlyIfDone: args["only-if-done"] ? true : args["no-only-if-done"] ? false : undefined,
  };
}

/** Before changing a production job of another session: say so, so it is not done by habit. */
async function warnForeign(id) {
  if (!caller) return;
  const { job } = await api("GET", `/${id}`);
  if (job.prod && job.created_by !== caller)
    console.error(
      `warning: job ${job.id} (${job.title}) touches production and was scheduled by ${
        job.created_by === "user"
          ? "the user"
          : `session ${job.created_by.slice(0, 8)}${job.created_by_name ? ` (${job.created_by_name})` : ""}`
      }. Change it only if the user asked or its owner agreed.`
    );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [cmd, rawId, ...rest] = args._;
  if (!cmd || args.help) {
    console.log(HELP);
    process.exit(cmd || args.help ? 0 : 1);
  }
  const print = (j) => console.log(args.json ? JSON.stringify(j, null, 2) : details(j));
  const id = () => {
    if (!/^\d+$/.test(rawId || "")) die(`${cmd} needs a job number`);
    return rawId;
  };
  const common = { createdBy: caller };
  switch (cmd) {
    case "add": {
      if (args.session && args.new) die("use --session or --new, not both");
      if (args.new && !args.cwd) die("--new needs --cwd");
      const sessionId = args.new ? undefined : args.session || caller;
      if (!args.new && !sessionId) die("not run from a session: give --session or --new --cwd");
      const timer = args["from-timer"];
      if (timer && !caller) die("--from-timer works only inside the session that has the timer");
      if (!args["prompt-file"] && !timer)
        die("--prompt-file is required (use - for standard input)");
      if (!args.at && !timer) die("--at is required");
      if (!args.about) die("--about is required: what this does and why, for the user");
      const { job, warnings } = await api("POST", "", {
        ...common,
        title: args.title,
        at: args.at,
        fromTimer: timer,
        windowStart: args["window-start"],
        windowEnd: args["window-end"],
        prompt: prompt(args["prompt-file"]),
        sessionId,
        cwd: args.new ? path.resolve(args.cwd) : undefined,
        authorized: args.authorized,
        ...extra(args),
      });
      print(job);
      for (const w of warnings || []) console.error(`warning: ${w}`);
      return;
    }
    case "list": {
      const all = await api("GET", args.all || args.ticket ? "?all=1" : "");
      const ticket = (args.ticket || "").toUpperCase();
      const jobs = all.jobs.filter((j) => !ticket || j.ticket === ticket);
      if (args.json) return console.log(JSON.stringify(jobs, null, 2));
      return console.log(jobs.length ? jobs.map(line).join("\n") : "no jobs");
    }
    case "show": {
      const { job } = await api("GET", `/${id()}`);
      if (args.json) return print(job);
      console.log(details(job));
      console.log(
        `\n${job.events
          .map((e) => {
            const text = e.change ? changeText(e.change, "    ") : e.detail;
            return `${e.at}  ${e.event}${text ? `: ${text}` : ""}`;
          })
          .join("\n")}`
      );
      return console.log(`\n${job.prompt}`);
    }
    case "edit": {
      await warnForeign(id());
      const { job } = await api("PATCH", `/${id()}`, {
        ...common,
        title: args.title,
        at: args.at,
        windowStart: args["window-start"],
        windowEnd: args["window-end"],
        prompt: prompt(args["prompt-file"]),
        sessionId: args.session,
        authorized: args.authorized,
        why: args.why,
        ...extra(args),
      });
      return print(job);
    }
    case "cancel":
    case "run-now": {
      await warnForeign(id());
      const { job } = await api("POST", `/${id()}/${cmd}`, { ...common, why: args.why });
      return print(job);
    }
    case "revise": {
      if (!args.why) die("revise needs --why");
      const known = ["_", "json", "title", "about", "why"];
      const other = Object.keys(args).filter((k) => !known.includes(k));
      if (other.length)
        die(
          `only --title and --about of a started job can change, not ${other.map((k) => `--${k}`).join(", ")}`
        );
      const { job } = await api("POST", `/${id()}/revise`, {
        ...common,
        title: args.title,
        about: args.about,
        why: args.why,
      });
      return print(job);
    }
    case "answered": {
      const text = rest.join(" ").trim();
      if (!text) die("answered needs what the user said, in quotes");
      const { job } = await api("POST", `/${id()}/answered`, { ...common, text });
      return print(job);
    }
    case "note": {
      const text = rest.join(" ").trim();
      if (!text) die("note needs a text in quotes");
      const { job } = await api("POST", `/${id()}/note`, { ...common, text });
      return console.log(`job ${job.id}: noted`);
    }
    case "done":
    case "fail": {
      const result = rest.join(" ").trim();
      if (!result) die(`${cmd} needs a short result in quotes`);
      // A mistyped --ask must not lose the question.
      const other = Object.keys(args).filter((k) => !["_", "json", "ask"].includes(k));
      if (other.length) die(`${cmd} doesn't take ${other.map((k) => `--${k}`).join(", ")}`);
      if (args.ask !== undefined && !args.ask.trim()) die("--ask needs the question in quotes");
      const { job } = await api("POST", `/${id()}/${cmd}`, {
        ...common,
        result,
        ask: args.ask,
        pid: process.pid,
      });
      print(job);
      if (job.watching && !args.json)
        console.log(
          `Not done yet: this session still has running: ${job.watching.items.join("; ")}.\n` +
            `Your result is kept and the job shows as Watching. It is marked done when that ends, and\n` +
            `jobs that come after it wait until then. Not meant to run on? Stop it and run done again.`
        );
      return;
    }
    default:
      die(`unknown command "${cmd}". Run ccam-job --help.`);
  }
}

main().catch((err) => die(err.message));
