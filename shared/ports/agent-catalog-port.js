// @ts-check
// Canonical AgentCatalogPort shared by space-create and bot-config.

export const CLIENT_LABELS = Object.freeze({
  agy: "AG",
  antigravity: "AG",
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
});

/**
 * @typedef {{ kind: "ready", argv: string[] } | { kind: "template_cwd", argv: string[] }} LaunchArgvSpec
 * @typedef {{ kind: "ready", argv: string[], source: "literal" | "expanded_cwd" }
 *   | { kind: "error", code: "missing_cwd" | "invalid_settings_json" | "unexpanded_placeholder", message: string }} MaterializedArgv
 * @typedef {{ kind: "ready", argv: string[], strippedTemplateSettings: boolean }
 *   | { kind: "error", code: "missing_cwd" | "invalid_settings_json" | "unexpanded_placeholder", message: string }} BotAgentArgvResult
 * @typedef {{ key: string, aliases: string[], label: string, argv: string[], launch: LaunchArgvSpec, installed: boolean, isLeadDefault: boolean }} AgentClient
 */

const CWD_PLACEHOLDER = "{cwd}";

/**
 * Classifies a raw argv array into an explicit template or ready-to-exec state.
 * @param {readonly string[]} argv
 * @returns {LaunchArgvSpec}
 */
export function classifyLaunchArgv(argv) {
  const copy = [...argv];
  if (copy.some(arg => arg.includes(CWD_PLACEHOLDER))) {
    return { kind: "template_cwd", argv: copy };
  }
  return { kind: "ready", argv: copy };
}

/**
 * Recursively substitutes `{cwd}` inside parsed JSON string values.
 * @param {unknown} value
 * @param {string} cwd
 * @returns {unknown}
 */
function substituteJsonCwd(value, cwd) {
  if (typeof value === "string") {
    return value.includes(CWD_PLACEHOLDER) ? value.replaceAll(CWD_PLACEHOLDER, cwd) : value;
  }
  if (Array.isArray(value)) {
    return value.map(item => substituteJsonCwd(item, cwd));
  }
  if (value && typeof value === "object") {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = substituteJsonCwd(v, cwd);
    }
    return out;
  }
  return value;
}

/**
 * Expands a JSON `--settings` payload containing `{cwd}` safely so paths with spaces,
 * quotes, or backslashes always produce valid JSON.
 * @param {string} raw
 * @param {string} cwd
 * @returns {{ ok: true, serialized: string } | { ok: false, message: string }}
 */
function expandSettingsJsonArg(raw, cwd) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, message: `Invalid --settings JSON template: ${String(err?.message ?? err)}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, message: "Invalid --settings JSON template: expected object." };
  }
  const expanded = /** @type {Record<string, unknown>} */ (substituteJsonCwd(parsed, cwd));
  if (Array.isArray(expanded.trustedWorkspaces)) {
    const trusted = expanded.trustedWorkspaces.filter(v => typeof v === "string" && v.length > 0);
    if (!trusted.includes(cwd)) trusted.push(cwd);
    expanded.trustedWorkspaces = trusted;
  }
  return { ok: true, serialized: JSON.stringify(expanded) };
}

/**
 * Returns whether a JSON `--settings` value is solely a `{cwd}` workspace-trust template.
 * @param {string} raw
 * @returns {boolean}
 */
function isPureCwdTrustSettingsTemplate(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const keys = Object.keys(parsed);
    if (keys.length !== 1 || keys[0] !== "trustedWorkspaces") return false;
    return Array.isArray(parsed.trustedWorkspaces)
      && parsed.trustedWorkspaces.length === 1
      && parsed.trustedWorkspaces[0] === CWD_PLACEHOLDER;
  } catch {
    return false;
  }
}

/**
 * Normalizes a client record or launch spec into a `LaunchArgvSpec`.
 * @param {AgentClient | LaunchArgvSpec | null | undefined} input
 * @returns {LaunchArgvSpec}
 */
function asLaunchSpec(input) {
  if (!input) return { kind: "ready", argv: [] };
  if (input.kind === "ready" || input.kind === "template_cwd") return input;
  if (input.launch && (input.launch.kind === "ready" || input.launch.kind === "template_cwd")) {
    return input.launch;
  }
  return classifyLaunchArgv(Array.isArray(input.argv) ? input.argv : []);
}

/**
 * Materializes a client's launch argv for a concrete working directory.
 * Guarantees no literal `{cwd}` placeholder can ever reach process execution.
 * @param {AgentClient | LaunchArgvSpec | null | undefined} clientOrSpec
 * @param {string | null | undefined} folder
 * @returns {MaterializedArgv}
 */
export function materializeLaunchArgv(clientOrSpec, folder) {
  const spec = asLaunchSpec(clientOrSpec);
  switch (spec.kind) {
    case "ready":
      return { kind: "ready", argv: [...spec.argv], source: "literal" };
    case "template_cwd": {
      const cwd = typeof folder === "string" ? folder.trim() : "";
      if (!cwd) {
        return {
          kind: "error",
          code: "missing_cwd",
          message: "Folder is required to launch this agent.",
        };
      }
      /** @type {string[]} */
      const out = [];
      for (let i = 0; i < spec.argv.length; i += 1) {
        const arg = spec.argv[i];
        if (arg === "--settings" && i + 1 < spec.argv.length) {
          const val = spec.argv[i + 1];
          if (val.includes(CWD_PLACEHOLDER)) {
            const expanded = expandSettingsJsonArg(val, cwd);
            if (!expanded.ok) {
              return { kind: "error", code: "invalid_settings_json", message: expanded.message };
            }
            out.push(arg, expanded.serialized);
          } else {
            out.push(arg, val);
          }
          i += 1;
          continue;
        }
        if (arg.startsWith("--settings=")) {
          const val = arg.slice("--settings=".length);
          if (val.includes(CWD_PLACEHOLDER)) {
            const expanded = expandSettingsJsonArg(val, cwd);
            if (!expanded.ok) {
              return { kind: "error", code: "invalid_settings_json", message: expanded.message };
            }
            out.push(`--settings=${expanded.serialized}`);
          } else {
            out.push(arg);
          }
          continue;
        }
        out.push(arg.includes(CWD_PLACEHOLDER) ? arg.replaceAll(CWD_PLACEHOLDER, cwd) : arg);
      }
      if (out.some(arg => arg.includes(CWD_PLACEHOLDER))) {
        return {
          kind: "error",
          code: "unexpanded_placeholder",
          message: "Launch arguments still contain an unexpanded {cwd} placeholder.",
        };
      }
      return { kind: "ready", argv: out, source: "expanded_cwd" };
    }
    default: {
      /** @type {never} */
      const _exhaustive = spec;
      return _exhaustive;
    }
  }
}

/**
 * Prepares a bot config's saved `agent` argv without persisting literal `{cwd}` templates.
 * Pure `{cwd}` `--settings` flags are stripped because `fleet bot` injects live `cwd` trust
 * on every bot launch; any remaining `{cwd}` templates are materialized against `folder`.
 * @param {AgentClient | LaunchArgvSpec | null | undefined} clientOrSpec
 * @param {string | null | undefined} folder
 * @returns {BotAgentArgvResult}
 */
export function resolveBotAgentArgv(clientOrSpec, folder) {
  const spec = asLaunchSpec(clientOrSpec);
  if (spec.kind === "ready") {
    return { kind: "ready", argv: [...spec.argv], strippedTemplateSettings: false };
  }
  /** @type {string[]} */
  const stripped = [];
  let strippedTemplateSettings = false;
  for (let i = 0; i < spec.argv.length; i += 1) {
    const arg = spec.argv[i];
    if (arg === "--settings" && i + 1 < spec.argv.length && isPureCwdTrustSettingsTemplate(spec.argv[i + 1])) {
      strippedTemplateSettings = true;
      i += 1;
      continue;
    }
    if (arg.startsWith("--settings=") && isPureCwdTrustSettingsTemplate(arg.slice("--settings=".length))) {
      strippedTemplateSettings = true;
      continue;
    }
    stripped.push(arg);
  }
  const nextSpec = classifyLaunchArgv(stripped);
  const materialized = materializeLaunchArgv(nextSpec, folder);
  if (materialized.kind !== "ready") {
    return materialized;
  }
  return { kind: "ready", argv: materialized.argv, strippedTemplateSettings };
}

/**
 * Returns a copy of `rawArgv` when it is a non-empty array of non-empty strings.
 * @param {unknown} rawArgv
 * @returns {string[] | null}
 */
function parseArgv(rawArgv) {
  if (!Array.isArray(rawArgv) || rawArgv.length === 0) return null;
  if (!rawArgv.every(arg => typeof arg === "string" && arg.trim().length > 0)) return null;
  return [...rawArgv];
}

/**
 * Normalizes `fleet clients --json` output into selectable interactive clients.
 * @param {unknown} raw
 * @returns {AgentClient[]}
 */
export function clientsFromFleet(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {AgentClient[]} */
  const out = [];
  for (const c of raw) {
    if (!c || typeof c !== "object" || typeof c.id !== "string" || !c.id || c.id.endsWith("-headless")) continue;
    if (c.enabled === false || c.installed === false) continue;
    const executable = typeof c.executable === "string" && c.executable ? c.executable : c.id;
    const preferredModel = typeof c.lead_model === "string" && c.lead_model
      ? c.lead_model
      : c.default_model;
    const leadArgv = parseArgv(c.lead_argv);
    const argv = leadArgv
      ?? (c.id === "agy" && typeof preferredModel === "string" && preferredModel
        ? [executable, "--model", preferredModel]
        : [executable]);
    out.push({
      key: c.id,
      aliases: Array.isArray(c.aliases) ? c.aliases.filter(a => typeof a === "string") : [],
      label: CLIENT_LABELS[/** @type {keyof typeof CLIENT_LABELS} */ (c.id)] ?? c.id,
      argv,
      launch: classifyLaunchArgv(argv),
      installed: true,
      isLeadDefault: c.is_lead_default === true,
    });
  }
  return out;
}

/**
 * Normalizes Herdr `knownAgents()` output into selectable interactive clients.
 * @param {unknown} list
 * @returns {AgentClient[]}
 */
export function clientsFromKnownAgents(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(a => a && typeof a === "object" && typeof a.key === "string" && a.key && a.installed !== false)
    .map(a => {
      const argv = Array.isArray(a.run) && a.run.length ? [...a.run] : [a.key];
      return {
        key: a.key,
        aliases: [a.key],
        label: CLIENT_LABELS[/** @type {keyof typeof CLIENT_LABELS} */ (a.key)] ?? a.name ?? a.key,
        argv,
        launch: classifyLaunchArgv(argv),
        installed: true,
        isLeadDefault: false,
      };
    });
}

/**
 * Finds a client matching a preferred key, executable, or alias.
 * @param {string | null | undefined} preferred
 * @param {readonly AgentClient[]} clients
 * @returns {AgentClient | null}
 */
export function findMatchingClient(preferred, clients) {
  if (!preferred || !Array.isArray(clients) || clients.length === 0) return null;
  return clients.find(c =>
    c.key === preferred || c.argv?.[0] === preferred || (c.aliases ?? []).includes(preferred)) ?? null;
}

/**
 * Matches a preferred client key, executable, or alias against available clients.
 * @param {string | null | undefined} preferred
 * @param {readonly AgentClient[]} clients
 * @returns {string}
 */
export function resolveClient(preferred, clients) {
  if (!Array.isArray(clients) || clients.length === 0) return preferred ?? "";
  const hit = findMatchingClient(preferred, clients);
  return hit ? hit.key : clients[0].key;
}

/**
 * Loads available agent clients: tries `fleet clients --json` first, then falls back to `knownAgents()`.
 * @param {{
 *   execFn: (cmd: string, args: string[], opts?: any) => Promise<{ code: number, stdout: string }>,
 *   knownAgentsFn: (opts?: { on?: string | null }) => Promise<any[]>,
 *   machine?: string,
 * }} ports
 * @returns {Promise<AgentClient[]>}
 */
export async function loadAgentCatalog({ execFn, knownAgentsFn, machine = "" }) {
  let list = [];
  try {
    const opts = machine ? { on: machine, timeout: 5000 } : { timeout: 5000 };
    const res = await execFn("fleet", ["clients", "--json"], opts);
    if (res?.code === 0 && typeof res.stdout === "string" && res.stdout.trim()) {
      list = clientsFromFleet(JSON.parse(res.stdout));
    }
  } catch {
    list = [];
  }
  if (list.length === 0 && typeof knownAgentsFn === "function") {
    try {
      list = clientsFromKnownAgents(await knownAgentsFn({ on: machine || null }));
    } catch {
      list = [];
    }
  }
  return list;
}
