/**
 * @file SessionReply.model.test.tsx
 * @description Tests for picking a model and a thinking effort: on a live chat, on an ended one, and on the New task page.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import {
  act,
  cleanup as cleanupAll,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import type { Session } from "../../lib/types";
import { NewTask } from "../../pages/NewTask";
import { SessionReply } from "../SessionReply";

vi.mock("../../lib/api", () => ({
  api: {
    defaults: { get: vi.fn(), set: vi.fn() },
    run: { list: vi.fn(), cwds: vi.fn() },
    jobs: { list: vi.fn(), timers: vi.fn() },
    sessions: { list: vi.fn(), get: vi.fn() },
    terminal: {
      codeMode: vi.fn(),
      get: vi.fn(),
      model: vi.fn(),
      effort: vi.fn(),
      setEffort: vi.fn(),
      spawn: vi.fn(),
      send: vi.fn(),
      codexModels: vi.fn(),
      codexSettings: vi.fn(),
      codexSwitch: vi.fn(),
    },
  },
}));

const base = {
  id: "a",
  name: "My task",
  status: "active",
  provider: "claude",
  model: "claude-opus-5-5",
  cwd: "/tmp",
  started_at: new Date().toISOString(),
  awaiting_input_since: new Date().toISOString(),
  awaiting_reason: "stop",
};
const show = async (over: object = {}) => {
  render(
    <MemoryRouter>
      <SessionReply session={{ ...base, ...over } as unknown as Session} />
    </MemoryRouter>
  );
  await act(async () => {});
};
const button = (name: string) => screen.getByRole("button", { name });
const chip = (kind: string, name: string) =>
  within(screen.getByRole("group", { name: kind })).getByRole("button", { name });
const click = (name: string) => act(async () => void fireEvent.click(button(name)));

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  vi.mocked(api.run.list).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.run.cwds).mockResolvedValue({ items: [] });
  vi.mocked(api.jobs.list).mockResolvedValue({ jobs: [] });
  vi.mocked(api.jobs.timers).mockResolvedValue({ sessions: [] });
  vi.mocked(api.terminal.get).mockResolvedValue({ pane: "%1", screen: "> " });
  vi.mocked(api.terminal.effort).mockResolvedValue({ effort: "medium" });
  vi.mocked(api.terminal.spawn).mockResolvedValue({ pane: "%2", sessionId: "a", ready: true });
  vi.mocked(api.defaults.get).mockResolvedValue({ model: "", effort: "", codeMode: false });
  vi.mocked(api.terminal.codeMode).mockResolvedValue({ codeMode: false });
});

describe("model of a live chat", () => {
  it("shows the current one, switches this chat and says what Claude answered", async () => {
    vi.mocked(api.terminal.model).mockResolvedValue({
      ok: true,
      message: "Set model to Sonnet 5.5",
    });
    await show();
    expect(screen.queryByRole("button", { name: "Sonnet" })).toBeNull();
    await click("Model");
    expect(button("Opus")).toHaveAttribute("aria-pressed", "true");
    await click("Sonnet");
    expect(api.terminal.model).not.toHaveBeenCalled();
    expect(screen.getByText(/Switch to Sonnet 5.5\?/)).toBeInTheDocument();
    await click("Yes, switch");
    expect(api.terminal.model).toHaveBeenCalledWith("a", "sonnet");
    expect(screen.getByText("Set model to Sonnet 5.5")).toBeInTheDocument();
    expect(button("Sonnet")).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the old one marked and shows why when the switch fails", async () => {
    vi.mocked(api.terminal.model).mockRejectedValue(new Error("there is a draft in its input"));
    await show();
    await click("Model");
    await click("Haiku");
    await click("Yes, switch");
    expect(screen.getByText("there is a draft in its input")).toBeInTheDocument();
    expect(button("Opus")).toHaveAttribute("aria-pressed", "true");
  });

  it("Cancel keeps the current model and sends nothing", async () => {
    await show();
    await click("Model");
    await click("Sonnet");
    await click("Cancel");
    expect(api.terminal.model).not.toHaveBeenCalled();
    expect(screen.queryByText(/Switch to/)).toBeNull();
    expect(button("Opus")).toHaveAttribute("aria-pressed", "true");
  });

  it("can't switch while it works", async () => {
    vi.mocked(api.terminal.get).mockResolvedValue({ pane: "%1", screen: "esc to interrupt" });
    await show();
    await click("Model");
    expect(button("Sonnet")).toBeDisabled();
  });

  it("says it is the main agent's while a subagent is on screen, and still switches it", async () => {
    vi.mocked(api.terminal.model).mockResolvedValue({ ok: true, message: "Set model to Haiku" });
    render(
      <MemoryRouter>
        <SessionReply session={base as unknown as Session} viewingSubagent />
      </MemoryRouter>
    );
    await act(async () => {});
    await click("Main model");
    expect(screen.getByText(/This is the main agent's model/)).toBeInTheDocument();
    await click("Haiku");
    await click("Yes, switch");
    expect(api.terminal.model).toHaveBeenCalledWith("a", "haiku");
  });
});

describe("model and reasoning level of a Codex chat", () => {
  const catalog = {
    models: [
      {
        id: "gpt-a",
        label: "GPT-A",
        hint: "",
        efforts: ["low", "high", "max"],
        defaultEffort: "low",
      },
      {
        id: "gpt-b",
        label: "GPT-B",
        hint: "",
        efforts: ["low", "medium"],
        defaultEffort: "medium",
      },
    ],
    defaults: { model: "gpt-a", effort: "high" },
  };
  beforeEach(() => {
    vi.mocked(api.terminal.codexModels).mockResolvedValue(catalog);
    vi.mocked(api.terminal.codexSettings).mockResolvedValue({
      model: "gpt-a",
      effort: "high",
      live: true,
    });
  });

  it("shows the current pick of a live chat and switches both in one go", async () => {
    vi.mocked(api.terminal.codexSwitch).mockResolvedValue({
      ok: true,
      message: "Model changed to gpt-b medium for this session only",
    });
    await show({ provider: "codex", model: "gpt-a" });
    await click("Model");
    expect(api.terminal.codexSettings).toHaveBeenCalledWith("a");
    expect(button("GPT-A")).toHaveAttribute("aria-pressed", "true");
    expect(chip("Reasoning", "High")).toHaveAttribute("aria-pressed", "true");
    // Claude's own pickers are not shown.
    expect(screen.queryByRole("button", { name: "Opus" })).toBeNull();
    vi.mocked(api.terminal.codexSettings).mockResolvedValue({
      model: "gpt-b",
      effort: "medium",
      live: true,
    });
    await click("GPT-B");
    expect(api.terminal.codexSwitch).toHaveBeenCalledWith("a", { model: "gpt-b" });
    expect(api.terminal.model).not.toHaveBeenCalled();
    expect(
      screen.getByText("Model changed to gpt-b medium for this session only")
    ).toBeInTheDocument();
    expect(button("GPT-B")).toHaveAttribute("aria-pressed", "true");
    expect(chip("Reasoning", "Medium")).toHaveAttribute("aria-pressed", "true");
    // Only the levels the model takes.
    expect(within(screen.getByRole("group", { name: "Reasoning" })).queryByText("Max")).toBeNull();
  });

  it("an ended chat continues on the picked model and level", async () => {
    vi.mocked(api.terminal.get).mockRejectedValue(new Error("not running in tmux"));
    await show({ provider: "codex", status: "completed", awaiting_input_since: null });
    await click("Model");
    await click("GPT-A");
    await act(async () => void fireEvent.click(chip("Reasoning", "Max")));
    const box = screen.getByPlaceholderText("Continue this session…");
    fireEvent.change(box, { target: { value: "go on" } });
    await act(async () => void fireEvent.keyDown(box, { key: "Enter", ctrlKey: true }));
    await act(async () => {});
    expect(api.terminal.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "codex",
        resumeSessionId: "a",
        model: "gpt-a",
        effort: "max",
      })
    );
    expect(api.terminal.codexSwitch).not.toHaveBeenCalled();
  });
});

describe("effort of a live chat", () => {
  it("shows the current one, switches this chat and says what Claude answered", async () => {
    vi.mocked(api.terminal.setEffort).mockResolvedValue({
      ok: true,
      message: "Set effort level to xhigh (this session only)",
    });
    await show();
    await click("Model");
    expect(api.terminal.effort).toHaveBeenCalledWith("a");
    expect(button("Medium")).toHaveAttribute("aria-pressed", "true");
    await click("xHigh");
    expect(api.terminal.setEffort).toHaveBeenCalledWith("a", "xhigh");
    expect(api.terminal.model).not.toHaveBeenCalled();
    expect(screen.getByText("Set effort level to xhigh (this session only)")).toBeInTheDocument();
    expect(button("xHigh")).toHaveAttribute("aria-pressed", "true");
    expect(button("Medium")).toHaveAttribute("aria-pressed", "false");
    expect(button("Opus")).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the old one marked and shows why when the switch fails", async () => {
    vi.mocked(api.terminal.setEffort).mockRejectedValue(new Error("the session is working"));
    await show();
    await click("Model");
    await click("Max");
    expect(screen.getByText("the session is working")).toBeInTheDocument();
    expect(button("Medium")).toHaveAttribute("aria-pressed", "true");
  });

  it("marks none when it is not known, and can't switch while it works", async () => {
    vi.mocked(api.terminal.effort).mockRejectedValue(new Error("HTTP 500"));
    vi.mocked(api.terminal.get).mockResolvedValue({ pane: "%1", screen: "esc to interrupt" });
    await show();
    await click("Model");
    for (const name of ["Low", "Medium", "High", "xHigh", "Max"]) {
      expect(button(name)).toHaveAttribute("aria-pressed", "false");
      expect(button(name)).toBeDisabled();
    }
  });
});

describe("model of an ended chat", () => {
  const send = async () => {
    fireEvent.change(screen.getByPlaceholderText("Continue this session…"), {
      target: { value: "go on" },
    });
    await click("Send");
  };

  it("continues on the picked one", async () => {
    await show({ status: "completed" });
    await click("Model");
    await click("Haiku");
    expect(api.terminal.model).not.toHaveBeenCalled();
    await send();
    expect(api.terminal.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ resumeSessionId: "a", model: "haiku" })
    );
  });

  it("continues with the picked effort", async () => {
    await show({ status: "completed" });
    await click("Model");
    expect(chip("Effort", "Default")).toHaveAttribute("aria-pressed", "true");
    await click("High");
    expect(api.terminal.setEffort).not.toHaveBeenCalled();
    await send();
    const sent = vi.mocked(api.terminal.spawn).mock.calls[0]![0];
    expect(sent).toMatchObject({ resumeSessionId: "a", effort: "high" });
    expect(sent).not.toHaveProperty("model");
  });

  it("sends no model or effort unless one is picked", async () => {
    await show({ status: "completed" });
    await send();
    expect(vi.mocked(api.terminal.spawn).mock.calls[0]![0]).not.toHaveProperty("model");
    expect(vi.mocked(api.terminal.spawn).mock.calls[0]![0]).not.toHaveProperty("effort");
  });
});

describe("model and effort of a new task", () => {
  const open = async () => {
    render(
      <MemoryRouter
        initialEntries={[{ pathname: "/new", state: { prompt: "do it", cwd: "/tmp" } }]}
      >
        <NewTask />
      </MemoryRouter>
    );
    await act(async () => {});
  };

  it("is Claude's default unless picked", async () => {
    await open();
    expect(chip("Model", "Default")).toHaveAttribute("aria-pressed", "true");
    expect(chip("Effort", "Default")).toHaveAttribute("aria-pressed", "true");
    await click("Start");
    expect(vi.mocked(api.terminal.spawn).mock.calls[0]![0]).not.toHaveProperty("model");
    expect(vi.mocked(api.terminal.spawn).mock.calls[0]![0]).not.toHaveProperty("effort");
  });

  it("is the picked one, and is dropped for Codex", async () => {
    await open();
    await click("Fable");
    await click("Max");
    await click("Codex");
    expect(screen.queryByRole("button", { name: "Fable" })).toBeNull();
    // Claude's effort row is gone (Codex has its own reasoning row).
    expect(screen.queryByRole("group", { name: "Effort" })).toBeNull();
    await click("Start");
    expect(vi.mocked(api.terminal.spawn).mock.calls[0]![0]).not.toHaveProperty("model");
    expect(vi.mocked(api.terminal.spawn).mock.calls[0]![0]).not.toHaveProperty("effort");
  });

  it("for Codex: Codex's own models and the picked model's levels are sent", async () => {
    vi.mocked(api.terminal.codexModels).mockResolvedValue({
      models: [
        {
          id: "gpt-a",
          label: "GPT-A",
          hint: "",
          efforts: ["low", "high", "max"],
          defaultEffort: "low",
        },
        {
          id: "gpt-b",
          label: "GPT-B",
          hint: "",
          efforts: ["low", "medium"],
          defaultEffort: "medium",
        },
      ],
      defaults: { model: "gpt-a", effort: "high" },
    });
    await open();
    await click("Codex");
    await act(async () => {});
    await click("GPT-A");
    await act(async () => void fireEvent.click(chip("Reasoning", "Max")));
    // A model that doesn't take the level clears it.
    await click("GPT-B");
    expect(chip("Reasoning", "Default")).toHaveAttribute("aria-pressed", "true");
    await click("GPT-A");
    await act(async () => void fireEvent.click(chip("Reasoning", "High")));
    await click("Start");
    expect(api.terminal.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "codex", model: "gpt-a", effort: "high" })
    );
    expect(vi.mocked(api.terminal.spawn).mock.calls[0]![0]).not.toHaveProperty("codeMode");
  });

  it("is sent when picked", async () => {
    await open();
    await click("Fable");
    await click("xHigh");
    await click("Start");
    expect(api.terminal.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "claude", model: "fable", effort: "xhigh" })
    );
  });
});

describe("Code Mode", () => {
  const openNew = async () => {
    render(
      <MemoryRouter
        initialEntries={[{ pathname: "/new", state: { prompt: "do it", cwd: "/tmp" } }]}
      >
        <NewTask />
      </MemoryRouter>
    );
    await act(async () => {});
  };

  it("a new task starts from the dashboard's defaults", async () => {
    vi.mocked(api.defaults.get).mockResolvedValue({
      model: "sonnet",
      effort: "high",
      codeMode: true,
    });
    await openNew();
    expect(chip("Model", "Sonnet")).toHaveAttribute("aria-pressed", "true");
    expect(chip("Effort", "High")).toHaveAttribute("aria-pressed", "true");
    expect(chip("Code Mode", "On")).toHaveAttribute("aria-pressed", "true");
    await click("Start");
    expect(api.terminal.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ model: "sonnet", effort: "high", codeMode: true })
    );
  });

  it("is off unless picked, sent when picked, and not sent for Codex", async () => {
    await openNew();
    expect(chip("Code Mode", "Off")).toHaveAttribute("aria-pressed", "true");
    await act(async () => void fireEvent.click(chip("Code Mode", "On")));
    await click("Start");
    expect(api.terminal.spawn).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: "claude", codeMode: true })
    );
    cleanupAll();
    await openNew();
    await click("Codex");
    expect(screen.queryByRole("group", { name: "Code Mode" })).toBeNull();
    await click("Start");
    expect(vi.mocked(api.terminal.spawn).mock.lastCall![0]).not.toHaveProperty("codeMode");
  });

  it("a chat shows the mode it started with, which can't be changed", async () => {
    vi.mocked(api.terminal.codeMode).mockResolvedValue({ codeMode: true });
    await show({ status: "completed" });
    await click("Model");
    expect(api.terminal.codeMode).toHaveBeenCalledWith("a");
    expect(chip("Code Mode", "On")).toHaveAttribute("aria-pressed", "true");
    expect(chip("Code Mode", "Off")).toBeDisabled();
  });
});

describe("older versions", () => {
  const openNew = async () => {
    render(
      <MemoryRouter
        initialEntries={[{ pathname: "/new", state: { prompt: "do it", cwd: "/tmp" } }]}
      >
        <NewTask />
      </MemoryRouter>
    );
    await act(async () => {});
  };

  it("fold out, are sent by full id, and turn Code Mode off", async () => {
    await openNew();
    await act(async () => void fireEvent.click(chip("Code Mode", "On")));
    expect(screen.queryByRole("button", { name: "Opus 4.8" })).toBeNull();
    await click("Older versions (9)");
    await click("Opus 4.8");
    expect(button("Opus 4.8")).toHaveAttribute("aria-pressed", "true");
    expect(chip("Code Mode", "Off")).toHaveAttribute("aria-pressed", "true");
    expect(chip("Code Mode", "On")).toBeDisabled();
    await click("Start");
    const sent = vi.mocked(api.terminal.spawn).mock.calls[0]![0];
    expect(sent).toMatchObject({ model: "claude-opus-4-8", codeMode: false });
  });

  it("a live chat on an older version shows it picked and switches by full id", async () => {
    vi.mocked(api.terminal.model).mockResolvedValue({
      ok: true,
      message: "Set model to Sonnet 4.6 for this session only",
    });
    await show({ model: "claude-sonnet-5" });
    await click("Model");
    expect(button("Sonnet 5")).toHaveAttribute("aria-pressed", "true");
    await click("Sonnet 4.6");
    await click("Yes, switch");
    expect(api.terminal.model).toHaveBeenCalledWith("a", "claude-sonnet-4-6");
  });

  it("are not offered on a Code Mode chat", async () => {
    vi.mocked(api.terminal.codeMode).mockResolvedValue({ codeMode: true });
    await show();
    await click("Model");
    expect(button("Sonnet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Older versions/ })).toBeNull();
  });
});

describe("send now", () => {
  it("shows with a queued message and presses Ctrl+X Ctrl+S", async () => {
    const working = "❯ do it\n  ⎿  Queued · ctrl+x ctrl+s to send now\n  esc to interrupt";
    vi.mocked(api.terminal.get).mockResolvedValue({ pane: "%1", screen: working });
    vi.mocked(api.terminal.send).mockResolvedValue({ ok: true, screen: "> " } as never);
    await show({ awaiting_input_since: null, awaiting_reason: null });
    await click("Send now");
    expect(api.terminal.send).toHaveBeenCalledWith("a", { keys: ["C-x", "C-s"] });
  });

  it("shows on a narrow pane whose footer is cut short", async () => {
    // Real 52-column pane: the footer reads "esc to in…" and the message is queued.
    const narrow =
      "❯ cap it at 10 more\n  ⎿  Queued · ctrl+x ctrl+s to send now\n" +
      "✶ Swooping… (2m 20s · ↓ 1.9k tokens)\n" +
      "  ⏵⏵ bypass permissions on · 3 shells · esc to in…";
    vi.mocked(api.terminal.get).mockResolvedValue({ pane: "%1", screen: narrow });
    await show({ awaiting_input_since: null, awaiting_reason: null });
    expect(await screen.findByRole("button", { name: /Send now/ })).toBeInTheDocument();
    expect(screen.getByText("Working…")).toBeInTheDocument();
  });

  it("is not shown while it works with nothing queued", async () => {
    vi.mocked(api.terminal.get).mockResolvedValue({
      pane: "%1",
      screen: "✶ Working…\n  esc to interrupt",
    });
    await show({ awaiting_input_since: null, awaiting_reason: null });
    expect(await screen.findByText("Working…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send now" })).toBeNull();
  });

  it("is not shown while it waits for you", async () => {
    await show();
    expect(screen.queryByRole("button", { name: "Send now" })).toBeNull();
  });
});

describe("raw screen while it asks", () => {
  const MENU = [
    " ☐ Color",
    "",
    "Which color?",
    "",
    "❯ 1. Red (warm)",
    "     Warm color option",
    "  2. Blue (cool)",
    "     Cool color option",
    "  3. Type something.",
    "────────",
    "  4. Chat about this",
    "",
    "Enter to select · ↑/↓ to navigate · Esc to cancel",
  ].join("\n");
  const screenShown = () => document.querySelector("pre") !== null;

  it("stays folded when a question card shows, even if it was marked asking first", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(api.terminal.get).mockResolvedValue({ pane: "%1", screen: "> " });
      await show({ awaiting_reason: "notification" });
      vi.mocked(api.terminal.get).mockResolvedValue({ pane: "%1", screen: MENU });
      await act(async () => void vi.advanceTimersByTime(10000));
      await act(async () => {});
      expect(screen.getByRole("button", { name: /Blue \(cool\)/ })).toBeInTheDocument();
      expect(screenShown()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens when it asks something the card can't show", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(api.terminal.get).mockResolvedValue({ pane: "%1", screen: "Something odd?" });
      await show({ awaiting_reason: "notification" });
      expect(screenShown()).toBe(false);
      await act(async () => void vi.advanceTimersByTime(5000));
      expect(screenShown()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
