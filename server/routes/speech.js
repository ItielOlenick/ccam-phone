/**
 * @file speech.js
 * @description POST /api/speech { text, voice? } -> audio/mpeg: one part of an agent's reply, spoken (see
 * `lib/speech.js`). It spends paid credits, so it sits behind the dashboard token and the same
 * origin check as /api/terminal. Errors are JSON: 400 EBADTEXT or EBADVOICE, 429 EQUOTA, 503 ENOKEY, 502 ESPEECH.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const { Router } = require("express");
const { originGuard } = require("../lib/origin-guard");
const { speak } = require("../lib/speech");

const router = Router();
router.use(originGuard);

const STATUS = { EBADTEXT: 400, EBADVOICE: 400, EQUOTA: 429, ENOKEY: 503, ESPEECH: 502 };

router.post("/", async (req, res) => {
  const { text, voice } = req.body || {};
  try {
    const audio = await speak(
      typeof text === "string" ? text : "",
      voice === undefined ? undefined : String(voice)
    );
    res.set("Cache-Control", "no-store").type("audio/mpeg").send(audio);
  } catch (err) {
    res
      .status(STATUS[err.code] || 500)
      .json({ error: { code: err.code || "ESPEECH", message: err.message } });
  }
});

module.exports = router;
