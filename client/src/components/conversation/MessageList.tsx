/**
 * @file MessageList.tsx
 * @description Renders the chronological message stream of a Claude Code
 * transcript: alternating user / assistant rows with collapsible thinking
 * blocks, inline ToolCallBlocks for tool_use / tool_result pairs, and
 * MarkdownContent for prose. Used by ConversationView as the main body of
 * the Conversation tab on the Session detail page.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */
/*
 * GENERATED_MAINTAINER_REFERENCE:BEGIN
 *
 * AUTO-GENERATED MAINTAINER REFERENCE — DO NOT EDIT THIS BLOCK BY HAND.
 * It is derived from the current TypeScript AST and repository-area contracts.
 * Regenerate after structural edits so imports, exports, landmarks, and checks stay current.
 *
 * **Module:** client/src/components/conversation/MessageList.tsx
 * **Area:** client conversation component
 * **Responsibility:**
 * Renders the chronological message stream of a Claude Code transcript: alternating user /
 * assistant rows with collapsible thinking blocks, inline ToolCallBlocks for tool_use / tool_result
 * pairs, and MarkdownContent for prose. Used by ConversationView as the main body of the
 * Conversation tab on the Session detail page.
 *
 * ## Architectural boundary
 * - Renders durable transcript messages and tool activity without changing the provider-neutral
 *   conversation model.
 * - Parsing and normalization belong in shared transcript helpers; this layer owns readable
 *   presentation and interaction.
 * - Large histories must remain incremental so a single expanded conversation does not block the
 *   dashboard.
 *
 * ## Local dependency edges
 * - `../../lib/format` — repository-local contract consumed by this module; review its exports
 *   before changing assumptions here.
 * - `../../lib/types` — repository-local contract consumed by this module; review its exports
 *   before changing assumptions here.
 * - `./MarkdownContent` — repository-local contract consumed by this module; review its exports
 *   before changing assumptions here.
 * - `./ToolCallBlock` — repository-local contract consumed by this module; review its exports
 *   before changing assumptions here.
 * - `./tuiSegments` — repository-local contract consumed by this module; review its exports before
 *   changing assumptions here.
 *
 * ## Package dependency edges
 * - `lucide-react` — external package boundary; keep usage within the installed version and the
 *   repository's existing adapter patterns.
 * - `react` — external package boundary; keep usage within the installed version and the
 *   repository's existing adapter patterns.
 *
 * ## Public surface
 * - `MessageList` (function) — exported contract; search downstream imports and tests before
 *   changing its name, shape, or timing.
 *
 * ## Top-level implementation landmarks
 * - `buildToolResultMap` (function) — top-level declaration that helps orient code review and
 *   focused test selection.
 * - `CaveatBlock` (function) — top-level declaration that helps orient code review and focused test
 *   selection.
 * - `CollapsibleBlock` (function) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `CommandPill` (function) — top-level declaration that helps orient code review and focused test
 *   selection.
 * - `formatLocalTime` (function) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `isSkillContent` (function) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `isTaskNotification` (function) — top-level declaration that helps orient code review and
 *   focused test selection.
 * - `MessageList` (function) — top-level declaration that helps orient code review and focused test
 *   selection.
 * - `MessageListProps` (interface) — top-level declaration that helps orient code review and
 *   focused test selection.
 * - `renderSegment` (function) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `SENDER_STYLES` (variable) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `SessionEventRow` (function) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `TerminalBlock` (function) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `TranscriptImage` (function) — top-level declaration that helps orient code review and focused
 *   test selection.
 *
 * ## React and framework hooks
 * - `useMemo` — lifecycle/state dependency detected in this module; preserve dependency freshness
 *   and cleanup semantics.
 * - `useState` — lifecycle/state dependency detected in this module; preserve dependency freshness
 *   and cleanup semantics.
 *
 * ## Area invariants
 * - Preserve message identity and sender attribution across Claude, Codex, Cursor, imported, and
 *   snapshot-backed sessions.
 * - Treat tool input, tool output, markdown, code, images, and malformed payloads as distinct
 *   rendering cases.
 * - Never execute transcript content; sanitize links and render code as inert text with controlled
 *   highlighting.
 * - Keep pagination append/prepend behavior stable and preserve scroll position when older messages
 *   arrive.
 * - Do not truncate content without an explicit affordance that lets the operator inspect the full
 *   value.
 * - Use virtualization or bounded rendering patterns where the existing component establishes them.
 * - Keep copy/select behavior predictable for terminal-style segments and syntax-highlighted
 *   blocks.
 * - Represent missing snapshot data honestly instead of implying the underlying provider still
 *   retains a transcript.
 * - Maintain accessible labels for sender, timestamp, tool state, expansion controls, and
 *   attachments.
 * - Test malformed and provider-specific rows because transcript fixtures evolve independently of
 *   UI releases.
 *
 * ## Change-review checklist
 * - Read the file header and this generated index before changing code; both describe the intended
 *   ownership boundary.
 * - Trace every local import listed here to distinguish data contracts from presentation helpers
 *   and avoid circular dependencies.
 * - Search every exported symbol before changing its signature; callers may live in tests, route
 *   components, desktop code, or MCP wiring.
 * - Keep observable behavior stable unless the task explicitly requests a behavior change and
 *   includes regression coverage.
 * - Prefer the repository's existing helpers and types over parallel abstractions that encode the
 *   same contract twice.
 * - Keep failure behavior explicit: recoverable local failures should degrade visibly without
 *   hiding actionable diagnostics.
 * - Preserve deterministic ordering for lists, maps, serialized values, snapshots, and generated
 *   output where this module participates.
 * - Treat identifiers, API paths, event names, translation keys, and persisted field names as
 *   compatibility surfaces.
 * - Update the truthful file overview when the module's responsibility changes; never let the
 *   header become historical fiction.
 * - Run the narrowest relevant test first, then the area gate, then the full repository
 *   verification before merging.
 *
 * ## Focused validation
 * - Run `npm run typecheck:client` and resolve failures before widening the verification scope.
 * - Run `npm run test:client` and resolve failures before widening the verification scope.
 * - Run `npm run verify` and resolve failures before widening the verification scope.
 *
 * ## Reference maintenance
 * - Regenerate all tracked references with `node scripts/maintain-typescript-docs.ts --write` .
 * - Check this module without writing via
 *   `node scripts/maintain-typescript-docs.ts --check client/src/components/conversation/MessageList.tsx`
 *   .
 * - Prove existing-file edits are comments/trivia only with
 *   `node scripts/verify-typescript-comment-only.ts origin/master` .
 * - Review the regenerated diff: generated structure is evidence, not a substitute for
 *   understanding runtime behavior.
 *
 * GENERATED_MAINTAINER_REFERENCE:END
 */

/* =============================================================================
 * MODULE_GUIDE — extended in-file reference (comments only; safe to read, never executed)
 * =============================================================================
 * **Path:** `/Users/davidnguyen/WebstormProjects/Claude-Code-Agent-Monitor/client/src/components/conversation/MessageList.tsx`
 * **Purpose:** Renders Claude transcript rows (user, assistant, tool calls) inside Session Detail with markdown, syntax highlighting, and TUI-style segments.
 *
 * ## Design constraints
 * - Local-first: no telemetry leaves the machine unless the user configures webhooks.
 * - Fail-safe hooks path on the server must never block Claude Code; UI mirrors that
 *   philosophy by degrading gracefully (empty states, stale badges, reconnect loops).
 * - Destructive flows stay behind explicit confirmation modals and server-side gates.
 * - Internationalization: user-visible strings belong in i18n JSON, not literals here.
 *
 * ## Remote data & SSH
 * Remote Data Sources let operators aggregate multiple machines. SSH entries describe
 * how to reach a peer dashboard; the global data scope (`dataScope.ts`) narrows every
 * scoped GET via `?sources=`. Health checks and import history surface in Settings.
 *
 * ## Observability
 * Prometheus scrapes `GET /api/metrics` (see `monitoring/`). Grafana ships four
 * provisioned boards (overview, sessions, tools, alerts). Native npm scripts and
 * Docker Compose profiles are documented in `monitoring/README.md`.
 *
 * ## Internal dependencies
 * - `../../lib/types`
 * - `./ToolCallBlock`
 * - `./MarkdownContent`
 * - `../../lib/format`
 * - `./tuiSegments`
 *
 * ## Public surface
 * - `MessageList` — exported API; see TSDoc on the symbol for behavior.
 *
 * ## Testing pointers
 * - Prefer colocated `__tests__` with Vitest + Testing Library for UI.
 * - Server contract changes require `npm run test:server` and OpenAPI sync.
 * - MCP edits: `npm run mcp:typecheck` and `npm run mcp:build`.
 *
 * ## Related docs
 * - `ARCHITECTURE.md` — hooks → API → SQLite → WebSocket → UI pipeline.
 * - `docs/API.md` — REST reference.
 * - `.claude/skills/file-headers/` — mandatory `@author` header policy.
 * ============================================================================= */
/* -----------------------------------------------------------------------------
 * EXPORT CATALOG — quick index of symbols defined below (documentation only).
 * -----------------------------------------------------------------------------
 * **MessageList**
 *   Part of this module's public contract. Downstream imports should treat
 *   the signature and return type as stable unless release notes say otherwise.
 *   When behavior changes, update the `@file` overview and relevant tests.
 *
 * ----------------------------------------------------------------------------- */

import { useState, useMemo } from "react";
import {
  ChevronDown,
  ChevronRight,
  Bot,
  User,
  Brain,
  ScrollText,
  Terminal,
  Info,
  AlertTriangle,
  Pencil,
  Workflow,
  Cog,
  Clock,
  Layers,
  Radio,
  MessagesSquare,
} from "lucide-react";
import { Link } from "react-router";
import { JOB_TONE, useLoadedJobs } from "../../lib/jobs";
import type { TranscriptMessage, TranscriptContent, TranscriptSender } from "../../lib/types";

/** Per-sender visual treatment for a transcript row. A JSONL `type:"user"` line
 *  is not always the human (tool results, harness task-notifications, the
 *  orchestrator's task to a subagent) — each sender gets its own label, icon,
 *  and accent so attribution is unambiguous. */
const SENDER_STYLES: Record<
  TranscriptSender,
  { label: string; icon: typeof User; avatarRing: string; accentBar: string; headerText: string }
> = {
  user: {
    label: "User",
    icon: User,
    avatarRing:
      "bg-gradient-to-br from-blue-500/30 to-cyan-500/20 text-blue-200 ring-1 ring-blue-400/30",
    accentBar: "before:bg-blue-500/40",
    headerText: "text-blue-200",
  },
  assistant: {
    label: "Assistant",
    icon: Bot,
    avatarRing:
      "bg-gradient-to-br from-violet-500/30 to-fuchsia-500/20 text-violet-200 ring-1 ring-violet-400/30",
    accentBar: "before:bg-violet-500/40",
    headerText: "text-violet-200",
  },
  orchestrator: {
    label: "Main agent",
    icon: Workflow,
    avatarRing:
      "bg-gradient-to-br from-teal-500/30 to-emerald-500/20 text-teal-200 ring-1 ring-teal-400/30",
    accentBar: "before:bg-teal-500/40",
    headerText: "text-teal-200",
  },
  system: {
    label: "System",
    icon: Cog,
    avatarRing:
      "bg-gradient-to-br from-slate-500/30 to-gray-500/20 text-gray-300 ring-1 ring-slate-400/30",
    accentBar: "before:bg-slate-500/40",
    headerText: "text-gray-300",
  },
  tool: {
    label: "Tool",
    icon: Terminal,
    avatarRing:
      "bg-gradient-to-br from-amber-500/30 to-orange-500/20 text-amber-200 ring-1 ring-amber-400/30",
    accentBar: "before:bg-amber-500/40",
    headerText: "text-amber-200",
  },
};
import { ToolCallBlock } from "./ToolCallBlock";
import { MarkdownContent } from "./MarkdownContent";
import { ListenButton } from "../Speech";
import { LEAN } from "../../lib/lean";
import { useShowTokens } from "../../lib/chatPrefs";
import { retrySend, takeBack } from "../../lib/outbox";
import { fmt, formatModelName } from "../../lib/format";
import { parseTuiSegments, stripAnsi, hasTuiTags, type TuiSegment } from "./tuiSegments";

/** Props for {@link MessageList}. */
interface MessageListProps {
  /** Transcript messages, oldest first. */
  messages: TranscriptMessage[];
  /** Show the loading state instead of the list. */
  loading: boolean;
}

/** A persisted transcript attachment. Failed/expired local image references
 * quietly collapse rather than exposing an absolute local path or a broken
 * image chrome to the reader. */
function TranscriptImage({ src, alt }: { src: string; alt: string }) {
  const [available, setAvailable] = useState(true);
  if (!available) return null;
  return (
    <a href={src} target="_blank" rel="noreferrer" className="block w-fit max-w-full">
      <img
        src={src}
        alt={alt}
        loading="lazy"
        onError={() => setAvailable(false)}
        className="max-h-80 max-w-full rounded-lg border border-surface-3 bg-surface-3/40 object-contain shadow-sm"
      />
    </a>
  );
}

/**
 * Build a map from tool_use id → tool_result for matching
 *
 * @param messages - Transcript messages.
 * @returns Tool results keyed by the id of the call they answer.
 */
function buildToolResultMap(messages: TranscriptMessage[]): Map<string, TranscriptContent> {
  const map = new Map<string, TranscriptContent>();
  for (const msg of messages) {
    if (msg.type !== "user") continue;
    for (const c of msg.content) {
      if (c.type === "tool_result" && c.id) {
        map.set(c.id, c);
      }
    }
  }
  return map;
}

/**
 * Detect if text is skill loading content (starts with "Base directory for this skill:")
 *
 * @param text - User message text.
 * @returns True when it is a skill's injected instructions rather than something the user typed.
 */
function isSkillContent(text: string): boolean {
  return text.startsWith("Base directory for this skill:");
}

/**
 * Detect if text is a task notification (contains <task-notification> tag)
 *
 * @param text - User message text.
 * @returns True when it is a background task notification.
 */
function isTaskNotification(text: string): boolean {
  return text.includes("<task-notification>") || text.includes("<task-id>");
}

/**
 * Detect a scheduled job's line, typed into the session by the dashboard.
 *
 * @param text - User message text.
 * @returns True when the dashboard typed it for a scheduled job.
 */
function isScheduledJob(text: string): boolean {
  return /^\s*(?:<pasted_content[^>]*>\s*)?<scheduled-job /.test(text);
}

/**
 * One-line title for a task notification: its <summary> plus the latest <event> or <status>,
 * e.g. `Monitor event: "Watch deploy" · 18:32:47 status=RESIZING`.
 *
 * @param text - Notification text.
 * @returns The title, or "Background task update" when no summary is present.
 */
function taskNotificationTitle(text: string): string {
  const tag = (name: string) =>
    text
      .match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]
      ?.replace(/\s+/g, " ")
      .trim() || "";
  // `Monitor event: "Watch deploy"` -> `Watch deploy`
  const summary = tag("summary")
    .replace(/^Monitor event:\s*/i, "")
    .replace(/^"(.*)"$/, "$1");
  const detail = tag("event") || tag("status");
  return [summary, detail].filter(Boolean).join(" · ") || "Background task update";
}

/**
 * Detect the summary Claude Code writes when it compacts the conversation.
 *
 * @param text - User message text.
 * @returns True when it is a compaction summary.
 */
function isCompactionSummary(text: string): boolean {
  // Claude Code may put a tag or a notice line before the sentence, so look near the start.
  return /This session is being continued from a previous conversation/.test(text.slice(0, 1000));
}

/**
 * Detect a message another Claude session sent to this one. Claude Code records it wrapped in a
 * `<cross-session-message>` tag, after a one-line lead when the session was idle.
 *
 * @param text - User message text.
 * @returns True when it is a message from another session.
 */
function isPeerMessage(text: string): boolean {
  return /<cross-session-message\b/.test(text.slice(0, 300));
}

/**
 * The sender's name and the words of a message from another session, without the tag and the
 * handling notes Claude Code adds after it for the agent.
 *
 * @param text - Message text.
 * @returns The sending session's name ("" when not given) and the message body.
 */
function peerMessage(text: string): { from: string; body: string } {
  const open = text.match(/<cross-session-message\b([^>]*)>/);
  const from = open?.[1]?.match(/\bfrom-name="([^"]*)"/)?.[1] || "";
  const start = open ? (open.index ?? 0) + open[0].length : 0;
  const end = text.indexOf("</cross-session-message>", start);
  return { from, body: text.slice(start, end < 0 ? undefined : end).trim() };
}

/**
 * The row where a scheduled job started in this conversation, in the jobs' color. Opens the job.
 *
 * @param props.text - The job's line.
 * @returns The row.
 */
function JobNotice({ text }: { text: string }) {
  const id = Number(text.match(/<scheduled-job id="(\d+)"/)?.[1]);
  const job = useLoadedJobs().find((j) => j.id === id);
  return (
    <Link
      to={`/jobs/${id}`}
      className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${JOB_TONE.box} ${JOB_TONE.text}`}
    >
      <Clock className={`h-3.5 w-3.5 flex-shrink-0 ${JOB_TONE.icon}`} />
      <span className="line-clamp-2 break-words">
        Scheduled job {id} started here{job ? ` · ${job.title}` : ""}
      </span>
    </Link>
  );
}

/**
 * Folded one-line row for harness notices (background task updates, compaction summaries).
 *
 * @param text - Notice text.
 * @param key - React key.
 * @returns The collapsible row, or null when the text is not such a notice.
 */
/**
 * What the user typed, as it should read: Claude Code wraps a long paste in
 * `<pasted_content id="…">` tags, which are dropped, and attached file paths are shown as code so
 * underscores in a file name don't turn into italics.
 */
export function tidyUserText(text: string): string {
  // A file uploaded from the dashboard ("…/ccam/uploads/<day>/<hhmmss>-<id>-<name>") reads as
  // its name with a paperclip, wherever it sits in the message.
  const shown = text
    .replace(/<\/?pasted_content\b[^>]*>/g, "")
    .replace(/\(Open the attached files above with Read\.\)\s*$/, "")
    .replace(/\/\S*\/ccam\/uploads\/\d{4}-\d{2}-\d{2}\/\d{6}-[a-z0-9]+-(\S+)/g, "`📎 $1`");
  const lines = shown.split("\n");
  const at = lines.findIndex((line) => /^Attached \(open with Read\):\s*$/.test(line.trim()));
  if (at >= 0) {
    lines[at] = "Attached:";
    for (let i = at + 1; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (/^\/\S+$/.test(line)) lines[i] = `- \`${line}\``;
      else if (/^`📎 [^`]+`$/.test(line)) lines[i] = `- ${line}`;
    }
  }
  return lines.join("\n").trim();
}

function renderNotice(text: string, key: number): React.ReactNode {
  if (isCompactionSummary(text))
    return (
      <CollapsibleBlock
        key={key}
        text={text}
        icon={<Layers className="w-3.5 h-3.5 text-amber-400/70 flex-shrink-0" />}
        title="Context compacted · summary of the earlier conversation"
        borderClass="border-amber-500/20"
        bgClass="bg-amber-500/5"
        textClass="text-amber-300/80"
      />
    );
  if (isScheduledJob(text)) return <JobNotice key={key} text={text} />;
  if (isPeerMessage(text)) {
    const { from, body } = peerMessage(text);
    const first = body.split("\n")[0]?.trim() || "";
    return (
      <CollapsibleBlock
        key={key}
        text={body}
        icon={<MessagesSquare className="w-3.5 h-3.5 text-teal-400/70 flex-shrink-0" />}
        title={`Message from ${from ? `session ${from}` : "another session"}${first ? ` · ${first}` : ""}`}
        wrap
        borderClass="border-teal-500/20"
        bgClass="bg-teal-500/5"
        textClass="text-teal-300/80"
      />
    );
  }
  if (isTaskNotification(text))
    return (
      <CollapsibleBlock
        key={key}
        text={text}
        icon={<Radio className="w-3.5 h-3.5 text-cyan-400/60 flex-shrink-0" />}
        title={taskNotificationTitle(text)}
        wrap
        borderClass="border-cyan-500/20"
        bgClass="bg-cyan-500/5"
        textClass="text-cyan-400/80"
      />
    );
  return null;
}

/**
 * What can be read out of a message: the agent's own text and progress updates, without its
 * hidden thinking and tools.
 *
 * @param msg - Transcript message.
 * @returns The text, or "" for anything that is not an agent's reply.
 */
function spokenText(msg: TranscriptMessage): string {
  if (msg.type !== "assistant") return "";
  return msg.content
    .map((c) =>
      (c.type === "text" || (c.type === "thinking" && c.update)) && c.text
        ? stripAnsi(c.text).trim()
        : ""
    )
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Format a timestamp as compact local time (e.g. "14:23:01").
 *
 * @param iso - ISO timestamp.
 * @returns The local time of day.
 */
function formatLocalTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString();
  } catch {
    return "";
  }
}

/** How far a message sent from the dashboard got, with what to do about one that did not go out. */
function SendState({ msg }: { msg: TranscriptMessage }) {
  if (msg.sendState !== "failed")
    return (
      <span className="ml-auto inline-flex items-center gap-1 text-[10px] text-gray-400">
        <Clock className="h-3 w-3" /> {msg.sendState === "sending" ? "Sending…" : "Not read yet"}
      </span>
    );
  const id = msg.pendingId ?? "";
  const button = "rounded-md border border-border px-2 py-1 text-xs text-gray-200";
  return (
    <span className="flex w-full flex-wrap items-center gap-2 text-xs text-rose-400">
      Not sent: {msg.sendError || "it failed"}.
      {msg.canRetry && (
        <button type="button" className={button} onClick={() => void retrySend(id)}>
          Try again
        </button>
      )}
      <button type="button" className={button} onClick={() => takeBack(id)}>
        Put back in the box
      </button>
    </span>
  );
}

/** Centered marker for a session rename (/rename, `claude -n`, picker Ctrl+R).
 *  These TUI-only commands write no conversation turn, so without this they're
 *  invisible in the transcript. */
function SessionEventRow({ title, timestamp }: { title?: string; timestamp: string | null }) {
  return (
    <div className="flex items-center justify-center py-1">
      <div className="inline-flex items-center gap-2 text-[11px] text-gray-400 bg-surface-2/70 border border-surface-3 rounded-full px-3 py-1 max-w-full">
        <Pencil className="w-3 h-3 text-violet-300/70 flex-shrink-0" />
        <span className="text-gray-500">Renamed session →</span>
        <span className="text-gray-200 font-medium truncate">{title || "(untitled)"}</span>
        {timestamp && (
          <span className="text-[10px] text-gray-600 font-mono flex-shrink-0">
            {formatLocalTime(timestamp)}
          </span>
        )}
      </div>
    </div>
  );
}

/** Compact pill for /command invocations parsed out of TUI markup. */
function CommandPill({ display }: { display: string }) {
  return (
    <div className="inline-flex items-center gap-2 text-sm text-emerald-300 font-mono bg-emerald-500/10 border border-emerald-500/20 rounded-md px-3 py-1.5 max-w-full">
      <span className="text-emerald-500/70">›</span>
      <span className="break-all">{display}</span>
    </div>
  );
}

/** Terminal-style fenced block for stdout/stderr captured from local commands. */
function TerminalBlock({ text, stream }: { text: string; stream: "stdout" | "stderr" }) {
  const cleaned = stripAnsi(text).replace(/^\n+|\n+$/g, "");
  const isErr = stream === "stderr";
  const accent = isErr
    ? "border-red-500/30 bg-red-950/30 text-red-200/90"
    : "border-surface-3 bg-surface-4/60 text-gray-200";
  const labelColor = isErr ? "text-red-300/80" : "text-gray-400";
  return (
    <div className={`rounded-lg border ${accent} overflow-hidden`}>
      <div
        className={`flex items-center gap-1.5 px-3 py-1 text-[10px] uppercase tracking-wider border-b border-current/10 ${labelColor}`}
      >
        <Terminal className="w-3 h-3" />
        <span>{stream}</span>
      </div>
      <pre className="px-3 py-2 text-xs font-mono whitespace-pre-wrap break-words leading-relaxed max-h-96 overflow-y-auto">
        {cleaned}
      </pre>
    </div>
  );
}

/** Subtle inline note for the local-command-caveat banner. */
function CaveatBlock({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-amber-500/15 bg-amber-500/[0.05] px-3 py-1.5 text-[11px] text-amber-200/70">
      <Info className="w-3.5 h-3.5 mt-px flex-shrink-0 opacity-60" />
      <span className="leading-relaxed italic">{stripAnsi(text).trim()}</span>
    </div>
  );
}

/**
 * Render a single segment produced by parseTuiSegments.
 *
 * @param seg - Parsed segment.
 * @param key - React key.
 * @returns The rendered segment.
 */
function renderSegment(seg: TuiSegment, key: number): React.ReactNode {
  switch (seg.kind) {
    case "command":
      return <CommandPill key={key} display={seg.display} />;
    case "stdout":
      return <TerminalBlock key={key} text={seg.text} stream="stdout" />;
    case "stderr":
      return <TerminalBlock key={key} text={seg.text} stream="stderr" />;
    case "caveat":
      return <CaveatBlock key={key} text={seg.text} />;
    case "system-reminder":
      return (
        <CollapsibleBlock
          key={key}
          text={seg.text}
          icon={<AlertTriangle className="w-3.5 h-3.5 text-amber-400/70 flex-shrink-0" />}
          title="System reminder"
          borderClass="border-amber-500/20"
          bgClass="bg-amber-500/5"
          textClass="text-amber-300/80"
        />
      );
    case "persisted-output":
      return (
        <CollapsibleBlock
          key={key}
          text={seg.text}
          icon={<ScrollText className="w-3.5 h-3.5 text-violet-400/60 flex-shrink-0" />}
          title="Persisted output"
          borderClass="border-violet-500/20"
          bgClass="bg-violet-500/5"
          textClass="text-violet-300/80"
        />
      );
    case "text": {
      const cleaned = stripAnsi(seg.text);
      if (!cleaned.trim()) return null;
      return (
        <div key={key} className="min-w-0">
          <MarkdownContent text={cleaned} />
        </div>
      );
    }
  }
}

/** Generic collapsible content block */
function CollapsibleBlock({
  text,
  icon,
  title,
  borderClass,
  bgClass,
  textClass,
  wrap = false,
}: {
  /** Text inside the block. */
  text: string;
  /** Icon shown in the header. */
  icon: React.ReactNode;
  /** Header title. */
  title: string;
  /** Border color class. */
  borderClass: string;
  /** Background color class. */
  bgClass: string;
  /** Text color class. */
  textClass: string;
  /** Let the title wrap onto two lines instead of truncating to one. */
  wrap?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className={`rounded-lg border ${borderClass} ${bgClass} overflow-hidden`}>
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:opacity-80 transition-colors"
      >
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 opacity-60 flex-shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 opacity-60 flex-shrink-0" />
        )}
        {icon}
        <span className={`text-xs ${textClass} ${wrap ? "line-clamp-2 break-words" : "truncate"}`}>
          {title}
        </span>
      </button>
      {expanded && (
        <div className="border-t border-current/10 px-3 py-2">
          <pre className="text-xs opacity-60 whitespace-pre-wrap break-words leading-relaxed max-h-96 overflow-y-auto">
            {text}
          </pre>
        </div>
      )}
    </div>
  );
}

/**
 * Renders a transcript as chat turns: user prompts, assistant text, collapsible thinking blocks,
 * tool calls with their results, and system notices. Thinking blocks start collapsed and are
 * tracked by message index.
 */
export function MessageList({ messages, loading }: MessageListProps) {
  const [expandedThinking, setExpandedThinking] = useState<Set<number>>(() => new Set());
  // Phone layout: token counts only when turned on in the chat's details panel (user, 12/05);
  // the time always shows. The desktop layout has no switch and always shows them.
  const tokensPref = useShowTokens();
  const showTokens = !LEAN || tokensPref;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12 text-gray-500 text-sm">
        Loading conversation...
      </div>
    );
  }

  if (messages.length === 0) {
    return (
      <div className="text-center py-12 text-gray-500 text-sm">No conversation records found.</div>
    );
  }

  const toolResultMap = buildToolResultMap(messages);

  // Track which user messages are pure tool_result (no text) - we merge those into the preceding assistant message
  const userMsgHasText = useMemo(() => {
    const map = new Map<number, boolean>();
    messages.forEach((msg, idx) => {
      if (msg.type !== "user") return;
      const hasText = msg.content.some((c) => c.type === "text");
      map.set(idx, hasText);
    });
    return map;
  }, [messages]);

  const lastSpoken = LEAN ? messages.map((m) => !!spokenText(m)).lastIndexOf(true) : -1;

  // Sender of the last full row drawn (rows that draw nothing don't count); a chip or notice
  // in between starts a new run.
  let shownSender: string | null = null;
  return (
    <div className={LEAN ? "space-y-1" : "space-y-3"}>
      {messages.map((msg, idx) => {
        // Session lifecycle markers (e.g. /rename) render as a centered chip,
        // not as a user/assistant row.
        if (msg.type === "session_event") {
          shownSender = null;
          return <SessionEventRow key={idx} title={msg.title} timestamp={msg.timestamp} />;
        }

        // Skip user messages that are purely tool_result - they're rendered inside ToolCallBlock
        if (msg.type === "user" && !userMsgHasText.get(idx)) {
          return null;
        }

        // The note Claude Code adds after reading an image ("[Image: original 1200x2670, displayed
        // at …]") says nothing to the reader: such a row is left out.
        if (
          msg.content.length > 0 &&
          msg.content.every(
            (b) =>
              b.type === "text" && /^\s*\[Image: original \d+[x×]\d+[^\]]*\]\s*$/.test(b.text || "")
          )
        ) {
          return null;
        }

        // Messages made only of harness notices (background task updates, compaction
        // summaries) render as slim folded rows, without the sender header.
        const noticeOnly =
          msg.type === "user" &&
          msg.content.length > 0 &&
          msg.content.every(
            (b) =>
              b.type === "text" &&
              !!b.text &&
              (isTaskNotification(b.text) ||
                isCompactionSummary(b.text) ||
                isScheduledJob(b.text) ||
                isPeerMessage(b.text))
          );
        if (noticeOnly) {
          shownSender = null;
          return (
            <div key={idx} className={`space-y-1 pr-3 ${LEAN ? "pl-2.5 sm:pl-11" : "pl-11"}`}>
              {msg.content.map((b, bIdx) => renderNotice(b.text || "", bIdx))}
            </div>
          );
        }

        const isAssistant = msg.type === "assistant";
        // The true sender (classified server-side) drives the label + styling.
        // Falls back to the coarse type for older payloads without `sender`.
        const sender: TranscriptSender = msg.sender ?? (isAssistant ? "assistant" : "user");
        const style = SENDER_STYLES[sender] ?? SENDER_STYLES.user;
        const SenderIcon = style.icon;
        const spoken = LEAN ? spokenText(msg) : "";
        // Lean: a run of rows from one sender shows the name once, like a chat app.
        const continued = LEAN && !msg.pending && shownSender === sender;
        shownSender = sender;
        // Token counts kept apart, like other harnesses (user, 12/05): ↓ new input, cache read,
        // cache written (+), ↑ output.
        const cacheRead = msg.usage?.cache_read_input_tokens ?? 0;
        const cacheWrite = msg.usage?.cache_creation_input_tokens ?? 0;
        const inputTotal = msg.usage ? msg.usage.input_tokens + cacheRead + cacheWrite : 0;
        const hasTokens = !!msg.usage && (inputTotal > 0 || msg.usage.output_tokens > 0);

        // Lean: the user's own messages are right-hand bubbles, so it's clear where each one
        // starts and stops between the agent's full-width replies (user, 12/01).
        const bubble = LEAN && sender === "user";
        if (bubble) {
          return (
            <div
              key={idx}
              data-pending={msg.pending ? "true" : undefined}
              data-bubble="user"
              className={`flex justify-end pl-8 sm:pl-16 ${continued ? "mt-1.5" : "mt-4"}${msg.pending && msg.sendState !== "failed" ? " opacity-60" : ""}`}
            >
              <div className="min-w-0 max-w-full space-y-2 rounded-2xl rounded-br-md border border-blue-400/25 bg-blue-500/[0.14] px-3.5 py-2.5 text-gray-100">
                {msg.content.map((block, bIdx) => {
                  if (block.type === "image" && block.src) {
                    return (
                      <TranscriptImage
                        key={bIdx}
                        src={block.src}
                        alt={block.alt || "Attached image"}
                      />
                    );
                  }
                  if (block.type !== "text" || !block.text) return null;
                  const notice = renderNotice(block.text, bIdx);
                  if (notice) return notice;
                  if (hasTuiTags(block.text)) {
                    return (
                      <div key={bIdx} className="space-y-2 min-w-0">
                        {parseTuiSegments(block.text).map((sg, sIdx) => renderSegment(sg, sIdx))}
                      </div>
                    );
                  }
                  return (
                    <div key={bIdx} className="min-w-0">
                      <MarkdownContent text={tidyUserText(stripAnsi(block.text))} />
                    </div>
                  );
                })}
                <div className="-mb-1 flex items-center justify-end gap-2">
                  {msg.pending && <SendState msg={msg} />}
                  {msg.timestamp && !msg.pending && (
                    <span className="font-mono text-[10px] text-blue-200/50">
                      {formatLocalTime(msg.timestamp)}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        }

        return (
          <div
            key={idx}
            data-pending={msg.pending ? "true" : undefined}
            className={`relative flex rounded-xl hover:bg-surface-2/30 ${LEAN ? `gap-3 px-2.5 sm:px-3 ${continued ? "py-1" : "mt-3 py-2 sm:py-2.5"}` : "gap-3 px-3 py-2.5"} transition-colors before:absolute before:left-0 before:top-3 before:bottom-3 before:w-0.5 before:rounded-full before:opacity-60 ${style.accentBar}${msg.pending && msg.sendState !== "failed" ? " opacity-60" : ""}`}
          >
            {/* Avatar */}
            <div
              // Lean phone layout: no avatar column, so text gets the full width.
              className={`flex-shrink-0 w-8 h-8 rounded-full items-center justify-center mt-0.5 shadow-sm ${LEAN ? (continued ? "hidden sm:flex sm:invisible" : "hidden sm:flex") : "flex"} ${style.avatarRing}`}
            >
              <SenderIcon className="w-4 h-4" />
            </div>

            {/* Message body */}
            <div className="flex-1 min-w-0 space-y-2">
              {/* Header line on every row, tool calls included: tokens, time, Listen. A
                  continued run only leaves out the name (user, 12/05). */}
              <div data-testid="message-header" className="flex items-center gap-2 flex-wrap">
                {!continued && (
                  <span className={`text-xs font-semibold tracking-wide ${style.headerText}`}>
                    {style.label}
                  </span>
                )}
                {msg.model && (
                  <span
                    className={`text-[10px] text-gray-400 font-mono bg-surface-3/60 border border-surface-3 rounded px-1.5 py-0.5 ${LEAN ? "hidden sm:inline" : ""}`}
                  >
                    {formatModelName(msg.model)}
                  </span>
                )}
                {/* Token counts, also on phones; left out when both are 0 (Code Mode's inner
                    tool calls are logged as <synthetic> rows with no tokens). */}
                {showTokens && hasTokens && msg.usage && (
                  <span className="text-[10px] text-gray-500 font-mono items-center gap-1 inline-flex">
                    <span className="text-emerald-300/70" title="New input tokens">
                      ↓ {fmt(msg.usage.input_tokens)}
                    </span>
                    {cacheRead > 0 && (
                      <>
                        <span className="text-gray-700">·</span>
                        <span className="text-sky-300/70" title="Read from the prompt cache">
                          cache {fmt(cacheRead)}
                        </span>
                      </>
                    )}
                    {cacheWrite > 0 && (
                      <>
                        <span className="text-gray-700">·</span>
                        <span className="text-violet-300/70" title="Written to the prompt cache">
                          +{fmt(cacheWrite)}
                        </span>
                      </>
                    )}
                    <span className="text-gray-700">·</span>
                    <span className="text-orange-300/70">↑ {fmt(msg.usage.output_tokens)}</span>
                  </span>
                )}
                {msg.pending && <SendState msg={msg} />}
                {msg.timestamp && !msg.pending && (
                  <span className="text-[10px] text-gray-600 ml-auto font-mono">
                    {formatLocalTime(msg.timestamp)}
                  </span>
                )}
                {spoken && <ListenButton text={spoken} />}
              </div>

              {/* Content blocks */}
              {msg.content.map((block, bIdx) => {
                if (block.type === "text" && block.text) {
                  // Task notifications and compaction summaries, folded to one line
                  const notice = renderNotice(block.text, bIdx);
                  if (notice) return notice;

                  // Detect skill content, collapsed by default
                  if (isSkillContent(block.text)) {
                    const pathMatch = block.text.match(/^Base directory for this skill:\s*(\S+)/);
                    const skillPath = pathMatch ? pathMatch[1]! : "Skill";
                    return (
                      <CollapsibleBlock
                        key={bIdx}
                        text={block.text}
                        icon={<ScrollText className="w-3.5 h-3.5 text-blue-400/60 flex-shrink-0" />}
                        title={skillPath}
                        borderClass="border-blue-500/20"
                        bgClass="bg-blue-500/5"
                        textClass="text-blue-400/80"
                      />
                    );
                  }

                  // Mixed TUI markup: caveat / command / stdout / stderr / system-reminder
                  // can appear inline (sometimes interleaved with prose). Parse the text
                  // into segments and render each with the appropriate visual treatment.
                  if (hasTuiTags(block.text)) {
                    const segments = parseTuiSegments(block.text);
                    return (
                      <div key={bIdx} className="space-y-2 min-w-0">
                        {segments.map((s, sIdx) => renderSegment(s, sIdx))}
                      </div>
                    );
                  }

                  return (
                    <div key={bIdx} className="min-w-0">
                      <MarkdownContent
                        text={
                          msg.sender === "user"
                            ? tidyUserText(stripAnsi(block.text))
                            : stripAnsi(block.text)
                        }
                      />
                    </div>
                  );
                }

                if (block.type === "thinking" && block.text) {
                  const thinkKey = idx * 100 + bIdx;
                  // A progress update the agent printed for the user starts open; the set
                  // then holds the ones folded by hand. Hidden reasoning starts folded.
                  const isUpdate = !!block.update;
                  const isExpanded = expandedThinking.has(thinkKey) !== isUpdate;
                  return (
                    <div
                      key={bIdx}
                      data-update={isUpdate ? "true" : undefined}
                      className="rounded-lg border border-amber-500/20 bg-amber-500/5 overflow-hidden"
                    >
                      <button
                        onClick={() =>
                          setExpandedThinking((prev) => {
                            const next = new Set(prev);
                            if (next.has(thinkKey)) next.delete(thinkKey);
                            else next.add(thinkKey);
                            return next;
                          })
                        }
                        className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-amber-500/10 transition-colors"
                      >
                        <ChevronRight
                          className={`w-3.5 h-3.5 text-amber-500/60 transition-transform duration-150 ${
                            isExpanded ? "rotate-90" : ""
                          }`}
                        />
                        <Brain className="w-3.5 h-3.5 text-amber-400/80" />
                        <span className="text-xs text-amber-200/90 font-medium">
                          {isUpdate ? "Update" : "Thinking"}
                        </span>
                        {!isExpanded && (
                          <span className="text-[10px] text-amber-300/40 font-mono ml-auto">
                            {block.text.length.toLocaleString()} chars
                          </span>
                        )}
                      </button>
                      {isExpanded && (
                        <div className="border-t border-amber-500/10 px-3 py-2 text-amber-100/80">
                          <MarkdownContent text={block.text} dense={!isUpdate} />
                        </div>
                      )}
                    </div>
                  );
                }

                if (block.type === "tool_use") {
                  const matchedResult = block.id ? (toolResultMap.get(block.id) ?? null) : null;
                  return <ToolCallBlock key={bIdx} toolUse={block} toolResult={matchedResult} />;
                }

                if (block.type === "image" && block.src) {
                  return (
                    <TranscriptImage
                      key={bIdx}
                      src={block.src}
                      alt={block.alt || "Attached image"}
                    />
                  );
                }

                // tool_result blocks rendered inside ToolCallBlock, skip standalone
                return null;
              })}
              {idx === lastSpoken && <ListenButton text={spoken} labeled />}
            </div>
          </div>
        );
      })}
    </div>
  );
}
