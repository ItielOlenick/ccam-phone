/**
 * @file screenMenu.test.ts
 * @description Tests for reading menus off agent terminal screens (`lib/screenMenu.ts`), using
 * screens captured from Claude Code 2.1.330 in a 52-column tmux pane on 2026-11-21.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { describe, expect, it } from "vitest";
import { keysFor, parseScreenMenu } from "../screenMenu";

const RULE = "─".repeat(52);

const SINGLE = [
  "❯ Use the AskUserQuestion tool once",
  RULE,
  "←  ☐ Color  ☐ Fruits  ✔ Submit  →",
  "",
  "Which color?",
  "",
  "❯ 1. Red",
  "     Pick red",
  "  2. Green",
  "     Pick green",
  "  3. Blue",
  "     Pick blue",
  "  4. Type something.",
  RULE,
  "  5. Chat about this",
  "",
  "Enter to select · Tab/Arrow keys to navigate · Esc ",
  "to cancel",
  "",
  "",
].join("\n");

const MULTI = [
  RULE,
  "←  ☒ Color  ☒ Fruits  ✔ Submit  →",
  "",
  "Which fruits?",
  "",
  "❯ 1. [✔] Apple",
  "         Include apple",
  "  2. [ ] Pear",
  "         Include pear",
  "  3. [✔] Plum",
  "         Include plum",
  "  4. [ ] Type something",
  "     Submit",
  RULE,
  "  5. Chat about this",
  "",
  "Enter to select · Tab/Arrow keys to navigate · Esc",
  "to cancel",
].join("\n");

const REVIEW = [
  RULE,
  "←  ☒ Color  ☒ Fruits  ✔ Submit  →",
  "",
  "Review your answers",
  "",
  " ● Which color?",
  "   → Blue",
  " ● Which fruits?",
  "   → Apple, Plum",
  "",
  "Ready to submit your answers?",
  "",
  "❯ 1. Submit answers",
  "  2. Cancel",
  "",
  "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
].join("\n");

const PERMISSION = [
  "● Fetching HTTP headers from example.com",
  RULE,
  " Bash command",
  "",
  " Tip: auto mode handles these prompts for you —",
  ' choose "switch to auto mode" below',
  "",
  " Fetch HTTP headers from example.com",
  "╌".repeat(52),
  " curl -sI https://example.com",
  "╌".repeat(52),
  " This command requires approval",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and don’t ask again for: curl *",
  "   3. Yes, and switch to auto mode · auto mode",
  "      handles these prompts for you",
  "   4. No",
  "",
  " Esc to cancel · Tab to amend",
].join("\n");

// Prompts taller than the pane (a background subagent's command), captured 2026-11-23.
const TALL_80X24 = [
  " │ sleep 2; cd /tmp; echo one two three four five six; date; export FOO=$(echo",
  ' │ not-a-token); TZ=America/New_York date; DEPS=(${(f)"$(cd /tmp && BAR=1 echo',
  " │ info --json --no-lock some-long-function-name/index.ts 2>/dev/null | python3",
  ' │ -c "',
  " │ import sys",
  " │ print('\\n'.join(m for m in sys.stdin.read().split() if '/repos/' in (m or",
  " │ '')))\")\"}); echo 0a1b2c3d4..HEAD -- $DEPS | cat; echo functions deploy",
  " │ some-long-function-name --project-ref abcdefghijklmnopqrst --use-api 2>&1 |",
  ' │ tail -3 | head -1; echo -H "Authorization: Bearer $FOO" https://example.com/',
  " │ v1/projects/abcdefghijklmnopqrst/functions/some-long-function-name | python3",
  ' │ -c "',
  " │ import sys;f=sys.stdin.read();print(f[:5],len(f),f[",
  " │ 'x' and 0])\"",
  " │",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  " │ Claude Code can't be sure it read this command the way the shell will, so it",
  " │ can't rule out a dangerous removal. Read the command, and don't go ahead if",
  " │ you can't tell what it does.",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. No",
  " ↑ 4 more lines",
  " Esc to cancel · Tab to amend · ctrl+x ctrl+k twice to stop background agents",
].join("\n");

const TALL_52X25 = [
  " │ print('\\n'.join(m for m in",
  " │ sys.stdin.read().split() if '/repos/' in (m or",
  " │ '')))\")\"}); echo 0a1b2c3d4..HEAD -- $DEPS | cat;",
  " │ echo functions deploy some-long-function-name",
  " │ --project-ref abcdefghijklmnopqrst --use-api",
  " │ 2>&1 | tail -3 | head -1; echo -H",
  ' │ "Authorization: Bearer $FOO"',
  " │ https://example.com/v1/projects/abcdefghijklmnop",
  " │ qrst/functions/some-long-function-name | python3",
  ' │ -c "',
  " │ import",
  " │ sys;f=sys.stdin.read();print(f[:5],len(f),f[",
  " │ 'x' and 0])\"",
  " │",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  " │ Claude Code can't be sure it read this command",
  " │ the way the shell will, so it can't rule out a",
  " │ dangerous removal. Read the command, and don't",
  " │ go ahead if you can't tell what it does.",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. No",
  " ↑ 12 more lines",
  " Esc to cancel · Tab to amend · ctrl+x ctrl+k twic…",
].join("\n");

const TRUST = [
  RULE,
  " Accessing workspace:",
  "",
  " /tmp/scratch/askq",
  "",
  " Claude Code'll be able to read, edit, and execute",
  " files here.",
  "",
  " Security guide",
  "",
  " ❯ No, exit",
  "   Yes, I trust this folder",
  "",
  " Enter to confirm · Esc to cancel",
].join("\n");

describe("parseScreenMenu", () => {
  it("returns null without a menu", () => {
    expect(parseScreenMenu(null)).toBeNull();
    expect(parseScreenMenu(`${RULE}\n❯ \n${RULE}\n  ⏵⏵ bypass permissions on`)).toBeNull();
  });

  it("reads a single-select AskUserQuestion", () => {
    const m = parseScreenMenu(SINGLE)!;
    expect(m.question).toEqual(["Which color?"]);
    expect(m.items.map((i) => [i.num, i.label, i.detail])).toEqual([
      [1, "Red", "Pick red"],
      [2, "Green", "Pick green"],
      [3, "Blue", "Pick blue"],
      [4, "Type something.", ""],
      [5, "Chat about this", ""],
    ]);
    expect(m.cursor).toBe(0);
    expect(m.multi).toBe(false);
    expect(m.items[3]?.freeText).toBe(true);
    expect(keysFor(m, 2)).toEqual(["Down", "Down", "Enter"]);
    expect(keysFor(m, 3, false)).toEqual(["Down", "Down", "Down"]);
  });

  it("reads a multi-select question with its Submit row", () => {
    const m = parseScreenMenu(MULTI)!;
    expect(m.question).toEqual(["Which fruits?"]);
    expect(m.multi).toBe(true);
    expect(m.items.map((i) => [i.num, i.label, i.checked])).toEqual([
      [1, "Apple", true],
      [2, "Pear", false],
      [3, "Plum", true],
      [4, "Type something", false],
      [null, "Submit", null],
      [5, "Chat about this", null],
    ]);
    expect(keysFor(m, 1)).toEqual(["2"]);
    expect(keysFor(m, 4)).toEqual(["Down", "Down", "Down", "Down", "Enter"]);
  });

  it("leaves the one-question tab label out of the question", () => {
    const one = SINGLE.replace("←  ☐ Color  ☐ Fruits  ✔ Submit  →", " ☐ Color");
    expect(parseScreenMenu(one)!.question).toEqual(["Which color?"]);
  });

  it("reads the review step, which has no footer", () => {
    const m = parseScreenMenu(REVIEW.split("\n").slice(0, -2).join("\n"))!;
    expect(m.items.map((i) => i.label)).toEqual(["Submit answers", "Cancel"]);
  });

  it("ignores a numbered list without a cursor and no footer", () => {
    expect(parseScreenMenu("● Steps:\n  1. Build\n  2. Test")).toBeNull();
  });

  it("reads the review step", () => {
    const m = parseScreenMenu(REVIEW)!;
    expect(m.question).toContain("→ Apple, Plum");
    expect(m.question[m.question.length - 1]).toBe("Ready to submit your answers?");
    expect(m.items.map((i) => i.label)).toEqual(["Submit answers", "Cancel"]);
  });

  it("reads a permission prompt with the command and a wrapped option", () => {
    const m = parseScreenMenu(PERMISSION)!;
    expect(m.question).toContain("curl -sI https://example.com");
    expect(m.question).toContain("Do you want to proceed?");
    expect(m.question.some((l) => l.startsWith("Tip:"))).toBe(false);
    expect(m.items.map((i) => i.label)).toEqual([
      "Yes",
      "Yes, and don’t ask again for: curl *",
      "Yes, and switch to auto mode · auto mode",
      "No",
    ]);
    expect(m.items[2]?.detail).toBe("handles these prompts for you");
    expect(keysFor(m, 3)).toEqual(["Down", "Down", "Down", "Enter"]);
  });

  it("reads the unnumbered folder-trust prompt", () => {
    const m = parseScreenMenu(TRUST)!;
    expect(m.items.map((i) => i.label)).toEqual(["No, exit", "Yes, I trust this folder"]);
    expect(m.cursor).toBe(0);
    expect(m.question).toContain("Accessing workspace:");
    expect(keysFor(m, 1)).toEqual(["Down", "Enter"]);
  });

  it.each([
    ["80x24", TALL_80X24],
    ["52x25", TALL_52X25],
  ])("reads a permission prompt taller than the pane (%s)", (_size, screen) => {
    const m = parseScreenMenu(screen)!;
    expect(m).not.toBeNull();
    expect(m.items.map((i) => [i.num, i.label, i.detail])).toEqual([
      [1, "Yes", ""],
      [2, "No", ""],
    ]);
    expect(m.cursor).toBe(0);
    expect(keysFor(m, 0)).toEqual(["Enter"]);
    expect(keysFor(m, 1)).toEqual(["Down", "Enter"]);
    expect(m.question[m.question.length - 1]).toBe("Do you want to proceed?");
  });
});
