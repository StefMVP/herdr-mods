// Hermetic seeded simulation of agent-catalog launch argv materialization for space-create & bot-config.
import {
  clientsFromFleet,
  materializeLaunchArgv,
  resolveBotAgentArgv,
} from "../shared/ports/agent-catalog-port.js";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseSeed(argv) {
  const idx = argv.indexOf("--seed");
  if (idx !== -1 && argv[idx + 1]) return Number(argv[idx + 1]) || 1;
  return 1;
}

function emit(event, detail) {
  console.log(JSON.stringify({ event, detail }));
}

function failInvariant(name, detail) {
  console.log(JSON.stringify({ event: "invariant", name, detail }));
  process.exit(1);
}

const seed = parseSeed(process.argv);
const rand = mulberry32(seed);

const FOLDERS = [
  "/tmp/ws-alpha",
  "/tmp/ws with spaces/repo",
  '/tmp/ws "quoted"/wt-1',
  "/tmp/ws\\backslash/repo",
  "/tmp/repo/.worktrees/feature-a",
  "",
  "   ",
];

const CATALOG_VARIANTS = [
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
    id: "agy",
    executable: "agy",
    enabled: true,
    installed: true,
    is_lead_default: true,
    lead_argv: [
      "agy",
      "--settings={\"agentMode\":\"auto\",\"trustedWorkspaces\":[\"{cwd}\"]}",
      "--model",
      "gemini-4-neon-medium",
    ],
  },
  {
    id: "claude",
    executable: "claude",
    enabled: true,
    installed: true,
    lead_argv: ["claude", "--dangerously-skip-permissions"],
  },
  {
    id: "codex",
    executable: "codex",
    enabled: true,
    installed: true,
    lead_argv: ["codex", "--no-daemon"],
  },
];

emit("start", { seed });

for (let step = 0; step < 40; step += 1) {
  const rawEntry = CATALOG_VARIANTS[Math.floor(rand() * CATALOG_VARIANTS.length)];
  const folder = FOLDERS[Math.floor(rand() * FOLDERS.length)];
  const clients = clientsFromFleet([rawEntry]);
  const client = clients[0];

  if (!client) {
    failInvariant("catalog_entry_present", { step, rawEntry });
  }

  const expectsTemplate = rawEntry.lead_argv.some(a => a.includes("{cwd}"));
  const expectedKind = expectsTemplate ? "template_cwd" : "ready";
  if (client.launch.kind !== expectedKind) {
    failInvariant("explicit_template_classification", {
      step,
      got: client.launch.kind,
      expected: expectedKind,
    });
  }

  const spaceMat = materializeLaunchArgv(client, folder);
  if (expectsTemplate && !folder.trim()) {
    if (spaceMat.kind !== "error" || spaceMat.code !== "missing_cwd") {
      failInvariant("reject_missing_cwd_for_template", { step, spaceMat });
    }
  } else {
    if (spaceMat.kind !== "ready") {
      failInvariant("valid_folder_materializes", { step, folder, spaceMat });
    }
    if (spaceMat.argv.some(a => a.includes("{cwd}"))) {
      failInvariant("no_unexpanded_cwd_in_space_argv", { step, folder, argv: spaceMat.argv });
    }
    if (rawEntry.id === "agy") {
      const idx = spaceMat.argv.indexOf("--settings");
      const inline = spaceMat.argv.find(a => a.startsWith("--settings="));
      const rawJson = idx >= 0 ? spaceMat.argv[idx + 1] : inline ? inline.slice("--settings=".length) : null;
      if (!rawJson) {
        failInvariant("agy_space_has_settings_json", { step, argv: spaceMat.argv });
      }
      let parsed;
      try {
        parsed = JSON.parse(rawJson);
      } catch (err) {
        failInvariant("agy_settings_valid_json", { step, folder, rawJson, err: String(err) });
      }
      if (!Array.isArray(parsed.trustedWorkspaces) || !parsed.trustedWorkspaces.includes(folder.trim())) {
        failInvariant("agy_settings_trusts_exact_folder", { step, folder, parsed });
      }
    }
  }

  const botMat = resolveBotAgentArgv(client, folder.trim() || "/tmp/default-bot");
  if (botMat.kind !== "ready") {
    failInvariant("bot_argv_materializes", { step, botMat });
  }
  if (botMat.argv.some(a => a.includes("{cwd}"))) {
    failInvariant("no_unexpanded_cwd_in_bot_argv", { step, argv: botMat.argv });
  }
}

emit("done", { seed, steps: 40 });
