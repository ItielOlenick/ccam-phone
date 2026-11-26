/**
 * @file origin-guard.js
 * @description Express middleware for routes that act with an agent's full permissions (typing into
 * a terminal, scheduling a prompt): rejects browser requests whose Origin or Referer is not loopback
 * or listed in DASHBOARD_ALLOWED_HOSTS. Requests without either header (curl, `ccam-job`) pass and
 * rely on the dashboard token.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const { isLoopbackHostname, allowedHostnames } = require("./security");

/** Reject cross-origin browser requests (same rule as Run Agent). */
function originGuard(req, res, next) {
  const raw = req.headers.origin || req.headers.referer;
  if (!raw) return next();
  try {
    const host = new URL(raw).hostname.toLowerCase();
    if (isLoopbackHostname(host) || allowedHostnames().includes(host)) return next();
  } catch {
    /* malformed */
  }
  return res
    .status(403)
    .json({ error: { code: "EBADORIGIN", message: "cross-origin requests are not allowed" } });
}

module.exports = { originGuard };
