/**
 * @file Attachments.inline.test.ts
 * @description Tests for files placed inside the message: tags at the cursor, paths in their place
 * when sent, tags removed with their file or a failed upload.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const upload = vi.fn();
vi.mock("../../lib/api", () => ({ api: { terminal: { upload: (f: File) => upload(f) } } }));

import { useAttachTextBox, useAttachments, type AttachTextBox } from "../Attachments";

let text = "";
const box: AttachTextBox = {
  insert: (tag) => {
    text = `${text}${text && !text.endsWith(" ") ? " " : ""}${tag} `;
  },
  remove: (tag) => {
    text = text.split(`${tag} `).join("").split(tag).join("");
  },
};
const png = (name = "image.png") => new File(["x"], name, { type: "image/png" });

beforeEach(() => {
  text = "";
  upload.mockReset();
});

it("puts a tag per file in the text and its path there when sent", async () => {
  upload
    .mockResolvedValueOnce({ path: "/up/a.png" })
    .mockResolvedValueOnce({ path: "/up/report.pdf" });
  const { result } = renderHook(() => useAttachments(box));
  text = "Like here";
  await act(() => result.current.add([png()]));
  text += "then this";
  await act(() => result.current.add([new File(["y"], "report.pdf", { type: "application/pdf" })]));
  expect(text).toBe("Like here [image 1] then this [report.pdf] ");
  expect(result.current.withPaths(text.trim())).toBe(
    "Like here /up/a.png then this /up/report.pdf\n\n(Open the attached files above with Read.)"
  );
});

it("numbers pasted pictures and lists a file whose tag was deleted at the end", async () => {
  upload.mockResolvedValueOnce({ path: "/up/1.png" }).mockResolvedValueOnce({ path: "/up/2.png" });
  const { result } = renderHook(() => useAttachments(box));
  await act(() => result.current.add([png(), png()]));
  expect(text).toBe("[image 1] [image 2] ");
  text = "only [image 2]";
  expect(result.current.withPaths(text)).toBe(
    "only /up/2.png\n\nAttached (open with Read):\n/up/1.png"
  );
});

it("takes the tag out when the file is removed or fails to upload", async () => {
  upload.mockResolvedValueOnce({ path: "/up/1.png" }).mockRejectedValueOnce(new Error("too big"));
  const { result } = renderHook(() => useAttachments(box));
  await act(() => result.current.add([png(), png("big.png")]));
  expect(text).toBe("[image 1] ");
  expect(result.current.error).toMatch(/too big/);
  act(() => result.current.remove(0));
  expect(text).toBe("");
  expect(result.current.files).toEqual([]);
});

it("without a text box keeps listing files at the end", async () => {
  upload.mockResolvedValueOnce({ path: "/up/1.png" });
  const { result } = renderHook(() => useAttachments());
  await act(() => result.current.add([png()]));
  expect(result.current.withPaths("hi")).toBe("hi\n\nAttached (open with Read):\n/up/1.png");
});

it("useAttachTextBox puts the tag at the cursor of a real box and takes it out", async () => {
  const el = document.createElement("textarea");
  document.body.appendChild(el);
  let value = "fix this please";
  el.value = value;
  el.setSelectionRange(8, 8); // after "fix this"
  const set = (v: string) => {
    value = v;
    el.value = v;
  };
  const ref = { current: el };
  const { result, rerender } = renderHook(() => useAttachTextBox(value, set, ref));
  act(() => result.current.insert("[image 1]"));
  expect(value).toBe("fix this [image 1] please");
  rerender();
  act(() => result.current.remove("[image 1]"));
  expect(value).toBe("fix this please");
  el.remove();
});
