/**
 * @file auto-trust.test.js
 * @description Claude's and Codex's folder trust questions are answered "Yes" in a dashboard window
 * for a folder inside the covered root, once: from "No, exit" (where Claude's menu opens) it moves
 * down first, from Codex's "Back" up, and presses Enter only after "Yes" shows selected. Outside
 * the root, or on any other screen, nothing.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { trustQuestion, check } = require("../lib/auto-trust");

const screen = (folder, yesSelected = true) => `
────────────────────────────────────────
 Accessing workspace:

 ${folder}

 Quick safety check: Is this a project you created or one you trust? (Like your
 own code, a well-known open source project, or work from your team). If not,
 take a moment to review what's in this folder first.

 Claude Code'll be able to read, edit, and execute files here.

 Security guide

 ${yesSelected ? "  " : "❯ "}No, exit
 ${yesSelected ? "❯ " : "  "}Yes, I trust this folder

 Enter to confirm · Esc to cancel
`;

test("reads the folder from the trust question with Yes selected", () => {
  assert.deepEqual(trustQuestion(screen("/home/u/repos/my-app")), {
    folder: "/home/u/repos/my-app",
    yes: true,
  });
  assert.deepEqual(trustQuestion(screen("/home/u/repos/x", false)), {
    folder: "/home/u/repos/x",
    yes: false,
  });
  assert.equal(trustQuestion("❯ Yes, I trust this folder\n> hello"), null);
  assert.equal(trustQuestion("Quick safety check: is this ok?\n❯ Yes"), null);
});

const run = async (screens, { top = "/home/u", pressed = new Map(), now = 0 } = {}) => {
  const presses = [];
  await check(pressed, {
    now,
    top,
    windows: async () =>
      Object.keys(screens).map((pane) => ({
        pane,
        phase: "agent",
        sessionId: "",
        cwd: screens[pane].cwd,
      })),
    capture: async (pane) => screens[pane].text,
    press: async (pane, key) => presses.push(`${pane} ${key}`),
  });
  return presses;
};

test("presses Enter on Yes, Down on No, nothing outside the root", async () => {
  const presses = await run({
    "%1": { cwd: "/home/u/repos/my-app", text: screen("/home/u/repos/my-app") },
    "%2": { cwd: "/srv/other", text: screen("/srv/other") },
    "%3": { cwd: "/home/u/repos/a", text: screen("/home/u/repos/a", false) },
    "%4": { cwd: "/home/u/repos/b", text: "> what next?" },
    "%5": { cwd: "/home/user2", text: screen("/home/user2") },
  });
  assert.deepEqual(presses, ["%1 Enter", "%3 Down"]);
});

test("from No it moves to Yes, then confirms on the next look", async () => {
  const pressed = new Map();
  const screens = { "%1": { cwd: "/home/u/r", text: screen("/home/u/r", false) } };
  assert.deepEqual(await run(screens, { pressed, now: 0 }), ["%1 Down"]);
  screens["%1"].text = screen("/home/u/r", true);
  assert.deepEqual(await run(screens, { pressed, now: 3_000 }), ["%1 Enter"]);
});

test("does not answer the same pane twice while it redraws", async () => {
  const pressed = new Map();
  const screens = { "%1": { cwd: "/home/u/r", text: screen("/home/u/r") } };
  assert.deepEqual(await run(screens, { pressed, now: 0 }), ["%1 Enter"]);
  assert.deepEqual(await run(screens, { pressed, now: 5_000 }), []);
  assert.deepEqual(await run(screens, { pressed, now: 60_000 }), ["%1 Enter"]);
});

/** Codex 0.177's trust question, with "Trust and continue" selected or not. */
const codexScreen = (folder, yesSelected = true) => `>_ OpenAI Codex (v0.177.3)

  Folder access
  ${folder}
  Trust this folder? Codex can read, edit, and run files here, subject to your
  permission settings. Your trust decision will be saved.
${yesSelected ? "›" : " "} 1. Trust and continue
${yesSelected ? " " : "›"} 2. Back to Agent Command Center
  enter continue · esc back · ^c quit
`;

test("reads Codex's trust question and answers it the same way", async () => {
  assert.deepEqual(trustQuestion(codexScreen("/home/u/repos/app")), {
    folder: "/home/u/repos/app",
    yes: true,
    toYes: "Up",
  });
  assert.equal(trustQuestion(codexScreen("/home/u/repos/app", false)).yes, false);
  assert.equal(trustQuestion("Trust this folder?\n› Ask Codex to do anything"), null);
  const presses = await run({
    "%1": { cwd: "/home/u/repos/app", text: codexScreen("/home/u/repos/app") },
    "%2": { cwd: "/home/u/repos/x", text: codexScreen("/home/u/repos/x", false) },
    "%3": { cwd: "/srv/other", text: codexScreen("/srv/other") },
  });
  assert.deepEqual(presses, ["%1 Enter", "%2 Up"]);
});

test("a Codex window at its start-up menu is answered too; one still in the shell is not", async () => {
  const presses = [];
  await check(new Map(), {
    now: 0,
    top: "/home/u",
    windows: async () => [
      { pane: "%1", phase: "menu", sessionId: "", cwd: "/home/u/r" },
      { pane: "%2", phase: "shell", sessionId: "", cwd: "/home/u/r" },
    ],
    capture: async () => codexScreen("/home/u/r"),
    press: async (pane, key) => presses.push(`${pane} ${key}`),
  });
  assert.deepEqual(presses, ["%1 Enter"]);
});
