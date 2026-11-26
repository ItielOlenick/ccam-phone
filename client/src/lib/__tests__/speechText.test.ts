/**
 * @file speechText.test.ts
 * @description Tests for turning a reply's markdown into text worth hearing, in parts.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { describe, expect, it } from "vitest";
import { speechParts, spokenLines } from "../speechText";

describe("spokenLines", () => {
  it("drops markdown marks and ends every line", () => {
    expect(
      spokenLines(
        "## Result\nIt is **live** and _checked_.\n\n- one `npm test`\n- [x] two\n1. first\n\n> quoted\n\n---"
      )
    ).toEqual([
      "Result.",
      "It is live and checked.",
      "one npm test.",
      "two.",
      "1. first.",
      "quoted.",
    ]);
  });

  it("joins wrapped lines and keeps names with underscores", () => {
    expect(spokenLines("The field updated_at and\nupdated_by stay.")).toEqual([
      "The field updated_at and updated_by stay.",
    ]);
  });

  it("only mentions code blocks, and says what links and paths are called", () => {
    expect(
      spokenLines(
        "Run:\n```bash\nrm -rf x | tee y\n```\nSee [the PR](https://x.y/1), **https://a.b/c** and " +
          "`/home/me/repos/ccam/server/index.js:12`, or client/src/lib/api.ts. Not low/medium/high or 11/24/2026."
      )
    ).toEqual([
      "Run:",
      "There is a code block here.",
      "See the PR, link and index.js:12, or api.ts. Not low/medium/high or 11/24/2026.",
    ]);
  });

  it("reads a code block that never closes, and ids, without spelling them", () => {
    expect(
      spokenLines(
        "Commit 22aec39f, build 0123456789abcdef0123, id 01234567-89ab-4cde-8f01-23456789abcd\n```\nx"
      )
    ).toEqual(["Commit 22aec39f, build a hash, id an id.", "There is a code block here."]);
  });

  it("reads tables row by row", () => {
    expect(
      spokenLines("| Where | What |\n|-|-|\n| Chat | a **button** |\n| Board | |\nAfter")
    ).toEqual(["Chat: a button.", "Board.", "After."]);
    expect(spokenLines("Intro\n|A|B|C|\n|--|:-:|--:|\n|x|1|2|")).toEqual([
      "Intro.",
      "x: B: 1. C: 2.",
    ]);
  });

  it("keeps Hebrew", () => {
    expect(spokenLines("זה **טקסט** בעברית")).toEqual(["זה טקסט בעברית."]);
  });
});

describe("speechParts", () => {
  const sentence = "This is a sentence of some length that goes on. ";

  it("starts with a short part and loses nothing", () => {
    const text = sentence.repeat(80).trim();
    const parts = speechParts(text);
    expect(parts[0]!.length).toBeLessThanOrEqual(250);
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(800);
    expect(parts.join(" ")).toBe(text);
    for (const p of parts) expect(p).toMatch(/\.$/);
  });

  it("fills a short first part from the next line, at a sentence end", () => {
    const parts = speechParts(`Done.\n\n${sentence.repeat(30)}`);
    expect(parts[0]!.length).toBeGreaterThan(150);
    expect(parts[0]).toMatch(/^Done\.\nThis is .*\.$/);
    expect(parts.join(" ").replace(/\n/g, " ")).toBe(`Done. ${sentence.repeat(30).trim()}`);
  });

  it("cuts text without sentences or spaces too", () => {
    expect(speechParts("x".repeat(2000)).join("")).toBe(`${"x".repeat(2000)}.`);
    expect(speechParts("word ".repeat(500)).join(" ")).toBe(`${"word ".repeat(500).trim()}.`);
  });

  it("is empty when there is nothing to say", () => {
    expect(speechParts("")).toEqual([]);
    expect(speechParts("---\n\n***")).toEqual([]);
  });
});
