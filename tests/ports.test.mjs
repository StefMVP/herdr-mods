import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { findLayoutNode, isSidebarNarrow, relativeAge } from "../shared/ui-kit.js";
import {
  FolioHttpReportAdapter,
  loadReports,
  normalizeReports,
  reportOpenTarget,
} from "../shared/ports/reports-port.js";
import {
  botRelativeTime,
  botSummaryLine,
  parseBotState,
  resolveBotSpace,
  workingCountsBySpace,
} from "../shared/ports/bots-port.js";
import { extractAlertSignals } from "../shared/ports/signals-port.js";
import {
  classifyLaunchArgv,
  clientsFromFleet,
  clientsFromKnownAgents,
  loadAgentCatalog,
  materializeLaunchArgv,
  resolveBotAgentArgv,
  resolveClient,
} from "../shared/ports/agent-catalog-port.js";
import { parseRuntimeConfig } from "../shared/runtime-config.js";
import {
  primarySignalAlert,
  shouldShowBotsSection,
  shouldShowReportsSection,
  visibleSpaces,
} from "../mods/sidebar-flow/main.js";

test("ui-kit relativeAge handles seconds, minutes, hours, days, and invalid inputs without 'quiet'", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  assert.equal(relativeAge("2026-12-12T11:59:30Z", now), "now");
  assert.equal(relativeAge(now - 10_000, now), "now");
  assert.equal(relativeAge("2026-12-12T11:42:00Z", now), "18m");
  assert.equal(relativeAge("2026-12-12T08:00:00Z", now), "4h");
  assert.equal(relativeAge("2026-12-10T12:00:00Z", now), "2d");
  assert.equal(relativeAge(null, now), "");
  assert.equal(relativeAge(undefined, now), "");
  assert.equal(relativeAge("", now), "");
  assert.equal(relativeAge("not-a-date", now), "");
  assert.equal(relativeAge(Number.NaN, now), "");
});

test("ui-kit findLayoutNode and isSidebarNarrow traverse nested layout trees", () => {
  const tree = {
    id: "root",
    children: [
      { id: "sidebar", size: { px: 120 }, children: [{ id: "bots" }] },
      { id: "content", children: [] },
    ],
  };
  assert.equal(findLayoutNode(tree, "bots")?.id, "bots");
  assert.equal(findLayoutNode(tree, "missing"), null);
  assert.equal(isSidebarNarrow(tree), true);
  assert.equal(isSidebarNarrow({ id: "sidebar", size: { px: 260 } }), false);
});

test("reports-port normalizes, sorts by mtime desc, respects limit, and resolves open targets", async () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const raw = {
    reports: [
      { id: "r1", title: "Older", mtime: now - 3_600_000, rel_path: "a/older.html", root_label: "reports" },
      { id: "r2", title: "", mtime: now - 120_000, rel_path: "dir/daily-audit.md", root_label: "notes" },
      { id: "r3", title: "Newest", mtime: now - 15_000, rel_path: "sub dir/newest.html", root_label: "reports" },
    ],
  };

  const items = normalizeReports(raw, 2, now);
  assert.equal(items.length, 2);
  assert.equal(items[0].id, "r3");
  assert.equal(items[0].age, "now");
  assert.equal(items[1].id, "r2");
  assert.equal(items[1].title, "daily audit");
  assert.equal(items[1].age, "2m");

  const cfg = parseRuntimeConfig(JSON.stringify({
    reports: { api_url: "http://127.0.0.1:7795/api/reports", viewer_url: "http://127.0.0.1:7795/", limit: 2 },
  }));
  assert.equal(reportOpenTarget(items[0], cfg, "http"), "http://127.0.0.1:7795/sub%20dir/newest.html");
  assert.equal(
    reportOpenTarget({ id: "f1", title: "Local", mtime: now, rel_path: "x.html", root_label: "", path: "/tmp/reports/x.html", age: "now" }, cfg, "fs"),
    "file:///tmp/reports/x.html",
  );

  const adapter = new FolioHttpReportAdapter({ fetchFn: async () => raw });
  const state = await adapter.load(cfg, now);
  assert.equal(state?.kind, "ready");
  assert.equal(state?.source, "http");
  assert.equal(state?.items.length, 2);

  const emptyState = await loadReports(parseRuntimeConfig(JSON.stringify({ reports: { enabled: false } })));
  assert.deepEqual(emptyState, { kind: "empty" });
});

test("bots-port filters actionable unread summaries, computes relative time, and counts working units", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  assert.equal(botSummaryLine({ unread: false, summary: "2 alerts" }), null);
  assert.equal(botSummaryLine({ unread: true, summary: "No action needed" }), null);
  assert.equal(botSummaryLine({ unread: true, summary: "   " }), null);
  assert.equal(botSummaryLine({ unread: true, summary: "  Deploy   ready  " }), "Deploy ready");

  assert.equal(botRelativeTime({ last_run_at: "2026-12-12T08:00:00Z" }, 1, now), "now");
  assert.equal(botRelativeTime({ last_run_at: "2026-12-12T08:00:00Z" }, 0, now), "4h");
  assert.equal(botRelativeTime({}, 0, now), "");

  const bots = parseBotState({
    order: ["alpha", "beta"],
    bots: { beta: { space_id: "sp-b" }, alpha: { space_id: "sp-a" } },
  });
  assert.deepEqual(bots.map(b => b.name), ["alpha", "beta"]);
  assert.equal(resolveBotSpace(bots[0], [{ id: "sp-a", name: "Alpha" }])?.name, "Alpha");

  const counts = workingCountsBySpace(
    [{ id: "sp-a", machine: null }],
    [{ address: "t1", space: "sp-a", status: "working" }],
    [{ address: "t1", state: "live", pid: 42, status: "working", program: { agent: true } }],
    {},
    now,
  );
  assert.equal(counts.get("sp-a"), 1);
});

test("signals-port returns [] when healthy and emits alerts on real failures", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  assert.deepEqual(
    extractAlertSignals(
      { jobs: [{ id: "j1", status: "passed", finished_at: "2026-12-12T11:55:00Z" }], orphans: [] },
      { submissions: [{ id: "s1", status: "merged" }] },
      now,
    ),
    [],
  );

  // Stale failed job outside 2h window is ignored
  assert.deepEqual(
    extractAlertSignals(
      { jobs: [{ id: "old", status: "failed", finished_at: "2026-12-12T08:00:00Z" }] },
      null,
      now,
    ),
    [],
  );

  const alerts = extractAlertSignals(
    {
      jobs: [
        { id: "gate-1", name: "land-gate", status: "failed", finished_at: "2026-12-12T11:50:00Z" },
      ],
      orphans: [{ id: "w-orphan" }],
    },
    { submissions: [{ id: "pr-7", status: "blocked", reason: "CI red" }] },
    now,
  );
  assert.deepEqual(alerts.map(a => a.kind), ["gate_failed", "worker_orphaned", "land_blocked"]);
  assert.equal(alerts[0].label, "Gate failed");
  assert.equal(alerts[1].label, "1 orphan");
  assert.equal(alerts[2].label, "Land blocked");
});

test("agent-catalog-port prefers fleet clients and falls back to knownAgents", async () => {
  const fleetList = await loadAgentCatalog({
    execFn: async () => ({
      code: 0,
      stdout: JSON.stringify([
        { id: "claude", enabled: true, installed: true },
        { id: "claude-headless", enabled: true, installed: true },
        { id: "agy", enabled: true, installed: true, aliases: ["antigravity"], default_model: "m2", lead_model: "m-lead" },
      ]),
    }),
    knownAgentsFn: async () => [{ key: "codex", installed: true }],
  });
  assert.equal(fleetList.length, 2);
  assert.equal(resolveClient("antigravity", fleetList), "agy");
  assert.deepEqual(fleetList[1].argv, ["agy", "--model", "m-lead"]);

  const fallbackList = await loadAgentCatalog({
    execFn: async () => ({ code: 1, stdout: "" }),
    knownAgentsFn: async () => [
      { key: "codex", name: "Codex", run: ["codex"], installed: true },
      { key: "absent", installed: false },
    ],
  });
  assert.deepEqual(fallbackList.map(c => c.key), ["codex"]);
  assert.equal(fallbackList[0].isLeadDefault, false);
  assert.equal(clientsFromFleet(null).length, 0);
  assert.equal(clientsFromKnownAgents(null).length, 0);
});

test("agent-catalog-port prefers lead_argv and preserves isLeadDefault with fallback for older fleet", () => {
  const inputLeadArgv = ["agy", "--model", "gemini-4-neon-xhigh", "--dangerously-skip-permissions"];
  const clients = clientsFromFleet([
    {
      id: "agy",
      executable: "agy",
      enabled: true,
      installed: true,
      is_lead_default: true,
      default_model: "m-default",
      lead_model: "m-lead",
      lead_argv: inputLeadArgv,
    },
    {
      id: "claude",
      executable: "claude",
      enabled: true,
      installed: true,
      is_lead_default: false,
      lead_argv: ["claude", "--model", "claude-opus-5-5"],
    },
    {
      id: "codex",
      executable: "codex",
      enabled: true,
      installed: true,
    },
  ]);

  assert.equal(clients.length, 3);
  assert.deepEqual(clients[0].argv, ["agy", "--model", "gemini-4-neon-xhigh", "--dangerously-skip-permissions"]);
  assert.equal(clients[0].isLeadDefault, true);
  inputLeadArgv.push("--mutated");
  assert.deepEqual(clients[0].argv, ["agy", "--model", "gemini-4-neon-xhigh", "--dangerously-skip-permissions"]);

  assert.deepEqual(clients[1].argv, ["claude", "--model", "claude-opus-5-5"]);
  assert.equal(clients[1].isLeadDefault, false);

  assert.deepEqual(clients[2].argv, ["codex"]);
  assert.equal(clients[2].isLeadDefault, false);

  const legacyClients = clientsFromFleet([
    {
      id: "agy",
      executable: "agy",
      enabled: true,
      installed: true,
      default_model: "m-default",
      lead_argv: [],
    },
    {
      id: "claude",
      executable: "claude",
      enabled: true,
      installed: true,
      lead_argv: [""],
    },
  ]);
  assert.deepEqual(legacyClients[0].argv, ["agy", "--model", "m-default"]);
  assert.equal(legacyClients[0].isLeadDefault, false);
  assert.deepEqual(legacyClients[1].argv, ["claude"]);
  assert.equal(legacyClients[1].isLeadDefault, false);
});

test("agent-catalog-port classifies templates and materializes {cwd} safely for spaces, quotes, and bots", () => {
  const clients = clientsFromFleet([
    {
      id: "agy",
      executable: "agy",
      enabled: true,
      installed: true,
      is_lead_default: true,
      lead_argv: [
        "agy",
        "--dangerously-skip-permissions",
        "--settings",
        '{"trustedWorkspaces":["{cwd}"]}',
        "--model",
        "gemini-4-neon-xhigh",
      ],
    },
    {
      id: "claude",
      executable: "claude",
      enabled: true,
      installed: true,
      lead_argv: ["claude", "--dangerously-skip-permissions"],
    },
  ]);

  assert.equal(clients[0].launch.kind, "template_cwd");
  assert.equal(clients[1].launch.kind, "ready");

  const missing = materializeLaunchArgv(clients[0], "   ");
  assert.equal(missing.kind, "error");
  if (missing.kind === "error") assert.equal(missing.code, "missing_cwd");

  const folder = '/tmp/my "quoted" dir/repo';
  const materialized = materializeLaunchArgv(clients[0], folder);
  assert.equal(materialized.kind, "ready");
  if (materialized.kind === "ready") {
    assert.equal(materialized.source, "expanded_cwd");
    assert.ok(materialized.argv.every(a => !a.includes("{cwd}")));
    const idx = materialized.argv.indexOf("--settings");
    assert.ok(idx >= 0);
    const parsed = JSON.parse(materialized.argv[idx + 1]);
    assert.deepEqual(parsed, { trustedWorkspaces: [folder] });
  }

  const malformed = materializeLaunchArgv(
    classifyLaunchArgv(["agy", "--settings", '{"trustedWorkspaces":["{cwd}"']),
    "/tmp/repo",
  );
  assert.equal(malformed.kind, "error");
  if (malformed.kind === "error") assert.equal(malformed.code, "invalid_settings_json");

  const botArgv = resolveBotAgentArgv(clients[0], "/tmp/bot-dir");
  assert.equal(botArgv.kind, "ready");
  if (botArgv.kind === "ready") {
    assert.equal(botArgv.strippedTemplateSettings, true);
    assert.deepEqual(botArgv.argv, ["agy", "--dangerously-skip-permissions", "--model", "gemini-4-neon-xhigh"]);
  }

  // Real binary contract when `fleet` is installed: `fleet clients --json` must materialize cleanly.
  let rawFleetJson = null;
  try {
    rawFleetJson = execFileSync("fleet", ["clients", "--json"], { encoding: "utf8", timeout: 5000 });
  } catch {
    rawFleetJson = null;
  }
  if (rawFleetJson) {
    const liveClients = clientsFromFleet(JSON.parse(rawFleetJson));
    const liveAgy = liveClients.find(c => c.key === "agy");
    if (liveAgy) {
      const liveMat = materializeLaunchArgv(liveAgy, "/tmp/live-contract-dir");
      assert.equal(liveMat.kind, "ready");
      if (liveMat.kind === "ready") {
        assert.ok(liveMat.argv.every(a => !a.includes("{cwd}")));
        const settingsIdx = liveMat.argv.indexOf("--settings");
        if (settingsIdx >= 0) {
          const parsed = JSON.parse(liveMat.argv[settingsIdx + 1]);
          assert.ok(Array.isArray(parsed.trustedWorkspaces));
          assert.ok(parsed.trustedWorkspaces.includes("/tmp/live-contract-dir"));
        }
      }
    }
  }
});

test("sidebar-flow pure visibility helpers honor runtime config and data presence", () => {
  const cfg = parseRuntimeConfig(null);
  assert.deepEqual(
    visibleSpaces([{ id: "sp-1" }, { id: "bot-1" }], new Set(["bot-1"]), cfg).map(r => r.w.id),
    ["sp-1"],
  );
  assert.equal(shouldShowBotsSection(cfg, []), false);
  assert.equal(shouldShowBotsSection(cfg, [{ name: "ops" }]), true);
  assert.equal(shouldShowReportsSection(cfg, { kind: "empty" }), false);
  assert.equal(shouldShowReportsSection(cfg, { kind: "ready", source: "http", items: [{ id: "1" }] }), true);
  const enabledSignalsCfg = parseRuntimeConfig(JSON.stringify({ signals: { enabled: true } }));
  assert.equal(primarySignalAlert(cfg, [{ kind: "gate_failed", label: "Gate failed", detail: "x" }]), null);
  assert.equal(primarySignalAlert(enabledSignalsCfg, []), null);
  assert.equal(primarySignalAlert(enabledSignalsCfg, [{ kind: "gate_failed", label: "Gate failed", detail: "x" }])?.kind, "gate_failed");
});
