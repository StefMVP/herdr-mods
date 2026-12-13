import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle, TextView } from "gpui-base";
import {
  agents, appHome, checking, exec, focused, hc, layout, nextCommand,
  panes, props, readTextFile, run, setShared, settings, shared, spaces,
  terminals, theme, window,
} from "herdr";
import { loadRuntimeConfig, parseRuntimeConfig } from "./runtime-config.js";
import { AsyncSlot, PanelLifecycle, findLayoutNode, openExternalTarget } from "./ui-kit.js";
import {
  ADAPTER_LABELS,
  formatMarkdownWithEntities,
  normalizeReaderMode,
  parseTranscript,
  resolveComposerFocusAction,
  resolveDesktopView,
  resolveFocusedTerminalTarget,
  splitActionVerb,
  textDigest,
} from "./ports/transcript-port.js";

const SHARED_MODE_KEY = "clean_reader.mode";
const SHARED_FOCUS_SEQ_KEY = "clean_reader.focus_seq";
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
    this.lifecycle = new PanelLifecycle();
    this.config = parseRuntimeConfig(null);
    this.lastRequestedChild = null;
    this.loadSlot = new AsyncSlot();
    this.sendSlot = new AsyncSlot();
    this.lastPollAt = 0;
    this.lastTerminal = null;
    this.lastDigest = "";
    this.parsed = { adapter: "generic", blocks: [], liveProgress: null, liveStatus: null, queued: [], needsAttention: null };
    this.expandedKeys = new Set();
    /** @type {{ kind: "none" } | { kind: "error", message: string }} */
    this.notice = { kind: "none" };
    this.composer = {
      focused: false,
      active: false,
      terminal: null,
      windowActive: false,
      focusSeq: 0,
    };
    this.handle = cx.focus_handle();

    const part = props()?.part ?? "view";
    if (part === "view") {
      this.scroll = ScrollHandle.new();
      this.input = InputState.new({ placeholder: "Reply or queue…" });
      this.input.on("change", (_e, cx) => cx.notify());
      this.input.on("focus", (_e, cx) => { this.composer.focused = true; cx.notify(); });
      this.input.on("blur", (_e, cx) => { this.composer.focused = false; cx.notify(); });
      this.input.on("submit", (_e, cx) => this.sendReply(cx));
    }

    if (checking()) return;

    cx.spawn(async cx => {
      this.config = await loadRuntimeConfig(readTextFile, appHome());
      if (!this.lifecycle.isAlive()) return;
      const initial = readPreferredMode(this.config);
      if (shared(SHARED_MODE_KEY) !== initial) setShared(SHARED_MODE_KEY, initial);
      cx.notify();
    });

    if (part === "toggle") {
      cx.spawn(async cx => {
        while (this.lifecycle.isAlive()) {
          const cmd = await nextCommand();
          if (!this.lifecycle.isAlive()) break;
          if (cmd === "toggle") {
            const current = readPreferredMode(this.config);
            this.setMode(current === "clean" ? "tty" : "clean", cx);
          }
        }
      });
      return;
    }

    cx.spawn(async cx => {
      while (this.lifecycle.isAlive()) {
        const cmd = await nextCommand();
        if (!this.lifecycle.isAlive()) break;
        if (cmd === "focus") this.focusComposer(cx);
      }
    });

    cx.timer.every(250, cx => {
      if (!this.lifecycle.canPoll(window()?.visible)) return;
      const isActive = activeMainStackChild(layout()) === "reader";
      const target = this.currentTarget();
      this.syncComposerFocus(isActive, target.terminal, cx);
      if (!isActive || !target.terminal) return;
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
    this.lifecycle.close();
    this.input?.release();
  }

  focusComposer(cx) {
    if (!this.lifecycle.isAlive() || !this.input) return;
    this.input.focus();
    // Re-assert once after GPUI settles click/tab-switch focus handoff.
    cx.timer.after(60, () => {
      if (!this.lifecycle.isAlive() || !this.input) return;
      if (activeMainStackChild(layout()) === "reader" && window()?.active !== false) {
        this.input.focus();
      }
    });
  }

  syncComposerFocus(isActive, terminal, cx) {
    if (checking() || !this.input) return;
    const next = {
      active: Boolean(isActive),
      terminal: terminal ?? null,
      windowActive: window()?.active !== false,
      focusSeq: Number(shared(SHARED_FOCUS_SEQ_KEY) ?? 0),
    };
    const action = resolveComposerFocusAction(this.composer, next);
    this.composer = { ...next, focused: this.composer.focused };
    if (action === "focus") {
      this.focusComposer(cx);
    } else if (action === "blur") {
      this.input.blur();
    }
  }

  currentTarget() {
    return resolveFocusedTerminalTarget(focused(), spaces(), panes(), terminals(), agents());
  }

  toggleKey(key, cx) {
    if (this.expandedKeys.has(key)) this.expandedKeys.delete(key);
    else this.expandedKeys.add(key);
    cx.notify();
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
    if (routed.stackChild === "reader") {
      setShared(SHARED_FOCUS_SEQ_KEY, Number(shared(SHARED_FOCUS_SEQ_KEY) ?? 0) + 1);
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
      if (!this.lifecycle.isAlive()) return;
      run("layout.select", { stack: MAIN_STACK_ID, child: routed.stackChild });
      if (routed.stackChild === "reader") {
        setShared(SHARED_FOCUS_SEQ_KEY, Number(shared(SHARED_FOCUS_SEQ_KEY) ?? 0) + 1);
      }
    });
  }

  refresh(cx, target) {
    if (!target?.terminal || !this.loadSlot.tryEnter(this.lifecycle)) return;
    this.lastPollAt = Date.now();
    const addr = target.terminal;
    const switched = addr !== this.lastTerminal;
    this.lastTerminal = addr;
    const lines = String(this.config?.reader?.history_lines ?? 240);

    cx.spawn(async cx => {
      try {
        const res = await hc(["read", addr, "--lines", lines]);
        if (!this.lifecycle.isAlive() || addr !== this.lastTerminal) {
          this.loadSlot.finish();
          return;
        }
        if (res.code === 0) {
          const raw = res.stdout ?? "";
          const digest = `${target.adapterId}:${textDigest(raw)}`;
          if (switched || digest !== this.lastDigest) {
            this.lastDigest = digest;
            this.notice = { kind: "none" };
            const prevBlocksLen = this.parsed.blocks.length;
            const pinned = switched || this.isNearBottom();
            this.parsed = parseTranscript(target.adapterId, raw);
            if (switched) this.expandedKeys.clear();
            cx.notify();
            if (pinned && this.parsed.blocks.length > 0 && (switched || this.parsed.blocks.length >= prevBlocksLen)) {
              const lastIdx = this.parsed.blocks.length - 1;
              cx.timer.after(16, () => {
                if (this.lifecycle.isAlive()) this.scroll?.scroll_to_item(lastIdx);
              });
            }
          }
        }
      } catch (err) {
        if (this.lifecycle.isAlive()) {
          this.notice = { kind: "error", message: String(err?.message ?? err) };
          cx.notify();
        }
      }
      this.loadSlot.finish();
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
    if (this.sendSlot.isBusy() || !this.input) return;
    const text = this.input.value().trim();
    const target = this.currentTarget();
    if (!text || !target.terminal) return;
    if (!this.sendSlot.tryEnter(this.lifecycle)) return;
    this.notice = { kind: "none" };
    cx.notify();
    const args = ["send", target.terminal, text];
    if (target.status === "blocked") args.push("--force");

    cx.spawn(async cx => {
      try {
        const res = await hc(args);
        if (!this.lifecycle.isAlive()) {
          this.sendSlot.finish();
          return;
        }
        if (res.code === 0) {
          this.input.set_value("");
          this.focusComposer(cx);
          this.lastPollAt = 0;
          this.refresh(cx, target);
        } else {
          this.notice = { kind: "error", message: (res.stderr || res.stdout || "Could not send message").trim() };
        }
      } catch (err) {
        if (this.lifecycle.isAlive()) this.notice = { kind: "error", message: String(err?.message ?? err) };
      }
      this.sendSlot.finish();
      if (this.lifecycle.isAlive()) cx.notify();
    });
  }

  sendKeys(keys, cx) {
    const target = this.currentTarget();
    if (!target.terminal) return;
    cx.spawn(async cx => {
      try {
        await hc(["keys", target.terminal, ...keys]);
      } catch (err) {
        if (this.lifecycle.isAlive()) this.notice = { kind: "error", message: String(err?.message ?? err) };
      }
      if (!this.lifecycle.isAlive()) return;
      this.lastPollAt = 0;
      cx.timer.after(120, cx => { if (this.lifecycle.isAlive()) this.refresh(cx, this.currentTarget()); });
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

  handleLink(url, cx) {
    if (!url || url.startsWith("herdr-entity:")) return;
    cx.spawn(() => openExternalTarget(url, exec, window()?.platform ?? "linux"));
  }

  fontScale() {
    const raw = Number(settings()?.font_size ?? 14);
    const base = Number.isFinite(raw) && raw >= 10 && raw <= 28 ? raw : 14;
    return {
      prose: base,
      mono: base,
      meta: Math.max(12.5, base - 1),
      dot: Math.max(11, base - 2.5),
    };
  }

  renderActionItem(item, key, t, monoFont, sz) {
    const green = t.ansi2 ?? t.working;
    const amber = t.ansi3 ?? t.accent;
    const red = t.ansi1 ?? t.blocked;

    if (item.kind === "thought") {
      return h_flex()
        .id(`rd-act-${key}`).w_full().gap(7).items_center()
        .child(div().w(14).flex_none().text_size(sz.dot).text_color(t.dim).child(item.glyph || "○"))
        .child(div().flex_1().min_w(0).truncate().text_size(sz.mono).text_color(t.dim)
          .when(Boolean(monoFont), d => d.font_family(monoFont))
          .child(item.label));
    }

    if (item.kind === "rollup") {
      const expandable = Array.isArray(item.hiddenItems) && item.hiddenItems.length > 0;
      const open = expandable && this.expandedKeys.has(key);
      const labelColor = item.hasFail ? red : t.dim;
      return v_flex().id(`rd-rollup-${key}`).w_full().gap(3)
        .child(
          div()
            .id(`rd-rollup-btn-${key}`).pl(21).w_full().truncate().text_size(sz.mono).text_color(labelColor)
            .when(Boolean(monoFont), d => d.font_family(monoFont))
            .when(expandable, el => el.role("button").hover(s => s.text_color(t.foreground)).on_click((_e, cx) => this.toggleKey(key, cx)))
            .child(open ? `▾ Hide ${item.hiddenItems.length} actions` : item.label),
        )
        .when(open, el => el.child(
          v_flex().pl(14).ml(5).gap(3).border_l(1).border_color(t.border)
            .children(item.hiddenItems.map((sub, sIdx) => this.renderActionItem(sub, `${key}-s${sIdx}`, t, monoFont, sz))),
        ));
    }

    const dotGlyph = item.kind === "running" ? "○" : "●";
    // Antigravity exact color semantics:
    // - Dot = outcome status (green = ok, red = failed/blocked, hollow amber = running, dim = fleet wake)
    // - Verb ("Ran", "Explored", "Edited", "Running") = warm amber; rest of line = crisp foreground/muted
    const dotColor =
      item.kind === "running"
        ? amber
        : item.tone === "red"
          ? red
          : item.kind === "signal"
            ? t.dim
            : green;
    const hasDiff = item.kind === "edit" && Array.isArray(item.diffLines) && item.diffLines.length > 0;
    const hasDetail = item.kind === "cmd" && Boolean(item.detail);
    const expandable = hasDiff || hasDetail;
    const open = expandable && this.expandedKeys.has(key);
    const { verb, rest } = splitActionVerb(item.label);
    const verbColor = item.kind === "signal" ? (item.tone === "red" ? red : t.muted) : amber;
    const restColor = item.kind === "signal" ? t.dim : t.foreground;
    const metaColor = item.tone === "red" ? red : (item.kind === "edit" ? green : t.dim);

    return v_flex().id(`rd-act-${key}`).w_full().gap(2)
      .child(
        h_flex()
          .id(`rd-act-row-${key}`).w_full().gap(7).items_center().rounded(4).px(2).py(1)
          .when(expandable, el => el.role("button").hover(s => s.bg(t.hover)).on_click((_e, cx) => this.toggleKey(key, cx)))
          .child(div().w(14).flex_none().text_size(sz.dot).text_color(dotColor).child(dotGlyph))
          .child(
            h_flex().flex_1().min_w(0).overflow_hidden().items_baseline()
              .when(Boolean(verb), el => el.child(
                div().flex_none().text_size(sz.mono).text_color(verbColor)
                  .when(Boolean(monoFont), d => d.font_family(monoFont))
                  .child(verb),
              ))
              .child(
                div().flex_1().min_w(0).truncate().text_size(sz.mono).text_color(restColor)
                  .when(Boolean(monoFont), d => d.font_family(monoFont))
                  .child(verb ? rest : item.label),
              ),
          )
          .when(Boolean(item.meta), el => el.child(
            div().flex_none().text_size(sz.meta).text_color(metaColor)
              .when(Boolean(monoFont), d => d.font_family(monoFont))
              .child(item.meta),
          )),
      )
      .when(open && hasDiff, el => el.child(
        v_flex().ml(21).px(10).py(6).gap(1).rounded(6).bg(t.chrome).border_1().border_color(t.border)
          .children(item.diffLines.slice(0, 60).map((line, lIdx) => {
            const c = /^\s*(?:\d+\s+)?\+/.test(line) ? green : (/^\s*(?:\d+\s+)?-/.test(line) ? red : t.muted);
            return div().id(`rd-diff-${key}-${lIdx}`).text_size(sz.meta).text_color(c)
              .when(Boolean(monoFont), d => d.font_family(monoFont))
              .child(line || " ");
          })),
      ))
      .when(open && hasDetail, el => el.child(
        div().ml(21).px(10).py(6).rounded(6).bg(t.surface).border_1().border_color(t.border)
          .text_size(sz.meta).text_color(t.muted)
          .when(Boolean(monoFont), d => d.font_family(monoFont))
          .child(item.detail),
      ));
  }

  renderBlock(block, idx, t, monoFont, sz) {
    const green = t.ansi2 ?? t.working;
    const amber = t.ansi3 ?? t.accent;
    const red = t.ansi1 ?? t.blocked;

    switch (block.kind) {
      case "prompt": {
        const key = `p-${idx}`;
        const open = !block.collapsible || this.expandedKeys.has(key);
        const bodyText = open ? block.text : `${block.preview} ▸ +${block.extraLines} lines`;
        return div()
          .id(`rd-prompt-${idx}`).w_full().pt(9).pb(7).border_t(1).border_color(t.border)
          .text_size(sz.prose).text_color(t.accent)
          .when(Boolean(monoFont), d => d.font_family(monoFont))
          .when(block.collapsible, el => el
            .role("button").hover(s => s.bg(t.hover))
            .on_click((_e, cx) => this.toggleKey(key, cx)))
          .child(`> ${bodyText}`);
      }

      case "hc": {
        const isWarn = block.badge === "REJECT" || block.badge === "blocked";
        const isGood = block.badge === "done";
        const borderColor = isWarn ? amber : (isGood ? green : t.border);
        const badgeColor = isWarn ? amber : (isGood ? green : t.dim);
        const fromLabel = block.fromId ? `${block.fromId} ${block.fromName}` : block.fromName;
        const paths = Array.isArray(block.paths) ? block.paths : [];
        return v_flex()
          .id(`rd-hc-${idx}`).w_full().pl(11).py(5).gap(4)
          .border_l(2).border_color(borderColor)
          .child(
            h_flex().gap(7).flex_wrap().items_center()
              .child(div().text_size(sz.meta).font_semibold().text_color(t.muted)
                .when(Boolean(monoFont), d => d.font_family(monoFont))
                .child(fromLabel))
              .when(Boolean(block.badge), el => el.child(
                div().text_size(sz.meta).font_semibold().text_color(badgeColor)
                  .when(Boolean(monoFont), d => d.font_family(monoFont))
                  .child(block.badge),
              ))
              .children(paths.slice(0, 3).map((p, pIdx) => {
                const name = p.split("/").pop() || p;
                return div()
                  .id(`rd-hc-path-${idx}-${pIdx}`).px(7).py(2).rounded(4)
                  .bg(t.surface).border_1().border_color(t.border)
                  .text_size(sz.meta).text_color(t.accent)
                  .role("button").tooltip(p)
                  .hover(s => s.bg(t.hover))
                  .on_click((_e, cx) => cx.spawn(() => openExternalTarget(p, exec, window()?.platform ?? "linux")))
                  .child(name);
              })),
          )
          .child(
            TextView.markdown(`rd-hc-md-${idx}`, formatMarkdownWithEntities(block.body))
              .raw_html(false).selectable(true)
              .text_size(sz.prose).text_color(t.foreground)
              .when(Boolean(monoFont), d => d.font_family(monoFont))
              .on_link_click((url, cx) => this.handleLink(url, cx)),
          );
      }

      case "burst":
        return v_flex()
          .id(`rd-burst-${idx}`).w_full().py(3).gap(3)
          .children(block.items.map((item, iIdx) => this.renderActionItem(item, `${block.id}-${iIdx}`, t, monoFont, sz)));

      case "approval":
        return v_flex()
          .id(`rd-approve-${idx}`).w_full().p(10).gap(8).rounded(6)
          .bg(t.surface).border_1().border_color(amber)
          .child(div().text_size(sz.prose).text_color(t.foreground)
            .when(Boolean(monoFont), d => d.font_family(monoFont))
            .child(block.prompt))
          .child(
            h_flex().gap(8)
              .child(
                h_flex().id(`rd-ap-allow-${idx}`).h(28).px(12).items_center().rounded(5)
                  .bg(t.solid).text_color(t.solid_foreground).text_size(sz.meta).font_medium()
                  .role("button").on_click((_e, cx) => this.sendKeys([block.allowKey, "enter"], cx))
                  .child("Allow"),
              )
              .child(
                h_flex().id(`rd-ap-deny-${idx}`).h(28).px(12).items_center().rounded(5)
                  .bg(t.raised).text_color(t.foreground).text_size(sz.meta)
                  .role("button").on_click((_e, cx) => this.sendKeys(["esc"], cx))
                  .child("Esc"),
              ),
          );

      case "list": {
        const md = block.items
          .map(it => `${"  ".repeat(it.depth)}${it.ordered ? it.marker : "-"} ${formatMarkdownWithEntities(it.text)}`)
          .join("\n");
        return div().id(`rd-list-${idx}`).w_full().px(2).child(
          TextView.markdown(`rd-list-md-${idx}`, md)
            .raw_html(false).selectable(true)
            .text_size(sz.prose).text_color(t.foreground)
            .when(Boolean(monoFont), d => d.font_family(monoFont))
            .on_link_click((url, cx) => this.handleLink(url, cx)),
        );
      }

      case "table":
        return v_flex()
          .id(`rd-table-${idx}`).w_full().my(2).rounded(5).border_1().border_color(t.border)
          .children(block.rows.map((row, rIdx) => h_flex()
            .id(`rd-tr-${idx}-${rIdx}`).w_full().px(8).py(5).gap(8)
            .when(rIdx > 0, el => el.border_t(1).border_color(t.border))
            .when(rIdx === 0, el => el.bg(t.surface))
            .children(row.map((cell, cIdx) => div()
              .id(`rd-td-${idx}-${rIdx}-${cIdx}`).flex_1().min_w(0).truncate()
              .text_size(sz.meta).text_color(rIdx === 0 ? t.muted : t.foreground)
              .when(rIdx === 0, d => d.font_semibold())
              .when(Boolean(monoFont), d => d.font_family(monoFont))
              .child(cell)))));

      case "code":
        return v_flex()
          .id(`rd-code-${idx}`).w_full().px(12).py(8).gap(2).rounded(6)
          .bg(t.chrome).border_1().border_color(t.border)
          .children(block.lines.map((line, lineIdx) => {
            const color = /^\s*(?:\d+\s+)?\+/.test(line)
              ? green
              : (/^\s*(?:\d+\s+)?-/.test(line) ? red : t.foreground);
            return div().id(`rd-code-${idx}-${lineIdx}`).text_size(sz.mono).text_color(color)
              .when(Boolean(monoFont), d => d.font_family(monoFont))
              .child(line || " ");
          }));

      case "text":
      default:
        return div().id(`rd-text-${idx}`).w_full().px(2).child(
          TextView.markdown(`rd-text-md-${idx}`, formatMarkdownWithEntities(block.text))
            .raw_html(false).selectable(true)
            .text_size(sz.prose).text_color(t.foreground)
            .when(Boolean(monoFont), d => d.font_family(monoFont))
            .on_link_click((url, cx) => this.handleLink(url, cx)),
        );
    }
  }

  renderLiveFooter(t, monoFont, sz) {
    const live = this.parsed.liveProgress;
    if (!live) return null;
    const amber = t.ansi3 ?? t.accent;
    const parts = [live.label];
    if (live.elapsed) parts.push(live.elapsed);
    if (live.tokens) parts.push(live.tokens);
    const steps = Array.isArray(live.steps) ? live.steps : [];

    return v_flex()
      .id("rd-live-footer").w_full().flex_none().px(16).py(8).gap(4)
      .border_t(1).border_color(t.border).bg(t.chrome)
      .child(
        h_flex().w_full().min_w(0).gap(8).items_center()
          .child(
            div().size(8).flex_none().rounded_full().bg(t.accent)
              .loop("opacity", { from: 0.3, to: 1, period: 1000 }),
          )
          .when(live.bgCount > 0, el => el.child(
            h_flex().id("rd-bg-pill").h(19).px(7).flex_none().items_center().justify_center()
              .rounded(10).bg(t.surface).border_1().border_color(amber)
              .text_size(sz.meta).font_semibold().text_color(amber)
              .when(Boolean(monoFont), d => d.font_family(monoFont))
              .child(String(live.bgCount)),
          ))
          .child(
            div().flex_1().min_w(0).truncate().text_size(sz.mono).text_color(t.foreground)
              .when(Boolean(monoFont), d => d.font_family(monoFont))
              .child(parts.join(" · ")),
          ),
      )
      .when(steps.length > 0, el => el.child(
        v_flex().pl(13).ml(3).gap(2).border_l(1).border_color(t.border)
          .children(steps.map((s, sIdx) => {
            const glyph = s.kind === "ok" ? "✓" : (s.kind === "now" ? "●" : "○");
            const color = s.kind === "now" ? amber : t.muted;
            return div().id(`rd-step-${sIdx}`).truncate().text_size(sz.meta).text_color(color)
              .when(Boolean(monoFont), d => d.font_family(monoFont))
              .child(`${glyph} ${s.text}`);
          })),
      ));
  }

  renderQueuedStrip(t, monoFont, sz) {
    const queued = Array.isArray(this.parsed.queued) ? this.parsed.queued : [];
    if (!queued.length) return null;
    return v_flex()
      .id("rd-queued-strip").w_full().flex_none().px(16).py(7).gap(3)
      .border_t(1).border_color(t.border).bg(t.surface)
      .children(queued.slice(0, 3).map((q, qIdx) => h_flex()
        .id(`rd-q-${qIdx}`).w_full().min_w(0).gap(6).items_center()
        .child(div().flex_none().text_size(sz.meta).text_color(t.accent).child("▸"))
        .child(div().flex_1().min_w(0).truncate().text_size(sz.meta).text_color(t.foreground)
          .when(Boolean(monoFont), d => d.font_family(monoFont))
          .child(q.text))
        .when(Boolean(q.shortcut), el => el.child(
          div().id(`rd-qsend-${qIdx}`).flex_none().px(7).py(2).rounded(4)
            .bg(t.raised).text_size(sz.meta).text_color(t.accent)
            .role("button").hover(s => s.bg(t.hover))
            .on_click((_e, cx) => this.sendKeys([q.shortcut], cx))
            .child("Send now"),
        ))));
  }

  renderView(t, cx) {
    const target = this.currentTarget();
    const isActive = activeMainStackChild(layout()) === "reader";
    if (!checking()) {
      this.syncComposerFocus(isActive, target.terminal, cx);
      if (isActive && target.terminal && target.terminal !== this.lastTerminal && !this.loadSlot.isBusy()) {
        this.refresh(cx, target);
      }
    }

    const monoFont = settings()?.font_family ?? "JetBrains Mono";
    const sz = this.fontScale();
    const statusDotColor = target.status === "working"
      ? t.working
      : (target.status === "blocked" ? t.blocked : (target.status === "done" ? t.done : t.dim));
    const adapterLabel = ADAPTER_LABELS[this.parsed.adapter] ?? target.label;
    const hasDraft = Boolean(this.input?.value()?.trim());
    const liveFooter = this.renderLiveFooter(t, monoFont, sz);
    const queuedStrip = this.renderQueuedStrip(t, monoFont, sz);

    const quietAction = (id, label, tooltip, onClick) => h_flex()
      .id(id).h(22).px(7).items_center().rounded(5)
      .role("button").accessibility_label(tooltip).tooltip(tooltip)
      .text_size(11.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(label);

    return v_flex()
      .id("clean-reader-view").track_focus(this.handle).size_full().min_h(0)
      .bg(t.background).text_color(t.foreground).font_family(monoFont)
      .on_key_down((e, cx) => {
        if (!isActive || this.composer.focused) return;
        const k = String(e?.key ?? "");
        const mod = Boolean(e?.modifiers?.control || e?.modifiers?.platform || e?.modifiers?.alt);
        if (!mod && k.length === 1) this.input?.focus();
        else if ((e?.modifiers?.control || e?.modifiers?.platform) && k.toLowerCase() === "v") this.input?.focus();
      })
      .child(
        h_flex().id("rd-header").h(32).w_full().flex_none().px(16).gap(8).items_center().justify_between()
          .border_b(1).border_color(t.border)
          .child(
            h_flex().min_w(0).gap(8).items_center()
              .child(
                div().size(7).flex_none().rounded_full().bg(statusDotColor)
                  .when(Boolean(this.parsed.liveProgress), d => d.loop("opacity", { from: 0.35, to: 1, period: 1100 })),
              )
              .child(div().text_size(sz.meta).font_medium().text_color(t.foreground).child(adapterLabel)),
          )
          .child(
            h_flex().gap(4).flex_none().items_center()
              .child(quietAction("rd-esc", "Esc", "Send Escape to agent", (_e, cx) => this.sendKeys(["esc"], cx)))
              .child(quietAction("rd-ctrl-c", "^C", "Interrupt agent (Ctrl+C)", (_e, cx) => this.sendKeys(["ctrl+c"], cx)))
              .child(quietAction("rd-open-tty", "Open TTY", "Switch to Raw TTY", (_e, cx) => this.setMode("tty", cx))),
          ),
      )
      .child(
        v_flex()
          .id("rd-scroll").flex_1().min_h(0).w_full().overflow_y_scrollbar().track_scroll(this.scroll)
          .px(20).py(14).gap(10).font_family(monoFont)
          .when(this.parsed.blocks.length === 0, el => el.child(
            div().py(12).text_size(sz.prose).text_color(t.dim).child(
              target.terminal ? "Reading terminal output…" : "Select an agent tab to view.",
            ),
          ))
          .children(this.parsed.blocks.map((block, idx) => this.renderBlock(block, idx, t, monoFont, sz))),
      )
      .when(Boolean(liveFooter), el => el.child(liveFooter))
      .when(Boolean(queuedStrip), el => el.child(queuedStrip))
      .when(this.notice.kind === "error", el => el.child(
        div().px(16).py(6).border_t(1).border_color(t.border).text_size(sz.meta).text_color(t.blocked).child(this.notice.message),
      ))
      .child(
        h_flex().id("rd-composer").w_full().flex_none().px(16).py(10).gap(8).items_center()
          .border_t(1).border_color(t.border).bg(t.background)
          .child(
            div().flex_1().min_w(0).child(
              Input.new(this.input).h(36).px(10).rounded(6).border_1()
                .border_color(this.composer.focused ? t.accent : t.input)
                .bg(t.surface).font_family(monoFont).text_size(sz.prose).text_color(t.foreground),
            ),
          )
          .child(
            h_flex()
              .id("rd-send").h(36).px(14).flex_none().items_center().justify_center().rounded(6)
              .role("button").accessibility_label("Send message")
              .bg(hasDraft && !this.sendSlot.isBusy() ? t.solid : t.surface)
              .text_color(hasDraft && !this.sendSlot.isBusy() ? t.solid_foreground : t.dim)
              .text_size(sz.meta).font_medium()
              .when(hasDraft && !this.sendSlot.isBusy(), el => el.on_click((_e, cx) => this.sendReply(cx)))
              .child(this.sendSlot.isBusy() ? "Sending…" : "Send"),
          ),
      );
  }

  render(cx) {
    const t = theme();
    if (props()?.part === "toggle") return this.renderToggle(t, cx);
    return this.renderView(t, cx);
  }
}
