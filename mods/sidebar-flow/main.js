// Original flowing sidebar mod for Herdr: one unified scrollable vertical stack
// (Spaces -> Bots -> Reports) with a minimal 32px gear-only footer and
// event-only Fleet/Land failure signal. Zero hardcoded hex literals.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  appHome, spaces, agents, terminals, terminalRows,
  run, openOverlay, closeOverlay, props, exec, hc, theme, watchFolder,
  window, layout, readTextFile, home, shared, setShared, checking, updates,
} from "herdr";

import { ActivityScreens, SCREEN_INTERVAL } from "./activity.js";
import {
  SCREEN_KEY,
  readScreen,
  screenTarget,
  shouldPublishScreens,
} from "./desktop-activity.js";
import { expandHome, loadRuntimeConfig, parseRuntimeConfig } from "./runtime-config.js";
import {
  findLayoutNode,
  isSidebarNarrow,
  openExternalTarget,
  sectionDivider,
  sectionHeading,
  unreadDot,
  workingBadge,
} from "./ui-kit.js";
import {
  botRelativeTime,
  botSummaryLine,
  botTooltip,
  parseBotState,
  resolveBotSpace,
  workingCountsBySpace,
} from "./ports/bots-port.js";
import { loadReports, reportOpenTarget } from "./ports/reports-port.js";
import { pollAlertSignals } from "./ports/signals-port.js";

const REPORTS_POLL_MS = 30_000;

export function toggleSidebarWidth() {
  const tree = layout();
  const collapsed = isSidebarNarrow(tree);
  const width = findLayoutNode(tree, "sidebar")?.size?.px;
  if (!collapsed && width) setShared("sidebar.width", width);
  setShared("sidebar.collapsed", !collapsed);
  run("layout.resize", {
    id: "sidebar",
    px: collapsed ? (shared("sidebar.width") ?? 256) : (window()?.platform === "macos" ? 76 : 44),
  });
}

export function visibleSpaces(spaceList, botSpaceIds, config) {
  const hideBots = config?.spaces_working?.hide_bot_spaces !== false
    && config?.sidebar_flow?.show_bots !== false;
  return (spaceList ?? [])
    .map((w, index) => ({ w, index }))
    .filter(({ w }) => !(hideBots && botSpaceIds?.has(w.id)));
}

export function shouldShowBotsSection(config, bots) {
  if (config?.sidebar_flow?.show_bots === false) return false;
  return Array.isArray(bots) && bots.length > 0;
}

export function shouldShowReportsSection(config, reportsState) {
  if (config?.sidebar_flow?.show_reports === false) return false;
  if (config?.reports?.enabled === false) return false;
  return reportsState?.kind === "ready" && reportsState.items.length > 0;
}

export function primarySignalAlert(config, alerts) {
  if (config?.sidebar_flow?.show_signals === false) return null;
  if (config?.signals?.enabled === false) return null;
  return Array.isArray(alerts) && alerts.length > 0 ? alerts[0] : null;
}

export default class SidebarFlow extends View {
  init(_props, cx) {
    this.config = parseRuntimeConfig(null);
    this.alive = true;
    this.pausedWhileHidden = false;
    this.agentScreens = new ActivityScreens();
    this.screenTargets = [];

    this.dragSpace = null;
    this.overSpace = null;

    this.bots = [];
    this.botSpaceIds = new Set();
    this.botStateDir = expandHome(this.config.bots.state_dir, home());
    this.botStatePath = `${this.botStateDir}/state.json`;
    this.botCli = this.config.bots.cli;
    this.loadingBots = false;
    this.dragBot = null;
    this.overBot = null;

    this.reportsState = { kind: "idle" };
    this.loadingReports = false;

    this.alerts = [];
    this.loadingSignals = false;
    this.lastSignalsPoll = 0;

    if (checking() || props()?.part === "top") return;

    if (shared(SCREEN_KEY) != null) setShared(SCREEN_KEY, {});
    cx.spawn(async cx => {
      this.config = await loadRuntimeConfig(readTextFile, appHome());
      this.botStateDir = expandHome(this.config.bots.state_dir, home());
      this.botStatePath = `${this.botStateDir}/state.json`;
      this.botCli = this.config.bots.cli;
      this.refreshBots(cx);
      this.watchBotState(cx);
      this.pollScreens(cx);
      this.refreshReports(cx);
      this.refreshSignals(cx, true);
      cx.notify();
    });

    cx.timer.every(SCREEN_INTERVAL, cx => this.pollScreens(cx));
    cx.timer.every(15_000, cx => this.refreshBots(cx));
    cx.timer.every(REPORTS_POLL_MS, cx => {
      this.refreshReports(cx);
      this.refreshSignals(cx, false);
    });
  }

  close() {
    this.alive = false;
  }

  pollScreens(cx) {
    if (checking() || !this.alive) return;
    if (window()?.visible === false) {
      this.pausedWhileHidden = true;
      return;
    }
    const targets = terminals().map(screenTarget);
    this.screenTargets = targets;
    const mode = this.config?.spaces_working?.activity_read_mode ?? "in_process_then_hc";
    cx.spawn(async cx => {
      const publish = (allowRefresh = true) => {
        const now = Date.now();
        const samples = Object.fromEntries(this.screenTargets.flatMap(target => {
          const sample = this.agentScreens.sample(target, now);
          return sample ? [[target.address, sample]] : [];
        }));
        const current = shared(SCREEN_KEY) ?? {};
        if (shouldPublishScreens(current, samples, now, { allowRefresh })) setShared(SCREEN_KEY, samples);
      };
      publish(false);
      await this.agentScreens.poll(
        targets,
        address => readScreen(address, mode, terminalRows, hc),
        () => {
          publish(true);
          if (this.alive) cx.notify();
        },
        Date.now,
      );
      publish(true);
    });
  }

  watchBotState(cx) {
    cx.spawn(async cx => {
      try {
        while (this.alive) {
          await watchFolder(this.botStateDir);
          if (this.alive) this.refreshBots(cx);
        }
      } catch {}
    });
  }

  refreshBots(cx) {
    if (this.loadingBots || !this.alive || window()?.visible === false) return;
    this.loadingBots = true;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(this.botStatePath);
        if (text && text.trim()) {
          const raw = JSON.parse(text);
          const parsed = parseBotState(raw);
          if (parsed.length > 0 || text.includes('"bots"')) this.bots = parsed;
          const ids = raw?.bot_space_ids;
          this.botSpaceIds = new Set(Array.isArray(ids) ? ids : parsed.map(b => b.space_id).filter(Boolean));
        }
      } catch {}
      this.loadingBots = false;
      if (this.alive) cx.notify();
    });
  }

  refreshReports(cx) {
    if (this.loadingReports || !this.alive) return;
    if (window()?.visible === false) {
      this.pausedWhileHidden = true;
      return;
    }
    if (this.config?.reports?.enabled === false || this.config?.sidebar_flow?.show_reports === false) {
      this.reportsState = { kind: "empty" };
      return;
    }
    this.loadingReports = true;
    cx.spawn(async cx => {
      try {
        this.reportsState = await loadReports(this.config, { execFn: exec, homeDir: home(), now: Date.now() });
      } catch {
        this.reportsState = { kind: "empty" };
      }
      this.loadingReports = false;
      if (this.alive) cx.notify();
    });
  }

  refreshSignals(cx, force = false) {
    if (this.loadingSignals || !this.alive) return;
    if (window()?.visible === false) {
      this.pausedWhileHidden = true;
      return;
    }
    if (this.config?.signals?.enabled === false || this.config?.sidebar_flow?.show_signals === false) {
      this.alerts = [];
      return;
    }
    const pollMs = this.config?.signals?.poll_ms ?? 30_000;
    const now = Date.now();
    if (!force && now - this.lastSignalsPoll < pollMs) return;
    this.lastSignalsPoll = now;
    this.loadingSignals = true;
    cx.spawn(async cx => {
      try {
        this.alerts = await pollAlertSignals({ execFn: exec, now: Date.now() });
      } catch {
        this.alerts = [];
      }
      this.loadingSignals = false;
      if (this.alive) cx.notify();
    });
  }

  newSpace() {
    openOverlay({
      mod: "space-create",
      kind: "dialog",
      width: 480,
      props: { machine: spaces().find(s => s.active)?.machine ?? "" },
    });
  }

  openBot(bot, sp, cx) {
    const existing = resolveBotSpace(bot, sp);
    if (bot.unread) {
      bot.unread = false;
      cx.notify();
      cx.spawn(async cx => {
        try { await exec(this.botCli, ["mark-read", bot.name], { timeout: 5000 }); } catch {}
        this.refreshBots(cx);
      });
    }
    if (existing && agents().some(a => a.space === existing.id)) {
      run("space.select", { id: existing.id });
      return;
    }
    cx.spawn(async cx => {
      try { await exec(this.botCli, ["open", bot.name, "--focus"], { timeout: 15000 }); } catch {}
      this.refreshBots(cx);
    });
  }

  openBotConfig(name = null) {
    openOverlay({
      mod: "bot-config",
      kind: "dialog",
      width: 520,
      props: name ? { mode: "edit", name } : { mode: "new" },
    });
  }

  reorderBots(from, to, cx) {
    if (from === null || to === null || from === to) return;
    const next = [...this.bots];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(to, 0, moved);
    this.bots = next;
    cx.notify();
    cx.spawn(async cx => {
      try { await exec(this.botCli, ["reorder", ...next.map(b => b.name)], { timeout: 5000 }); } catch {}
      this.refreshBots(cx);
    });
  }

  renderBotMenu(botName, t) {
    const bot = this.bots.find(b => b.name === botName) ?? { name: botName, triggers: [] };
    const sp = spaces();
    const runCli = (args, timeout = 5000) => cx => {
      cx.spawn(async cx => {
        try { await exec(this.botCli, args, { timeout }); } catch {}
        this.refreshBots(cx);
      });
    };
    const item = (id, label, onClick) => h_flex()
      .id(`flow-bot-menu-${id}`).h(30).px(8).rounded(6).items_center()
      .text_size(13).text_color(t.foreground).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { onClick(cx); closeOverlay(props().overlay); })
      .child(label);
    return v_flex().w_full().p(4).bg(t.popover).text_size(13)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child(bot.name))
      .child(item("open", "Open space", cx => this.openBot(bot, sp, cx)))
      .child(item("config", "Configure…", () => this.openBotConfig(bot.name)))
      .child(item("reset", "Reset context", runCli(["reset", bot.name], 15000)))
      .child(item("unread", bot.unread ? "Mark read" : "Mark unread", runCli([bot.unread ? "mark-read" : "mark-unread", bot.name])))
      .child(item("pause", bot.paused ? "Resume routines" : "Pause routines", runCli([bot.paused ? "resume" : "pause", bot.name])))
      .children((bot.triggers ?? []).map(tr => item(`run-${tr.id}`, `Run ${tr.id}`, runCli(["trigger", bot.name, tr.id, "--force"], 30000))));
  }

  spaceRow({ w, index }, counts, t, collapsed) {
    const count = counts.get(w.id) ?? 0;
    const badgeLabel = `${w.name}: ${count} working agent${count === 1 ? "" : "s"}`;
    const openMenu = () => openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });

    if (collapsed) {
      return h_flex().id(`flow-space-${w.id}`).h(30).flex_none().items_center().justify_center()
        .tooltip(w.name).role("button").accessibility_label(w.name)
        .when(w.active, el => el.bg(t.raised)).hover(s => s.bg(t.hover))
        .on_click(() => run("space.select", { id: w.id }))
        .on_mouse_down("right", openMenu)
        .child(workingBadge(`flow-space-working-${w.id}`, badgeLabel, count, t));
    }

    return v_flex()
      .relative().id(`flow-space-${w.id}`).px(8).h(30).flex_none().justify_center().rounded(8)
      .role("button").accessibility_label(w.name)
      .when(w.active, el => el.bg(t.selected))
      .when(!w.active, el => el.hover(s => s.bg(t.hover)))
      .when(this.dragSpace === index && this.overSpace !== index, el => el.opacity(0.5))
      .when(this.dragSpace !== null && this.overSpace === index && this.dragSpace !== index, el => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(this.dragSpace < index, line => line.bottom(0))
          .when(this.dragSpace > index, line => line.top(0)),
      ))
      .on_mouse_down("left", () => { this.dragSpace = index; this.overSpace = index; })
      .on_mouse_move((_e, cx) => {
        const src = spaces()[this.dragSpace];
        const over = src && (src.machine ?? null) === (w.machine ?? null) ? index : null;
        if (this.dragSpace !== null && this.overSpace !== over) { this.overSpace = over; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.dragSpace, over = this.overSpace;
        this.dragSpace = null;
        this.overSpace = null;
        if (from !== null && over === index && from !== index) run("space.move", { id: spaces()[from].id, index: index + 1 });
        else if (from === index) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", openMenu)
      .child(
        h_flex().w_full().min_w(0).gap(8).items_center()
          .child(workingBadge(`flow-space-working-${w.id}`, badgeLabel, count, t))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(w.name))
          .when(Boolean(w.machine), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(w.machine))),
      );
  }

  botRow(bot, index, sp, counts, now, t, collapsed) {
    const space = resolveBotSpace(bot, sp);
    const count = space ? (counts.get(space.id) ?? 0) : 0;
    const active = Boolean(space?.active);
    const unread = Boolean(bot.unread);
    const age = botRelativeTime(bot, count, now);
    const summary = collapsed ? null : botSummaryLine(bot);
    const badgeLabel = `${bot.name}: ${count} working agent${count === 1 ? "" : "s"}`;
    const openMenu = () => openOverlay({
      mod: "sidebar-flow",
      kind: "popup",
      width: 210,
      height: Math.min(290, 154 + (bot.triggers?.length ?? 0) * 30),
      props: { botMenu: bot.name },
    });

    if (collapsed) {
      return h_flex().id(`flow-bot-${bot.name}`).h(30).flex_none().items_center().justify_center().gap(2)
        .tooltip(botTooltip(bot, count)).role("button").accessibility_label(bot.name)
        .when(active, el => el.bg(t.raised)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.openBot(bot, sp, cx))
        .on_mouse_down("right", openMenu)
        .child(workingBadge(`flow-bot-working-${bot.name}`, badgeLabel, count, t))
        .when(unread, el => el.child(unreadDot(`flow-bot-unread-${bot.name}`, t)));
    }

    return v_flex()
      .relative().id(`flow-bot-${bot.name}`).px(8).py(summary ? 5 : 0).min_h(30).flex_none().justify_center().rounded(8)
      .role("button").accessibility_label(bot.name).tooltip(botTooltip(bot, count))
      .when(active, el => el.bg(t.selected))
      .when(!active, el => el.hover(s => s.bg(t.hover)))
      .when(this.dragBot === index && this.overBot !== index, el => el.opacity(0.5))
      .when(this.dragBot !== null && this.overBot === index && this.dragBot !== index, el => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(this.dragBot < index, line => line.bottom(0))
          .when(this.dragBot > index, line => line.top(0)),
      ))
      .on_mouse_down("left", () => { this.dragBot = index; this.overBot = index; })
      .on_mouse_move((_e, cx) => {
        if (this.dragBot !== null && this.overBot !== index) { this.overBot = index; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.dragBot, over = this.overBot;
        this.dragBot = null;
        this.overBot = null;
        if (from !== null && over === index && from !== index) this.reorderBots(from, index, cx);
        else if (from === index) this.openBot(bot, sp, cx);
        cx.notify();
      })
      .on_mouse_down("right", openMenu)
      .child(
        h_flex().w_full().min_w(0).gap(8).items_center()
          .child(workingBadge(`flow-bot-working-${bot.name}`, badgeLabel, count, t))
          .child(
            div().flex_1().min_w(0).truncate().text_color((unread || count > 0 || active) ? t.foreground : t.muted)
              .when(unread, el => el.font_semibold())
              .child(bot.name),
          )
          .when(unread, el => el.child(unreadDot(`flow-bot-unread-${bot.name}`, t)))
          .when(Boolean(age), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(age))),
      )
      .when(Boolean(summary), el => el.child(
        div().pl(32).pt(2).text_size(11.5).text_color(t.muted).truncate().child(summary),
      ));
  }

  reportRow(report, source, t) {
    const target = reportOpenTarget(report, this.config, source);
    return h_flex()
      .id(`flow-report-${report.id}`).h(28).px(8).gap(8).flex_none().items_center().rounded(8)
      .role("button").accessibility_label(report.title)
      .tooltip(report.root_label ? `${report.title} · ${report.root_label}` : report.title)
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => {
        if (!target) return;
        cx.spawn(async () => { await openExternalTarget(target, exec, window()?.platform ?? "linux"); });
      })
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(report.title))
      .when(Boolean(report.age), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(report.age)));
  }

  renderTopBar(t, collapsed) {
    const mac = window()?.platform === "macos" && !window()?.fullscreen;
    return h_flex()
      .id("flow-top-bar").h(32).w_full().flex_none().bg(t.chrome)
      .pl(collapsed ? 6 : (mac ? 76 : 12)).pr(8).items_center().justify_end()
      .child(
        div().id("flow-sidebar-toggle").size(26).flex_none().flex().items_center().justify_center().rounded(6)
          .role("button").accessibility_label("Toggle sidebar")
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => toggleSidebarWidth())
          .child(svg("mods/workspace-chrome/sidebar.svg").size(15)),
      );
  }

  renderFooter(t, collapsed) {
    const alert = primarySignalAlert(this.config, this.alerts);
    const hasUpdate = Boolean(updates()?.app?.ready);
    return h_flex()
      .id("flow-footer").h(32).w_full().flex_none().bg(t.chrome)
      .border_t(1).border_color(t.border).px(collapsed ? 4 : 8).gap(6).items_center().justify_between()
      .child(
        div().id("flow-settings").relative().size(26).flex_none().flex().items_center().justify_center().rounded(6)
          .role("button").accessibility_label("Settings").tooltip("Settings")
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("app.settings"))
          .child(svg("mods/workspace-chrome/settings.svg").size(14))
          .when(hasUpdate, el => el.child(div().absolute().top(4).right(4).size(6).rounded_full().bg(t.accent))),
      )
      .when(!collapsed && Boolean(alert), el => el.child(
        h_flex().id(`flow-signal-${alert.kind}`).h(20).px(7).flex_none().items_center().rounded_full()
          .bg(t.blocked).text_color(t.background ?? t.foreground).text_size(11).font_medium()
          .tooltip(alert.detail).accessibility_label(`${alert.label}: ${alert.detail}`)
          .child(alert.label),
      ));
  }

  render(cx) {
    const t = theme();
    const collapsed = isSidebarNarrow(layout());
    if (props()?.part === "top") return this.renderTopBar(t, collapsed);
    if (props()?.botMenu) return this.renderBotMenu(props().botMenu, t);

    if (!checking() && this.pausedWhileHidden && window()?.visible !== false) {
      this.pausedWhileHidden = false;
      this.pollScreens(cx);
      this.refreshReports(cx);
      this.refreshSignals(cx, false);
    }

    const sp = spaces();
    const now = Date.now();
    const counts = workingCountsBySpace(sp, agents(), terminals(), this.agentScreens, now);
    const spaceRows = visibleSpaces(sp, this.botSpaceIds, this.config);
    const showBots = shouldShowBotsSection(this.config, this.bots);
    const showReports = !collapsed && shouldShowReportsSection(this.config, this.reportsState);

    const plusButton = (id, label, onClick) => div()
      .id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6)
      .role("button").accessibility_label(label)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(svg("mods/workspace-chrome/plus.svg").size(13));

    return v_flex()
      .id("sidebar-flow-root").size_full().min_h(0).bg(t.chrome).text_size(13)
      .when(Boolean(props()?.showTop), el => el.child(this.renderTopBar(t, collapsed)))
      .child(
        v_flex().id("sidebar-flow-scroll").flex_1().min_h(0).overflow_y_scroll()
          .on_mouse_up("left", (_e, cx) => {
            this.dragSpace = this.overSpace = this.dragBot = this.overBot = null;
            cx.notify();
          })
          .child(
            v_flex().w_full().flex_none().px(collapsed ? 2 : 6).pb(8)
              .child(sectionHeading("flow-spaces-heading", "Spaces", plusButton("flow-space-new", "New space", () => this.newSpace()), t, { collapsed }))
              .children(spaceRows.map(r => this.spaceRow(r, counts, t, collapsed)))
              .when(showBots, el => el
                .child(sectionDivider(t))
                .child(sectionHeading("flow-bots-heading", "Bots", plusButton("flow-bot-new", "New bot", () => this.openBotConfig(null)), t, { collapsed }))
                .children(this.bots.map((bot, i) => this.botRow(bot, i, sp, counts, now, t, collapsed))))
              .when(showReports, el => el
                .child(sectionDivider(t))
                .child(sectionHeading("flow-reports-heading", "Reports", null, t, { collapsed }))
                .children(this.reportsState.items.map(r => this.reportRow(r, this.reportsState.source, t)))),
          ),
      )
      .child(this.renderFooter(t, collapsed));
  }
}
