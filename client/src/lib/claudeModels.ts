/**
 * @file claudeModels.ts
 * @description The Claude models the dashboard offers (the same list as
 * `server/lib/claude-models.js`): the newest of each family by Claude Code's alias, and the older
 * versions under "More models" by their full id. Also the thinking effort levels.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

export interface ClaudeModel {
  /** What --model takes: an alias for the newest of a family, a full id for an older one. */
  id: string;
  family: "Opus" | "Fable" | "Sonnet" | "Haiku";
  version: string;
  /** The newest of its family; only these run Code Mode. */
  latest: boolean;
  /** The full id Claude records on a reply for this model. */
  full: string;
  /** One line on what it is for (newest only). */
  hint?: string;
}

const m = (
  id: string,
  family: ClaudeModel["family"],
  version: string,
  full: string,
  hint?: string
): ClaudeModel => ({ id, family, version, latest: Boolean(hint), full, hint });

export const MODELS: readonly ClaudeModel[] = [
  m("opus", "Opus", "5.5", "claude-opus-5-5", "Everyday and complex work"),
  m("fable", "Fable", "5.2", "claude-fable-5-2", "Hardest, longest tasks"),
  m("sonnet", "Sonnet", "5.5", "claude-sonnet-5-5", "Efficient, simpler tasks"),
  m("haiku", "Haiku", "5.5", "claude-haiku-5-5", "Fastest answers"),
  m("claude-opus-5", "Opus", "5", "claude-opus-5"),
  m("claude-opus-4-8", "Opus", "4.8", "claude-opus-4-8"),
  m("claude-opus-4-7", "Opus", "4.7", "claude-opus-4-7"),
  m("claude-opus-4-6", "Opus", "4.6", "claude-opus-4-6"),
  m("claude-fable-5-1", "Fable", "5.1", "claude-fable-5-1"),
  m("claude-fable-5", "Fable", "5", "claude-fable-5"),
  m("claude-sonnet-5", "Sonnet", "5", "claude-sonnet-5"),
  m("claude-sonnet-4-6", "Sonnet", "4.6", "claude-sonnet-4-6"),
  m("claude-haiku-4-5", "Haiku", "4.5", "claude-haiku-4-5"),
];

export const CLAUDE_MODELS = MODELS.map((x) => x.id);
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export function modelInfo(id: string | null | undefined): ClaudeModel | undefined {
  return MODELS.find((x) => x.id === id);
}

/** "Opus 5.5" for "opus", the id itself when unknown. */
export function modelLabel(id: string): string {
  const info = modelInfo(id);
  return info ? `${info.family} ${info.version}` : id;
}

/** Whether Code Mode can run on it ("" = Claude's default, a newest model). */
export function codeModeAllowed(id: string): boolean {
  return !id || modelInfo(id)?.latest === true;
}

/**
 * The dashboard id of a recorded model ("claude-opus-5-5" is "opus", "claude-sonnet-5" stays),
 * or "" when it is not one the dashboard offers.
 */
export function claudeModelOf(model: string | null | undefined): string {
  const raw = (model ?? "")
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "")
    .replace(/-\d{8}$/, "");
  return MODELS.find((x) => x.full === raw || x.id === raw)?.id ?? "";
}
