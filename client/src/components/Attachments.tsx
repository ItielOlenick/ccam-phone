/**
 * @file Attachments.tsx
 * @description Images and files for an agent message, from the phone: a paperclip button (any
 * file, several at once) and pasting into the message box (images from the clipboard). Each
 * file uploads right away to the dashboard server (`POST /api/terminal/upload`), which saves it
 * under ~/.local/share/ccam/uploads; sending appends the saved paths to the message so the agent
 * opens them with its Read tool (images included).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useRef, useState } from "react";
import type { ClipboardEvent } from "react";
import { Loader2, Paperclip, X } from "lucide-react";
import { api } from "../lib/api";

/** One uploaded file. */
interface Attached {
  name: string;
  path: string;
}

/** State and handlers for a message's attachments. */
export function useAttachments() {
  const [files, setFiles] = useState<Attached[]>([]);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const add = async (list: File[]) => {
    setError(null);
    for (const file of list) {
      setUploading((n) => n + 1);
      try {
        const { path } = await api.terminal.upload(file);
        setFiles((f) => [...f, { name: file.name || "pasted image", path }]);
      } catch (err) {
        setError(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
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

  /** The message with the attached paths appended. */
  const withPaths = (text: string) =>
    files.length === 0
      ? text
      : `${text}\n\nAttached (open with Read):\n${files.map((f) => f.path).join("\n")}`.trim();

  return {
    files,
    uploading,
    error,
    add,
    onPaste,
    withPaths,
    remove: (i: number) => setFiles((f) => f.filter((_, j) => j !== i)),
    clear: () => setFiles([]),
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
              <span className="truncate">{f.name}</span>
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
