/**
 * @file screenMenu.ts
 * @description Reads a menu off an agent's terminal screen, so a question can be answered with
 * buttons instead of the raw terminal: Claude Code's AskUserQuestion (single and multi-select,
 * the "Review your answers" step), permission prompts, the folder-trust prompt, and Codex
 * approval menus. A menu is the list of items above a footer such as "Enter to select" or
 * "Esc to cancel"; the item with the cursor (❯ or ›) is the selected one.
 *
 * `keysFor` turns a tap on an item into tmux keys: arrows from the cursor to the item and Enter.
 * In a multi-select list a numbered item is toggled with its number key instead (Enter there
 * would not toggle reliably). Checked by hand against Claude Code 2.1.330 on 2026-11-21.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

/** One choice in a menu. */
export interface MenuItem {
  /** The number shown before the label, if any. */
  num: number | null;
  label: string;
  /** Indented lines under the label (a description, or the label's wrapped tail). */
  detail: string;
  /** Multi-select: whether the box is ticked; null for a plain item. */
  checked: boolean | null;
  /** The item opens a free-text answer ("Type something."). */
  freeText: boolean;
}

/** A menu found on the screen. */
export interface ScreenMenu {
  /** Lines above the items: the question and its context (for example the command to approve). */
  question: string[];
  items: MenuItem[];
  /** Index of the item with the cursor. */
  cursor: number;
  multi: boolean;
}

const FOOTER = /enter to (?:select|confirm)|esc to cancel/i;
const NUMBERED = /^(\s*)([❯›]\s*)?(\d+)\.\s+(.*\S)\s*$/;
const CURSOR = /^(\s*)([❯›]\s*)(.*\S)\s*$/;
const RULE = /^\s*[─━]{8,}\s*$/;
const DASHED = /^\s*[╌┄]{8,}\s*$/;
/** Claude Code's marker when a prompt is taller than the pane, drawn above the footer. */
const MORE = /^\s*[↑↓]\s*\d+ more lines?\s*$/;
const TABS = /^\s*←|[☐☒✔]\s*Submit|^\s*[☐☒]\s/;

/** Column where a line's text starts, after any cursor mark. */
function textCol(line: string): number {
  const m = /^(\s*)([❯›]\s*)?/.exec(line);
  return m ? m[0].length : 0;
}

/** The next non-blank line above `i`, or undefined. */
function above(lines: string[], i: number): string | undefined {
  for (let j = i - 1; j >= 0; j--) if ((lines[j] ?? "").trim()) return lines[j] ?? "";
  return undefined;
}

type Raw = MenuItem & { cursorHere: boolean };

/** Parse the last menu on the screen, or null when there is none. */
export function parseScreenMenu(screen: string | null): ScreenMenu | null {
  if (!screen) return null;
  const lines = screen.replace(/\s+$/, "").split("\n");
  // The footer sits in the last few lines and may wrap; `top` is its first line.
  let top = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
    if (FOOTER.test(lines[i] ?? "")) {
      top = i;
      break;
    }
  }
  if (top < 0) {
    // AskUserQuestion's "Review your answers" step has no footer: accept a numbered list with
    // a cursor as the last thing on the screen.
    let last = lines.length - 1;
    while (last >= 0 && !(lines[last] ?? "").trim()) last--;
    if (last < 0 || !NUMBERED.test(lines[last] ?? "")) return null;
    top = last + 1;
  }
  while (
    top > 0 &&
    (lines[top - 1] ?? "").trim() &&
    /to (?:select|navigate|confirm|cancel)/i.test(lines[top - 1] ?? "")
  )
    top--;
  // Skip blank lines, the hint lines and the "N more lines" marker between the menu and the footer.
  let i = top - 1;
  while (i >= 0 && (!(lines[i] ?? "").trim() || MORE.test(lines[i] ?? ""))) i--;
  if (i < 0) return null;

  const items: Raw[] = [];
  let detail: string[] = [];
  const firstNumbered = (() => {
    for (let j = i; j >= Math.max(0, i - 30); j--)
      if (NUMBERED.test(lines[j] ?? "")) return lines[j] ?? "";
    return null;
  })();

  if (firstNumbered) {
    const m = NUMBERED.exec(firstNumbered)!;
    const numCol = (m[1] ?? "").length + (m[2]?.length || 0);
    const labelCol = textCol(firstNumbered) + (m[3] ?? "").length + 2;
    for (; i >= 0; i--) {
      const line = lines[i] ?? "";
      const up = above(lines, i);
      if (!line.trim() || RULE.test(line)) {
        // A gap or rule between items: an item sits just above it.
        if (up && NUMBERED.test(up)) continue;
        if (lines.slice(Math.max(0, i - 3), i).some((l) => NUMBERED.test(l))) continue;
        if (items.length === 0) continue;
        break;
      }
      const n = NUMBERED.exec(line);
      if (n) {
        items.unshift(makeItem(Number(n[3]), n[4] ?? "", detail, Boolean(n[2])));
        detail = [];
        continue;
      }
      const col = textCol(line);
      const text = line.trim().replace(/^[❯›]\s*/, "");
      if (col >= labelCol - 1 && items.length + detail.length < 40) {
        // Indented under an item: its description or wrapped label. If no numbered item
        // sits above, it belongs to an unnumbered row such as "Submit".
        if (/^submit$/i.test(text) && Math.abs(col - numCol) > 2) {
          items.unshift(makeItem(null, text, detail, /[❯›]/.test(line)));
          detail = [];
        } else detail.unshift(text);
        continue;
      }
      if (/^submit$/i.test(text) || /^[❯›]/.test(line.trim())) {
        items.unshift(makeItem(null, text, detail, /[❯›]/.test(line)));
        detail = [];
        continue;
      }
      break;
    }
  } else {
    // Unnumbered menu (the folder-trust prompt): rows sharing the cursor row's text column.
    const col = textCol(lines[i] ?? "");
    for (; i >= 0; i--) {
      const line = lines[i] ?? "";
      if (!line.trim() || textCol(line) !== col) break;
      const c = CURSOR.exec(line);
      items.unshift(makeItem(null, c ? (c[3] ?? "") : line.trim(), [], Boolean(c)));
    }
  }
  // Detail lines left over above the first item were question text, not a description.
  i += detail.length;
  const cursor = items.findIndex((it) => it.cursorHere);
  if (items.length < 2 || cursor < 0) return null;

  const question: string[] = [];
  for (let j = i; j >= 0 && question.length < 10; j--) {
    const line = lines[j] ?? "";
    if (RULE.test(line)) break;
    if (DASHED.test(line) || TABS.test(line) || /^\s*Tip:/.test(line)) continue;
    if (!line.trim()) {
      if (question.length > 0 && question[0] !== "") question.unshift("");
      continue;
    }
    question.unshift(line.trim());
  }
  while (question[0] === "") question.shift();

  return {
    question,
    items: items.map(({ cursorHere: _c, ...rest }) => rest),
    cursor,
    multi: items.some((it) => it.checked !== null),
  };
}

function makeItem(num: number | null, text: string, detail: string[], cursorHere: boolean): Raw {
  const box = /^\[([ ✔✓x×])\]\s*(.*)$/.exec(text.trim());
  const label = (box ? (box[2] ?? "") : text).trim();
  return {
    num,
    label,
    detail: detail.join(" "),
    checked: box ? box[1] !== " " : null,
    freeText: /^type something\.?$/i.test(label),
    cursorHere,
  };
}

/**
 * tmux keys that act on item `index`: toggle it (multi-select, numbered), or move the cursor
 * there and press Enter. With `select: false` only the cursor moves (for a free-text item,
 * where the typed answer follows).
 */
export function keysFor(menu: ScreenMenu, index: number, select = true): string[] {
  const item = menu.items[index];
  if (!item) return [];
  if (menu.multi && item.num !== null && select) return [String(item.num)];
  const delta = index - menu.cursor;
  const moves: string[] = Array(Math.abs(delta)).fill(delta > 0 ? "Down" : "Up");
  return select ? [...moves, "Enter"] : moves;
}
