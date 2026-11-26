/**
 * @file defaults.js
 * @description The dashboard's own defaults for a new Claude task: model, thinking effort and
 * Code Mode (see `lib/code-mode.js`). New task and scheduled jobs that start a new session use
 * them. Empty model/effort means Claude's own default from ~/.claude/settings.json.
 *   GET /api/defaults -> { model, effort, codeMode }
 *   PUT /api/defaults { model?, effort?, codeMode? } -> { model, effort, codeMode }
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const { Router } = require("express");
const codeMode = require("../lib/code-mode");

const router = Router();

router.get("/", (_req, res) => res.json(codeMode.readDefaults()));

router.put("/", (req, res) => {
  const { model, effort, codeMode: on } = req.body || {};
  try {
    res.json(codeMode.writeDefaults({ model, effort, codeMode: on }));
  } catch (err) {
    if (err.code && err.code.startsWith("EBAD"))
      return res.status(400).json({ error: { code: err.code, message: err.message } });
    res.status(500).json({ error: { code: "EINTERNAL", message: err.message } });
  }
});

module.exports = router;
