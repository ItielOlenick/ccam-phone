# This fork: driving agents from a phone

This is a fork of [Claude-Code-Agent-Monitor](https://github.com/hoangsonww/Claude-Code-Agent-Monitor)
(MIT), branched from v2.4.6. Upstream watches agent sessions. This fork adds acting on them, mainly
from a phone: start a task, answer an agent's question, reply to it, schedule work for later.

It was built for one Linux machine reached over a private network (Tailscale). It is shared as is.
Expect rough edges outside that setup.

## What it adds

- **Lean mode**: a short menu (Board, New task, Jobs, Sessions, Settings) and a phone layout. The
  Board groups sessions into Needs you, Working, Done today and Idle. Upstream's pages are hidden,
  not removed.
- **Agents in tmux**: New task and "continue this session" start Claude Code or Codex in a window of
  a tmux session named `tasks`, so they survive a dashboard restart and can be opened in a terminal.
- **Reply and answer from the session page**: type to a live agent, attach files, and answer
  AskUserQuestion, permission and folder-trust prompts as buttons.
- **Push when an agent needs you**, sent by the server, switched per device with the bell.
- **Scheduled jobs** (`ccam-job`): start a prompt in a session at a set time, once. See
  [SCHEDULED-JOBS.md](./SCHEDULED-JOBS.md).
- **Model, effort and Code Mode pickers** for new tasks and live chats.
- **Listen**: read an agent's reply aloud with ElevenLabs (optional, needs your own key).
- **Drafts and an outbox**, so a message typed on a bad connection is kept and sent once.
- **Works on a slow or dropped connection**: the Board, session headers and the newest part of each
  chat are saved in the browser (IndexedDB) and shown at once; a reopened chat fetches only new
  lines. Pages say "No connection · may be behind" instead of failing, and the installed app opens
  from its saved shell when the network doesn't answer within 2.5 s.

## Read this before running it

- Agents are started with `claude --dangerously-skip-permissions` and `codex --yolo`. They run
  commands without asking. Run this only on a machine and in folders where that is acceptable.
- The dashboard can type into your terminal sessions. Keep it bound to `127.0.0.1`, keep the token
  on, and reach it only over a private network. Do not expose it to the internet.
- Linux with tmux is the only setup it has run on. Finding a session's tmux pane reads `/proc`.
- Scheduled job times are shown in a home zone (this machine's by default) and in US Eastern. A
  time you enter may name any IANA zone or UTC offset.

## Setup

Follow upstream's setup first (`npm run setup`, `npm run build`, `npm start`). Then:

Server environment:

| Variable | What it does |
| --- | --- |
| `DASHBOARD_TOKEN_FILE` | File holding the access token (default `~/.config/ccam/dashboard-token`). |
| `DASHBOARD_ALLOWED_HOSTS` | Host names the dashboard is reached at, e.g. your `tailscale serve` name. |
| `CCAM_REPOS_DIR` | Folder whose sub-folders are offered as projects on New task. |
| `CCAM_PUSH_NEEDS_YOU=1` | Send a push when an agent asks, needs approval or ends its turn. |
| `CCAM_TMUX_SESSION` | Name of the tmux session for dashboard-started agents (default `tasks`). |
| `CCAM_HOME_ZONE`, `CCAM_HOME_ZONE_LABEL` | Zone job times are shown in, as an IANA name, and its short name (default: this machine's zone, "local"). |
| `CCAM_TMUX_RESTORE` | Optional command run with `restore` when a job is due and no tmux server is up. |
| `CCAM_TMUX_STATE_FILE` | Optional JSON snapshot of tmux panes and their agents, used to find a Codex session's pane. |
| `CCAM_JOBS_DIR` | Where job prompt files are kept (default `~/.local/share/ccam/jobs`). |
| `CCAM_JOBS_GUIDE` | Path of the jobs guide agents are pointed to (default `docs/SCHEDULED-JOBS.md`). |
| `CCAM_SPEECH_KEY_FILE` | File holding an ElevenLabs key (default `~/.config/ccam/elevenlabs-key`). Without it Listen is off. |
| `CCAM_SPEECH_MONTHLY_CREDITS` | Monthly limit for Listen. |
| `CCAM_PRESENCE_FILE` | Optional file that records when a person last used the dashboard, for a time tracker of your own. Unset = off. |

Client build (`client/.env.production.local`, then `npm run build`):

| Variable | What it does |
| --- | --- |
| `VITE_CCAM_LEAN=1` | Turn lean mode on. Without it you get upstream's interface. |
| `VITE_CCAM_TICKET_URL` | Link for a job's ticket, with `{ticket}` in it, e.g. `https://linear.app/your-workspace/issue/{ticket}`. |
| `VITE_CCAM_HOME_ZONE`, `VITE_CCAM_HOME_ZONE_LABEL` | Same as the server's home zone, for the pages (default: the browser's zone, "local"). |
| `VITE_CCAM_DEFAULT_REPO` | Folder name picked first on New task, e.g. `my-app`. |
| `VITE_CCAM_QUICK_TASK` | One shortcut button on New task for that folder, as `Label\|prompt`. |

## How tmux is used

tmux is the only way the dashboard reaches an agent, and it needs no setup beyond being installed
(`tmux` on the `PATH`, or `CCAM_TMUX_BIN`).

- **Agents the dashboard starts** go in a tmux session named `tasks`, one window each. The session
  and the tmux server are created on the first New task if they are not there. Open them in a
  terminal with `tmux attach -t tasks`.
- **Agents you start yourself** work too, as long as you start them inside tmux, in any session:
  run `tmux`, then `claude` or `codex` in a pane. The dashboard finds the pane from the agent's
  process and can then type replies and answer its prompts.
- **Agents outside tmux** show up and can be read, but not typed to. Once such a session has ended,
  "Continue this session" on its page reopens it in a `tasks` window.
- **Restarts**: with systemd, the tmux server is started in its own scope (`systemd-run --user`),
  so restarting the dashboard does not stop the agents. Set `CCAM_NO_SYSTEMD_SCOPE=1` to skip that.
- **Reboots**: tmux does not come back by itself. If you use a save-and-restore tool, name it in
  `CCAM_TMUX_RESTORE` so a scheduled job can bring the windows back before it runs.

Pair a phone by opening `https://<your host>/#token=<dashboard token>` once. The token is saved in
that browser.

To use `ccam-job` from any folder, put a wrapper on your `PATH` that runs `node <repo>/bin/ccam-job.js "$@"`.
