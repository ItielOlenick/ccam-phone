/**
 * @file ModelPicker.tsx
 * @description Picks a Claude model: one card per family for its newest version (name, version,
 * what it is for), an optional "no choice" pill, and the older versions folded underneath, one row
 * of version chips per family. `latestOnly` hides the older versions (a Code Mode chat).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useState } from "react";
import { Check, ChevronRight } from "lucide-react";
import { MODELS, modelInfo, modelLabel } from "../lib/claudeModels";

const FAMILIES = ["Opus", "Fable", "Sonnet", "Haiku"] as const;

export function ModelPicker({
  value,
  onPick,
  none,
  disabled = false,
  latestOnly = false,
}: {
  value: string;
  onPick: (id: string) => void;
  /** Label of the pill that picks the empty value ("Default"); no pill when not given. */
  none?: string;
  disabled?: boolean;
  latestOnly?: boolean;
}) {
  const picked = modelInfo(value);
  const pickedOlder = picked !== undefined && !picked.latest;
  const [open, setOpen] = useState(pickedOlder);
  const showOlder = !latestOnly && (open || pickedOlder);
  const latest = MODELS.filter((x) => x.latest);
  const older = MODELS.filter((x) => !x.latest);

  return (
    <div role="group" aria-label="Model" className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">Model</div>
        {none && (
          <button
            type="button"
            aria-pressed={value === ""}
            disabled={disabled}
            onClick={() => onPick("")}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs disabled:opacity-40 ${
              value === ""
                ? "border-accent bg-accent/15 text-gray-100"
                : "border-border text-gray-400"
            }`}
          >
            {value === "" && <Check className="h-3 w-3" />}
            {none}
          </button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {latest.map((x) => {
          const on = value === x.id;
          return (
            <button
              key={x.id}
              type="button"
              aria-pressed={on}
              aria-label={x.family}
              title={`${x.family} ${x.version}: ${x.hint}`}
              disabled={disabled}
              onClick={() => onPick(x.id)}
              className={`relative rounded-lg border px-2.5 py-2 text-left disabled:opacity-40 ${
                on ? "border-accent bg-accent/15" : "border-border bg-surface-1"
              }`}
            >
              <div className="flex items-baseline gap-1.5">
                <span className="text-sm font-semibold text-gray-100">{x.family}</span>
                <span className="text-xs text-gray-400">{x.version}</span>
                {on && <Check className="ml-auto h-3.5 w-3.5 self-center text-accent" />}
              </div>
              <div className="truncate text-[11px] text-gray-500">{x.hint}</div>
            </button>
          );
        })}
      </div>
      {!latestOnly && (
        <button
          type="button"
          aria-expanded={showOlder}
          disabled={pickedOlder}
          onClick={() => setOpen((o) => !o)}
          className="inline-flex items-center gap-1 pt-0.5 text-xs text-gray-400"
        >
          <ChevronRight
            className={`h-3 w-3 transition-transform ${showOlder ? "rotate-90" : ""}`}
          />
          {pickedOlder ? `Older version: ${modelLabel(value)}` : `Older versions (${older.length})`}
        </button>
      )}
      {showOlder && (
        <div className="space-y-1 rounded-lg border border-border/60 bg-surface-1/50 p-2">
          {FAMILIES.map((family) => {
            const list = older.filter((x) => x.family === family);
            if (list.length === 0) return null;
            return (
              <div key={family} className="flex items-center gap-2">
                <span className="w-14 shrink-0 text-xs text-gray-500">{family}</span>
                <div className="flex flex-wrap gap-1">
                  {list.map((x) => {
                    const on = value === x.id;
                    return (
                      <button
                        key={x.id}
                        type="button"
                        aria-pressed={on}
                        aria-label={`${x.family} ${x.version}`}
                        disabled={disabled}
                        onClick={() => onPick(x.id)}
                        className={`min-w-[2.75rem] rounded-full border px-2.5 py-1 text-xs disabled:opacity-40 ${
                          on
                            ? "border-accent bg-accent/15 text-gray-100"
                            : "border-border bg-surface-1 text-gray-300"
                        }`}
                      >
                        {x.version}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
