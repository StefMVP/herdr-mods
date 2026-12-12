// @ts-check
// ReportProvider port with FolioHttpReportAdapter and FilesystemReportAdapter.
import { expandHome } from "../runtime-config.js";
import { relativeAge } from "../ui-kit.js";

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   mtime: number,
 *   rel_path: string,
 *   root_label: string,
 *   path: string,
 *   age: string,
 * }} ReportItem
 *
 * @typedef {{ kind: "idle" } | { kind: "ready", items: ReportItem[], source: "http" | "fs" } | { kind: "empty" }} ReportsLoadState
 */

/**
 * Parses a timestamp (epoch seconds, epoch ms, or ISO string) into epoch ms.
 * @param {unknown} raw
 * @returns {number}
 */
function toEpochMs(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 0 && raw < 1e11 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      return n > 0 && n < 1e11 ? Math.round(n * 1000) : Math.round(n);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/**
 * Derives a clean title from a report record or filename.
 * @param {any} item
 * @returns {string}
 */
function deriveTitle(item) {
  if (typeof item?.title === "string" && item.title.trim()) return item.title.trim();
  const src = String(item?.rel_path || item?.path || item?.id || "Untitled");
  const base = src.split("/").pop() || src;
  return base.replace(/\.(?:html?|md)$/i, "").replace(/[-_]+/g, " ").trim() || base;
}

/**
 * Normalizes raw report payloads, sorts by mtime descending, and slices to `limit`.
 * @param {any} raw
 * @param {number} [limit]
 * @param {number} [now]
 * @returns {ReportItem[]}
 */
export function normalizeReports(raw, limit = 5, now = Date.now()) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.reports) ? raw.reports : [];
  const cap = Number.isFinite(Number(limit)) && Number(limit) >= 1
    ? Math.min(50, Math.floor(Number(limit)))
    : 5;
  const normalized = list
    .filter(item => item && typeof item === "object")
    .map((item, idx) => {
      const relPath = typeof item.rel_path === "string" ? item.rel_path.replace(/^\/+/, "") : "";
      const absPath = typeof item.path === "string" ? item.path : "";
      const mtime = toEpochMs(item.mtime ?? item.updated_at ?? item.modified_at);
      const id = typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : relPath || absPath || `report-${idx}`;
      return {
        id,
        title: deriveTitle(item),
        mtime,
        rel_path: relPath,
        root_label: typeof item.root_label === "string" ? item.root_label.trim() : "",
        path: absPath,
        age: mtime > 0 ? relativeAge(mtime, now) : "",
      };
    });

  normalized.sort((a, b) => (b.mtime - a.mtime) || a.title.localeCompare(b.title));
  return normalized.slice(0, cap);
}

/**
 * Resolves the external open target for a report: HTTP viewer URL for HTTP adapter
 * (or when `viewer_url` + `rel_path` are present) or `file://` URI for FS adapter.
 * @param {ReportItem} report
 * @param {any} config
 * @param {"http" | "fs"} [source]
 * @returns {string}
 */
export function reportOpenTarget(report, config, source = "http") {
  if (!report) return "";
  const viewerUrl = (config?.reports?.viewer_url ?? config?.folio_links?.folio_url ?? "").replace(/\/+$/, "");
  if (source === "http" && viewerUrl && report.rel_path) {
    const encoded = report.rel_path.split("/").map(encodeURIComponent).join("/");
    return `${viewerUrl}/${encoded}`;
  }
  if (report.path) {
    return report.path.startsWith("file://") ? report.path : `file://${report.path}`;
  }
  if (viewerUrl && report.rel_path) {
    const encoded = report.rel_path.split("/").map(encodeURIComponent).join("/");
    return `${viewerUrl}/${encoded}`;
  }
  return "";
}

/**
 * HTTP adapter for a local report server (e.g. Folio `/api/reports`).
 */
export class FolioHttpReportAdapter {
  /**
   * @param {{ execFn?: Function, fetchFn?: Function }} [deps]
   */
  constructor({ execFn, fetchFn } = {}) {
    this.execFn = execFn;
    this.fetchFn = fetchFn;
  }

  /**
   * @param {any} config
   * @param {number} [now]
   * @returns {Promise<ReportsLoadState | null>}
   */
  async load(config, now = Date.now()) {
    const apiUrl = config?.reports?.api_url;
    if (!apiUrl) return null;
    const limit = config?.reports?.limit ?? 5;
    try {
      let body = null;
      if (typeof this.fetchFn === "function") {
        body = await this.fetchFn(apiUrl);
      } else if (typeof this.execFn === "function") {
        const res = await this.execFn("curl", ["-fsS", "--max-time", "2", apiUrl], { timeout: 3000 });
        if (res?.code !== 0 || !res.stdout?.trim()) return null;
        body = JSON.parse(res.stdout);
      } else {
        return null;
      }
      const items = normalizeReports(body, limit, now);
      return items.length > 0 ? { kind: "ready", items, source: "http" } : { kind: "empty" };
    } catch {
      return null;
    }
  }
}

/**
 * Filesystem fallback adapter scanning configured report roots for recent HTML/MD files.
 */
export class FilesystemReportAdapter {
  /**
   * @param {{ execFn?: Function }} [deps]
   */
  constructor({ execFn } = {}) {
    this.execFn = execFn;
  }

  /**
   * @param {any} config
   * @param {string} [homeDir]
   * @param {number} [now]
   * @returns {Promise<ReportsLoadState>}
   */
  async load(config, homeDir = "", now = Date.now()) {
    const roots = (config?.reports?.roots ?? [])
      .map(r => expandHome(r, homeDir))
      .filter(r => typeof r === "string" && r.startsWith("/"));
    if (!roots.length || typeof this.execFn !== "function") return { kind: "empty" };

    const limit = config?.reports?.limit ?? 5;
    const script = [
      'for d in "$@"; do',
      '  [ -d "$d" ] || continue',
      '  if find "$d" -maxdepth 0 -printf "" 2>/dev/null; then',
      '    find "$d" -maxdepth 4 -type f \\( -iname "*.html" -o -iname "*.htm" -o -iname "*.md" \\) -printf "%T@\\t%p\\n" 2>/dev/null',
      "  else",
      '    find "$d" -maxdepth 4 -type f \\( -iname "*.html" -o -iname "*.htm" -o -iname "*.md" \\) -print0 2>/dev/null | xargs -0 stat -f "%m\t%N" 2>/dev/null',
      "  fi",
      "done | sort -rn | head -n 50",
    ].join("\n");

    try {
      const res = await this.execFn("sh", ["-c", script, "_", ...roots], { timeout: 4000 });
      if (res?.code !== 0 || !res.stdout?.trim()) return { kind: "empty" };
      const raw = [];
      for (const line of res.stdout.trim().split("\n")) {
        const tab = line.indexOf("\t");
        if (tab <= 0) continue;
        const mtimeSec = Number(line.slice(0, tab));
        const absPath = line.slice(tab + 1).trim();
        if (!absPath) continue;
        const matchedRoot = roots.find(r => absPath.startsWith(r.endsWith("/") ? r : `${r}/`)) ?? "";
        const relPath = matchedRoot ? absPath.slice(matchedRoot.replace(/\/+$/, "").length + 1) : absPath;
        const rootLabel = matchedRoot ? matchedRoot.replace(/\/+$/, "").split("/").pop() ?? "" : "";
        raw.push({
          id: absPath,
          path: absPath,
          rel_path: relPath,
          root_label: rootLabel,
          mtime: Number.isFinite(mtimeSec) ? Math.round(mtimeSec * 1000) : 0,
        });
      }
      const items = normalizeReports(raw, limit, now);
      return items.length > 0 ? { kind: "ready", items, source: "fs" } : { kind: "empty" };
    } catch {
      return { kind: "empty" };
    }
  }
}

/**
 * Loads reports via HTTP first, falling back to filesystem scan when unavailable.
 * @param {any} config
 * @param {{ execFn?: Function, fetchFn?: Function, homeDir?: string, now?: number }} [opts]
 * @returns {Promise<ReportsLoadState>}
 */
export async function loadReports(config, { execFn, fetchFn, homeDir = "", now = Date.now() } = {}) {
  if (config?.reports?.enabled === false) return { kind: "empty" };
  const http = new FolioHttpReportAdapter({ execFn, fetchFn });
  const httpResult = await http.load(config, now);
  if (httpResult) return httpResult;
  const fs = new FilesystemReportAdapter({ execFn });
  return fs.load(config, homeDir, now);
}
