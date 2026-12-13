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

/** @typedef {{ key: string, aliases: string[], label: string, argv: string[], installed: boolean, isLeadDefault: boolean }} AgentClient */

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
    .map(a => ({
      key: a.key,
      aliases: [a.key],
      label: CLIENT_LABELS[/** @type {keyof typeof CLIENT_LABELS} */ (a.key)] ?? a.name ?? a.key,
      argv: Array.isArray(a.run) && a.run.length ? a.run : [a.key],
      installed: true,
      isLeadDefault: false,
    }));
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
