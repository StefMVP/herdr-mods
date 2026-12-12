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
  spaces_working: {
    activity_read_mode: "in_process_then_hc",
    hide_bot_spaces: true,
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
  const sw = parsed?.spaces_working ?? {};

  const quickFolders = Array.isArray(sc.quick_folders)
    ? sc.quick_folders
        .filter(f => f && typeof f.label === "string" && typeof f.path === "string" && f.label.trim() && f.path.trim())
        .map(f => ({ label: f.label.trim(), path: f.path.trim() }))
    : DEFAULT_RUNTIME_CONFIG.space_create.quick_folders.map(f => ({ ...f }));

  const roots = Array.isArray(folio.roots)
    ? folio.roots.filter(r => typeof r === "string" && r.trim()).map(r => r.trim())
    : [...DEFAULT_RUNTIME_CONFIG.folio_links.roots];

  const activityReadMode = sw.activity_read_mode === "hc_only" ? "hc_only" : "in_process_then_hc";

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
      folio_url: typeof folio.folio_url === "string" && folio.folio_url.trim()
        ? folio.folio_url.trim().replace(/\/+$/, "")
        : DEFAULT_RUNTIME_CONFIG.folio_links.folio_url,
      roots,
    },
    spaces_working: {
      activity_read_mode: activityReadMode,
      hide_bot_spaces: typeof sw.hide_bot_spaces === "boolean"
        ? sw.hide_bot_spaces
        : DEFAULT_RUNTIME_CONFIG.spaces_working.hide_bot_spaces,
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
