// @ts-check
// Single theme-aware UI kit shared across all Herdr mods.
// Zero hardcoded hex literals: every color derives from the active Herdr theme.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";

/**
 * Compact numeric working-agent badge using theme tokens only.
 * @param {string} id
 * @param {string} label
 * @param {number} count
 * @param {Record<string, any>} t
 */
export function workingBadge(id, label, count, t) {
  const active = count > 0;
  const bg = active ? (t.ansi2 ?? t.working) : (t.input ?? t.raised);
  const fg = active ? (t.background ?? t.foreground) : (t.muted ?? t.foreground);
  return h_flex()
    .id(id)
    .min_w(24)
    .h(20)
    .px(3)
    .rounded(5)
    .flex_none()
    .items_center()
    .justify_center()
    .bg(bg)
    .text_size(12)
    .font_bold()
    .text_color(fg)
    .tooltip(label)
    .accessibility_label(label)
    .child(String(count));
}

/**
 * Unread indicator dot using theme accent/done tokens.
 * @param {string} id
 * @param {Record<string, any>} t
 */
export function unreadDot(id, t) {
  return div()
    .id(id)
    .size(7)
    .rounded_full()
    .flex_none()
    .bg(t.done ?? t.accent);
}

/**
 * Formats an ISO timestamp string or epoch ms into a crisp relative age:
 * "now" (<60s), "18m", "4h", "2d", or "" when absent/invalid.
 * @param {string | number | Date | null | undefined} timestamp
 * @param {number} [now]
 * @returns {string}
 */
export function relativeAge(timestamp, now = Date.now()) {
  if (timestamp == null || timestamp === "") return "";
  let ms;
  if (typeof timestamp === "number") {
    if (!Number.isFinite(timestamp)) return "";
    // Support seconds-precision epoch timestamps gracefully when < 1e11.
    ms = timestamp > 0 && timestamp < 1e11 ? timestamp * 1000 : timestamp;
  } else if (timestamp instanceof Date) {
    ms = timestamp.getTime();
  } else if (typeof timestamp === "string") {
    const trimmed = timestamp.trim();
    if (!trimmed) return "";
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      ms = n > 0 && n < 1e11 ? n * 1000 : n;
    } else {
      ms = Date.parse(trimmed);
    }
  } else {
    return "";
  }
  if (!Number.isFinite(ms)) return "";
  const diffMs = Math.max(0, now - ms);
  if (diffMs < 60_000) return "now";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/**
 * Recursively locates a layout node by its `id`.
 * @param {any} node
 * @param {string} id
 * @returns {any}
 */
export function findLayoutNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

/**
 * Returns true when the sidebar layout node is narrowed below 160px.
 * @param {any} layoutTree
 * @returns {boolean}
 */
export function isSidebarNarrow(layoutTree) {
  return (findLayoutNode(layoutTree, "sidebar")?.size?.px ?? Infinity) < 160;
}

/**
 * Clean section heading with optional trailing action button.
 * @param {string} id
 * @param {string} title
 * @param {any} actionButton
 * @param {Record<string, any>} t
 * @param {{ collapsed?: boolean }} [opts]
 */
export function sectionHeading(id, title, actionButton, t, { collapsed = false } = {}) {
  return h_flex()
    .id(id)
    .h(30)
    .flex_none()
    .pl(collapsed ? 2 : 12)
    .pr(collapsed ? 2 : 8)
    .items_center()
    .justify_between()
    .text_size(12)
    .font_medium()
    .text_color(t.dim)
    .when(!collapsed, el => el.child(div().text_color(t.muted).child(title)))
    .when(Boolean(actionButton), el => el.child(actionButton));
}

/**
 * Subtle hairline divider between flowing sidebar sections.
 * @param {Record<string, any>} t
 */
export function sectionDivider(t) {
  return div().h(1).w_full().flex_none().my(4).bg(t.border);
}

/**
 * Opens a URL or local file path using the OS launcher.
 * @param {string} target
 * @param {(cmd: string, args: string[], opts?: any) => Promise<{ code: number }>} execFn
 * @param {string} [platform]
 */
export async function openExternalTarget(target, execFn, platform = "linux") {
  if (!target) return false;
  const opener = platform === "macos" ? "open" : "xdg-open";
  try {
    const res = await execFn(opener, [target], { timeout: 5000 });
    return res?.code === 0;
  } catch {
    return false;
  }
}

/**
 * Closed lifecycle state machine for sidebar and reader panel views.
 * Replaces overlapping `alive` and `pausedWhileHidden` boolean flags.
 * Phases: "active" | "paused_hidden" | "closed".
 */
export class PanelLifecycle {
  constructor() {
    /** @type {"active" | "paused_hidden" | "closed"} */
    this.phase = "active";
  }

  isAlive() {
    return this.phase !== "closed";
  }

  close() {
    this.phase = "closed";
  }

  /**
   * Returns true if polling may proceed; transitions active -> paused_hidden when hidden.
   * @param {boolean | undefined} visible
   */
  canPoll(visible) {
    if (this.phase === "closed") return false;
    if (visible === false) {
      this.phase = "paused_hidden";
      return false;
    }
    if (this.phase === "paused_hidden") this.phase = "active";
    return true;
  }

  /**
   * Returns true once when a paused panel becomes visible again on render.
   * @param {boolean | undefined} visible
   */
  consumeResumeOnRender(visible) {
    if (this.phase !== "paused_hidden" || visible === false) return false;
    this.phase = "active";
    return true;
  }
}

/**
 * Closed single-flight gate for async panel operations ("idle" | "in_flight").
 */
export class AsyncSlot {
  constructor() {
    /** @type {"idle" | "in_flight"} */
    this.state = "idle";
  }

  isBusy() {
    return this.state === "in_flight";
  }

  /** @param {PanelLifecycle} lifecycle */
  tryEnter(lifecycle) {
    if (!lifecycle.isAlive() || this.state !== "idle") return false;
    this.state = "in_flight";
    return true;
  }

  finish() {
    this.state = "idle";
  }
}
