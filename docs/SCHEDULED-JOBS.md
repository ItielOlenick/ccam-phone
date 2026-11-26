# Scheduled jobs (`ccam-job`)

A job starts a prompt in a Claude session at a set time: once, never twice, never late. It lives in the CCAM dashboard's database on this machine, so the session that scheduled it can be closed. The user follows jobs on the Board and the Jobs page (fuchsia = a job). `ccam-job --help` has every option.

## Scheduling one

```bash
ccam-job add --at "2026-11-24 21:07 ET" --window-end "2026-11-25 00:30 ET" \
  --title "ABC-1025 prod release" \
  --about "Renames the export columns. Six migrations, two functions, then checks per user." \
  --ticket ABC-1025 --file ~/repos/my-app/notes/release-tasks.md \
  --prod --authorized "the user's own words" \
  --after 11 --prompt-file job.md
```

- **`--title`**: what it is, in a few words. **`--about`** (required): what it does and why, one or two plain sentences for the user. They read this on the phone, so no file names or step numbers.
- **The prompt**: everything the agent needs, as if it remembered nothing: the steps or where they are written, what to check first, when to stop, how to undo, what to report. Put long steps in a task file and name it with `--file`.
- **Files must last until the job runs.** Not a session scratchpad or `/tmp`, and not a worktree that may be removed first. Prompt files are copied into the job.
- **Which session.** Leave it out to run in this conversation (it is reopened if closed, and remembers what was said here). Use `--new --cwd DIR` when it must start on time and needs nothing from this conversation. A session only gets a job while it is idle with an empty input. DIR must be a folder Claude already trusts.
- **Order.** If it must not start before another job is over, say `--after <job>` (repeat for several). Do this for jobs in the same session too: when a release stops its turn to wait for something, its session looks idle and the next job would start in the middle of it. Give the later job a window long enough for the earlier one to finish. It starts however the earlier one ended (the job is told how), so write in the prompt what to do if that one failed. Name every job it must wait for, not only the last one: a cancelled or missed job counts as over.
- **As soon as the earlier ones end.** `--at after --after 8 --after 9 --window-start TIME --window-end TIME` starts it about half a minute after they are all over, when its session is idle, inside that window (both ends are required). Use it for a chain of releases instead of guessing clock times.
- **`--only-if-done`**: not if an earlier job ended any way other than done. It then shows under Needs you with the reason, and is missed at the end of its window unless the user runs it. An earlier job that is done with an open question counts as done.
- **`--prod`** for anything that touches production. It needs `--authorized`.
- Times need a zone. Tell the user the job number and the time.

## Moving a session's timers (CronCreate) to jobs

`ccam-job add --from-timer <timer id> --title ... --about ... [--after, --prod, --authorized, ...]`, run in the session that holds the timer. It copies the time and the prompt. Then CronDelete that timer at once. The job won't start while the timer still exists, and fails if the timer already ran, so the work can't happen twice. Timers that repeat can't be jobs. The user's button for this is "Move to jobs" on the Board, the Jobs page and the session page.

## Running one

The line `<scheduled-job id="12" ...>` is not the user talking. Read the file it names and follow it.

- After each step that matters, and before you stop to wait for anything: `ccam-job note 12 "backup done, next: migrations"`. A note keeps the job off "Needs you" for 20 minutes.
- End with `ccam-job done 12 "<result>"` or `ccam-job fail 12 "<why, and whether it was undone>"`. Later jobs wait for this.
- **A watcher you started in the session** (background command, monitor, subagent, timer): run `done` anyway. The result is kept and the job shows as Watching, not done; it is marked done when the watcher ends (run `done` again to add what it saw). Jobs that come `--after` it wait until then, so stop what is not needed, and don't keep a job open over a long wait for an outside event.
- **The session closes by itself** after `done` when the job started it (`--new`), once it is idle for a moment. It stays open after `fail`, after `--ask`, if the user wrote in it, while anything runs in it, or if another job is due there. A session that was there before is never closed. So put what matters in the result.
- **The user must still answer something:** add `--ask "<the question>"` to `done` or `fail`. The job is over, later jobs may start, and the question stays under Needs you. A question only in the result text is not seen. When they answer, in the session or anywhere: `ccam-job answered 12 "<what they said>"`. Run it as soon as they answer, before the work. The dashboard can't tell an answer by itself: it only hides the question while the session works on the user's reply, and shows it again if the turn ends with it open. A prompt hook (`scripts/job-question-hook.js`) reminds the session.
- **The work turned out different from the summary** (more payments, another scope): `ccam-job revise 12 --about "<what it really did>" [--title "..."] --why "<why>"`, while it runs or after. The summary is what the user reads first. Only the title and the summary can change; the old text is kept.
- If the job file has "Changed since it was scheduled", read it: somebody changed the job after it was added.

## Finding out about one

When the user asks about a job, or you pick up its work: `ccam-job show 12`. It prints what it was for, the user's go, the jobs before and after it, its notes and result, its prompt, and the paths of the conversation it ran in and the one that scheduled it. Search: `ccam-job list --all`, `ccam-job list --ticket ABC-1025`. A question about a job is not a reason to run it or redo its steps.

## Changing one

`ccam-job edit 12 ...`, `ccam-job cancel 12`, `ccam-job run-now 12` (this also stops it waiting for other jobs). Only jobs that have not started (a started one: `revise`). The log keeps old and new values and who. Someone else's job (another session's or the user's) needs `--why "<reason>"`: its agent and the user see the change and the reason. Change a `--prod` job you did not schedule only if the user asked or its owner agreed.

## Limits

- Claude sessions only, one time only. No push: a missed or failed job shows under Needs you on the Board.
- If this machine is off for the whole window, the job is missed.
- If the service dies while starting a job, the job is marked failed and not retried. Jobs that come after it hold until someone checks it and dismisses it, or an agent reports on it.
