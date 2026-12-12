/**
 * @file TaskDefaults.tsx
 * @description Settings card for the dashboard's own defaults for a new task: Claude's model,
 * thinking effort and Code Mode, and Codex's model and reasoning level. New task starts from them
 * and scheduled jobs that start a new session use them (server `routes/defaults.js`). They do not
 * change Claude's own default in ~/.claude/settings.json or Codex's in its config.toml, so
 * "Claude's default" and "Codex's default" keep meaning those.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useState } from "react";
import { api, type CcamDefaults } from "../lib/api";
import { PickChips } from "./PickChips";
import { ModelPicker } from "./ModelPicker";
import { codeModeAllowed } from "../lib/claudeModels";
import { CodexModelPicker } from "./CodexModelPicker";
import { useCodexCatalog } from "../lib/codexModels";

export function TaskDefaults() {
  const [d, setD] = useState<CcamDefaults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const catalog = useCodexCatalog();
  useEffect(() => {
    api.defaults
      .get()
      .then(setD)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  const save = async (patch: Partial<CcamDefaults>) => {
    if (!d) return;
    setD({ ...d, ...patch });
    setError(null);
    setSaved(false);
    try {
      setD(await api.defaults.set(patch));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      api.defaults
        .get()
        .then(setD)
        .catch(() => {});
    }
  };
  return (
    <section
      aria-label="Defaults for new tasks"
      className="space-y-3 rounded-xl border border-border bg-surface-1 p-4"
    >
      <div>
        <h2 className="text-sm font-semibold text-gray-100">Defaults for new tasks</h2>
        <p className="text-xs text-gray-500">
          New task starts with these, and so do scheduled jobs that start a new session.
          &quot;Claude&apos;s default&quot; is the one in ~/.claude/settings.json,
          &quot;Codex&apos;s default&quot; the one in ~/.codex/config.toml.
        </p>
      </div>
      {d && (
        <div className="space-y-3">
          <ModelPicker
            value={d.model}
            onPick={(model) =>
              void save(codeModeAllowed(model) ? { model } : { model, codeMode: false })
            }
            none="Claude's default"
          />
          <PickChips
            kind="Effort"
            value={d.effort}
            onPick={(effort) => void save({ effort })}
            none="Claude's default"
          />
          <PickChips
            kind="Code Mode"
            value={d.codeMode ? "on" : "off"}
            onPick={(v) => void save({ codeMode: v === "on" })}
            disabled={!codeModeAllowed(d.model)}
          />
          <p className="text-xs text-gray-500">
            Code Mode (experimental): Claude writes and runs JavaScript that calls its tools. A chat
            keeps the mode it started with. It runs only on the newest models.
          </p>
          <div className="border-t border-border pt-3 text-xs font-semibold text-gray-300">
            Codex
          </div>
          <CodexModelPicker
            catalog={catalog}
            model={d.codexModel ?? ""}
            effort={d.codexEffort ?? ""}
            onPick={(p) => void save({ codexModel: p.model, codexEffort: p.effort })}
            none="Codex's default"
          />
        </div>
      )}
      {saved && <div className="text-xs text-emerald-400">Saved.</div>}
      {error && <div className="text-xs text-red-400">{error}</div>}
    </section>
  );
}
