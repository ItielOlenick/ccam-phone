/**
 * @file CodexModelPicker.tsx
 * @description Picks a Codex model (one chip per model in Codex's own /model list, what it is
 * for in the tooltip) and a reasoning level from the ones that model takes. An optional "no
 * choice" chip in each row picks Codex's own default. A level the newly picked model doesn't take
 * is cleared.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { PickChips } from "./PickChips";
import { codexEffortsFor, type CodexCatalog } from "../lib/codexModels";

export function CodexModelPicker({
  catalog,
  model,
  effort,
  onPick,
  none,
  disabled = false,
}: {
  catalog: CodexCatalog | null;
  model: string;
  effort: string;
  onPick: (pick: { model: string; effort: string }) => void;
  /** Label of the chips that pick Codex's default; no such chip when not given. */
  none?: string;
  disabled?: boolean;
}) {
  if (!catalog) return <div className="text-xs text-gray-500">Loading Codex models…</div>;
  const levels = codexEffortsFor(catalog, model);
  const items: Array<[string, string, string]> = catalog.models.map((m) => [m.id, m.label, m.hint]);
  if (none) items.unshift(["", none, "Codex's own default (its config.toml)"]);
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Model" className="space-y-1.5">
        <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">Model</div>
        <div className="flex flex-wrap gap-1.5">
          {items.map(([id, label, hint]) => (
            <button
              key={id}
              type="button"
              aria-pressed={model === id}
              title={hint}
              disabled={disabled}
              onClick={() => {
                const takes = codexEffortsFor(catalog, id);
                onPick({ model: id, effort: takes.includes(effort) ? effort : "" });
              }}
              className={`rounded-full border px-3 py-1.5 text-sm disabled:opacity-40 ${
                model === id
                  ? "border-accent bg-accent/15 text-gray-100"
                  : "border-border bg-surface-1 text-gray-300"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <PickChips
        kind="Reasoning"
        ids={levels}
        value={effort}
        onPick={(e) => onPick({ model, effort: e })}
        none={none}
        disabled={disabled}
      />
    </div>
  );
}
