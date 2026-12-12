// Herdr 0.1.17+ link handler: opens local HTML/Markdown files under configured roots in Folio.
import { appHome, checking, exec, home, readTextFile, window } from "herdr";
import { expandHome, loadRuntimeConfig } from "./runtime-config.js";

function normalizePosix(input) {
  const parts = input.split("/");
  const out = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length > 0) out.pop();
    } else {
      out.push(part);
    }
  }
  return "/" + out.join("/");
}

/**
 * Pure link resolver for Folio.
 * Returns `{ action: "open", target: string }` when the clicked file matches a configured root,
 * or `{ action: "pass" }` otherwise.
 */
export function resolveFolioLink(click, config, homeDir) {
  if (!click || click.link?.kind !== "file") return { action: "pass" };
  if (click.source?.machine) return { action: "pass" };

  const rawPath = click.link.path || click.link.raw || "";
  if (!rawPath || !/\.(?:html?|md)$/i.test(rawPath)) return { action: "pass" };

  let absPath;
  if (rawPath.startsWith("~/") || rawPath === "~") {
    absPath = normalizePosix(expandHome(rawPath, homeDir));
  } else if (rawPath.startsWith("/")) {
    absPath = normalizePosix(rawPath);
  } else if (click.source?.cwd) {
    absPath = normalizePosix(`${click.source.cwd}/${rawPath}`);
  } else {
    return { action: "pass" };
  }

  const roots = config?.folio_links?.roots ?? [];
  const baseUrl = (config?.folio_links?.folio_url ?? "").replace(/\/+$/, "");

  for (const rawRoot of roots) {
    const expanded = expandHome(rawRoot, homeDir);
    if (!expanded || !expanded.startsWith("/")) continue;
    const normRoot = normalizePosix(expanded);
    const prefix = normRoot === "/" ? "/" : `${normRoot}/`;
    if (absPath.startsWith(prefix)) {
      const rel = absPath.slice(prefix.length);
      if (!rel) continue;
      if (baseUrl) {
        const encoded = rel.split("/").map(encodeURIComponent).join("/");
        return { action: "open", target: `${baseUrl}/${encoded}` };
      }
      return { action: "open", target: absPath };
    }
  }

  return { action: "pass" };
}

export async function handleLink(click) {
  if (checking()) return "pass";
  const cfg = await loadRuntimeConfig(readTextFile, appHome());
  const decision = resolveFolioLink(click, cfg, home());
  if (decision.action !== "open") return "pass";

  const platform = window()?.platform ?? "linux";
  const opener = platform === "macos" ? "open" : "xdg-open";
  try {
    const res = await exec(opener, [decision.target], { timeout: 5000 });
    return res.code === 0 ? "handled" : "pass";
  } catch {
    return "pass";
  }
}
