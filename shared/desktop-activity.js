// @ts-check
import {
  SCREEN_INTERVAL,
  SCREEN_MAX_AGE,
  currentSample,
  interactiveApp,
  threadActivity,
} from "./activity.js";

export const SCREEN_KEY = "herdr.threadScreens";
const TERMINAL_TAIL_ROWS = 40;
const ACTIVE_OBSERVATIONS = new Set([
  "working",
  "working-composer",
  "waiting",
  "waiting-composer",
  "blocked",
]);

const isLive = t => t.state === "live" && t.pid !== null;

export function screenTarget(t) {
  return {
    address: t.address,
    live: isLive(t),
    revision: JSON.stringify([
      t.created_ms,
      t.pid,
      t.turn,
      t.status_ms,
      t.status,
      t.report?.app,
      t.agent,
      t.foreground?.name,
      t.foreground?.pid,
    ]),
    watch: [t.foreground?.name, t.report?.app, t.agent, t.program?.key].some(interactiveApp),
  };
}

export function desktopObservation(t, sample, now) {
  return currentSample(screenTarget(t), sample, now)?.observation ?? null;
}

export function desktopThread(t, shown, screen, listed = shown != null) {
  return threadActivity({
    live: isLive(t),
    agent: listed || !!(t.program?.agent || t.report?.app || t.agent),
    shown,
    reported: t.status,
    report: t.report,
    records: t.records,
  }, screen);
}

export function rowsToText(result) {
  if (!result || !Array.isArray(result.rows)) return "";
  const lines = [];
  let current = "";
  for (const row of result.rows) {
    const cells = Array.isArray(row?.cells) ? row.cells : [];
    const chunk = cells.map(c => (c && typeof c.text === "string" && c.text.length > 0 ? c.text : " ")).join("");
    current += chunk;
    if (!row?.wrapped) {
      lines.push(current.trimEnd());
      current = "";
    }
  }
  if (current) lines.push(current.trimEnd());
  return lines.join("\n");
}

export async function readScreen(address, mode = "in_process_then_hc", terminalRowsFn = null, hcFn = null) {
  if (mode !== "hc_only" && typeof terminalRowsFn === "function") {
    try {
      const probe = terminalRowsFn(address, 0, 1);
      if (probe && typeof probe.total === "number") {
        if (probe.total === 0) return { how: "screen", complete: true, text: "" };
        const count = Math.min(TERMINAL_TAIL_ROWS, probe.total);
        const from = Math.max(0, probe.total - count);
        const page = from === 0 && Array.isArray(probe.rows) && probe.rows.length >= count
          ? probe
          : terminalRowsFn(address, from, count);
        if (page) return { how: "screen", complete: true, text: rowsToText(page) };
      }
    } catch {
      // Fall back to hc read on any host error.
    }
  }
  if (typeof hcFn !== "function") return null;
  const result = await hcFn(["read", address, "--json"]);
  return result.code === 0 ? JSON.parse(result.stdout) : null;
}

export function screenStateSignature(samples) {
  const keys = Object.keys(samples ?? {}).sort();
  return JSON.stringify(keys.map(k => {
    const s = samples[k];
    return [k, s?.revision ?? null, s?.observation ?? null];
  }));
}

function isActiveObservation(obs) {
  if (!obs) return false;
  return Boolean(obs.forks > 0 || ACTIVE_OBSERVATIONS.has(obs.activity));
}

export function shouldPublishScreens(prev, next, now, { allowRefresh = true, maxAge = SCREEN_MAX_AGE, refreshWindow = SCREEN_INTERVAL } = {}) {
  if (screenStateSignature(prev) !== screenStateSignature(next)) return true;
  if (!allowRefresh) return false;
  for (const [address, sample] of Object.entries(next ?? {})) {
    if (!isActiveObservation(sample?.observation)) continue;
    const prevStarted = prev?.[address]?.started ?? -Infinity;
    if (sample.started > prevStarted && now - prevStarted >= maxAge - refreshWindow) return true;
  }
  return false;
}
