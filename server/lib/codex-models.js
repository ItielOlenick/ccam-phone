/**
 * @file codex-models.js
 * @description The Codex models the dashboard offers, read from the list Codex itself keeps
 * (`<codex home>/models_cache.json`, refreshed by Codex): the models it shows in `/model`
 * (`visibility: "list"`, in its own order) with their reasoning levels and default level, and
 * the user's own default model and level from `config.toml`. Read again when the file changes.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { getCodexHome } = require("./codex-home");

/** Every reasoning level Codex knows, lowest first, as `-c model_reasoning_effort` takes them. */
const CODEX_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

/** How Codex's level list names each level. */
const EFFORT_LABELS = {
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
  ultra: "Ultra",
};

let cache = { key: null, models: [] };

/**
 * @returns {{ id: string, label: string, hint: string, efforts: string[],
 *   defaultEffort: string|null }[]}
 */
function codexModels() {
  const file = path.join(getCodexHome(), "models_cache.json");
  let key;
  try {
    const st = fs.statSync(file);
    key = `${file}:${st.mtimeMs}:${st.size}`;
  } catch {
    return [];
  }
  if (cache.key === key) return cache.models;
  let models = [];
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    models = (Array.isArray(data.models) ? data.models : [])
      .filter((m) => m && m.visibility === "list" && typeof m.slug === "string")
      .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
      .map((m) => ({
        id: m.slug,
        label: typeof m.display_name === "string" ? m.display_name : m.slug,
        hint: typeof m.description === "string" ? m.description : "",
        efforts: (m.supported_reasoning_levels || [])
          .map((l) => l && l.effort)
          .filter((e) => CODEX_EFFORTS.includes(e)),
        defaultEffort: CODEX_EFFORTS.includes(m.default_reasoning_level)
          ? m.default_reasoning_level
          : null,
      }));
  } catch {
    models = [];
  }
  cache = { key, models };
  return models;
}

/** A model's entry, or undefined. */
function codexModel(id) {
  return codexModels().find((m) => m.id === id);
}

/** The user's default model and level from config.toml (top-level keys only), or nulls. */
function codexDefaults() {
  const out = { model: null, effort: null };
  let text = "";
  try {
    text = fs.readFileSync(path.join(getCodexHome(), "config.toml"), "utf8");
  } catch {
    return out;
  }
  for (const line of text.split("\n")) {
    if (/^\s*\[/.test(line)) break; // a table starts: no more top-level keys
    const m = /^\s*(model|model_reasoning_effort)\s*=\s*"([^"]*)"/.exec(line);
    if (m) out[m[1] === "model" ? "model" : "effort"] = m[2];
  }
  return out;
}

/**
 * Whether a model and level may be passed to Codex. An empty value means Codex's default. A level
 * without a model must be one the default (or any listed) model takes.
 */
function validCodexChoice(model, effort) {
  if (model && !codexModel(model)) return "unknown model";
  if (effort) {
    const of = codexModel(model || codexDefaults().model || "");
    const allowed = of ? of.efforts : CODEX_EFFORTS;
    if (!allowed.includes(effort)) return "that model has no such reasoning level";
  }
  return null;
}

module.exports = {
  CODEX_EFFORTS,
  EFFORT_LABELS,
  codexModels,
  codexModel,
  codexDefaults,
  validCodexChoice,
};
