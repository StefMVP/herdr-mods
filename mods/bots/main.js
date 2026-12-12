// Bots panel: each Bot owns a dedicated Herdr Space (hidden from Spaces above).
// Uses the canonical shared working-agent counter, plus an unread cue when a
// routine finishes with actionable output.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  appHome, spaces, agents, terminals, run, openOverlay, closeOverlay,
  props, exec, readTextFile, shared, home, theme, watchFolder, checking,
} from "herdr";
import { countBySpace, workingUnits } from "./activity.js";
import { desktopObservation, desktopThread, SCREEN_KEY } from "./desktop-activity.js";
import { expandHome, loadRuntimeConfig, parseRuntimeConfig } from "./runtime-config.js";

export function workingCounts(sp, listed, all, screenSamples = shared(SCREEN_KEY)) {
  const shown = new Map(listed.map(a => [a.address, a]));
  const records = new Map(all.map(t => [t.address, t]));
  for (const a of listed) if (!records.has(a.address)) records.set(a.address, { ...a, state: "live" });
  const now = Date.now();
  return countBySpace(sp, [...records.values()].map(t => {
    const a = shown.get(t.address);
    const screen = desktopObservation(t, screenSamples?.[t.address], now);
    const thread = desktopThread(t, a?.status, screen, !!a);
    return {
      address: t.address,
      parent: t.parent,
      paneSpace: a?.space,
      labelSpace: t.labels?.["herdr.space"],
      units: workingUnits(thread),
    };
  }));
}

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

export function resolveBotSpace(bot, sp) {
  return sp.find(s => s.id === bot.space_id) ?? null;
}

export function botTooltip(bot, count) {
  const parts = [bot.name];
  if (count > 0) parts.push(`${count} working`);
  if (bot.paused) parts.push("paused");
  if (bot.summary) parts.push(bot.summary);
  if (bot.last_run_at) parts.push(`last: ${bot.last_run_at.replace("T", " ").slice(0, 16)}`);
  return parts.join(" · ");
}

export default class Bots extends View {
  init(_props, cx) {
    this.config = parseRuntimeConfig(null);
    this.bots = [];
    this.stateDir = expandHome(this.config.bots.state_dir, home());
    this.statePath = `${this.stateDir}/state.json`;
    this.cli = this.config.bots.cli;
    this.loading = false;
    this.alive = true;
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
    this.alive = false;
  }

  watchState(cx) {
    cx.spawn(async cx => {
      try {
        while (this.alive) {
          await watchFolder(this.stateDir);
          if (this.alive) this.refresh(cx);
        }
      } catch (_) {}
    });
  }

  refresh(cx) {
    if (this.loading || !this.alive) return;
    this.loading = true;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(this.statePath);
        if (text && text.trim()) {
          const parsed = parseBotState(JSON.parse(text));
          if (parsed.length > 0 || text.includes('"bots"')) this.bots = parsed;
        }
      } catch (_) {}
      this.loading = false;
      if (this.alive) cx.notify();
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

  badge(bot, count) {
    const label = `${bot.name}: ${count} working agent${count === 1 ? "" : "s"}`;
    return h_flex().id(`bot-working-${bot.name}`).min_w(24).h(20).px(3).rounded(5).flex_none().items_center().justify_center()
      .bg(count ? "#237a45" : "#62676f").text_size(12).font_bold().text_color("#ffffff")
      .tooltip(label).accessibility_label(label).child(String(count));
  }

  row(bot, i, sp, counts, t) {
    const space = resolveBotSpace(bot, sp);
    const count = space ? (counts.get(space.id) ?? 0) : 0;
    const active = Boolean(space?.active);
    const unread = Boolean(bot.unread);
    const nameColor = (unread || count > 0 || active) ? t.foreground : t.muted;
    return v_flex()
      .relative()
      .id(`bot-${bot.name}`)
      .h(30)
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
          .child(this.badge(bot, count))
          .child(
            div().flex_1().min_w(0).truncate().text_color(nameColor)
              .when(unread, el => el.font_semibold())
              .child(bot.name),
          )
          .when(unread, el => el.child(div().id(`bot-unread-${bot.name}`).size(7).rounded_full().flex_none().bg("#0969da"))),
      );
  }

  render() {
    const t = theme();
    if (props()?.botMenu) return this.renderMenu(props().botMenu, t);
    const sp = spaces();
    const counts = workingCounts(sp, agents(), terminals());
    return v_flex()
      .id("bots-root")
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .child(
        h_flex().id("bots-heading").h(31).flex_none().pl(16).pr(10).items_center().justify_between()
          .text_size(12).font_medium().text_color(t.muted)
          .child(div().child("Bots"))
          .child(
            div().id("bots-new").size(24).flex_none().flex().items_center().justify_center().rounded(6)
              .role("button").accessibility_label("New bot")
              .hover(s => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => this.openConfig(null))
              .child(svg("mods/workspace-chrome/plus.svg").size(13)),
          ),
      )
      .child(
        v_flex().id("bots-list").flex_1().min_h(0).overflow_y_scroll().px(8).pb(6)
          .on_mouse_up("left", (_e, cx) => { this.pressed = null; this.over = null; cx.notify(); })
          .children(this.bots.map((bot, i) => this.row(bot, i, sp, counts, t))),
      );
  }
}
