// @ts-check
// Pure runtime configuration parser for Herdr mods.
export const RUNTIME_CONFIG_FILE = ".herdr-mods-config.json";

export const DEFAULT_RUNTIME_CONFIG = Object.freeze({
  space_create: {
    default_agent: "claude",
    quick_folders: [{ label: "Work", path: "~/Work" }],
  },
  bots: {
    state_dir: "~/.local/share/herdr-bots",
    cli: "herdr-bot",
  },
  folio_links: {
    folio_url: "http://127.0.0.1:4173",
    roots: ["~/Notes"],
  },
  reports: {
    enabled: true,
    limit: 5,
    api_url: "http://127.0.0.1:7795/api/reports",
    viewer_url: "http://127.0.0.1:7795",
    roots: ["~/Notes"],
  },
  signals: {
    enabled: true,
    poll_ms: 30_000,
  },
  sidebar_flow: {
    show_reports: true,
    show_bots: true,
    show_signals: true,
  },
  spaces_working: {
    activity_read_mode: "in_process_then_hc",
    hide_bot_spaces: true,
  },
  reader: {
    default_mode: "tty",
    poll_working_ms: 500,
    poll_idle_ms: 2000,
    history_lines: 240,
  },
});

/**
 * Expands a leading `~` or `~/` using `homeDir`.
 * @param {string} rawPath
 * @param {string} homeDir
 * @returns {string}
 */
export function expandHome(rawPath, homeDir) {
  if (typeof rawPath !== "string" || !rawPath) return "";
  const cleanHome = (homeDir ?? "").replace(/\/+$/, "");
  if (rawPath === "~") return cleanHome || "~";
  if (rawPath.startsWith("~/")) return cleanHome ? `${cleanHome}/${rawPath.slice(2)}` : rawPath;
  return rawPath;
}

/**
 * @param {unknown} list
 * @param {readonly string[]} fallback
 * @returns {string[]}
 */
function parseStringList(list, fallback) {
  return Array.isArray(list)
    ? list.filter(r => typeof r === "string" && r.trim()).map(r => r.trim())
    : [...fallback];
}

/**
 * @param {unknown} raw
 * @param {string} fallback
 * @returns {string}
 */
function parseUrl(raw, fallback) {
  return typeof raw === "string" && raw.trim()
    ? raw.trim().replace(/\/+$/, "")
    : fallback;
}

/**
 * Parses `.herdr-mods-config.json` text and merges safe defaults.
 * @param {string | null | undefined} text
 */
export function parseRuntimeConfig(text) {
  let parsed = null;
  if (typeof text === "string" && text.trim()) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === "object") parsed = obj;
    } catch {
      parsed = null;
    }
  }
  const sc = parsed?.space_create ?? {};
  const bots = parsed?.bots ?? {};
  const folio = parsed?.folio_links ?? {};
  const reports = parsed?.reports ?? {};
  const signals = parsed?.signals ?? {};
  const flow = parsed?.sidebar_flow ?? {};
  const sw = parsed?.spaces_working ?? {};
  const reader = parsed?.reader ?? {};

  const quickFolders = Array.isArray(sc.quick_folders)
    ? sc.quick_folders
        .filter(f => f && typeof f.label === "string" && typeof f.path === "string" && f.label.trim() && f.path.trim())
        .map(f => ({ label: f.label.trim(), path: f.path.trim() }))
    : DEFAULT_RUNTIME_CONFIG.space_create.quick_folders.map(f => ({ ...f }));

  const folioRoots = parseStringList(folio.roots, DEFAULT_RUNTIME_CONFIG.folio_links.roots);
  const reportRoots = parseStringList(reports.roots, folioRoots);
  const rawLimit = Number(reports.limit);
  const reportLimit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(50, Math.floor(rawLimit)) : DEFAULT_RUNTIME_CONFIG.reports.limit;

  const rawPoll = Number(signals.poll_ms);
  const pollMs = Number.isFinite(rawPoll) && rawPoll >= 5000 ? Math.floor(rawPoll) : DEFAULT_RUNTIME_CONFIG.signals.poll_ms;

  const activityReadMode = sw.activity_read_mode === "hc_only" ? "hc_only" : "in_process_then_hc";
  const readerDefaultMode = reader.default_mode === "clean" ? "clean" : "tty";
  const rawWorkingMs = Number(reader.poll_working_ms);
  const pollWorkingMs = Number.isFinite(rawWorkingMs) && rawWorkingMs >= 200
    ? Math.floor(rawWorkingMs)
    : DEFAULT_RUNTIME_CONFIG.reader.poll_working_ms;
  const rawIdleMs = Number(reader.poll_idle_ms);
  const pollIdleMs = Number.isFinite(rawIdleMs) && rawIdleMs >= 500
    ? Math.floor(rawIdleMs)
    : DEFAULT_RUNTIME_CONFIG.reader.poll_idle_ms;
  const rawHistory = Number(reader.history_lines);
  const historyLines = Number.isFinite(rawHistory) && rawHistory >= 40
    ? Math.min(2000, Math.floor(rawHistory))
    : DEFAULT_RUNTIME_CONFIG.reader.history_lines;

  return {
    space_create: {
      default_agent: typeof sc.default_agent === "string" && sc.default_agent.trim()
        ? sc.default_agent.trim()
        : DEFAULT_RUNTIME_CONFIG.space_create.default_agent,
      quick_folders: quickFolders,
    },
    bots: {
      state_dir: typeof bots.state_dir === "string" && bots.state_dir.trim()
        ? bots.state_dir.trim()
        : DEFAULT_RUNTIME_CONFIG.bots.state_dir,
      cli: typeof bots.cli === "string" && bots.cli.trim()
        ? bots.cli.trim()
        : DEFAULT_RUNTIME_CONFIG.bots.cli,
    },
    folio_links: {
      folio_url: parseUrl(folio.folio_url, DEFAULT_RUNTIME_CONFIG.folio_links.folio_url),
      roots: folioRoots,
    },
    reports: {
      enabled: typeof reports.enabled === "boolean" ? reports.enabled : DEFAULT_RUNTIME_CONFIG.reports.enabled,
      limit: reportLimit,
      api_url: parseUrl(reports.api_url, DEFAULT_RUNTIME_CONFIG.reports.api_url),
      viewer_url: parseUrl(reports.viewer_url, DEFAULT_RUNTIME_CONFIG.reports.viewer_url),
      roots: reportRoots,
    },
    signals: {
      enabled: typeof signals.enabled === "boolean" ? signals.enabled : DEFAULT_RUNTIME_CONFIG.signals.enabled,
      poll_ms: pollMs,
    },
    sidebar_flow: {
      show_reports: typeof flow.show_reports === "boolean" ? flow.show_reports : DEFAULT_RUNTIME_CONFIG.sidebar_flow.show_reports,
      show_bots: typeof flow.show_bots === "boolean" ? flow.show_bots : DEFAULT_RUNTIME_CONFIG.sidebar_flow.show_bots,
      show_signals: typeof flow.show_signals === "boolean" ? flow.show_signals : DEFAULT_RUNTIME_CONFIG.sidebar_flow.show_signals,
    },
    spaces_working: {
      activity_read_mode: activityReadMode,
      hide_bot_spaces: typeof sw.hide_bot_spaces === "boolean"
        ? sw.hide_bot_spaces
        : DEFAULT_RUNTIME_CONFIG.spaces_working.hide_bot_spaces,
    },
    reader: {
      default_mode: readerDefaultMode,
      poll_working_ms: pollWorkingMs,
      poll_idle_ms: pollIdleMs,
      history_lines: historyLines,
    },
  };
}

/**
 * Loads `.herdr-mods-config.json` from `appHomePath/mods/`.
 * @param {(path: string) => Promise<string | null>} readTextFileFn
 * @param {string} appHomePath
 */
export async function loadRuntimeConfig(readTextFileFn, appHomePath) {
  try {
    const text = await readTextFileFn(`${appHomePath}/mods/${RUNTIME_CONFIG_FILE}`);
    return parseRuntimeConfig(text);
  } catch {
    return parseRuntimeConfig(null);
  }
}
