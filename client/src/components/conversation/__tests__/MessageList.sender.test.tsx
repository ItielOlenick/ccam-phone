/**
 * @file MessageList.sender.test.tsx
 * @description Verifies true transcript sender labels plus safe persisted-image
 * rendering, avoiding blanket user attribution and raw image-path exposure.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */
/*
 * GENERATED_MAINTAINER_REFERENCE:BEGIN
 *
 * AUTO-GENERATED MAINTAINER REFERENCE — DO NOT EDIT THIS BLOCK BY HAND.
 * It is derived from the current TypeScript AST and repository-area contracts.
 * Regenerate after structural edits so imports, exports, landmarks, and checks stay current.
 *
 * **Module:** client/src/components/conversation/__tests__/MessageList.sender.test.tsx
 * **Area:** client test
 * **Responsibility:**
 * Verifies true transcript sender labels plus safe persisted-image rendering, avoiding blanket user
 * attribution and raw image-path exposure.
 *
 * ## Architectural boundary
 * - Protects an observable client contract using Vitest and, for UI, Testing Library semantics.
 * - The test should fail for a meaningful production regression, not for harmless implementation
 *   rearrangement.
 * - Mocks isolate unavailable boundaries; they should not replace the behavior that the test claims
 *   to prove.
 *
 * ## Local dependency edges
 * - `../../../lib/types` — repository-local contract consumed by this module; review its exports
 *   before changing assumptions here.
 * - `../MessageList` — repository-local contract consumed by this module; review its exports before
 *   changing assumptions here.
 *
 * ## Package dependency edges
 * - `@testing-library/react` — external package boundary; keep usage within the installed version
 *   and the repository's existing adapter patterns.
 * - `vitest` — external package boundary; keep usage within the installed version and the
 *   repository's existing adapter patterns.
 *
 * ## Top-level implementation landmarks
 * - `msg` (function) — top-level declaration that helps orient code review and focused test
 *   selection.
 *
 * ## Named test contracts
 * - `falls back to type-based labels when sender is absent (legacy payloads)` — executable behavior
 *   named by this suite; preserve the observable contract or update the test with rationale.
 * - `labels each row by its sender, not blanket 'User'` — executable behavior named by this suite;
 *   preserve the observable contract or update the test with rationale.
 * - `MessageList — sender attribution` — executable behavior named by this suite; preserve the
 *   observable contract or update the test with rationale.
 * - `renders a persisted transcript image without exposing its source path` — executable behavior
 *   named by this suite; preserve the observable contract or update the test with rationale.
 *
 * ## Area invariants
 * - Name the user-visible or contract-level behavior in each test title so failures explain the
 *   regression.
 * - Query rendered UI by role, accessible name, or meaningful text before reaching for
 *   implementation selectors.
 * - Reset mocks, timers, globals, storage, and DOM state so execution order cannot change outcomes.
 * - Await asynchronous rendering and user interactions instead of relying on arbitrary sleeps.
 * - Keep fixtures minimal but structurally realistic, including provider and source fields used by
 *   production branches.
 * - Assert important negative behavior when duplicate events, stale responses, or absent data are
 *   the known risk.
 * - Avoid snapshots for volatile values unless serializers normalize them and review remains
 *   readable.
 * - Exercise keyboard and accessibility behavior for controls whose semantics matter beyond visual
 *   output.
 * - Do not assert internal hook state when the same contract can be observed through rendered
 *   output or callbacks.
 * - When fixing a regression, prove the test fails on the broken implementation before accepting
 *   the fix.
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
 * - Run `npm run test:client` and resolve failures before widening the verification scope.
 * - Run `npm run typecheck:client` and resolve failures before widening the verification scope.
 * - Run `npm run verify` and resolve failures before widening the verification scope.
 *
 * ## Reference maintenance
 * - Regenerate all tracked references with `node scripts/maintain-typescript-docs.ts --write` .
 * - Check this module without writing via
 *   `node scripts/maintain-typescript-docs.ts --check client/src/components/conversation/__tests__/MessageList.sender.test.tsx`
 *   .
 * - Prove existing-file edits are comments/trivia only with
 *   `node scripts/verify-typescript-comment-only.ts origin/master` .
 * - Review the regenerated diff: generated structure is evidence, not a substitute for
 *   understanding runtime behavior.
 *
 * GENERATED_MAINTAINER_REFERENCE:END
 */

/* =============================================================================
 * TEST_CONTRACT_GUIDE — executable-specification map (documentation only)
 * =============================================================================
 * Path: `client/src/components/conversation/__tests__/MessageList.sender.test.tsx`
 *
 * Scope
 * Verifies true transcript sender labels plus safe persisted-image rendering, avoiding blanket user
 * attribution and raw image-path exposure.
 *
 * Subjects and collaborators
 * - `../MessageList` — local module imported by this suite.
 * - `../../../lib/types` — local module imported by this suite.
 *
 * Harness and isolation
 * - Vitest supplies suite lifecycle, spies, mocks, and assertions; every case must be
 *   order-independent.
 * - React Testing Library drives the rendered UI through accessible roles, labels, and user-visible
 *   text.
 *
 * Suite groups
 * - `MessageList — sender attribution`
 *
 * Protected behavior
 * - labels each row by its sender, not blanket 'User'
 * - falls back to type-based labels when sender is absent (legacy payloads)
 * - renders a persisted transcript image without exposing its source path
 *
 * Maintenance rules
 * - Keep assertions at observable boundaries: rendered output, public return values, emitted events, or
 *   wire payloads.
 * - When behavior changes intentionally, update the matching case title and this map in the same
 *   review.
 * - Prefer one reason for failure per case; shared setup may remove noise but must not hide the state
 *   under test.
 * - Reset spies, fake timers, storage, and singleton subscriptions so reruns and shuffled execution
 *   remain stable.
 * - Add regression coverage beside the narrowest existing group that expresses the affected user or API
 *   contract.
 * - Query the UI by role or accessible name first; test IDs are reserved for structure with no semantic
 *   selector.
 * - Keep client fixtures aligned with `lib/types.ts` and server response shapes so mocks do not mask
 *   contract drift.
 *
 * Verification
 * - Run `npm run test:client` and `npm run typecheck:client` after changing this area.
 * - The repository-wide `npm run verify` gate also checks headers, formatting, server tests, and client
 *   tests.
 * ============================================================================= */
import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MessageList } from "../MessageList";
import type { TranscriptMessage } from "../../../lib/types";

function msg(partial: Partial<TranscriptMessage>): TranscriptMessage {
  return {
    type: "user",
    timestamp: "2026-06-26T08:14:00.000Z",
    content: [{ type: "text", text: "hello" }],
    ...partial,
  } as TranscriptMessage;
}

describe("MessageList — sender attribution", () => {
  it("labels each row by its sender, not blanket 'User'", () => {
    const messages: TranscriptMessage[] = [
      msg({ sender: "user", content: [{ type: "text", text: "spin up a team" }] }),
      msg({
        type: "assistant",
        sender: "assistant",
        content: [{ type: "text", text: "on it" }],
      }),
      msg({
        sender: "system",
        content: [{ type: "text", text: "Injected harness context" }],
      }),
      msg({ sender: "orchestrator", content: [{ type: "text", text: "Light research task…" }] }),
    ];
    render(<MessageList messages={messages} loading={false} />);

    expect(screen.getByText("User")).toBeInTheDocument();
    expect(screen.getByText("Assistant")).toBeInTheDocument();
    expect(screen.getByText("System")).toBeInTheDocument();
    expect(screen.getByText("Main agent")).toBeInTheDocument();
  });

  it("folds task notifications and compaction summaries into one-line rows without a header", () => {
    const messages: TranscriptMessage[] = [
      msg({
        sender: "system",
        content: [
          {
            type: "text",
            text: '<task-notification>\n<task-id>x</task-id>\n<summary>Monitor event: "Watch deploy"</summary>\n<event>18:32:47 status=RESIZING</event>\n</task-notification>',
          },
        ],
      }),
      msg({
        sender: "system",
        content: [
          {
            type: "text",
            text: "This session is being continued from a previous conversation that ran out of context.",
          },
        ],
      }),
    ];
    render(<MessageList messages={messages} loading={false} />);

    expect(screen.getByText("Watch deploy · 18:32:47 status=RESIZING")).toBeInTheDocument();
    expect(
      screen.getByText("Context compacted · summary of the earlier conversation")
    ).toBeInTheDocument();
    expect(screen.queryByText("System")).not.toBeInTheDocument();
    expect(screen.queryByText(/ran out of context/)).not.toBeInTheDocument();
  });

  it("folds a message from another session into its own row, opened by a tap", () => {
    const wrapped =
      '<cross-session-message from="uds:/run/user/1000/cc-socks/1.sock" from-name="api-18" from-mode="bypass">\nPlease hold the restart.\nJob 20 is running.\n</cross-session-message>';
    const messages: TranscriptMessage[] = [
      // Delivered while the session worked: the tag alone.
      msg({ sender: "system", content: [{ type: "text", text: wrapped }] }),
      // Delivered while it was idle: a lead line before the tag, handling notes after it.
      msg({
        sender: "system",
        content: [
          {
            type: "text",
            text: `Another Claude session sent a message:\n${wrapped.replace("api-18", "web-66")}\n\nThis came from another Claude session, not typed by your user.`,
          },
        ],
      }),
    ];
    render(<MessageList messages={messages} loading={false} />);

    const first = screen.getByText("Message from session api-18 · Please hold the restart.");
    expect(
      screen.getByText("Message from session web-66 · Please hold the restart.")
    ).toBeInTheDocument();
    expect(screen.queryByText("System")).not.toBeInTheDocument();
    expect(screen.queryByText(/Job 20 is running/)).not.toBeInTheDocument();
    fireEvent.click(first);
    const body = screen.getByText(/Job 20 is running/);
    expect(body.textContent).not.toMatch(/cross-session-message|not typed by your user/);
  });

  it("falls back to type-based labels when sender is absent (legacy payloads)", () => {
    const messages: TranscriptMessage[] = [
      msg({ content: [{ type: "text", text: "hi there" }] }), // no sender → "User"
      msg({ type: "assistant", content: [{ type: "text", text: "hello" }] }), // → "Assistant"
    ];
    render(<MessageList messages={messages} loading={false} />);
    expect(screen.getByText("User")).toBeInTheDocument();
    expect(screen.getByText("Assistant")).toBeInTheDocument();
  });

  it("renders a persisted transcript image without exposing its source path", () => {
    render(
      <MessageList
        loading={false}
        messages={[
          msg({
            content: [
              { type: "image", src: "data:image/png;base64,AA==", alt: "Attached image" },
              { type: "text", text: "Please review this contrast." },
            ],
          }),
        ]}
      />
    );

    const image = screen.getByRole("img", { name: "Attached image" });
    expect(image).toHaveAttribute("src", "data:image/png;base64,AA==");
    expect(screen.getByText("Please review this contrast.")).toBeInTheDocument();
  });

  it("shows an on-screen progress update open in its block and keeps plain thinking folded", () => {
    const messages: TranscriptMessage[] = [
      msg({
        type: "assistant",
        sender: "assistant",
        content: [{ type: "thinking", text: "Build died; checking the logs.", update: true }],
      }),
      msg({
        type: "assistant",
        sender: "assistant",
        content: [{ type: "thinking", text: "private reasoning" }],
      }),
    ];
    render(<MessageList messages={messages} loading={false} />);

    expect(screen.getByText("Build died; checking the logs.")).toBeInTheDocument();
    expect(screen.queryByText("private reasoning")).not.toBeInTheDocument();
    expect(screen.getAllByText("Thinking")).toHaveLength(1);

    // The update's block folds by hand, and the thinking block opens.
    fireEvent.click(screen.getByText("Update"));
    expect(screen.queryByText("Build died; checking the logs.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Thinking"));
    expect(screen.getByText("private reasoning")).toBeInTheDocument();
  });

  it("shows token counts on real turns and leaves them off rows with no tokens", () => {
    const messages: TranscriptMessage[] = [
      msg({
        type: "assistant",
        sender: "assistant",
        model: "claude-opus-5-5",
        usage: { input_tokens: 1200, output_tokens: 345 },
        content: [{ type: "text", text: "Real turn" }],
      }),
      msg({ type: "user", sender: "user", content: [{ type: "text", text: "ok" }] }),
      msg({
        type: "assistant",
        sender: "assistant",
        model: "<synthetic>",
        usage: { input_tokens: 0, output_tokens: 0 },
        content: [{ type: "text", text: "Code Mode inner call" }],
      }),
    ];
    render(<MessageList messages={messages} loading={false} />);
    expect(screen.getAllByText(/^↓/)).toHaveLength(1);
    expect(screen.getAllByText(/^↑/)).toHaveLength(1);
  });

  it("shows a tool call's description under the tool name while the block is folded", () => {
    const messages: TranscriptMessage[] = [
      msg({
        type: "assistant",
        sender: "assistant",
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "Bash",
            input: { command: "npm run build", description: "Build the client" },
          },
          {
            type: "tool_use",
            id: "t2",
            name: "REPL",
            input: { code: "await file('a.md').text()", description: "Read the handoff file" },
          },
          { type: "tool_use", id: "t3", name: "Read", input: { file_path: "/tmp/a.md" } },
          {
            type: "tool_use",
            id: "t4",
            name: "Bash",
            input: {
              _truncated: '{"command":"cat <<EOF…[truncated]',
              description: "Write the big file",
            },
          },
        ],
      }),
    ];
    const { container } = render(<MessageList messages={messages} loading={false} />);

    expect(screen.getByText("Build the client")).toBeInTheDocument();
    expect(screen.getByText("Read the handoff file")).toBeInTheDocument();
    // An input too large to keep still shows its description.
    expect(screen.getByText("Write the big file")).toBeInTheDocument();
    expect(container.querySelectorAll('[data-tool-description="true"]')).toHaveLength(3);
    // Folded: the command shows only in the one-line header, not as a code pane.
    expect(screen.queryByText("Command")).not.toBeInTheDocument();

    // Open, the description stays where it was and is not repeated in the body.
    fireEvent.click(screen.getByText("Build the client"));
    expect(screen.getByText("Command")).toBeInTheDocument();
    expect(screen.getAllByText("Build the client")).toHaveLength(1);
  });
});
