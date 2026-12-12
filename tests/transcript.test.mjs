import test from "node:test";
import assert from "node:assert/strict";
import {
  detectAgentAdapter,
  formatMarkdownWithEntities,
  isInteractiveNonAgentProgram,
  normalizeReaderMode,
  parseTranscript,
  resolveComposerFocusAction,
  resolveDesktopView,
  resolveFocusedTerminalTarget,
  stripAnsi,
  textDigest,
  tokenizeProseEntities,
} from "../shared/ports/transcript-port.js";
import { activeMainStackChild, readPreferredMode } from "../mods/clean-reader/main.js";

test("transcript-port strips ANSI escape codes and resolves carriage returns", () => {
  const cleaned = stripAnsi("\x1b[32mOK\x1b[0m\r\nspin1\rDone\x1b]0;title\x07");
  assert.equal(cleaned, "OK\nDone");
  assert.notEqual(textDigest("abc"), textDigest("abd"));
});

test("tokenizeProseEntities & formatMarkdownWithEntities highlight real entities (including 12-char SHAs, land #N, main, deploy_id: 12) without over-coloring English", () => {
  const sample =
    "Noted — land #34 (30b79abc08d4) and its follow-up #35 (2f080980) are already pulled on main and deployed live (deploy_id: 12, active). Passed 5/5 on Strand/Coast (+99.6s/ep). That test then time ran on t7bv and mini2 with --allow-non-win to :8767.";
  const entities = tokenizeProseEntities(sample)
    .filter(tok => tok.kind === "entity")
    .map(tok => tok.text);
  assert.deepEqual(entities, [
    "land #34",
    "30b79abc08d4",
    "#35",
    "2f080980",
    "main",
    "deploy_id: 12",
    "t7bv",
    "mini2",
    "--allow-non-win",
    ":8767",
  ]);
  const md = formatMarkdownWithEntities(sample);
  assert.match(md, /\[land #34\]\(herdr-entity:item\)/);
  assert.match(md, /\[30b79abc08d4\]\(herdr-entity:item\)/);
  assert.match(md, /\[deploy_id: 12\]\(herdr-entity:item\)/);
  assert.doesNotMatch(md, /\[(?:follow-up|that|test|then|time|active|5\/5|Strand\/Coast)\]\(herdr-entity/i);
});

test("transcript-port routes agent tabs to Clean Reader and shells/splits to Raw TTY", () => {
  const spaces = [{ id: "sp1", active: true, tabs: [{ id: "tb1", active: true }] }];
  const panes = [{ id: "p1", tab: "tb1", terminal: "t1", focused: true }];
  const terminals = [{ id: "t1", address: "t1", program: { id: "claude", name: "Claude Code" }, status: "working" }];
  const agents = [{ terminal: "t1", app: "claude", status: "working", space: "sp1", tab: "tb1" }];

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

  const splitTarget = resolveFocusedTerminalTarget(
    null,
    spaces,
    [panes[0], { id: "p2", tab: "tb1", terminal: "t2", focused: false }],
    terminals,
    agents,
  );
  assert.equal(resolveDesktopView("clean", splitTarget).stackChild, "main");
  assert.equal(resolveDesktopView("clean", splitTarget).reason, "split_panes");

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

test("transcript-port parses Codex diff storm, multi-line fleet-signal, hook block, and 1-line [N] bg badge", () => {
  const codex = parseTranscript(
    "codex",
    [
      '› [fleet-signal] {"kind":"event-wake","summary":"watch w-1 (job:q1212-1531) -> stalled: no progress…',
      "    ▸ Read motion.ts",
      "• Edited twin/viewer/motion.ts (+30 -16)",
      "     56 -  depth: number,",
      "     56 +  turnAt: number,",
      "    + Show details",
      "    ▸ Ran 4 commands",
      "• Edited ~/.local/share/herdr-lead/demo/reports/viewer.md (+12 -10)",
      "     1 -# Twin replay",
      "     1 +# Twin replay v2",
      "• Blocked by hook",
      "  └ Blocked: don't poll with sleep.",
      "    ▸ Running agent-tool wait --timeout 280 -- sh -c 'test -f done || exit 3'",
      "• First open prose update from Codex.",
      "• Waiting for background terminal (24m 58s • esc to interrupt) · 2 background terminals running · /ps to view",
      "  └ fleet job run --backend mini1",
      "⚠ weekly limit resets at 19:00",
      "› Ask Codex to do anything",
      "← for agents · ? for shortcuts",
      "[hc] only its screen: it is working",
    ].join("\n"),
  );
  assert.equal(codex.adapter, "codex");
  assert.equal(codex.liveProgress?.bgCount, 2);
  assert.equal(codex.liveStatus, "[2] Waiting · 24m 58s");
  assert.equal(codex.blocks.filter(b => b.kind === "text").length, 1);
  const burst = codex.blocks.find(b => b.kind === "burst");
  assert.ok(burst);
  assert.equal(burst.items.some(it => it.kind === "rollup" && it.hiddenItems.length > 0), true);
  assert.equal(burst.items.some(it => it.kind === "cmd" && it.tone === "red" && it.meta === "blocked"), true);
  assert.equal(burst.items.some(it => it.kind === "running"), true);
  assert.equal(codex.needsAttention?.includes("Blocked by hook"), true);
});

test("transcript-port parses Claude Code lead, Unicode tables, tall worker briefs, Write() shield, and <hc>", () => {
  const claude = parseTranscript(
    "claude-code",
    [
      " ▐▛███▛█   Claude Code v2.1.325",
      "❯ goal: Label cards C00001 through C00116.",
      "  done: Write 116 CSV rows.",
      "  repo: /Users/example/demo",
      "  inputs: Only checksums.json.",
      "  owns: labels.csv only.",
      "  constraints: Local views only.",
      "● Write(~/reports/report.md)",
      "  ⎿ Wrote 8 lines to ~/reports/report.md",
      "      1 # report",
      "      2 - ok",
      '<hc from="t79n checkout-worker">Landed review fixes cleanly. /Users/example/reports/checkout-worker.md</hc>',
      "● All checks are green.",
      "┌────────┬───────┐",
      "│ Metric │ Count │",
      "├────────┼───────┤",
      "│ Pass   │ 14    │",
      "└────────┴───────┘",
      "* Sautéed for 1m 44s · done 3:12 PM",
      "✢ Puttering… (4m 56s · ↓ 31.9k tokens)",
      "Update available! Run: mise upgrade claude",
      "❯",
      "bypass permissions on (shift+tab to cycle)",
    ].join("\n"),
  );
  assert.equal(claude.liveStatus, "Puttering · 4m 56s · 31.9k tok");
  const prompt = claude.blocks.find(b => b.kind === "prompt");
  assert.equal(prompt?.collapsible, true);
  const hc = claude.blocks.find(b => b.kind === "hc");
  assert.deepEqual(hc, {
    kind: "hc",
    fromId: "t79n",
    fromName: "checkout-worker",
    body: "Landed review fixes cleanly.",
    paths: ["/Users/example/reports/checkout-worker.md"],
    tone: "good",
    badge: "done",
  });
  const table = claude.blocks.find(b => b.kind === "table");
  assert.deepEqual(table?.rows, [["Metric", "Count"], ["Pass", "14"]]);
  const burstItems = claude.blocks.flatMap(b => (b.kind === "burst" ? b.items : []));
  assert.equal(burstItems.some(it => it.kind === "edit" && it.op === "Wrote" && it.added === 8), true);
  assert.equal(burstItems.some(it => it.kind === "thought" && it.label === "Worked 1m 44s"), true);
});

test("transcript-port parses Antigravity live steps, 2 tasks badge, queued lines, and OpenCode box diffs", () => {
  const agy = parseTranscript(
    "antigravity",
    [
      "> clean up sidebar",
      "○ Thought for 3s (checking layout)",
      "● Edited 1 file (layout.rs)",
      "● Ran (cargo test) failed",
      "○ Running (cargo build) (ctrl+o to expand)",
      "• First item in ~/Work/a",
      "  • Nested item",
      "⠙ 2/4 steps · Running land gate... 14s",
      "  ⎿  ✓ Build",
      "     ● Run gate",
      "     ○ Deploy",
      '▸ "also run lint" (alt+m to send immediately)',
      "  ● [16:30:33] lx-video record running",
      "  ● [16:26:08] lx sim release running",
      "accept-edits · Gemini 4 Neon · xhigh · 2 task(s)",
    ].join("\n"),
  );
  assert.equal(agy.liveProgress?.bgCount, 2);
  assert.equal(agy.liveProgress?.steps.length, 3);
  assert.equal(agy.liveStatus, "[2] 2/4 steps · Running land gate… · 14s");
  assert.deepEqual(agy.queued, [{ source: "user", text: "also run lint", shortcut: "alt+m" }]);
  const burst = agy.blocks.find(b => b.kind === "burst");
  assert.equal(burst?.items.some(it => it.kind === "cmd" && it.tone === "red"), true);
  assert.equal(burst?.items.some(it => it.kind === "running"), true);
  const list = agy.blocks.find(b => b.kind === "list");
  assert.equal(list?.items.length, 2);
  assert.equal(list?.items[1]?.depth, 1);

  const oc = parseTranscript(
    "opencode",
    [
      "│ > inspect router │",
      "│ ▸ Read src/router.ts │",
      "│ - return a; │",
      "│ + return b; │",
      "│ Router looks clean. │",
      "│ ctrl+p commands · tab switch agent │",
    ].join("\n"),
  );
  assert.equal(oc.blocks.some(b => b.kind === "prompt" && b.text === "inspect router"), true);
  const ocBurst = oc.blocks.find(b => b.kind === "burst");
  assert.equal(ocBurst?.items.some(it => it.kind === "edit" && it.diffLines.length === 2), true);
  assert.equal(oc.blocks.some(b => b.kind === "text" && b.text === "Router looks clean."), true);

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

test("resolveComposerFocusAction focuses on entering reader, tab switches, or window resume without stealing focus when idle", () => {
  const idle = { active: false, terminal: null, windowActive: true, focusSeq: 0 };
  const inReaderT1 = { active: true, terminal: "t1", windowActive: true, focusSeq: 1 };
  const inReaderT2 = { active: true, terminal: "t2", windowActive: true, focusSeq: 1 };
  const unfocusedWin = { active: true, terminal: "t2", windowActive: false, focusSeq: 1 };

  // Entering Clean Reader -> focus composer immediately
  assert.equal(resolveComposerFocusAction(idle, inReaderT1), "focus");
  // Steady state (same terminal, active window) -> do NOT steal focus from overlays or text selection
  assert.equal(resolveComposerFocusAction(inReaderT1, inReaderT1), "none");
  // Switching tab/space while in Clean Reader -> re-focus composer for immediate typing/voice-to-text
  assert.equal(resolveComposerFocusAction(inReaderT1, inReaderT2), "focus");
  // Window loses focus -> no-op; window regains focus -> focus composer again
  assert.equal(resolveComposerFocusAction(inReaderT2, unfocusedWin), "none");
  assert.equal(resolveComposerFocusAction(unfocusedWin, inReaderT2), "focus");
  // Leaving Clean Reader (switching to Raw TTY or split pane) -> blur composer so TTY receives keys
  assert.equal(resolveComposerFocusAction(inReaderT2, idle), "blur");
  assert.equal(resolveComposerFocusAction(idle, idle), "none");
});
