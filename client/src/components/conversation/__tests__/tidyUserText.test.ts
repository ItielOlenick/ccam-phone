/**
 * @file tidyUserText.test.ts
 * @description Tests that user messages drop Claude Code's pasted_content tags and show attached
 * file paths as code.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { expect, it } from "vitest";
import { tidyUserText } from "../MessageList";

it("drops pasted_content tags and shows attachments as code", () => {
  const raw =
    '<pasted_content id="0fb0">\nSee this top part\n\nAttached (open with Read):\n' +
    "/home/u/uploads/191708-ppg7-Screenshot_2026-11-30_com.android.chrome.jpg\n" +
    '</pasted_content id="0fb0">';
  expect(tidyUserText(raw)).toBe(
    "See this top part\n\nAttached (open with Read):\n" +
      "- `/home/u/uploads/191708-ppg7-Screenshot_2026-11-30_com.android.chrome.jpg`"
  );
});

it("leaves ordinary text alone", () => {
  expect(tidyUserText("go on, use _this_ one")).toBe("go on, use _this_ one");
});
