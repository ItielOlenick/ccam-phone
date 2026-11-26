/**
 * @file askCard.test.ts
 * @description Tests for the question card (`lib/askCard.ts`): Claude questions built from the
 * agent's AskUserQuestion input, with the screen deciding which question shows and what is
 * ticked; other menus read off the screen.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { describe, expect, it } from "vitest";
import { buildAskCard } from "../askCard";
import type { PendingQuestion } from "../askCard";

const RULE = "─".repeat(52);
const COLOR: PendingQuestion = {
  question: "Which color?",
  header: "Color",
  multiSelect: false,
  options: [
    { label: "Red", description: "Pick red" },
    { label: "Green", description: "Pick green" },
    { label: "Blue", description: "Pick blue" },
  ],
};
const FRUITS: PendingQuestion = {
  question: "Which fruits?",
  header: "Fruits",
  multiSelect: true,
  options: [
    { label: "Apple", description: "Include apple" },
    { label: "Pear", description: "Include pear" },
    { label: "Plum", description: "Include plum" },
  ],
};

const colorScreen = [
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
  "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
].join("\n");

const fruitScreen = [
  RULE,
  "←  ☒ Color  ☐ Fruits  ✔ Submit  →",
  "",
  "Which fruits?",
  "",
  "  1. [ ] Apple",
  "         Include apple",
  "  2. [✔] Pear",
  "         Include pear",
  "  3. [ ] Plum",
  "         Include plum",
  "❯ 4. [ ] Type something",
  "     Submit",
  RULE,
  "  5. Chat about this",
  "",
  "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
].join("\n");

describe("buildAskCard", () => {
  it("is null with nothing asked", () => {
    expect(buildAskCard(null, `${RULE}\n❯ \n${RULE}`)).toBeNull();
    expect(buildAskCard(null, null)).toBeNull();
  });

  it("uses the agent's own question and number keys", () => {
    const card = buildAskCard([COLOR, FRUITS], colorScreen)!;
    expect(card.title).toBe("1 of 2 · Color");
    expect(card.question).toEqual(["Which color?"]);
    expect(card.items.map((i) => [i.label, i.detail, i.keys])).toEqual([
      ["Red", "Pick red", ["1"]],
      ["Green", "Pick green", ["2"]],
      ["Blue", "Pick blue", ["3"]],
      ["Type my own answer…", "", ["4"]],
    ]);
  });

  it("follows the screen to the second question and reads ticks", () => {
    const card = buildAskCard([COLOR, FRUITS], fruitScreen)!;
    expect(card.title).toBe("2 of 2 · Fruits");
    expect(card.multi).toBe(true);
    expect(card.items.map((i) => [i.label, i.checked])).toEqual([
      ["Apple", false],
      ["Pear", true],
      ["Plum", false],
      ["Type my own answer…", null],
      ["Submit", null],
    ]);
    expect(card.items[3]?.keys).toEqual([]); // cursor already on "Type something"
    expect(card.items[4]?.keys).toEqual(["Tab"]);
  });

  it("finds a long question wrapped behind a bar", () => {
    const long = {
      ...COLOR,
      question:
        "Which color for the new landing page header? Pick the one that fits the brand best",
    };
    const screen = colorScreen.replace(
      "Which color?",
      "│ Which color for the new landing page header? Pick \n│ the one that fits the brand best"
    );
    expect(buildAskCard([FRUITS, long], screen)!.title).toBe("2 of 2 · Color");
  });

  it("says Next on a multi-select question that isn't the last", () => {
    const card = buildAskCard([FRUITS, COLOR], fruitScreen)!;
    expect(card.items[4]?.label).toBe("Next question →");
  });

  it("falls back to the screen when the question isn't known", () => {
    const card = buildAskCard(null, colorScreen)!;
    expect(card.items[0]?.keys).toEqual(["Enter"]);
    expect(card.items.map((i) => i.label)).toContain("Chat about this");
  });

  it("uses the screen for the review step", () => {
    const review = [
      RULE,
      "Review your answers",
      "",
      " ● Which color?",
      "   → Blue",
      "",
      "❯ 1. Submit answers",
      "  2. Cancel",
    ].join("\n");
    const card = buildAskCard([COLOR, FRUITS], review)!;
    expect(card.items.map((i) => [i.label, i.keys])).toEqual([
      ["Submit answers", ["Enter"]],
      ["Cancel", ["Down", "Enter"]],
    ]);
  });
});
