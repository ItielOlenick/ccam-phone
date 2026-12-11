/**
 * @file Attachments.tsx
 * @description Images and files for an agent message, from the phone: a paperclip button (any
 * file, several at once) and pasting into the message box (images from the clipboard). Each
 * file uploads right away to the dashboard server (`POST /api/terminal/upload`), which saves it
 * under ~/.local/share/ccam/uploads. With a text box hooked up (`textBox`), each file also puts a
 * short tag such as "[image 1]" at the cursor, and sending puts the saved path where the tag is,
 * so files sit inside the message as in the Claude app; files without a tag in the text are
 * listed at the end. The agent opens them with its Read tool (images included).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useMemo, useRef, useState } from "react";
import type { ClipboardEvent, RefObject } from "react";
import { Loader2, Paperclip, X } from "lucide-react";
import { api } from "../lib/api";

/** One uploaded file. */
interface Attached {
  name: string;
  path: string;
  /** Its tag in the text box ("[image 1]"), when the box is hooked up. */
  tag?: string;
}

/** How the attachments reach the message box: put a tag at the cursor, or take one out. */
export interface AttachTextBox {
  insert: (tag: string) => void;
  remove: (tag: string) => void;
}

/** A short, readable tag for a file: pasted pictures are numbered, others go by their name. */
function tagFor(file: File, taken: Set<string>): string {
  const pasted = !file.name || /^image\.(png|jpe?g|gif|webp)$/i.test(file.name);
  const isImage = file.type.startsWith("image/");
  let base = pasted
    ? isImage
      ? "image"
      : "file"
    : file.name.length > 28
      ? `${file.name.slice(0, 18)}…${file.name.slice(-8)}`
      : file.name;
  if (pasted) base = `${base} 1`;
  let tag = `[${base}]`;
  for (let n = 2; taken.has(tag); n++) {
    tag = pasted ? `[${base.replace(/ \d+$/, "")} ${n}]` : `[${base} ${n}]`;
  }
  return tag;
}

/**
 * Hooks a text box up to attachments: a tag goes in at the cursor (or at the end when the box
 * has no usable cursor), and comes out again when its file is removed. Text and setter are read
 * through refs, because several tags can go in before a re-render.
 */
export function useAttachTextBox(
  text: string,
  setText: (value: string) => void,
  textRef: RefObject<HTMLTextAreaElement | null>
): AttachTextBox {
  const textNow = useRef(text);
  textNow.current = text;
  const setNow = useRef(setText);
  setNow.current = setText;
  return useMemo<AttachTextBox>(
    () => ({
      insert: (tag) => {
        const cur = textNow.current;
        const el = textRef.current;
        // The box keeps its cursor while the paperclip has focus; else the tag goes at the end.
        const usable = el && el.value === cur;
        const start = usable ? el.selectionStart : cur.length;
        const end = usable ? el.selectionEnd : cur.length;
        const before = cur.slice(0, start);
        const after = cur.slice(end);
        const lead = before && !/\s$/.test(before) ? " " : "";
        const head = `${before}${lead}${tag} `;
        const next = head + after.replace(/^ /, "");
        textNow.current = next;
        setNow.current(next);
        requestAnimationFrame(() => {
          const box = textRef.current;
          if (!box) return;
          box.focus();
          box.setSelectionRange(head.length, head.length);
        });
      },
      remove: (tag) => {
        const cur = textNow.current;
        if (!cur.includes(tag)) return;
        const next = cur.split(`${tag} `).join("").split(tag).join("");
        textNow.current = next;
        setNow.current(next);
      },
    }),
    [textRef]
  );
}

/** State and handlers for a message's attachments. */
export function useAttachments(textBox?: AttachTextBox) {
  const [files, setFiles] = useState<Attached[]>([]);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // Tags handed out so far (including files still uploading), so each one is unique.
  const tags = useRef(new Set<string>());

  const add = async (list: File[]) => {
    setError(null);
    // Tags go into the text at once, in order, while the files upload.
    const planned = list.map((file) => {
      if (!textBox) return { file, tag: undefined };
      const tag = tagFor(file, tags.current);
      tags.current.add(tag);
      textBox.insert(tag);
      return { file, tag };
    });
    for (const { file, tag } of planned) {
      setUploading((n) => n + 1);
      try {
        const { path } = await api.terminal.upload(file);
        setFiles((f) => [...f, { name: file.name || "pasted image", path, tag }]);
      } catch (err) {
        setError(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
        if (tag) {
          textBox?.remove(tag);
          tags.current.delete(tag);
        }
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  /** Paste handler for a textarea: uploads pasted files, leaves pasted text alone. */
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(e.clipboardData?.files || []);
    if (pasted.length === 0) return;
    e.preventDefault();
    void add(pasted);
  };

  /**
   * The message as the agent gets it: each tag replaced by its file's path, and files whose tag
   * is not in the text listed at the end.
   */
  const withPaths = (text: string) => {
    if (files.length === 0) return text;
    let out = text;
    const rest: string[] = [];
    let inline = 0;
    for (const f of files) {
      if (f.tag && out.includes(f.tag)) {
        out = out.split(f.tag).join(f.path);
        inline++;
      } else rest.push(f.path);
    }
    if (rest.length > 0) out = `${out}\n\nAttached (open with Read):\n${rest.join("\n")}`;
    else if (inline > 0) out = `${out}\n\n(Open the attached files above with Read.)`;
    return out.trim();
  };

  return {
    files,
    uploading,
    error,
    add,
    onPaste,
    withPaths,
    remove: (i: number) => {
      const tag = files[i]?.tag;
      if (tag) {
        textBox?.remove(tag);
        tags.current.delete(tag);
      }
      setFiles((f) => f.filter((_, j) => j !== i));
    },
    clear: () => {
      tags.current.clear();
      setFiles([]);
    },
  };
}

/**
 * Paperclip button that opens the file picker. `inline` draws it without a frame, for use inside
 * a message box (as in WhatsApp or Telegram).
 */
export function AttachButton({
  att,
  inline = false,
}: {
  att: ReturnType<typeof useAttachments>;
  inline?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          void att.add(Array.from(e.target.files || []));
          e.target.value = "";
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        aria-label="Attach files"
        className={
          inline
            ? "flex h-[42px] w-10 shrink-0 items-center justify-center rounded-full text-gray-400 hover:text-gray-200"
            : "flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border bg-surface-1 text-gray-300"
        }
      >
        {att.uploading > 0 ? (
          <Loader2 className={inline ? "h-5 w-5 animate-spin" : "h-4 w-4 animate-spin"} />
        ) : (
          <Paperclip className={inline ? "h-5 w-5" : "h-4 w-4"} />
        )}
      </button>
    </>
  );
}

/** Chips for the attached files, with remove buttons, plus any upload error. */
export function AttachmentChips({ att }: { att: ReturnType<typeof useAttachments> }) {
  if (att.files.length === 0 && !att.error) return null;
  return (
    <div className="space-y-1">
      {att.files.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {att.files.map((f, i) => (
            <span
              key={f.path}
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-surface-1 py-1 pl-2.5 pr-1 text-xs text-gray-300"
            >
              <span className="truncate">{f.tag ? f.tag.slice(1, -1) : f.name}</span>
              <button
                type="button"
                onClick={() => att.remove(i)}
                aria-label={`Remove ${f.name}`}
                className="rounded-full p-0.5 hover:bg-surface-2"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {att.error && <div className="text-xs text-rose-400">{att.error}</div>}
    </div>
  );
}
