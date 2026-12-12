// Herdr 0.1.17+ link handler: opens local HTML/Markdown files under configured roots
// in the configured report viewer (supporting both `reports` and legacy `folio_links` config).
import { appHome, checking, exec, home, readTextFile, window } from "herdr";
import { expandHome, loadRuntimeConfig } from "./runtime-config.js";
import { openExternalTarget } from "./ui-kit.js";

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
 * Pure report link resolver.
 * Returns `{ action: "open", target: string }` when the clicked file matches a configured root,
 * or `{ action: "pass" }` otherwise.
 */
export function resolveReportLink(click, config, homeDir) {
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

  const roots = [
    ...(config?.reports?.roots ?? []),
    ...(config?.folio_links?.roots ?? []),
  ];
  const uniqueRoots = [...new Set(roots)];
  const baseUrl = (
    config?.folio_links?.folio_url
    || config?.reports?.viewer_url
    || ""
  ).replace(/\/+$/, "");

  for (const rawRoot of uniqueRoots) {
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

// Backwards-compatible export alias.
export const resolveFolioLink = resolveReportLink;

export async function handleLink(click) {
  if (checking()) return "pass";
  const cfg = await loadRuntimeConfig(readTextFile, appHome());
  const decision = resolveReportLink(click, cfg, home());
  if (decision.action !== "open") return "pass";
  const ok = await openExternalTarget(decision.target, exec, window()?.platform ?? "linux");
  return ok ? "handled" : "pass";
}
