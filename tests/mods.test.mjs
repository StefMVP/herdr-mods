import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_RUNTIME_CONFIG, expandHome, parseRuntimeConfig } from "../shared/runtime-config.js";
import { resolveFolioLink } from "../mods/folio-links/link.js";
import {
  clientsFromFleet,
  clientsFromKnownAgents,
  materializeLaunchArgv,
  resolveDefaultAgent,
  resolveDefaultAgentChoice,
  resolveQuickFolders,
} from "../mods/space-create/main.js";
import { botTooltip, parseBotState, resolveBotSpace } from "../mods/bots/main.js";
import { matchAgentKey, recentFolders, resolveBotAgentArgv } from "../mods/bot-config/main.js";
import MutedToast from "../mods/toast-muted/main.js";

test("runtime-config expands tilde and falls back safely on invalid JSON", () => {
  assert.equal(expandHome("~/Work", "/home/example"), "/home/example/Work");
  assert.equal(expandHome("~", "/home/example/"), "/home/example");
  assert.equal(expandHome("/var/tmp", "/home/example"), "/var/tmp");

  const fallback = parseRuntimeConfig("{not valid json");
  assert.deepEqual(fallback.space_create, DEFAULT_RUNTIME_CONFIG.space_create);
  assert.equal(fallback.spaces_working.activity_read_mode, "in_process_then_hc");

  const custom = parseRuntimeConfig(JSON.stringify({
    space_create: {
      default_agent: "codex",
      quick_folders: [{ label: "Projects", path: "~/Projects" }],
    },
    spaces_working: {
      activity_read_mode: "hc_only",
      hide_bot_spaces: false,
    },
    folio_links: {
      folio_url: "http://127.0.0.1:8080/",
      roots: ["~/Notes", "/srv/reports"],
    },
  }));
  assert.equal(custom.space_create.default_agent, "codex");
  assert.deepEqual(custom.space_create.quick_folders, [{ label: "Projects", path: "~/Projects" }]);
  assert.equal(custom.spaces_working.activity_read_mode, "hc_only");
  assert.equal(custom.spaces_working.hide_bot_spaces, false);
  assert.equal(custom.folio_links.folio_url, "http://127.0.0.1:8080");
});

test("folio-links resolves matching local HTML/MD files and passes non-matching or remote links", () => {
  const cfg = parseRuntimeConfig(JSON.stringify({
    folio_links: {
      folio_url: "http://127.0.0.1:7795",
      roots: ["~/Notes", "/tmp/reports"],
    },
  }));

  const hitMd = resolveFolioLink(
    { link: { kind: "file", raw: "guide.md", path: "/home/example/Notes/sub dir/guide.md" }, source: { machine: null, cwd: "/home/example" } },
    cfg,
    "/home/example",
  );
  assert.deepEqual(hitMd, { action: "open", target: "http://127.0.0.1:7795/sub%20dir/guide.md" });

  const hitRel = resolveFolioLink(
    { link: { kind: "file", raw: "out/report.html", path: "out/report.html" }, source: { machine: null, cwd: "/tmp/reports" } },
    cfg,
    "/home/example",
  );
  assert.deepEqual(hitRel, { action: "open", target: "http://127.0.0.1:7795/out/report.html" });

  // Zero-server default opens matching local files directly without a stale port.
  const localCfg = parseRuntimeConfig(null);
  const hitLocal = resolveFolioLink(
    { link: { kind: "file", raw: "summary.html", path: "/home/example/reports/summary.html" }, source: { machine: null, cwd: "/home/example" } },
    localCfg,
    "/home/example",
  );
  assert.deepEqual(hitLocal, { action: "open", target: "/home/example/reports/summary.html" });

  const missOutside = resolveFolioLink(
    { link: { kind: "file", raw: "/etc/readme.md", path: "/etc/readme.md" }, source: { machine: null, cwd: "/" } },
    cfg,
    "/home/example",
  );
  assert.deepEqual(missOutside, { action: "pass" });

  const missRemote = resolveFolioLink(
    { link: { kind: "file", raw: "/home/example/Notes/a.md", path: "/home/example/Notes/a.md" }, source: { machine: "buildbox", cwd: "/home/example" } },
    cfg,
    "/home/example",
  );
  assert.deepEqual(missRemote, { action: "pass" });

  const missExt = resolveFolioLink(
    { link: { kind: "file", raw: "/home/example/Notes/a.rs", path: "/home/example/Notes/a.rs" }, source: { machine: null, cwd: "/home/example" } },
    cfg,
    "/home/example",
  );
  assert.deepEqual(missExt, { action: "pass" });
});

test("space-create resolves quick folders and agent choices without personal paths", () => {
  const cfg = parseRuntimeConfig(null);
  const folders = resolveQuickFolders(cfg, "/home/example");
  assert.deepEqual(folders, [{ label: "Work", path: "/home/example/Work" }]);

  const fleetClients = clientsFromFleet([
    { id: "claude", enabled: true, installed: true },
    { id: "claude-headless", enabled: true, installed: true },
    { id: "codex", enabled: false, installed: true },
    { id: "agy", enabled: true, installed: true, aliases: ["antigravity"], default_model: "m1", lead_model: "m-lead" },
  ]);
  assert.equal(fleetClients.length, 2);
  assert.deepEqual(fleetClients[1].argv, ["agy", "--model", "m-lead"]);
  assert.equal(resolveDefaultAgent(cfg, fleetClients), "agy");

  const fallbackClients = clientsFromKnownAgents([
    { key: "codex", name: "Codex", run: ["codex"], installed: true },
    { key: "missing", name: "Missing", run: ["missing"], installed: false },
  ]);
  assert.equal(fallbackClients.length, 1);
  assert.equal(resolveDefaultAgent(cfg, fallbackClients), "codex");
});

test("space-create resolveDefaultAgentChoice models fleet lead default, config override, fallback, and empty states", () => {
  const fleetClients = clientsFromFleet([
    { id: "claude", enabled: true, installed: true, is_lead_default: false },
    {
      id: "agy",
      enabled: true,
      installed: true,
      is_lead_default: true,
      aliases: ["antigravity"],
      lead_argv: ["agy", "--model", "gemini-4-neon-xhigh"],
    },
  ]);

  assert.deepEqual(
    resolveDefaultAgentChoice({ space_create: { default_agent: "" } }, fleetClients),
    { key: "agy", source: "fleet-lead-default" },
  );
  assert.deepEqual(
    resolveDefaultAgentChoice({}, fleetClients),
    { key: "agy", source: "fleet-lead-default" },
  );
  assert.deepEqual(
    resolveDefaultAgentChoice({ space_create: { default_agent: "antigravity" } }, fleetClients),
    { key: "agy", source: "fleet-lead-default" },
  );
  assert.deepEqual(
    resolveDefaultAgentChoice({ space_create: { default_agent: "claude" } }, fleetClients),
    { key: "claude", source: "config-default" },
  );
  assert.equal(resolveDefaultAgent({ space_create: { default_agent: "claude" } }, fleetClients), "claude");
  assert.deepEqual(
    resolveDefaultAgentChoice({ space_create: { default_agent: "missing" } }, fleetClients),
    { key: "agy", source: "fleet-lead-default" },
  );

  const noLeadClients = clientsFromKnownAgents([
    { key: "codex", name: "Codex", run: ["codex"], installed: true },
    { key: "claude", name: "Claude", run: ["claude"], installed: true },
  ]);
  assert.deepEqual(
    resolveDefaultAgentChoice({ space_create: { default_agent: "claude" } }, noLeadClients),
    { key: "claude", source: "config-default" },
  );
  assert.deepEqual(
    resolveDefaultAgentChoice({ space_create: { default_agent: "missing" } }, noLeadClients),
    { key: "codex", source: "first-available" },
  );
  assert.deepEqual(
    resolveDefaultAgentChoice({ space_create: { default_agent: "agy" } }, []),
    { key: "", source: "none" },
  );
});

test("bots and bot-config pure helpers parse state, match agents, and compute recents", () => {
  const bots = parseBotState({
    order: ["b2", "b1"],
    bots: {
      b1: { space_id: "sp1", unread: true },
      b2: { space_id: "sp2", paused: true },
    },
  });
  assert.deepEqual(bots.map(b => b.name), ["b2", "b1"]);
  assert.equal(resolveBotSpace(bots[0], [{ id: "sp2", name: "Bot 2" }])?.name, "Bot 2");
  assert.match(botTooltip({ name: "ops", paused: true, summary: "quiet" }, 2), /ops · 2 working · paused · quiet/);

  const clients = [{ key: "agy", aliases: ["antigravity"], argv: ["agy"] }, { key: "claude", aliases: [], argv: ["claude"] }];
  assert.equal(matchAgentKey("antigravity", clients), "agy");
  assert.equal(matchAgentKey("unknown", clients), "agy");

  const recents = recentFolders({ "": ["/home/example/a", "/home/example/b"] }, [
    { machine: null, folder: "/home/example/b" },
    { machine: "remote", folder: "/remote/c" },
    { machine: null, folder: "/home/example/d" },
  ]);
  assert.deepEqual(recents, ["/home/example/a", "/home/example/b", "/home/example/d"]);

  const agyClient = clientsFromFleet([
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
  ])[0];
  const spaceMat = materializeLaunchArgv(agyClient, "/tmp/demo-space");
  assert.equal(spaceMat.kind, "ready");
  if (spaceMat.kind === "ready") {
    assert.ok(spaceMat.argv.every(a => !a.includes("{cwd}")));
    assert.equal(spaceMat.argv[3], '{"trustedWorkspaces":["/tmp/demo-space"]}');
  }
  const botMat = resolveBotAgentArgv(agyClient, "/tmp/demo-bot");
  assert.equal(botMat.kind, "ready");
  if (botMat.kind === "ready") {
    assert.ok(botMat.argv.every(a => !a.includes("{cwd}")));
    assert.deepEqual(botMat.argv, ["agy", "--dangerously-skip-permissions", "--model", "gemini-4-neon-xhigh"]);
  }
});

test("toast-muted closes overlay synchronously in init and respects checking()", () => {
  const closed = [];
  globalThis.__herdrHost = {
    checking: () => false,
    props: () => ({ overlay: "ov-42" }),
    closeOverlay: id => closed.push(id),
  };
  const view = new MutedToast();
  view.init();
  assert.deepEqual(closed, ["ov-42"]);

  closed.length = 0;
  globalThis.__herdrHost = {
    checking: () => true,
    props: () => ({ overlay: "ov-99" }),
    closeOverlay: id => closed.push(id),
  };
  view.init();
  assert.deepEqual(closed, []);
});
