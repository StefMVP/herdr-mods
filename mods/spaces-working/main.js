// Derived from the shipped spaces mod in herdrdev/herdr-app (Apache-2.0).
// Workspace spaces: working agent counts, worktrees under their checkout,
// grouped by machine when more than one is known.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  appHome, spaces, machines, panes, agents, terminals, terminalRows,
  run, openOverlay, exec, hc, theme, watchFolder, window, layout,
  readTextFile, home, shared, setShared, checking,
} from "herdr";

import { ActivityScreens, SCREEN_INTERVAL, SCREEN_MAX_AGE, countBySpace, workingUnits } from "./activity.js";
import { desktopThread, screenTarget, SCREEN_KEY } from "./desktop-activity.js";
import { expandHome, loadRuntimeConfig, parseRuntimeConfig } from "./runtime-config.js";

const TERMINAL_TAIL_ROWS = 40;
const FALLBACK = 60000;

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

export async function readScreen(address, mode = "in_process_then_hc", terminalRowsFn = terminalRows, hcFn = hc) {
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

const ACTIVE_OBSERVATIONS = new Set(["working", "working-composer", "waiting", "waiting-composer", "blocked"]);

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

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

export function workingCounts(sp, listed, all, screens) {
  const shown = new Map(listed.map(a => [a.address, a]));
  const map = new Map(all.map(t => [t.address, t]));
  for (const a of listed) if (!map.has(a.address)) map.set(a.address, { ...a, state: "live" });
  const now = Date.now();
  return countBySpace(sp, [...map.values()].map(t => {
    const a = shown.get(t.address);
    const target = screenTarget(t);
    const thread = desktopThread(t, a?.status, screens.get(target, now), !!a);
    return {
      address: t.address, parent: t.parent, paneSpace: a?.space,
      labelSpace: t.labels?.["herdr.space"] ?? t.labels?.["herdr.task.space"] ?? t.labels?.["herdr.lead.space"],
      units: workingUnits(thread),
    };
  }));
}

function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();

export default class Spaces extends View {
  init(_props, cx) {
    this.config = parseRuntimeConfig(null);
    this.git = {};
    this.checked = {};
    this.unsure = new Set();
    this.pending = new Set();
    this.busy = {};
    this.ready = {};
    this.at = {};
    this.watching = new Set();
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.machines = [];
    this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
    for (const state of Object.values(this.reconnecting)) state.busy = false;
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    this.foldedRepos = new Set(JSON.parse(localStorage.getItem("repos.folded") ?? "[]"));
    this.botSpaceIds = new Set();
    this.pausedWhileHidden = false;
    this.agentScreens = new ActivityScreens();

    if (checking()) return;

    if (shared(SCREEN_KEY) != null) setShared(SCREEN_KEY, {});
    cx.spawn(async cx => {
      this.config = await loadRuntimeConfig(readTextFile, appHome());
      this.watchBotSpaces(cx);
      this.pollAgentScreens(cx);
      cx.notify();
    });
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    cx.timer.every(SCREEN_INTERVAL, cx => this.pollAgentScreens(cx));
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  pollAgentScreens(cx) {
    if (checking()) return;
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
          cx.notify();
        },
        Date.now,
      );
      publish(true);
    });
  }

  newSpace(args = {}) {
    openOverlay({
      mod: "space-create", kind: "dialog", width: 480,
      props: { machine: args.machine ?? spaces().find(s => s.active)?.machine ?? "" },
    });
  }

  checkNew(cx) {
    if (checking()) return;
    if (window()?.visible === false) {
      this.pausedWhileHidden = true;
      return;
    }
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id))) cx.notify();
  }

  due(now, sp, ps) {
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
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
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    if (checking() || window()?.visible === false) return;
    cx.spawn(async cx => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary);
      } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const batch = [...this.pending];
        this.pending.clear();
        for (const key of batch) await this.check(key, cx);
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map((g) => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  async check(key, cx) {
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
      if (!on) this.watch(repo, cx);
    } catch {
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
        }
      } catch { this.watching.delete(repo); }
    });
  }

  menu(w) {
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  watchBotSpaces(cx) {
    if (checking() || this.watchingBotSpaces) return;
    this.watchingBotSpaces = true;
    const dir = expandHome(this.config?.bots?.state_dir ?? "~/.local/share/herdr-bots", home());
    const path = `${dir}/state.json`;
    const refresh = async cx => {
      try {
        const text = await readTextFile(path);
        const ids = JSON.parse(text ?? "null")?.bot_space_ids;
        const next = new Set(Array.isArray(ids) ? ids : []);
        if (next.size === this.botSpaceIds.size && [...next].every(id => this.botSpaceIds.has(id))) return;
        this.botSpaceIds = next;
        cx.notify();
      } catch {
        // Keep the last valid state if a read fails.
      }
    };
    cx.spawn(async cx => {
      await refresh(cx);
      try {
        for (;;) {
          const changes = await watchFolder(dir);
          if (!changes.length) return;
          if (changes.includes(path) || changes.includes(dir)) await refresh(cx);
        }
      } catch {
        cx.timer.every(15000, cx => cx.spawn(refresh));
      }
    });
  }

  ordered() {
    const sp = spaces(), ps = panes();
    const hideBots = this.config?.spaces_working?.hide_bot_spaces !== false;
    const botSpaceIds = hideBots && find(layout(), "bots") ? this.botSpaceIds : null;
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }))
      .filter(r => this.shown.has(r.w.id) && !botSpaceIds?.has(r.w.id));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set();
    for (const r of list) {
      if (nested(r)) continue;
      const top = { ...r, tree: null, kids: 0 };
      out.push(top);
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      top.kids = kids.length;
      if (this.foldedRepos.has(r.g.repo)) continue;
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    return out;
  }

  toggleRepo(repo, cx) {
    this.foldedRepos.has(repo) ? this.foldedRepos.delete(repo) : this.foldedRepos.add(repo);
    localStorage.setItem("repos.folded", JSON.stringify([...this.foldedRepos]));
    cx.notify();
  }

  grouped(t, collapsed) {
    const rows = this.ordered();
    const draw = (r) => collapsed ? this.compact(r, t) : this.row(r, t);
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const l = machines().find(k => k.name === m)?.layout;
      return l === "loading" || (!l && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => div().id(`machine-loading-${m ?? "local"}`).h(30).flex_none().px(8).text_size(13).text_color(t.dim).child("Loading…");
    if (!remote.length) return loading(null) && !rows.length ? [loadingRow(null)] : rows.map(draw);
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m, i) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const folded = this.folded.has(m);
      const head = h_flex().id(`machine-${m ?? "local"}`).when(i > 0, el => el.pt(8)).h(i > 0 ? 30 : 22).flex_none().px(collapsed ? 2 : 8).gap(4).items_center()
        .text_size(11).font_medium().text_color(t.dim)
        .tooltip(m ?? "This computer")
        .on_click((_e, cx) => {
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(14).flex_none())
        .when(!collapsed, el => el.child(div().flex_1().min_w(0).truncate().child(m ?? "This computer")))
        .when(!collapsed && !connected && !rebuilt, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
        .when(!collapsed && rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
          .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
          .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
            .hover(s => s.text_color(t.foreground))
            .role("button")
            .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
            .child(repair?.busy ? "Connecting…" : "Connect"))))
        .when(!collapsed && connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).size(20).flex_none().flex().items_center().justify_center().rounded(4)
          .role("button").accessibility_label("New space here").hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.newSpace({ machine: m ?? "" }); }).child(svg("mods/workspace-chrome/plus.svg").size(12))))
        .child(div().size(6).rounded_full().flex_none().bg(connected ? t.ansi2 : t.dim))
        .when(!collapsed, el => el.child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(12).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(30).flex_none().px(8).gap(8).items_center().rounded(8)
        .text_size(13).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => this.newSpace({ machine: m ?? "" }))
        .child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there");
      if (rebuilt) return [head];
      return [head, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : empty])];
    });
  }

  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const same = (a) => a.toLowerCase() === name.toLowerCase();
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const tail = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_1()
      .min_w(0)
      .gap(4)
      .justify_end()
      .items_center()
      .text_size(11)
      .text_color(t.dim)
      .when(Boolean(tail), (el) => el.child(div().min_w(0).truncate().child(tail)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  row({ w, i, g, tree, kids = 0 }, t) {
    const on = w.active;
    const folded = kids > 0 && this.foldedRepos.has(g.repo);
    const foldId = `space-fold-${w.id}`, lit = this.hot === foldId ? t.foreground : t.dim;
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(30)
      .flex_none()
      .justify_center()
      .rounded(8)
      .role("button")
      .accessibility_label(w.name)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === i && this.over !== i, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === i && this.pressed !== i, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(this.pressed < i, line => line.bottom(0))
          .when(this.pressed > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = i;
        this.over = i;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces()[this.pressed];
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? i : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === i && from !== i) run("space.move", { id: spaces()[from].id, index: i + 1 });
        else if (from === i) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .when(tree === "├─", el => el.child(div().absolute().left(16.25).top(0).bottom(0).w(1.5).bg(t.input)))
      .when(Boolean(tree), el => el.child(div().absolute().left(16.25).top(-4).h(19).w(9.75).border_l(1.5).border_b(1.5).rounded_bl(6).border_color(t.input)))
      .child(
        h_flex()
          .w_full().min_w(0)
          .gap(8)
          .items_center()
          .when(Boolean(tree), el => el.pl(20))
          .child(this.badge(w))
          .child(div().min_w(0).max_w(150).truncate().text_color(t.foreground).child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .when(kids > 0, el => el.child(div().id(foldId).h(20).min_w(20).px(4).gap(3).flex_none().flex().items_center().justify_center().rounded(4)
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
            .when(folded, el => el.child(String(kids))))),
      );
  }

  badge(w) {
    const count = this.working.get(w.id) ?? 0;
    const label = `${w.name}: ${count} working agent${count === 1 ? "" : "s"} (all tabs and descendants)`;
    return h_flex().id(`space-working-${w.id}`).min_w(24).h(20).px(3).rounded(5).flex_none().items_center().justify_center()
      .bg(count ? "#237a45" : "#62676f").text_size(12).font_bold().text_color("#ffffff")
      .tooltip(label).accessibility_label(label).child(String(count));
  }

  compact({ w }, t) {
    return h_flex().id(`space-${w.id}`).h(30).flex_none().items_center().justify_center().gap(2)
      .tooltip(w.name).role("button").accessibility_label(w.name)
      .when(w.active, el => el.bg(t.raised)).hover(el => el.bg(t.hover))
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", () => this.menu(w))
      .child(this.badge(w))
      .when(w.status === "blocked" || w.status === "done", el => el.child(div().text_size(8).text_color(t[w.status]).child("●")));
  }

  render(cx) {
    if (!checking() && this.pausedWhileHidden && window()?.visible !== false) {
      this.pausedWhileHidden = false;
      this.pollAgentScreens(cx);
      this.checkNew(cx);
    }
    const t = theme();
    const collapsed = narrow();
    this.working = workingCounts(spaces(), agents(), terminals(), this.agentScreens);
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().id("spaces-heading").h(32).flex_none().pl(collapsed ? 2 : 16).pr(collapsed ? 2 : 10).items_center().justify_between().text_size(12).font_medium().text_color(t.dim)
        .when(!collapsed, el => el.child(div().text_color(t.muted).child("Spaces")))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).role("button").accessibility_label("New space").hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => this.newSpace()).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().id("space-list").flex_1().min_h(0).overflow_y_scroll()
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
        .child(v_flex().id("space-content").w_full().flex_none().px(collapsed ? 2 : 8).pb(8)
          .children(this.grouped(t, collapsed))));
  }
}
