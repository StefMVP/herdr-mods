import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle, TextView } from "gpui-base";
import {
  agents, appHome, checking, exec, focused, hc, layout, nextCommand,
  panes, props, readTextFile, run, setShared, settings, shared, spaces,
  terminals, theme, window,
} from "herdr";
import { loadRuntimeConfig, parseRuntimeConfig } from "./runtime-config.js";
import { findLayoutNode, openExternalTarget } from "./ui-kit.js";
import {
  ADAPTER_LABELS,
  normalizeReaderMode,
  parseTranscript,
  resolveDesktopView,
  resolveFocusedTerminalTarget,
  textDigest,
} from "./ports/transcript-port.js";

const SHARED_MODE_KEY = "clean_reader.mode";
const STORAGE_MODE_KEY = "herdr_mods.clean_reader.mode";
const MAIN_STACK_ID = "main-stack";

function safeStorage() {
  if (typeof process !== "undefined" && process?.versions?.node) return null;
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

/**
 * Resolves persisted mode preference with shared state > localStorage > runtime config default.
 * @param {any} config
 * @param {{ getItem?: (k: string) => string | null } | null} [storage]
 * @returns {"tty" | "clean"}
 */
export function readPreferredMode(config, storage = safeStorage()) {
  const s = shared(SHARED_MODE_KEY);
  if (s === "clean" || s === "tty") return s;
  try {
    const stored = storage?.getItem?.(STORAGE_MODE_KEY);
    if (stored === "clean" || stored === "tty") return stored;
  } catch {}
  return normalizeReaderMode(config?.reader?.default_mode);
}

/**
 * Returns the currently active child ID of main-stack from the active layout tree.
 * @param {any} layoutTree
 * @returns {string | null}
 */
export function activeMainStackChild(layoutTree) {
  const node = findLayoutNode(layoutTree, MAIN_STACK_ID);
  return typeof node?.active === "string" ? node.active : null;
}

export default class CleanReader extends View {
  init(_props, cx) {
    this.alive = true;
    this.config = parseRuntimeConfig(null);
    this.lastRequestedChild = null;
    this.loading = false;
    this.sending = false;
    this.lastPollAt = 0;
    this.lastTerminal = null;
    this.lastDigest = "";
    this.parsed = { adapter: "generic", blocks: [], liveStatus: null };
    this.expandedTools = new Set();
    this.error = null;
    this.handle = cx.focus_handle();

    const part = props()?.part ?? "view";
    if (part === "view") {
      this.scroll = ScrollHandle.new();
      this.input = InputState.new({ placeholder: "Reply to agent…" });
      this.input.on("change", (_e, cx) => cx.notify());
      this.input.on("submit", (_e, cx) => this.sendReply(cx));
    }

    if (checking()) return;

    cx.spawn(async cx => {
      this.config = await loadRuntimeConfig(readTextFile, appHome());
      if (!this.alive) return;
      const initial = readPreferredMode(this.config);
      if (shared(SHARED_MODE_KEY) !== initial) setShared(SHARED_MODE_KEY, initial);
      cx.notify();
    });

    if (part === "toggle") {
      cx.spawn(async cx => {
        while (this.alive) {
          const cmd = await nextCommand();
          if (!this.alive) break;
          if (cmd === "toggle") {
            const current = readPreferredMode(this.config);
            this.setMode(current === "clean" ? "tty" : "clean", cx);
          }
        }
      });
      return;
    }

    // View instance: listen for focus command and poll only when visible AND active in main-stack.
    cx.spawn(async cx => {
      while (this.alive) {
        const cmd = await nextCommand();
        if (!this.alive) break;
        if (cmd === "focus") this.input?.focus();
      }
    });

    cx.timer.every(250, cx => {
      if (!this.alive || window()?.visible === false) return;
      if (activeMainStackChild(layout()) !== "reader") return;
      const target = this.currentTarget();
      if (!target.terminal) return;
      const interval = target.status === "working"
        ? (this.config?.reader?.poll_working_ms ?? 500)
        : (this.config?.reader?.poll_idle_ms ?? 2000);
      const now = Date.now();
      if (target.terminal !== this.lastTerminal || now - this.lastPollAt >= interval) {
        this.refresh(cx, target);
      }
    });
  }

  close() {
    this.alive = false;
    this.input?.release();
  }

  currentTarget() {
    return resolveFocusedTerminalTarget(focused(), spaces(), panes(), terminals(), agents());
  }

  setMode(nextMode, cx) {
    const mode = normalizeReaderMode(nextMode);
    try { safeStorage()?.setItem?.(STORAGE_MODE_KEY, mode); } catch {}
    setShared(SHARED_MODE_KEY, mode);
    this.lastRequestedChild = null;
    const target = this.currentTarget();
    const routed = resolveDesktopView(mode, target);
    if (activeMainStackChild(layout()) !== routed.stackChild) {
      this.lastRequestedChild = routed.stackChild;
      run("layout.select", { stack: MAIN_STACK_ID, child: routed.stackChild });
    }
    cx.notify();
  }

  syncStackSelection(routed, cx) {
    const current = activeMainStackChild(layout());
    if (!current || current === routed.stackChild) {
      this.lastRequestedChild = routed.stackChild;
      return;
    }
    if (this.lastRequestedChild === routed.stackChild) return;
    this.lastRequestedChild = routed.stackChild;
    cx.spawn(async () => {
      if (!this.alive) return;
      run("layout.select", { stack: MAIN_STACK_ID, child: routed.stackChild });
    });
  }

  refresh(cx, target) {
    if (this.loading || !this.alive || !target?.terminal) return;
    this.loading = true;
    this.lastPollAt = Date.now();
    const addr = target.terminal;
    const switched = addr !== this.lastTerminal;
    this.lastTerminal = addr;
    const lines = String(this.config?.reader?.history_lines ?? 240);

    cx.spawn(async cx => {
      try {
        const res = await hc(["read", addr, "--lines", lines]);
        if (!this.alive || addr !== this.lastTerminal) {
          this.loading = false;
          return;
        }
        if (res.code === 0) {
          const raw = res.stdout ?? "";
          const digest = `${target.adapterId}:${textDigest(raw)}`;
          if (switched || digest !== this.lastDigest) {
            this.lastDigest = digest;
            this.error = null;
            const prevBlocksLen = this.parsed.blocks.length;
            const pinned = switched || this.isNearBottom();
            this.parsed = parseTranscript(target.adapterId, raw);
            if (switched) this.expandedTools.clear();
            cx.notify();
            if (pinned && this.parsed.blocks.length > 0 && (switched || this.parsed.blocks.length >= prevBlocksLen)) {
              const lastIdx = this.parsed.blocks.length - 1;
              cx.timer.after(16, () => {
                if (this.alive) this.scroll?.scroll_to_item(lastIdx);
              });
            }
          }
        }
      } catch (err) {
        if (this.alive) {
          this.error = String(err?.message ?? err);
          cx.notify();
        }
      }
      this.loading = false;
    });
  }

  isNearBottom() {
    try {
      const off = this.scroll?.offset?.();
      const content = this.scroll?.content_size?.();
      const vp = this.scroll?.viewport_size?.();
      if (!off || !content || !vp || content.height <= vp.height) return true;
      return off.y + vp.height >= content.height - 64;
    } catch {
      return true;
    }
  }

  sendReply(cx) {
    if (this.sending || !this.input) return;
    const text = this.input.value().trim();
    const target = this.currentTarget();
    if (!text || !target.terminal) return;
    this.sending = true;
    this.error = null;
    cx.notify();
    const args = ["send", target.terminal, text];
    if (target.status === "blocked") args.push("--force");

    cx.spawn(async cx => {
      try {
        const res = await hc(args);
        if (!this.alive) return;
        if (res.code === 0) {
          this.input.set_value("");
          this.lastPollAt = 0;
          this.refresh(cx, target);
        } else {
          this.error = (res.stderr || res.stdout || "Could not send message").trim();
        }
      } catch (err) {
        if (this.alive) this.error = String(err?.message ?? err);
      }
      this.sending = false;
      if (this.alive) cx.notify();
    });
  }

  sendKey(key, cx) {
    const target = this.currentTarget();
    if (!target.terminal) return;
    cx.spawn(async cx => {
      try {
        await hc(["keys", target.terminal, key]);
      } catch (err) {
        if (this.alive) this.error = String(err?.message ?? err);
      }
      if (!this.alive) return;
      this.lastPollAt = 0;
      cx.timer.after(120, cx => { if (this.alive) this.refresh(cx, this.currentTarget()); });
    });
  }

  renderToggle(t, cx) {
    const mode = readPreferredMode(this.config);
    const target = this.currentTarget();
    const routed = resolveDesktopView(mode, target);
    if (!checking()) this.syncStackSelection(routed, cx);

    const activeChild = activeMainStackChild(layout()) ?? routed.stackChild;
    const cleanActive = activeChild === "reader";
    const autoFallback = mode === "clean" && !cleanActive;
    const cleanTooltip = autoFallback
      ? (routed.reason === "split_panes" ? "Auto TTY for split panes" : "Auto TTY for interactive shell")
      : "Clean Reader view";

    const pillBtn = (id, label, selected, tooltip, onClick) => h_flex()
      .id(id).h(20).px(8).items_center().justify_center().rounded(5)
      .role("button").accessibility_label(tooltip).tooltip(tooltip)
      .text_size(11.5)
      .bg(selected ? t.raised : t.surface)
      .text_color(selected ? t.foreground : (autoFallback && label === "Clean" ? t.accent : t.muted))
      .when(selected, el => el.font_medium())
      .hover(s => s.bg(selected ? t.raised : t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(onClick)
      .child(label);

    return h_flex()
      .id("clean-reader-toggle-bar").size_full().bg(t.chrome).pr(10).pl(4).items_center().justify_end()
      .child(
        h_flex().h(24).p(2).gap(2).items_center().rounded(7).bg(t.surface).border_1().border_color(t.border)
          .child(pillBtn("view-mode-clean", "Clean", cleanActive, cleanTooltip, (_e, cx) => this.setMode("clean", cx)))
          .child(pillBtn("view-mode-tty", "TTY", !cleanActive, "Native Raw TTY view", (_e, cx) => this.setMode("tty", cx))),
      );
  }

  renderBlock(block, idx, t, monoFont) {
    switch (block.kind) {
      case "prompt":
        return v_flex()
          .id(`rd-prompt-${idx}`).w_full().px(12).py(8).rounded(6)
          .bg(t.surface).border_l(2).border_color(t.accent)
          .child(
            TextView.markdown(`rd-prompt-md-${idx}`, block.text)
              .raw_html(false).selectable(true)
              .text_size(13).text_color(t.foreground)
              .on_link_click((url, cx) => cx.spawn(() => openExternalTarget(url, exec, window()?.platform ?? "linux"))),
          );

      case "hc": {
        const borderColor = block.tone === "good" ? t.working : (block.tone === "bad" ? t.blocked : t.accent);
        const fromLabel = block.fromId ? `${block.fromName} · ${block.fromId}` : block.fromName;
        const paths = Array.isArray(block.paths) ? block.paths : [];
        return v_flex()
          .id(`rd-hc-${idx}`).w_full().px(12).py(8).gap(4).rounded(6)
          .bg(t.surface).border_1().border_color(t.border).border_l(3).border_color(borderColor)
          .child(div().text_size(11.5).font_semibold().text_color(borderColor).child(fromLabel))
          .child(
            TextView.markdown(`rd-hc-md-${idx}`, block.body)
              .raw_html(false).selectable(true)
              .text_size(12.5).text_color(t.foreground)
              .on_link_click((url, cx) => cx.spawn(() => openExternalTarget(url, exec, window()?.platform ?? "linux"))),
          )
          .when(paths.length > 0, el => el.child(
            h_flex().gap(6).flex_wrap().pt(2).children(paths.map((p, pIdx) => {
              const name = p.split("/").pop() || p;
              return div()
                .id(`rd-hc-path-${idx}-${pIdx}`).px(7).py(2).rounded(5)
                .bg(t.chrome).border_1().border_color(t.border)
                .text_size(11.5).text_color(t.accent)
                .role("button").tooltip(p)
                .hover(s => s.bg(t.hover))
                .on_click((_e, cx) => cx.spawn(() => openExternalTarget(p, exec, window()?.platform ?? "linux")))
                .child(name);
            })),
          ));
      }

      case "tool": {
        const expanded = this.expandedTools.has(idx);
        const dotColor = block.tone === "good" ? t.working : (block.tone === "bad" ? t.blocked : t.dim);
        const hasDetail = Boolean(block.detail);
        return v_flex()
          .id(`rd-tool-${idx}`).w_full().rounded(6).bg(t.surface).border_1().border_color(t.border)
          .child(
            h_flex()
              .id(`rd-tool-row-${idx}`).w_full().px(10).py(5).gap(8).items_center()
              .when(hasDetail, el => el
                .role("button").hover(s => s.bg(t.hover))
                .on_click((_e, cx) => {
                  if (this.expandedTools.has(idx)) this.expandedTools.delete(idx);
                  else this.expandedTools.add(idx);
                  cx.notify();
                }))
              .child(div().size(6).flex_none().rounded_full().bg(dotColor))
              .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(block.summary))
              .when(hasDetail, el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(expanded ? "▾" : "▸"))),
          )
          .when(hasDetail && expanded, el => el.child(
            div().w_full().px(10).py(6).border_t(1).border_color(t.border)
              .text_size(12).text_color(t.muted)
              .when(Boolean(monoFont), d => d.font_family(monoFont))
              .child(block.detail),
          ));
      }

      case "code":
        return v_flex()
          .id(`rd-code-${idx}`).w_full().px(12).py(8).gap(2).rounded(6)
          .bg(t.chrome).border_1().border_color(t.border)
          .children(block.lines.map((line, lineIdx) => {
            const color = /^\s*(?:\d+\s+)?\+/.test(line)
              ? t.working
              : (/^\s*(?:\d+\s+)?-/.test(line) ? t.blocked : t.foreground);
            return div().id(`rd-code-${idx}-${lineIdx}`).text_size(12).text_color(color)
              .when(Boolean(monoFont), d => d.font_family(monoFont))
              .child(line || " ");
          }));

      case "status":
        return div().id(`rd-status-${idx}`).px(2).text_size(11.5).text_color(t.dim).child(block.text);

      case "text":
      default:
        return div().id(`rd-text-${idx}`).w_full().px(2).child(
          TextView.markdown(`rd-text-md-${idx}`, block.text)
            .raw_html(false).selectable(true)
            .text_size(13.5).text_color(t.foreground)
            .on_link_click((url, cx) => cx.spawn(() => openExternalTarget(url, exec, window()?.platform ?? "linux"))),
        );
    }
  }

  renderView(t, cx) {
    const target = this.currentTarget();
    const isActive = activeMainStackChild(layout()) === "reader";
    if (!checking() && isActive && target.terminal && target.terminal !== this.lastTerminal && !this.loading) {
      this.refresh(cx, target);
    }

    const monoFont = settings()?.font_family ?? null;
    const statusDotColor = target.status === "working"
      ? t.working
      : (target.status === "blocked" ? t.blocked : (target.status === "done" ? t.done : t.dim));
    const adapterLabel = ADAPTER_LABELS[this.parsed.adapter] ?? target.label;
    const liveStatus = this.parsed.liveStatus ?? (target.status === "working" ? "Working" : null);
    const hasDraft = Boolean(this.input?.value()?.trim());

    const quietAction = (id, label, tooltip, onClick) => h_flex()
      .id(id).h(22).px(7).items_center().rounded(5)
      .role("button").accessibility_label(tooltip).tooltip(tooltip)
      .text_size(11).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(label);

    return v_flex()
      .id("clean-reader-view").track_focus(this.handle).size_full().min_h(0)
      .bg(t.background).text_color(t.foreground)
      .child(
        h_flex().id("rd-header").h(30).w_full().flex_none().px(16).gap(8).items_center().justify_between()
          .border_b(1).border_color(t.border)
          .child(
            h_flex().min_w(0).gap(8).items_center()
              .child(
                div().size(7).flex_none().rounded_full().bg(statusDotColor)
                  .when(Boolean(liveStatus), d => d.loop("opacity", { from: 0.35, to: 1, period: 1100 })),
              )
              .child(div().text_size(12).font_medium().text_color(t.foreground).child(adapterLabel))
              .when(Boolean(liveStatus), el => el.child(
                div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(liveStatus),
              )),
          )
          .child(
            h_flex().gap(4).flex_none().items_center()
              .child(quietAction("rd-esc", "Esc", "Send Escape to agent", (_e, cx) => this.sendKey("esc", cx)))
              .child(quietAction("rd-ctrl-c", "^C", "Interrupt agent (Ctrl+C)", (_e, cx) => this.sendKey("ctrl+c", cx)))
              .child(quietAction("rd-open-tty", "Open TTY", "Switch to Raw TTY", (_e, cx) => this.setMode("tty", cx))),
          ),
      )
      .child(
        v_flex()
          .id("rd-scroll").flex_1().min_h(0).w_full().overflow_y_scrollbar().track_scroll(this.scroll)
          .px(20).py(14).gap(10)
          .when(this.parsed.blocks.length === 0, el => el.child(
            div().py(12).text_size(13).text_color(t.dim).child(
              target.terminal ? "Reading terminal output…" : "Select an agent tab to view.",
            ),
          ))
          .children(this.parsed.blocks.map((block, idx) => this.renderBlock(block, idx, t, monoFont))),
      )
      .when(Boolean(this.error), el => el.child(
        div().px(16).py(6).border_t(1).border_color(t.border).text_size(12).text_color(t.blocked).child(this.error),
      ))
      .child(
        h_flex().id("rd-composer").w_full().flex_none().px(16).py(10).gap(8).items_center()
          .border_t(1).border_color(t.border).bg(t.background)
          .child(
            div().flex_1().min_w(0).child(
              Input.new(this.input).h(34).px(10).rounded(6).border_1().border_color(t.input)
                .bg(t.surface).text_size(13).text_color(t.foreground),
            ),
          )
          .child(
            h_flex()
              .id("rd-send").h(34).px(12).flex_none().items_center().justify_center().rounded(6)
              .role("button").accessibility_label("Send message")
              .bg(hasDraft && !this.sending ? t.solid : t.surface)
              .text_color(hasDraft && !this.sending ? t.solid_foreground : t.dim)
              .text_size(12.5).font_medium()
              .when(hasDraft && !this.sending, el => el.on_click((_e, cx) => this.sendReply(cx)))
              .child(this.sending ? "Sending…" : "Send"),
          ),
      );
  }

  render(cx) {
    const t = theme();
    if (props()?.part === "toggle") return this.renderToggle(t, cx);
    return this.renderView(t, cx);
  }
}
