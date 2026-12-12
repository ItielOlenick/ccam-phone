/**
 * @file codexModels.ts
 * @description The Codex models and reasoning levels the dashboard offers, fetched once per page
 * load from the list Codex keeps (server `lib/codex-models.js`), and how a level is labelled.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useState } from "react";
import { api, type CodexModel } from "./api";

export interface CodexCatalog {
  models: CodexModel[];
  /** The user's Codex defaults from its config.toml (null when not set). */
  defaults: { model: string | null; effort: string | null };
}

/** Every level Codex knows, lowest first. */
export const CODEX_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

let cached: Promise<CodexCatalog> | null = null;

/** The catalog, fetched once; a failed fetch is tried again on the next call. */
export function loadCodexCatalog(): Promise<CodexCatalog> {
  cached ??= Promise.resolve()
    .then(() => api.terminal.codexModels())
    .catch((err) => {
      cached = null;
      throw err;
    });
  return cached;
}

/**
 * The catalog for a component, or null until it has loaded (or when it can't be). Nothing is
 * fetched while `enabled` is false (a Claude chat, Claude picked on New task).
 */
export function useCodexCatalog(enabled = true): CodexCatalog | null {
  const [catalog, setCatalog] = useState<CodexCatalog | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let stale = false;
    loadCodexCatalog()
      .then((c) => !stale && setCatalog(c))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [enabled]);
  return catalog;
}

/** The levels a model takes ("" = the user's default model), all levels when unknown. */
export function codexEffortsFor(catalog: CodexCatalog | null, model: string): string[] {
  const id = model || catalog?.defaults.model || "";
  return catalog?.models.find((m) => m.id === id)?.efforts ?? CODEX_EFFORTS;
}

/** "GPT-6.1-Sol" for "gpt-6.1-sol"; the slug itself when unknown. */
export function codexModelLabel(catalog: CodexCatalog | null, id: string): string {
  return catalog?.models.find((m) => m.id === id)?.label ?? id;
}
