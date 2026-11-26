/**
 * @file askCard.ts
 * @description What the session page shows when an agent in tmux is asking something: the
 * question and one button per choice, each with the tmux keys that answer it.
 *
 * For Claude's AskUserQuestion the text comes from the agent's own tool input (kept by the
 * server from the PreToolUse hook): exact question, header, labels, descriptions and
 * multi-select. The screen is only used to tell which question of several is showing, to read
 * which multi-select boxes are ticked, and for the "Review your answers" step. Keys follow
 * Claude Code's behavior (checked by hand with 2.1.330 on 2026-11-21): an option's number picks
 * it (single-select, moving on to the next question) or toggles it (multi-select), the number
 * after the last option opens "Type something", and Tab moves on from a multi-select question.
 *
 * Everything else (permission and trust prompts, Codex menus, or a question the server didn't
 * see) is read off the screen with `screenMenu.ts`.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { keysFor, parseScreenMenu } from "./screenMenu";
import type { ScreenMenu } from "./screenMenu";

/** One AskUserQuestion question, as the agent sent it. */
export interface PendingQuestion {
  question: string;
  header: string;
  multiSelect: boolean;
  options: Array<{ label: string; description: string }>;
}

/** One button on the card. */
export interface CardItem {
  label: string;
  detail: string;
  /** Multi-select tick state; null for a plain choice. */
  checked: boolean | null;
  /** Opens a typed answer: `keys` only move there, the reply box sends the text. */
  freeText: boolean;
  keys: string[];
}

/** The card: an optional title (header, "2 of 3"), the question lines and the choices. */
export interface AskCard {
  title: string;
  question: string[];
  items: CardItem[];
  multi: boolean;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** A card from a menu read off the screen. */
function fromScreen(menu: ScreenMenu): AskCard {
  return {
    title: "",
    question: menu.question,
    multi: menu.multi,
    items: menu.items.map((it, i) => ({
      label: it.freeText ? "Type my own answer…" : it.label,
      detail: it.detail,
      checked: it.checked,
      freeText: it.freeText,
      keys: keysFor(menu, i, !it.freeText),
    })),
  };
}

/** Which of the questions is on screen: the one whose text appears last, or -1. */
function shownIndex(questions: PendingQuestion[], screen: string): number {
  // Long questions wrap on screen, and Claude Code draws a "│" bar down their left side.
  const tail = norm(screen.slice(-4000).replace(/[│┃]/g, " "));
  let best = -1;
  let bestAt = -1;
  questions.forEach((q, i) => {
    const at = tail.lastIndexOf(norm(q.question).slice(0, 80));
    if (at > bestAt) {
      best = i;
      bestAt = at;
    }
  });
  return best;
}

/** Build the card, or null when nothing is being asked. */
export function buildAskCard(
  pending: PendingQuestion[] | null | undefined,
  screen: string | null
): AskCard | null {
  const menu = parseScreenMenu(screen);
  if (!pending || pending.length === 0 || !screen) return menu ? fromScreen(menu) : null;
  // The review step after the last question comes from the screen.
  if (menu && menu.items.some((it) => /^submit answers$/i.test(it.label))) return fromScreen(menu);
  const idx = shownIndex(pending, screen);
  const q = pending[idx];
  if (!q) return menu ? fromScreen(menu) : null;

  const n = q.options.length;
  const onScreen = (label: string) => menu?.items.findIndex((it) => it.label === label) ?? -1;
  const items: CardItem[] = q.options.map((o, i) => {
    const s = onScreen(o.label);
    return {
      label: o.label,
      detail: norm(o.description) === norm(o.label) ? "" : o.description,
      checked: q.multiSelect ? (s >= 0 ? menu?.items[s]?.checked === true : false) : null,
      freeText: false,
      keys: [String(i + 1)],
    };
  });
  // "Type something": in a multi-select list move there with the arrows (its number would
  // tick it); in a single-select list its number opens the text field.
  const typeAt = menu ? menu.items.findIndex((it) => it.freeText) : -1;
  items.push({
    label: "Type my own answer…",
    detail: "",
    checked: null,
    freeText: true,
    keys: q.multiSelect && menu && typeAt >= 0 ? keysFor(menu, typeAt, false) : [String(n + 1)],
  });
  if (q.multiSelect)
    items.push({
      label: idx < pending.length - 1 ? "Next question →" : "Submit",
      detail: "",
      checked: null,
      freeText: false,
      keys: ["Tab"],
    });
  const header = q.header ? q.header : "";
  return {
    title:
      pending.length > 1
        ? `${idx + 1} of ${pending.length}${header ? ` · ${header}` : ""}`
        : header,
    question: [q.question],
    items,
    multi: q.multiSelect,
  };
}
