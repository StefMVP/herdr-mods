import test from "node:test";
import assert from "node:assert/strict";
import {
  detectAgentAdapter,
  isInteractiveNonAgentProgram,
  normalizeReaderMode,
  parseTranscript,
  resolveDesktopView,
  resolveFocusedTerminalTarget,
  stripAnsi,
  textDigest,
} from "../shared/ports/transcript-port.js";
import { activeMainStackChild, readPreferredMode } from "../mods/clean-reader/main.js";

test("transcript-port strips ANSI escape codes and resolves carriage returns", () => {
  const cleaned = stripAnsi("\x1b[32mOK\x1b[0m\r\nspin1\rDone\x1b]0;title\x07");
  assert.equal(cleaned, "OK\nDone");
  assert.notEqual(textDigest("abc"), textDigest("abd"));
});

test("transcript-port routes agent tabs to Clean Reader and shells/splits to Raw TTY", () => {
  const spaces = [{ id: "sp1", active: true, tabs: [{ id: "tb1", active: true }] }];
  const panes = [{ id: "p1", tab: "tb1", terminal: "t1", focused: true }];
  const terminals = [{ id: "t1", address: "t1", program: { id: "claude", name: "Claude Code" }, status: "working" }];
  const agents = [{ terminal: "t1", app: "claude", status: "working", space: "sp1", tab: "tb1" }];

  // Even when focused().terminal is null (Clean Reader composer holds focus), active tab resolves cleanly.
  const target = resolveFocusedTerminalTarget({ space: "sp1", tab: "tb1", terminal: null }, spaces, panes, terminals, agents);
  assert.equal(target.terminal, "t1");
  assert.equal(target.adapterId, "claude-code");
  assert.equal(target.isAgent, true);

  assert.deepEqual(resolveDesktopView("tty", target), {
    stackChild: "main",
    reason: "user_tty",
    canUseClean: true,
    adapterId: "claude-code",
  });
  assert.deepEqual(resolveDesktopView("clean", target), {
    stackChild: "reader",
    reason: "agent_clean",
    canUseClean: true,
    adapterId: "claude-code",
  });

  // Multi-pane split tab stays in Raw TTY so splits are never hidden.
  const splitTarget = resolveFocusedTerminalTarget(
    null,
    spaces,
    [panes[0], { id: "p2", tab: "tb1", terminal: "t2", focused: false }],
    terminals,
    agents,
  );
  assert.equal(resolveDesktopView("clean", splitTarget).stackChild, "main");
  assert.equal(resolveDesktopView("clean", splitTarget).reason, "split_panes");

  // Plain shell or nvim stays in Raw TTY automatically.
  assert.equal(isInteractiveNonAgentProgram("zsh"), true);
  assert.equal(isInteractiveNonAgentProgram("nvim"), true);
  assert.equal(isInteractiveNonAgentProgram("claude"), false);
  const shellTarget = resolveFocusedTerminalTarget(
    { terminal: "t9" },
    spaces,
    [{ id: "p9", tab: "tb1", terminal: "t9", focused: true }],
    [{ id: "t9", address: "t9", program: { id: "zsh", name: "zsh" }, status: "idle" }],
    [],
  );
  assert.equal(resolveDesktopView("clean", shellTarget).stackChild, "main");
  assert.equal(resolveDesktopView("clean", shellTarget).reason, "interactive_tty");
});

test("transcript-port parses Codex, Claude Code, Antigravity, and OpenCode without chrome", () => {
  const codex = parseTranscript(
    "codex",
    [
      "› fix tests",
      "• Edited src/app.rs",
      "  └ 12 tests passed",
      "  10 +let x = 1;",
      "• Working (12s · esc to interrupt)",
      "⚠ weekly limit resets at 19:00",
      "› Ask Codex to do anything",
      "← for agents · ? for shortcuts",
    ].join("\n"),
  );
  assert.equal(codex.adapter, "codex");
  assert.equal(codex.liveStatus, "Working · 12s");
  assert.equal(codex.blocks.some(b => b.kind === "prompt" && b.text === "fix tests"), true);
  assert.equal(codex.blocks.some(b => b.kind === "tool" && b.tone === "good"), true);
  assert.equal(codex.blocks.some(b => b.kind === "code"), true);
  assert.equal(codex.blocks.some(b => "text" in b && /weekly limit|Ask Codex/i.test(b.text)), false);

  const claude = parseTranscript(
    "claude-code",
    [
      "❯ run check",
      "● Bash(cargo test)",
      "  ⎿ 0 failed",
      "● All checks are green.",
      "* Cooked for 1m 44s · done 3:12 PM",
      "Update available! Run: mise upgrade claude",
      "❯",
      "bypass permissions on (shift+tab to cycle)",
    ].join("\n"),
  );
  assert.equal(claude.blocks.some(b => b.kind === "prompt" && b.text === "run check"), true);
  assert.equal(claude.blocks.some(b => b.kind === "tool" && b.tone === "good"), true);
  assert.equal(claude.blocks.some(b => b.kind === "status" && /Cooked for 1m 44s/.test(b.text)), true);
  assert.equal(claude.blocks.some(b => "text" in b && /bypass permissions|Update available/i.test(b.text)), false);

  const agy = parseTranscript(
    "antigravity",
    [
      "> clean up sidebar",
      "▸ Thought for 3s (ctrl+o to expand)",
      "● Edited layout.rs",
      "● Running (cargo test) (ctrl+o to expand)",
      "  └ ✓ Build ok",
      "• First item in ~/Work/a and ~/Work/b",
      "  • Nested item",
      "⠙ Running land gate",
      "accept-edits · Gemini 2.5 Pro",
      "? for shortcuts",
    ].join("\n"),
  );
  assert.equal(agy.liveStatus, "Running land gate");
  assert.equal(agy.blocks.some(b => b.kind === "prompt"), true);
  assert.equal(agy.blocks.some(b => b.kind === "tool" && b.summary === "Thought for 3s"), true);
  assert.equal(agy.blocks.some(b => b.kind === "tool" && b.summary === "Running (cargo test)"), true);
  const bulletText = agy.blocks.find(b => b.kind === "text")?.text ?? "";
  assert.match(bulletText, /^- First item in \\~\/Work\/a and \\~\/Work\/b\n {2}- Nested item$/);
  assert.equal(agy.blocks.some(b => "text" in b && /accept-edits|for shortcuts/i.test(b.text)), false);

  const claudeHc = parseTranscript(
    "claude-code",
    [
      '<hc from="t79n gd-twin-look">Landed review fixes cleanly. /home/user/.local/share/herdr-lead/gd-twin/reports/gd-twin-look.md</hc>',
      "● Ready for next step.",
    ].join("\n"),
  );
  const hcBlock = claudeHc.blocks.find(b => b.kind === "hc");
  assert.deepEqual(hcBlock, {
    kind: "hc",
    fromId: "t79n",
    fromName: "gd-twin-look",
    body: "Landed review fixes cleanly.",
    paths: ["/home/user/.local/share/herdr-lead/gd-twin/reports/gd-twin-look.md"],
    tone: "good",
  });

  const oc = parseTranscript(
    "opencode",
    [
      "│ > inspect router │",
      "│ ▸ Read src/router.ts │",
      "│ Router looks clean. │",
      "│ ctrl+p commands · tab switch agent │",
    ].join("\n"),
  );
  assert.equal(oc.blocks.some(b => b.kind === "prompt" && b.text === "inspect router"), true);
  assert.equal(oc.blocks.some(b => b.kind === "tool"), true);
  assert.equal(oc.blocks.some(b => b.kind === "text" && b.text === "Router looks clean."), true);
  assert.equal(oc.blocks.some(b => "text" in b && /ctrl\+p commands/i.test(b.text)), false);

  assert.equal(detectAgentAdapter(null, null, "bypass permissions on"), "claude-code");
  assert.equal(normalizeReaderMode("clean"), "clean");
  assert.equal(normalizeReaderMode("other"), "tty");
});

test("clean-reader helpers read stack active child and persisted mode preference", () => {
  const tree = {
    id: "root",
    children: [
      { id: "work", children: [{ id: "main-stack", type: "stack", active: "reader", children: [] }] },
    ],
  };
  assert.equal(activeMainStackChild(tree), "reader");
  assert.equal(activeMainStackChild(null), null);

  globalThis.__herdrHost = { shared: k => (k === "clean_reader.mode" ? "clean" : null) };
  assert.equal(readPreferredMode({ reader: { default_mode: "tty" } }), "clean");

  globalThis.__herdrHost = { shared: () => null };
  assert.equal(readPreferredMode({ reader: { default_mode: "clean" } }), "clean");
  assert.equal(readPreferredMode(null), "tty");
  delete globalThis.__herdrHost;
});
