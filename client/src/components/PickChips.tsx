/**
 * @file PickChips.tsx
 * @description One named row of chips to pick a thinking effort, a Codex reasoning level or Code
 * Mode (off/on) from, with an optional "no choice" chip first.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { CLAUDE_EFFORTS } from "../lib/claudeModels";

const label = (id: string) => (id === "xhigh" ? "xHigh" : id.charAt(0).toUpperCase() + id.slice(1));

/** The chips; `none` is the label of the chip that picks the empty value. */
export function PickChips({
  kind,
  ids: given,
  value,
  onPick,
  none,
  disabled = false,
}: {
  kind: "Effort" | "Reasoning" | "Code Mode";
  /** The choices, when not Claude's effort levels or off/on (Codex's levels for a model). */
  ids?: readonly string[];
  value: string;
  onPick: (id: string) => void;
  none?: string;
  disabled?: boolean;
}) {
  const ids: readonly string[] = given ?? (kind === "Effort" ? CLAUDE_EFFORTS : ["off", "on"]);
  const items: Array<[string, string]> = ids.map((id) => [id, label(id)]);
  if (none) items.unshift(["", none]);
  return (
    <div role="group" aria-label={kind} className="space-y-1.5">
      <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">{kind}</div>
      <div className="flex flex-wrap gap-1.5">
        {items.map(([id, text]) => (
          <button
            key={id}
            type="button"
            aria-pressed={value === id}
            disabled={disabled}
            onClick={() => onPick(id)}
            className={`rounded-full border px-3 py-1.5 text-sm disabled:opacity-40 ${
              value === id
                ? "border-accent bg-accent/15 text-gray-100"
                : "border-border bg-surface-1 text-gray-300"
            }`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
