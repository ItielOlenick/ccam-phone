/**
 * @file terminal.js
 * @description HTTP routes for answering sessions that run in a tmux pane (see
 * `lib/tmux-bridge.js`): read the pane's screen and type text or named keys into it.
 *   GET  /api/terminal/starting          -> { windows } task windows whose agent has not begun
 *   GET  /api/terminal/:sessionId        -> { pane, screen, state, sessionId? } or 404 when not in
 *                                        tmux; state is "starting", "running", or (only with
 *                                        ?start=1) "exited"; sessionId is the Codex thread a
 *                                        window key (window-N) runs, once Codex opened it
 *   POST /api/terminal/:sessionId/send   { text?, submit?, keys?, sendId? } -> { ok, screen }; a
 *                                        repeat with the same sendId is not typed again
 *   POST /api/terminal/:sessionId/end    { provider? } -> { ok } (Esc, /exit or /quit; closes
 *                                        the window when it is in the "tasks" session)
 *   POST /api/terminal/upload?name=<file> raw body (max 25 MB) -> { path } saved under
 *                                        ~/.local/share/ccam/uploads/<date>/ for the agent to read
 *   POST /api/terminal/spawn             { provider?, cwd, prompt?, resumeSessionId?, model?, effort?, codeMode? }
 *                                        (model/effort: Claude's, or for Codex a slug and level
 *                                        from /codex-models; codeMode is Claude only)
 *                                        -> { pane, sessionId, key, ready } (new agent in a tmux
 *                                        window; ready is false while it waits at a start-up
 *                                        question, and `key` is then the id to ask about it)
 *   GET  /api/terminal/:sessionId/code-mode -> { codeMode: true|false|null } (Claude only: whether
 *                                        the chat started in Code Mode; null = no transcript yet)
 *   GET  /api/terminal/:sessionId/effort -> { effort } (Claude only: the one it last used, or "")
 *   POST /api/terminal/:sessionId/model  { model } or { effort } -> { ok, message } (Claude:
 *                                        switch this session's model or thinking effort, see
 *                                        `lib/model-switch.js`; 409 when it is not idle), or
 *                                        { provider: "codex", model?, effort? } for Codex (both
 *                                        in one go, `lib/codex-model-switch.js`)
 *   GET  /api/terminal/codex-models      -> { models, defaults } Codex's /model list and the
 *                                        user's default model and level (`lib/codex-models.js`)
 *   GET  /api/terminal/:sessionId/codex-settings -> { model, effort, live } a Codex session's
 *                                        current model and level (live: read off its screen)
 *   POST /api/terminal/presence          { sessionId? } -> { ok } (the page saw a tap, scroll or
 *                                        key; see `lib/presence-mark.js`)
 * Typing into a pane acts with the session's full permissions, so these routes sit behind the
 * dashboard token like every /api route and reject browser requests from origins that are not
 * loopback or listed in DASHBOARD_ALLOWED_HOSTS.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const express = require("express");
const { Router } = express;
const os = require("node:os");
const bridge = require("../lib/tmux-bridge");
const presence = require("../lib/presence-mark");
const starting = require("../lib/starting-tasks");
const models = require("../lib/model-switch");
const codexModels = require("../lib/codex-models");
const codexSwitch = require("../lib/codex-model-switch");
const codexLive = require("../lib/codex-live");
const { codeModeAllowed } = require("../lib/claude-models");
const codeModes = require("../lib/code-mode");
const { once } = require("../lib/send-once");
const { sessionKnown } = starting;
const fs = require("node:fs");
const path = require("node:path");
const { originGuard } = require("../lib/origin-guard");

const router = Router();

router.use(originGuard);

/** Where files from the phone are saved (CCAM_UPLOAD_DIR overrides). */
const UPLOAD_DIR =
  process.env.CCAM_UPLOAD_DIR || path.join(os.homedir(), ".local/share/ccam/uploads");

router.post(
  "/upload",
  express.raw({ type: () => true, limit: "25mb" }),
  (req, res) => {
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0)
      return res.status(400).json({ error: { code: "EEMPTY", message: "empty file" } });
    // Keep a readable, safe file name: letters, digits, dot, dash, underscore.
    const raw = path.basename(String(req.query.name || "file"));
    const safe =
      raw
        .replace(/[^A-Za-z0-9._-]+/g, "_")
        .replace(/^\.+/, "")
        .slice(0, 80) || "file";
    const now = new Date();
    const dir = path.join(UPLOAD_DIR, now.toISOString().slice(0, 10));
    const stamp = now.toISOString().slice(11, 19).replace(/:/g, "");
    const file = path.join(dir, `${stamp}-${Math.random().toString(36).slice(2, 6)}-${safe}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, body, { flag: "wx" });
      presence.mark(null, "upload");
      res.json({ path: file });
    } catch (err) {
      res.status(500).json({ error: { code: "EUPLOAD", message: err.message } });
    }
  },
  // Too large (express.raw limit) or unreadable body.
  // eslint-disable-next-line no-unused-vars
  (err, _req, res, _next) =>
    res.status(err.status === 413 ? 413 : 400).json({
      error: { code: "EUPLOAD", message: err.status === 413 ? "file over 25 MB" : err.message },
    })
);

router.post("/spawn", async (req, res) => {
  const body = req.body || {};
  const provider = body.provider === "codex" ? "codex" : "claude";
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  const resumeSessionId = typeof body.resumeSessionId === "string" ? body.resumeSessionId : "";
  const cwd = typeof body.cwd === "string" ? body.cwd : "";
  const model = typeof body.model === "string" ? body.model : "";
  const effort = typeof body.effort === "string" ? body.effort : "";
  if (provider === "codex") {
    const bad = codexModels.validCodexChoice(model, effort);
    if (bad)
      return res
        .status(400)
        .json({ error: { code: /level/.test(bad) ? "EBADEFFORT" : "EBADMODEL", message: bad } });
  } else {
    if (model && !models.CLAUDE_MODELS.includes(model))
      return res.status(400).json({ error: { code: "EBADMODEL", message: "unknown model" } });
    if (effort && !models.CLAUDE_EFFORTS.includes(effort))
      return res
        .status(400)
        .json({ error: { code: "EBADEFFORT", message: "unknown effort level" } });
  }
  if (body.codeMode !== undefined && typeof body.codeMode !== "boolean")
    return res
      .status(400)
      .json({ error: { code: "EBADCODEMODE", message: "codeMode must be true or false" } });
  const codeMode = provider === "claude" && body.codeMode === true;
  if (codeMode && !codeModeAllowed(model))
    return res.status(400).json({
      error: { code: "EBADCODEMODE", message: "Code Mode needs the newest model of a family" },
    });
  if (!prompt && !resumeSessionId)
    return res.status(400).json({ error: { code: "EEMPTY", message: "prompt required" } });
  let dir;
  try {
    if (!path.isAbsolute(cwd)) throw new Error();
    dir = fs.realpathSync(cwd);
    if (!fs.statSync(dir).isDirectory()) throw new Error();
  } catch {
    return res.status(400).json({ error: { code: "EBADCWD", message: "folder not found" } });
  }
  if (resumeSessionId && (await bridge.findPane(resumeSessionId)))
    return res
      .status(409)
      .json({ error: { code: "ELIVE", message: "this session is already running in tmux" } });
  try {
    const out = await bridge.spawnAgent({
      provider,
      cwd: dir,
      prompt,
      resumeSessionId,
      model,
      effort,
      codeMode,
    });
    presence.mark(out.sessionId || resumeSessionId, "spawn");
    // Wait (up to 8 s) for the agent to begin and its session to be recorded, so its page has
    // something to show. A new Codex task has no session id up front: it is the thread Codex
    // opens in that window. If it doesn't show in time, the task only has to have begun.
    let ready = false;
    let window;
    for (let i = 0; !ready && i < 16; i++) {
      await new Promise((r) => setTimeout(r, 500));
      window = (await bridge.taskWindows()).find((w) => w.pane === out.pane);
      if (window && window.phase !== "agent") continue;
      if (!out.sessionId && provider === "codex" && window)
        out.sessionId = await bridge.codexSessionOf(out.pane);
      // No window left: a Codex task that already ended, or one that failed to start.
      ready = out.sessionId ? sessionKnown(out.sessionId) && Boolean(window) : false;
    }
    if (!ready && !out.sessionId) ready = Boolean(window && window.phase === "agent");
    res.json({ ...out, ready });
  } catch (err) {
    const status =
      err.code === "ELIVE"
        ? 409
        : ["ETOOLONG", "EBADID", "EBADPROVIDER"].includes(err.code)
          ? 400
          : 500;
    res.status(status).json({ error: { code: err.code || "ETMUX", message: err.message } });
  }
});

router.post("/presence", (req, res) => {
  const body = req.body || {};
  res.json({ ok: presence.mark(body.sessionId, "ui") });
});

/** The models Codex offers in /model, with their levels, and the user's Codex defaults. */
router.get("/codex-models", (_req, res) => {
  res.json({ models: codexModels.codexModels(), defaults: codexModels.codexDefaults() });
});

/** Windows whose agent has not begun: in the shell's start-up, or not recorded yet. */
router.get("/starting", async (_req, res) => {
  try {
    const windows = (await starting.list()).map(({ key, prompt, cwd }) => ({
      key,
      prompt: prompt.slice(0, 300),
      cwd,
    }));
    res.json({ windows });
  } catch (err) {
    res.status(500).json({ error: { code: "ETMUX", message: err.message } });
  }
});

router.get("/:sessionId", async (req, res) => {
  const at = await bridge.windowState(req.params.sessionId);
  // A window left open by a failed agent is only shown to the page that started it.
  if (!at || (at.state === "exited" && req.query.start !== "1"))
    return res.status(404).json({ error: { code: "ENOTMUX", message: "not running in tmux" } });
  const { pane, state } = at;
  try {
    const screen = await bridge.capture(pane, Number(req.query.lines) || 80);
    // The AskUserQuestion call it waits on, from the hook (null when none is known).
    const question = require("../lib/pending-questions").get(req.params.sessionId);
    // A new Codex task is asked about by its window key until its thread is known.
    const sessionId = /^window-/.test(req.params.sessionId)
      ? await bridge.codexSessionOf(pane)
      : undefined;
    res.json({ pane, screen, state, question, ...(sessionId ? { sessionId } : {}) });
  } catch (err) {
    res.status(500).json({ error: { code: "ETMUX", message: err.message } });
  }
});

/** The session's window while something runs in it (not one a failed agent left open), or null. */
async function liveWindow(key) {
  const at = await bridge.windowState(key);
  return at && at.state !== "exited" ? at : null;
}

router.post("/:sessionId/end", async (req, res) => {
  const at = await liveWindow(req.params.sessionId);
  if (!at)
    return res.status(404).json({ error: { code: "ENOTMUX", message: "not running in tmux" } });
  try {
    const provider = (req.body || {}).provider === "codex" ? "codex" : "claude";
    presence.mark(req.params.sessionId, "end");
    if (at.state === "starting") {
      await bridge.closeWindow(at.pane);
      return res.json({ ok: true });
    }
    const ended = await bridge.endAgent(at.pane, provider);
    if (!ended)
      return res
        .status(504)
        .json({ error: { code: "ETIMEOUT", message: "the agent did not exit; check its screen" } });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: { code: err.code || "ETMUX", message: err.message } });
  }
});

router.get("/:sessionId/code-mode", (req, res) => {
  res.json({ codeMode: codeModes.sessionCodeMode(req.params.sessionId) });
});

router.get("/:sessionId/effort", (req, res) => {
  res.json({ effort: models.currentEffort(req.params.sessionId) });
});

/**
 * A Codex session's model and level: off its live screen's status line (a switch shows there at
 * once; the rollout only records it with the next turn), else the rollout's last turn.
 */
router.get("/:sessionId/codex-settings", async (req, res) => {
  const id = req.params.sessionId;
  const saved = codexLive.currentSettings(id);
  const at = await liveWindow(id).catch(() => null);
  if (at && at.state === "running") {
    const line = codexSwitch.readStatusLine(await bridge.capture(at.pane, 0).catch(() => ""));
    if (line) {
      const known = codexModels
        .codexModels()
        .find((m) => m.label.toLowerCase() === line.label.toLowerCase());
      return res.json({ model: known?.id || saved.model, effort: line.effort, live: true });
    }
    // At Max and Ultra the status line shows a banner for a while: the switch made here, if
    // no turn recorded a model since.
    const switched = codexSwitch.switchedSince(id, saved.at);
    if (switched) return res.json({ ...switched, live: true });
  }
  res.json({ model: saved.model, effort: saved.effort, live: false });
});

router.post("/:sessionId/model", async (req, res) => {
  const at = await liveWindow(req.params.sessionId);
  if (!at)
    return res.status(404).json({ error: { code: "ENOTMUX", message: "not running in tmux" } });
  const { model, effort, provider } = req.body || {};
  try {
    presence.mark(req.params.sessionId, "send");
    const message =
      provider === "codex"
        ? await codexSwitch.switchCodex(req.params.sessionId, at.pane, {
            model: model ? String(model) : "",
            effort: effort ? String(effort) : "",
          })
        : effort
          ? await models.switchEffort(req.params.sessionId, at.pane, String(effort))
          : await models.switchModel(req.params.sessionId, at.pane, String(model || ""));
    res.json({ ok: true, message });
  } catch (err) {
    const status = { EBADMODEL: 400, EBADEFFORT: 400, ENOTREADY: 409 }[err.code] || 500;
    res.status(status).json({ error: { code: err.code || "ETMUX", message: err.message } });
  }
});

router.post("/:sessionId/send", async (req, res) => {
  const at = await liveWindow(req.params.sessionId);
  if (!at)
    return res.status(404).json({ error: { code: "ENOTMUX", message: "not running in tmux" } });
  const body = req.body || {};
  const keys = Array.isArray(body.keys) ? body.keys.map(String) : [];
  const text = typeof body.text === "string" ? body.text : undefined;
  if (!text && keys.length === 0)
    return res.status(400).json({ error: { code: "EEMPTY", message: "text or keys required" } });
  // A message would be read as the answer to whatever the shell is asking.
  if (text && at.state === "starting")
    return res.status(409).json({
      error: { code: "ESTARTING", message: "the agent has not started yet; use the keys" },
    });
  const sendId = typeof body.sendId === "string" ? body.sendId.slice(0, 100) : "";
  try {
    await once(sendId && `${req.params.sessionId}:${sendId}`, async () => {
      await bridge.send(at.pane, { text, submit: body.submit !== false, keys });
      presence.mark(req.params.sessionId, "send");
    });
    await new Promise((r) => setTimeout(r, 300));
    // It is typed by now: a screen that can't be read must not look like a failed send.
    const screen = await bridge.capture(at.pane).catch(() => "");
    res.json({ ok: true, screen });
  } catch (err) {
    const status = err.code === "EBADKEY" || err.code === "ETOOLONG" ? 400 : 500;
    res.status(status).json({ error: { code: err.code || "ETMUX", message: err.message } });
  }
});

module.exports = router;
