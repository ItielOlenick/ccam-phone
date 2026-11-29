/**
 * @file claude-models.js
 * @description The Claude models the dashboard offers: the newest of each family by Claude Code's
 * alias (opus, fable, sonnet, haiku), and the older versions Claude Code lists under "More models"
 * in `/model`, by their full id (also valid for --model). The same list is in
 * `client/src/lib/claudeModels.ts`. Taken from Claude Code 2.1.332's `/model` list on 2026-11-29.
 * Only the newest of each family can run Code Mode (Claude refuses it below 5.5 and Fable 5.2).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

/** id: what --model takes; label: the name `/model` shows for it. */
const MODELS = [
  { id: "opus", label: "Opus 5.5", full: "claude-opus-5-5", latest: true },
  { id: "fable", label: "Fable 5.2", full: "claude-fable-5-2", latest: true },
  { id: "sonnet", label: "Sonnet 5.5", full: "claude-sonnet-5-5", latest: true },
  { id: "haiku", label: "Haiku 5.5", full: "claude-haiku-5-5", latest: true },
  { id: "claude-opus-5", label: "Opus 5" },
  { id: "claude-opus-4-8", label: "Opus 4.8" },
  { id: "claude-opus-4-7", label: "Opus 4.7" },
  { id: "claude-opus-4-6", label: "Opus 4.6" },
  { id: "claude-fable-5-1", label: "Fable 5.1" },
  { id: "claude-fable-5", label: "Fable 5" },
  { id: "claude-sonnet-5", label: "Sonnet 5" },
  { id: "claude-sonnet-4-6", label: "Sonnet 4.6" },
  { id: "claude-haiku-4-5", label: "Haiku 4.5" },
];

const CLAUDE_MODELS = MODELS.map((m) => m.id);

/** The entry for an id, or undefined. */
function modelInfo(id) {
  return MODELS.find((m) => m.id === id);
}

/** Whether a model (or "" = Claude's default, which is a newest one) can run Code Mode. */
function codeModeAllowed(id) {
  return !id || modelInfo(id)?.latest === true;
}

module.exports = { MODELS, CLAUDE_MODELS, modelInfo, codeModeAllowed };
