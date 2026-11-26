/**
 * @file lean.ts
 * @description Lean mode switch for the lean build. When the client is built with
 * `VITE_CCAM_LEAN=1` (set in `client/.env.production.local`), the dashboard keeps only what
 * following and acting on agent work needs: the Board home page, Sessions, Run Agent and Settings.
 * The other pages, the mascot, the splash screen and the update banner are hidden, not removed,
 * so upstream merges stay small. Tests run without the flag and see the upstream UI.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

/** True when the lean build flag is set. */
export const LEAN: boolean = import.meta.env.VITE_CCAM_LEAN === "1";
