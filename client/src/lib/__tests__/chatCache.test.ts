/**
 * @file chatCache.test.ts
 * @description Tests for saved chat windows: cutting only at batch starts, the row limit, and
 * rejecting windows without cursors.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../api", () => ({ api: { sessions: { transcript: vi.fn() } } }));

import { readSavedChat, saveChat, SAVED_CHAT_ROWS } from "../chatCache";
import { __resetOfflineCacheForTests } from "../offlineCache";
import type { TranscriptMessage } from "../types";

const msg = (n: number): TranscriptMessage => ({
  type: "assistant",
  sender: "assistant",
  timestamp: new Date(n * 1000).toISOString(),
  content: [{ type: "text", text: `m${n}` }],
});
const many = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => msg(from + i));

beforeEach(() => __resetOfflineCacheForTests());

it("saves the whole list when it is small", () => {
  const messages = many(0, 10);
  saveChat("s|main", messages, [{ index: 0, line: 100 }], {
    lastLine: 200,
    hasMore: false,
    total: 10,
  });
  expect(readSavedChat("s|main")).toMatchObject({
    firstLine: 100,
    lastLine: 200,
    hasMore: false,
  });
  expect(readSavedChat("s|main")!.messages).toHaveLength(10);
});

it("cuts at the first batch start that keeps the list under the limit", () => {
  const messages = many(0, SAVED_CHAT_ROWS + 50);
  const boundaries = [
    { index: 0, line: 10 },
    { index: 40, line: 400 },
    { index: 60, line: 600 },
  ];
  saveChat("s|main", messages, boundaries, { lastLine: 900, hasMore: false, total: 1 });
  const saved = readSavedChat("s|main")!;
  expect(saved.firstLine).toBe(600);
  expect(saved.messages).toHaveLength(SAVED_CHAT_ROWS + 50 - 60);
  expect(saved.messages[0]).toEqual(messages[60]);
  // Older rows were dropped, so history must still be offered.
  expect(saved.hasMore).toBe(true);
});

it("keeps the newest batch alone when even that is over the limit", () => {
  const messages = many(0, SAVED_CHAT_ROWS * 2);
  saveChat(
    "s|main",
    messages,
    [
      { index: 0, line: 1 },
      { index: 5, line: 50 },
    ],
    { lastLine: 999, hasMore: false, total: 1 }
  );
  expect(readSavedChat("s|main")!.firstLine).toBe(50);
});

it("saves nothing without cursors", () => {
  saveChat("s|main", many(0, 3), [], { lastLine: 5, hasMore: false, total: 3 });
  saveChat("t|main", many(0, 3), [{ index: 0, line: 1 }], {
    lastLine: 0,
    hasMore: false,
    total: 3,
  });
  expect(readSavedChat("s|main")).toBeUndefined();
  expect(readSavedChat("t|main")).toBeUndefined();
});
