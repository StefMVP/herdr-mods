// Bots panel: each Bot owns a dedicated Herdr Space (hidden from Spaces above).
// Uses the canonical shared working-agent counter, plus an unread cue when a
// routine finishes with actionable output.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  appHome, spaces, agents, terminals, run, openOverlay, closeOverlay,
  props, exec, readTextFile, shared, home, theme, watchFolder, checking,
} from "herdr";
import { SCREEN_KEY } from "./desktop-activity.js";
import { expandHome, loadRuntimeConfig, parseRuntimeConfig } from "./runtime-config.js";
import { AsyncSlot, PanelLifecycle, sectionHeading, unreadDot, workingBadge } from "./ui-kit.js";
import {
  botRelativeTime,
  botSummaryLine,
  botTooltip,
  parseBotState,
  resolveBotSpace,
  workingCountsBySpace,
} from "./ports/bots-port.js";

export { botTooltip, parseBotState, resolveBotSpace };

export function workingCounts(sp, listed, all, screenSamples = shared(SCREEN_KEY)) {
  return workingCountsBySpace(sp, listed, all, screenSamples, Date.now());
}

export default class Bots extends View {
  init(_props, cx) {
    this.config = parseRuntimeConfig(null);
    this.bots = [];
    this.stateDir = expandHome(this.config.bots.state_dir, home());
    this.statePath = `${this.stateDir}/state.json`;
    this.cli = this.config.bots.cli;
    this.lifecycle = new PanelLifecycle();
    this.loadSlot = new AsyncSlot();
    this.pressed = null;
    this.over = null;
    if (checking()) return;
    cx.spawn(async cx => {
      this.config = await loadRuntimeConfig(readTextFile, appHome());
      this.stateDir = expandHome(this.config.bots.state_dir, home());
      this.statePath = `${this.stateDir}/state.json`;
      this.cli = this.config.bots.cli;
      this.refresh(cx);
      this.watchState(cx);
    });
    cx.timer.every(15000, cx => this.refresh(cx));
  }

  close() {
    this.lifecycle.close();
  }

  watchState(cx) {
    cx.spawn(async cx => {
      try {
        while (this.lifecycle.isAlive()) {
          await watchFolder(this.stateDir);
          if (this.lifecycle.isAlive()) this.refresh(cx);
        }
      } catch (_) {}
    });
  }

  refresh(cx) {
    if (!this.loadSlot.tryEnter(this.lifecycle)) return;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(this.statePath);
        if (text && text.trim()) {
          const parsed = parseBotState(JSON.parse(text));
          if (parsed.length > 0 || text.includes('"bots"')) this.bots = parsed;
        }
      } catch (_) {}
      this.loadSlot.finish();
      if (this.lifecycle.isAlive()) cx.notify();
    });
  }

  openBot(bot, sp, cx) {
    const existing = resolveBotSpace(bot, sp);
    if (bot.unread) {
      bot.unread = false;
      cx.notify();
      cx.spawn(async cx => {
        try { await exec(this.cli, ["mark-read", bot.name], { timeout: 5000 }); } catch (_) {}
        this.refresh(cx);
      });
    }
    const hasLiveAgent = existing && agents().some(a => a.space === existing.id);
    if (hasLiveAgent) {
      run("space.select", { id: existing.id });
      return;
    }
    cx.spawn(async cx => {
      try { await exec(this.cli, ["open", bot.name, "--focus"], { timeout: 15000 }); } catch (_) {}
      this.refresh(cx);
    });
  }

  openConfig(name = null) {
    openOverlay({
      mod: "bot-config",
      kind: "dialog",
      width: 520,
      props: name ? { mode: "edit", name } : { mode: "new" },
    });
  }

  reorder(from, to, cx) {
    if (from === null || to === null || from === to) return;
    const next = [...this.bots];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(to, 0, moved);
    this.bots = next;
    cx.notify();
    const names = next.map(b => b.name);
    cx.spawn(async cx => {
      try { await exec(this.cli, ["reorder", ...names], { timeout: 5000 }); } catch (_) {}
      this.refresh(cx);
    });
  }

  menu(bot) {
    const height = Math.min(290, 154 + (bot.triggers?.length ?? 0) * 30);
    openOverlay({ mod: "bots", kind: "popup", width: 210, height, props: { botMenu: bot.name } });
  }

  renderMenu(botName, t) {
    const bot = this.bots.find(b => b.name === botName) ?? { name: botName, triggers: [] };
    const sp = spaces();
    const item = (id, label, onClick) => h_flex()
      .id(`bot-menu-${id}`).h(30).px(8).rounded(6).items_center()
      .text_size(13).text_color(t.foreground).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => {
        onClick(cx);
        closeOverlay(props().overlay);
      })
      .child(label);
    return v_flex().w_full().p(4).bg(t.popover).text_size(13)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child(bot.name))
      .child(item("open", "Open space", cx => this.openBot(bot, sp, cx)))
      .child(item("config", "Configure…", () => this.openConfig(bot.name)))
      .child(item("reset", "Reset context", cx => {
        cx.spawn(async cx => {
          try { await exec(this.cli, ["reset", bot.name], { timeout: 15000 }); } catch (_) {}
          this.refresh(cx);
        });
      }))
      .child(item("unread", bot.unread ? "Mark read" : "Mark unread", cx => {
        cx.spawn(async cx => {
          try { await exec(this.cli, [bot.unread ? "mark-read" : "mark-unread", bot.name], { timeout: 5000 }); } catch (_) {}
          this.refresh(cx);
        });
      }))
      .child(item("pause", bot.paused ? "Resume routines" : "Pause routines", cx => {
        cx.spawn(async cx => {
          try { await exec(this.cli, [bot.paused ? "resume" : "pause", bot.name], { timeout: 5000 }); } catch (_) {}
          this.refresh(cx);
        });
      }))
      .children((bot.triggers ?? []).map(trig => item(`run-${trig.id}`, `Run ${trig.id}`, cx => {
        cx.spawn(async cx => {
          try { await exec(this.cli, ["trigger", bot.name, trig.id, "--force"], { timeout: 30000 }); } catch (_) {}
          this.refresh(cx);
        });
      })));
  }

  row(bot, i, sp, counts, now, t) {
    const space = resolveBotSpace(bot, sp);
    const count = space ? (counts.get(space.id) ?? 0) : 0;
    const active = Boolean(space?.active);
    const unread = Boolean(bot.unread);
    const age = botRelativeTime(bot, count, now);
    const summary = botSummaryLine(bot);
    const nameColor = (unread || count > 0 || active) ? t.foreground : t.muted;
    const badgeLabel = `${bot.name}: ${count} working agent${count === 1 ? "" : "s"}`;
    return v_flex()
      .relative()
      .id(`bot-${bot.name}`)
      .min_h(30)
      .py(summary ? 5 : 0)
      .flex_none()
      .px(8)
      .justify_center()
      .rounded(8)
      .role("button")
      .accessibility_label(bot.name)
      .tooltip(botTooltip(bot, count))
      .when(active, el => el.bg(t.selected))
      .when(!active, el => el.hover(s => s.bg(t.hover)))
      .when(this.pressed === i && this.over !== i, el => el.opacity(0.5))
      .when(this.pressed !== null && this.over === i && this.pressed !== i, el => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(this.pressed < i, line => line.bottom(0))
          .when(this.pressed > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = i;
        this.over = i;
      })
      .on_mouse_move((_e, cx) => {
        if (this.pressed !== null && this.over !== i) {
          this.over = i;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === i && from !== i) this.reorder(from, i, cx);
        else if (from === i) this.openBot(bot, sp, cx);
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(bot))
      .child(
        h_flex().w_full().min_w(0).gap(8).items_center()
          .child(workingBadge(`bot-working-${bot.name}`, badgeLabel, count, t))
          .child(
            div().flex_1().min_w(0).truncate().text_color(nameColor)
              .when(unread, el => el.font_semibold())
              .child(bot.name),
          )
          .when(unread, el => el.child(unreadDot(`bot-unread-${bot.name}`, t)))
          .when(Boolean(age), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(age))),
      )
      .when(Boolean(summary), el => el.child(
        div().pl(32).pt(2).text_size(11.5).text_color(t.muted).truncate().child(summary),
      ));
  }

  render() {
    const t = theme();
    if (props()?.botMenu) return this.renderMenu(props().botMenu, t);
    const sp = spaces();
    const now = Date.now();
    const counts = workingCounts(sp, agents(), terminals());
    const addBtn = div().id("bots-new").size(24).flex_none().flex().items_center().justify_center().rounded(6)
      .role("button").accessibility_label("New bot")
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => this.openConfig(null))
      .child(svg("mods/workspace-chrome/plus.svg").size(13));
    return v_flex()
      .id("bots-root")
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .child(sectionHeading("bots-heading", "Bots", addBtn, t))
      .child(
        v_flex().id("bots-list").flex_1().min_h(0).overflow_y_scroll().px(8).pb(6)
          .on_mouse_up("left", (_e, cx) => { this.pressed = null; this.over = null; cx.notify(); })
          .children(this.bots.map((bot, i) => this.row(bot, i, sp, counts, now, t))),
      );
  }
}
