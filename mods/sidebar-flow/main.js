// Flagship flowing sidebar mod: one unified scrollable vertical stack
// (Spaces -> Bots -> Reports) with a minimal 32px gear-only footer and
// event-only Fleet/Land failure signal.
// Zero hardcoded hex literals; all colors derive from the active Herdr theme.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  appHome, spaces, machines, panes, agents, terminals, terminalRows,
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

const FALLBACK = 60_000;
const REPORTS_POLL_MS = 30_000;

function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map(c => c.id));
  return ps.find(p => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = path => path.replace(/\/+$/, "").split("/").pop();

export function toggleSidebarWidth() {
  const tree = layout();
  const collapsed = isSidebarNarrow(tree);
  const width = findLayoutNode(tree, "sidebar")?.size?.px;
  if (!collapsed && width) setShared("sidebar.width", width);
  setShared("sidebar.collapsed", !collapsed);
  run("layout.resize", {
    id: "sidebar",
    px: collapsed ? (shared("sidebar.width") ?? 268) : (window()?.platform === "macos" ? 76 : 44),
  });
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

    // Spaces state
    this.git = {};
    this.checked = {};
    this.unsure = new Set();
    this.pending = new Set();
    this.busy = {};
    this.ready = {};
    this.at = {};
    this.watching = new Set();
    this.shown = new Set(spaces().map(s => s.id));
    this.born = {};
    this.pressedSpace = null;
    this.overSpace = null;
    this.machines = [];
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    this.foldedRepos = new Set(JSON.parse(localStorage.getItem("repos.folded") ?? "[]"));
    this.agentScreens = new ActivityScreens();

    // Bots state
    this.bots = [];
    this.botSpaceIds = new Set();
    this.botStateDir = expandHome(this.config.bots.state_dir, home());
    this.botStatePath = `${this.botStateDir}/state.json`;
    this.botCli = this.config.bots.cli;
    this.loadingBots = false;
    this.pressedBot = null;
    this.overBot = null;

    // Reports state (closed discriminated union)
    this.reportsState = { kind: "idle" };
    this.loadingReports = false;

    // Event-only signals state
    this.alerts = [];
    this.loadingSignals = false;
    this.lastSignalsPoll = 0;

    if (checking()) return;
    if (props()?.part === "top") return;

    if (shared(SCREEN_KEY) != null) setShared(SCREEN_KEY, {});
    cx.spawn(async cx => {
      this.config = await loadRuntimeConfig(readTextFile, appHome());
      this.botStateDir = expandHome(this.config.bots.state_dir, home());
      this.botStatePath = `${this.botStateDir}/state.json`;
      this.botCli = this.config.bots.cli;
      this.refreshBots(cx);
      this.watchBotState(cx);
      this.pollAgentScreens(cx);
      this.refreshReports(cx);
      this.refreshSignals(cx, true);
      cx.notify();
    });

    this.refreshMachines(cx);
    cx.timer.every(15_000, cx => {
      this.refreshMachines(cx);
      this.refreshBots(cx);
    });
    cx.timer.every(SCREEN_INTERVAL, cx => this.pollAgentScreens(cx));
    cx.timer.every(250, cx => this.checkNewSpaces(cx));
    cx.timer.every(REPORTS_POLL_MS, cx => {
      this.refreshReports(cx);
      this.refreshSignals(cx, false);
    });
  }

  close() {
    this.alive = false;
  }

  pollAgentScreens(cx) {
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

  refreshMachines(cx) {
    if (checking() || !this.alive || window()?.visible === false) return;
    cx.spawn(async cx => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter(m => !m.temporary);
      } catch {}
      if (this.alive) cx.notify();
    });
  }

  checkNewSpaces(cx) {
    if (checking() || !this.alive) return;
    if (window()?.visible === false) {
      this.pausedWhileHidden = true;
      return;
    }
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some(s => !this.shown.has(s.id))) cx.notify();
  }

  due(now, sp, ps) {
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter(k => JSON.parse(k)[1]));
    const due = new Set([...keys].filter(k => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach(k => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window()?.active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter(k => this.git[k]?.repo === repo) : [])];
  }

  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async cx => {
      while (this.pending.size) {
        const batch = [...this.pending];
        this.pending.clear();
        for (const key of batch) await this.checkGit(key, cx);
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map(g => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      if (this.alive) cx.notify();
    });
  }

  async checkGit(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      const r = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch"], { cwd, on });
      if (r.code !== 0) {
        if (!/not a git repository/i.test(r.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
      const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on });
      const repo = common.stdout.trim();
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const info = { name, branch: null, ahead: 0, behind: 0, repo: JSON.stringify([on, repo]), linked: repo !== `${top.stdout.trim()}/.git` };
      for (const line of r.stdout.split("\n")) {
        if (line.startsWith("# branch.head ")) info.branch = line.slice(14);
        else if (line.startsWith("# branch.ab ")) {
          const [a, b] = line.slice(12).split(" ");
          info.ahead = Math.abs(parseInt(a, 10)) || 0;
          info.behind = Math.abs(parseInt(b, 10)) || 0;
        }
      }
      this.git[key] = info;
      if (!on) this.watchRepo(repo, cx);
    } catch {
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watchRepo(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async cx => {
      try {
        while (this.watching.has(repo) && this.alive) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter(k => this.git[k]?.repo === mine), cx);
        }
      } catch {
        this.watching.delete(repo);
      }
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

  newSpace(args = {}) {
    openOverlay({
      mod: "space-create",
      kind: "dialog",
      width: 480,
      props: { machine: args.machine ?? spaces().find(s => s.active)?.machine ?? "" },
    });
  }

  spaceMenu(w) {
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  toggleRepo(repo, cx) {
    this.foldedRepos.has(repo) ? this.foldedRepos.delete(repo) : this.foldedRepos.add(repo);
    localStorage.setItem("repos.folded", JSON.stringify([...this.foldedRepos]));
    cx.notify();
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
    const hasLiveAgent = existing && agents().some(a => a.space === existing.id);
    if (hasLiveAgent) {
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

  botMenu(bot) {
    const height = Math.min(290, 154 + (bot.triggers?.length ?? 0) * 30);
    openOverlay({ mod: "sidebar-flow", kind: "popup", width: 210, height, props: { botMenu: bot.name } });
  }

  renderBotMenu(botName, t) {
    const bot = this.bots.find(b => b.name === botName) ?? { name: botName, triggers: [] };
    const sp = spaces();
    const item = (id, label, onClick) => h_flex()
      .id(`flow-bot-menu-${id}`).h(30).px(8).rounded(6).items_center()
      .text_size(13).text_color(t.foreground).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => {
        onClick(cx);
        closeOverlay(props().overlay);
      })
      .child(label);
    return v_flex().w_full().p(4).bg(t.popover).text_size(13)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child(bot.name))
      .child(item("open", "Open space", cx => this.openBot(bot, sp, cx)))
      .child(item("config", "Configure…", () => this.openBotConfig(bot.name)))
      .child(item("reset", "Reset context", cx => {
        cx.spawn(async cx => {
          try { await exec(this.botCli, ["reset", bot.name], { timeout: 15000 }); } catch {}
          this.refreshBots(cx);
        });
      }))
      .child(item("unread", bot.unread ? "Mark read" : "Mark unread", cx => {
        cx.spawn(async cx => {
          try { await exec(this.botCli, [bot.unread ? "mark-read" : "mark-unread", bot.name], { timeout: 5000 }); } catch {}
          this.refreshBots(cx);
        });
      }))
      .child(item("pause", bot.paused ? "Resume routines" : "Pause routines", cx => {
        cx.spawn(async cx => {
          try { await exec(this.botCli, [bot.paused ? "resume" : "pause", bot.name], { timeout: 5000 }); } catch {}
          this.refreshBots(cx);
        });
      }))
      .children((bot.triggers ?? []).map(trig => item(`run-${trig.id}`, `Run ${trig.id}`, cx => {
        cx.spawn(async cx => {
          try { await exec(this.botCli, ["trigger", bot.name, trig.id, "--force"], { timeout: 30000 }); } catch {}
          this.refreshBots(cx);
        });
      })));
  }

  orderedSpaces() {
    const sp = spaces(), ps = panes();
    const hideBots = this.config?.spaces_working?.hide_bot_spaces !== false && this.config?.sidebar_flow?.show_bots !== false;
    const ready = w => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp
      .map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }))
      .filter(r => this.shown.has(r.w.id) && !(hideBots && this.botSpaceIds.has(r.w.id)));
    const mains = new Set(list.filter(r => r.g && !r.g.linked).map(r => r.g.repo));
    const nested = r => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set();
    for (const r of list) {
      if (nested(r)) continue;
      const top = { ...r, tree: null, kids: 0 };
      out.push(top);
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter(k => nested(k) && k.g.repo === r.g.repo);
      top.kids = kids.length;
      if (this.foldedRepos.has(r.g.repo)) continue;
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    return out;
  }

  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const same = a => a.toLowerCase() === name.toLowerCase();
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const tail = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_1().min_w(0).gap(4).justify_end().items_center().text_size(11).text_color(t.dim)
      .when(Boolean(tail), el => el.child(div().min_w(0).truncate().child(tail)))
      .when(g.ahead > 0, el => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, el => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  spaceRow({ w, i, g, tree, kids = 0 }, counts, t, collapsed) {
    const count = counts.get(w.id) ?? 0;
    const badgeLabel = `${w.name}: ${count} working agent${count === 1 ? "" : "s"}`;
    if (collapsed) {
      return h_flex().id(`flow-space-${w.id}`).h(30).flex_none().items_center().justify_center().gap(2)
        .tooltip(w.name).role("button").accessibility_label(w.name)
        .when(w.active, el => el.bg(t.raised)).hover(el => el.bg(t.hover))
        .on_click(() => run("space.select", { id: w.id }))
        .on_mouse_down("right", () => this.spaceMenu(w))
        .child(workingBadge(`flow-space-working-${w.id}`, badgeLabel, count, t));
    }
    const folded = kids > 0 && this.foldedRepos.has(g.repo);
    const foldId = `flow-space-fold-${w.id}`;
    const lit = this.hot === foldId ? t.foreground : t.dim;
    return v_flex()
      .relative().id(`flow-space-${w.id}`).px(8).h(30).flex_none().justify_center().rounded(8)
      .role("button").accessibility_label(w.name)
      .when(w.active, el => el.bg(t.selected))
      .when(!w.active, el => el.hover(s => s.bg(t.hover)))
      .when(this.pressedSpace === i && this.overSpace !== i, el => el.opacity(0.5))
      .when(this.pressedSpace !== null && this.overSpace === i && this.pressedSpace !== i, el => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(this.pressedSpace < i, line => line.bottom(0))
          .when(this.pressedSpace > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => { this.pressedSpace = i; this.overSpace = i; })
      .on_mouse_move((_e, cx) => {
        const source = spaces()[this.pressedSpace];
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? i : null;
        if (this.pressedSpace !== null && this.overSpace !== over) {
          this.overSpace = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressedSpace;
        const over = this.overSpace;
        this.pressedSpace = null;
        this.overSpace = null;
        if (from !== null && over === i && from !== i) run("space.move", { id: spaces()[from].id, index: i + 1 });
        else if (from === i) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.spaceMenu(w))
      .when(tree === "├─", el => el.child(div().absolute().left(16.25).top(0).bottom(0).w(1.5).bg(t.input)))
      .when(Boolean(tree), el => el.child(div().absolute().left(16.25).top(-4).h(19).w(9.75).border_l(1.5).border_b(1.5).rounded_bl(6).border_color(t.input)))
      .child(
        h_flex().w_full().min_w(0).gap(8).items_center()
          .when(Boolean(tree), el => el.pl(20))
          .child(workingBadge(`flow-space-working-${w.id}`, badgeLabel, count, t))
          .child(div().min_w(0).max_w(150).truncate().text_color(t.foreground).child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .when(kids > 0, el => el.child(
            div().id(foldId).h(20).min_w(20).px(4).gap(3).flex_none().flex().items_center().justify_center().rounded(4)
              .text_size(11).text_color(lit)
              .role("button").accessibility_label(folded ? "Expand worktrees" : "Collapse worktrees")
              .on_hover((over, cx) => {
                if (over) this.hot = foldId;
                else if (this.hot === foldId) this.hot = null;
                cx.notify();
              })
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { cx.stop_propagation(); this.toggleRepo(g.repo, cx); })
              .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none().text_color(lit))
              .when(folded, el => el.child(String(kids))),
          )),
      );
  }

  botRow(bot, i, sp, counts, now, t, collapsed) {
    const space = resolveBotSpace(bot, sp);
    const count = space ? (counts.get(space.id) ?? 0) : 0;
    const active = Boolean(space?.active);
    const unread = Boolean(bot.unread);
    const age = botRelativeTime(bot, count, now);
    const summary = collapsed ? null : botSummaryLine(bot);
    const nameColor = (unread || count > 0 || active) ? t.foreground : t.muted;
    const badgeLabel = `${bot.name}: ${count} working agent${count === 1 ? "" : "s"}`;

    if (collapsed) {
      return h_flex().id(`flow-bot-${bot.name}`).h(30).flex_none().items_center().justify_center().gap(2)
        .tooltip(botTooltip(bot, count)).role("button").accessibility_label(bot.name)
        .when(active, el => el.bg(t.raised)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.openBot(bot, sp, cx))
        .on_mouse_down("right", () => this.botMenu(bot))
        .child(workingBadge(`flow-bot-working-${bot.name}`, badgeLabel, count, t))
        .when(unread, el => el.child(unreadDot(`flow-bot-unread-${bot.name}`, t)));
    }

    return v_flex()
      .relative().id(`flow-bot-${bot.name}`).px(8).py(summary ? 5 : 0).min_h(30).flex_none().justify_center().rounded(8)
      .role("button").accessibility_label(bot.name).tooltip(botTooltip(bot, count))
      .when(active, el => el.bg(t.selected))
      .when(!active, el => el.hover(s => s.bg(t.hover)))
      .when(this.pressedBot === i && this.overBot !== i, el => el.opacity(0.5))
      .when(this.pressedBot !== null && this.overBot === i && this.pressedBot !== i, el => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(this.pressedBot < i, line => line.bottom(0))
          .when(this.pressedBot > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => { this.pressedBot = i; this.overBot = i; })
      .on_mouse_move((_e, cx) => {
        if (this.pressedBot !== null && this.overBot !== i) {
          this.overBot = i;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressedBot;
        const over = this.overBot;
        this.pressedBot = null;
        this.overBot = null;
        if (from !== null && over === i && from !== i) this.reorderBots(from, i, cx);
        else if (from === i) this.openBot(bot, sp, cx);
        cx.notify();
      })
      .on_mouse_down("right", () => this.botMenu(bot))
      .child(
        h_flex().w_full().min_w(0).gap(8).items_center()
          .child(workingBadge(`flow-bot-working-${bot.name}`, badgeLabel, count, t))
          .child(
            div().flex_1().min_w(0).truncate().text_color(nameColor)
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
      .id(`flow-report-${report.id}`)
      .h(28).px(8).gap(8).flex_none().items_center().rounded(8)
      .role("button").accessibility_label(report.title)
      .tooltip(report.root_label ? `${report.title} · ${report.root_label}` : report.title)
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => {
        if (!target) return;
        cx.spawn(async () => {
          await openExternalTarget(target, exec, window()?.platform ?? "linux");
        });
      })
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(report.title))
      .when(Boolean(report.age), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(report.age)));
  }

  renderTopBar(t, collapsed) {
    const mac = window()?.platform === "macos" && !window()?.fullscreen;
    return h_flex()
      .id("flow-top-bar")
      .h(32).w_full().flex_none().bg(t.chrome)
      .pl(collapsed ? 6 : (mac ? 76 : 12)).pr(8)
      .items_center().justify_end()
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
      .id("flow-footer")
      .h(32).w_full().flex_none().bg(t.chrome)
      .border_t(1).border_color(t.border)
      .px(collapsed ? 4 : 8).gap(6).items_center()
      .justify_between()
      .child(
        div().id("flow-settings").relative().size(26).flex_none().flex().items_center().justify_center().rounded(6)
          .role("button").accessibility_label("Settings").tooltip("Settings")
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("app.settings"))
          .child(svg("mods/workspace-chrome/settings.svg").size(14))
          .when(hasUpdate, el => el.child(div().absolute().top(4).right(4).size(6).rounded_full().bg(t.accent))),
      )
      .when(!collapsed && Boolean(alert), el => el.child(
        h_flex()
          .id(`flow-signal-${alert.kind}`)
          .h(20).px(7).gap(4).flex_none().items_center().rounded_full()
          .bg(t.blocked).text_color(t.background ?? t.foreground).text_size(11).font_medium()
          .tooltip(alert.detail)
          .accessibility_label(`${alert.label}: ${alert.detail}`)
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
      this.pollAgentScreens(cx);
      this.checkNewSpaces(cx);
      this.refreshReports(cx);
      this.refreshSignals(cx, false);
    }

    const sp = spaces();
    const counts = workingCountsBySpace(sp, agents(), terminals(), this.agentScreens, Date.now());
    const now = Date.now();
    const spaceRows = this.orderedSpaces();
    const showBots = shouldShowBotsSection(this.config, this.bots);
    const showReports = !collapsed && shouldShowReportsSection(this.config, this.reportsState);

    const plusButton = (id, label, onClick) => div()
      .id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6)
      .role("button").accessibility_label(label)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(svg("mods/workspace-chrome/plus.svg").size(13));

    return v_flex()
      .id("sidebar-flow-root")
      .size_full().min_h(0).bg(t.chrome).text_size(13)
      .when(Boolean(props()?.showTop), el => el.child(this.renderTopBar(t, collapsed)))
      .child(
        v_flex()
          .id("sidebar-flow-scroll")
          .flex_1().min_h(0).overflow_y_scroll()
          .on_mouse_up("left", (_e, cx) => {
            this.pressedSpace = null;
            this.overSpace = null;
            this.pressedBot = null;
            this.overBot = null;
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
