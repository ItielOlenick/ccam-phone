/**
 * @file defaults.js
 * @description The dashboard's own defaults for a new task: Claude's model, thinking effort and
 * Code Mode, and Codex's model and reasoning level (see `lib/code-mode.js`). New task and
 * scheduled jobs that start a new session use them. Empty model/effort means Claude's own default
 * from ~/.claude/settings.json; empty codexModel/codexEffort Codex's own from its config.toml.
 *   GET /api/defaults -> { model, effort, codeMode, codexModel, codexEffort }
 *   PUT /api/defaults { model?, effort?, codeMode?, codexModel?, codexEffort? } -> the same
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const { Router } = require("express");
const codeMode = require("../lib/code-mode");

const router = Router();

router.get("/", (_req, res) => res.json(codeMode.readDefaults()));

router.put("/", (req, res) => {
  const { model, effort, codeMode: on, codexModel, codexEffort } = req.body || {};
  try {
    res.json(codeMode.writeDefaults({ model, effort, codeMode: on, codexModel, codexEffort }));
  } catch (err) {
    if (err.code && err.code.startsWith("EBAD"))
      return res.status(400).json({ error: { code: err.code, message: err.message } });
    res.status(500).json({ error: { code: "EINTERNAL", message: err.message } });
  }
});

module.exports = router;
