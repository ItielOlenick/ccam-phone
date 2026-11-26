/**
 * @file claudeModels.ts
 * @description The Claude models the dashboard offers, by Claude Code's alias for the newest of
 * each, and its thinking effort levels (the same lists as `server/lib/model-switch.js`).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

export const CLAUDE_MODELS = ["opus", "fable", "sonnet", "haiku"] as const;
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/** The alias a recorded model id belongs to ("claude-opus-5-5" is "opus"), or "" when none. */
export function claudeModelOf(model: string | null | undefined): string {
  return CLAUDE_MODELS.find((m) => (model ?? "").toLowerCase().includes(m)) ?? "";
}
