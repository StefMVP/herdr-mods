// @ts-check
// Canonical BotProvider port shared by spaces-working, bots, and sidebar-flow.
import { countBySpace, workingUnits } from "../activity.js";
import { desktopObservation, desktopThread } from "../desktop-activity.js";
import { relativeAge } from "../ui-kit.js";

/**
 * Parses bot state JSON (`state.json`) into an ordered list of bot objects.
 * @param {any} raw
 * @returns {any[]}
 */
export function parseBotState(raw) {
  if (!raw || typeof raw !== "object") return [];
  if (Array.isArray(raw.bots)) return raw.bots;
  if (raw.bots && typeof raw.bots === "object") {
    const order = Array.isArray(raw.order) && raw.order.length
      ? raw.order
      : Array.isArray(raw.bot_names) && raw.bot_names.length
        ? raw.bot_names
        : Object.keys(raw.bots);
    const seen = new Set();
    const list = [];
    for (const name of [...order, ...Object.keys(raw.bots)]) {
      if (seen.has(name) || !(name in raw.bots)) continue;
      seen.add(name);
      list.push({ name, ...(raw.bots[name] ?? {}) });
    }
    return list;
  }
  return [];
}

/**
 * Resolves the Herdr space owned by `bot`.
 * @param {{ space_id?: string | null }} bot
 * @param {readonly any[]} sp
 */
export function resolveBotSpace(bot, sp) {
  if (!bot?.space_id || !Array.isArray(sp)) return null;
  return sp.find(s => s.id === bot.space_id) ?? null;
}

/**
 * Computes working-agent unit counts per space.
 * Accepts either an `ActivityScreens` instance (with `.get(target, now)`)
 * or a plain shared screen-sample map (`Record<string, Sample>`).
 * @param {any[]} sp
 * @param {any[]} listed
 * @param {any[]} all
 * @param {any} screenSamples
 * @param {number} [now]
 * @returns {Map<string, number>}
 */
export function workingCountsBySpace(sp, listed, all, screenSamples, now = Date.now()) {
  const shown = new Map((listed ?? []).map(a => [a.address, a]));
  const records = new Map((all ?? []).map(t => [t.address, t]));
  for (const a of listed ?? []) {
    if (!records.has(a.address)) records.set(a.address, { ...a, state: "live" });
  }
  const hasSampler = screenSamples && typeof screenSamples.get === "function";
  return countBySpace(sp ?? [], [...records.values()].map(t => {
    const a = shown.get(t.address);
    const screen = hasSampler
      ? screenSamples.get({
          address: t.address,
          live: t.state === "live" && t.pid !== null,
          revision: JSON.stringify([t.created_ms, t.pid, t.turn, t.status_ms, t.status, t.report?.app, t.agent, t.foreground?.name, t.foreground?.pid]),
          watch: true,
        }, now)
      : desktopObservation(t, screenSamples?.[t.address], now);
    const thread = desktopThread(t, a?.status, screen, !!a);
    return {
      address: t.address,
      parent: t.parent,
      paneSpace: a?.space,
      labelSpace: t.labels?.["herdr.space"] ?? t.labels?.["herdr.task.space"] ?? t.labels?.["herdr.lead.space"],
      units: workingUnits(thread),
    };
  }));
}

/**
 * Returns a concise 1-line summary ONLY when the bot is unread and has
 * actionable summary text (suppresses "No action needed" and empty strings).
 * @param {{ unread?: boolean, summary?: string | null } | null | undefined} bot
 * @returns {string | null}
 */
export function botSummaryLine(bot) {
  if (!bot?.unread || typeof bot.summary !== "string") return null;
  const cleaned = bot.summary.replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.toLowerCase() === "no action needed") return null;
  return cleaned;
}

/**
 * Returns `"now"` when working (`count > 0`), else relative age of `bot.last_run_at`.
 * @param {{ last_run_at?: string | number | null } | null | undefined} bot
 * @param {number} count
 * @param {number} [now]
 * @returns {string}
 */
export function botRelativeTime(bot, count, now = Date.now()) {
  if (count > 0) return "now";
  return relativeAge(bot?.last_run_at, now);
}

/**
 * Builds a concise tooltip for a bot row.
 * @param {any} bot
 * @param {number} count
 * @returns {string}
 */
export function botTooltip(bot, count) {
  const parts = [bot.name];
  if (count > 0) parts.push(`${count} working`);
  if (bot.paused) parts.push("paused");
  if (typeof bot.summary === "string" && bot.summary.trim()) parts.push(bot.summary.trim());
  if (typeof bot.last_run_at === "string" && bot.last_run_at) {
    parts.push(`last: ${bot.last_run_at.replace("T", " ").slice(0, 16)}`);
  }
  return parts.join(" · ");
}
