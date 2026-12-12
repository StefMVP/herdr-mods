// Derived from the shipped agents mod in herdrdev/herdr-app (Apache-2.0).
// Collapsible agents panel in grouped or priority views; a parent reads with its sub-agents.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, focused, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, layout, checking } from "herdr";
import { namer } from "./name.js";
import { kidStatus, ownStatus, subAgents, treeStatus } from "./tree.js";

const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

export default class Agents extends View {
  init() {
    if (props()?.sortMenu) return;
    this.collapsed = localStorage.getItem("agents.collapsed") !== "false";
    this.folded = JSON.parse(localStorage.getItem("folded") ?? "{}");
    this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}");
    if (!checking() && shared("agents.pins") == null && localStorage.getItem("pins")) {
      setShared("agents.pins", JSON.parse(localStorage.getItem("pins")));
    }
  }

  toggleCollapsed(cx) {
    this.collapsed = !this.collapsed;
    localStorage.setItem("agents.collapsed", this.collapsed ? "true" : "false");
    if (!checking()) {
      try {
        run("layout.resize", this.collapsed ? { id: "agents", px: 32 } : { id: "agents", weight: 1 });
      } catch (_) {}
    }
    cx.notify();
  }

  get pins() {
    return shared("agents.pins") ?? [];
  }

  isFolded(id, initial = true) {
    return this.folded[id] ?? initial;
  }

  toggleFold(id, cx, initial = true) {
    this.folded[id] = !this.isFolded(id, initial);
    localStorage.setItem("folded", JSON.stringify(this.folded));
    cx.notify();
  }

  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) {
      if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    }
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  setPins(pins) {
    if (!checking()) setShared("agents.pins", pins);
  }

  prune(all) {
    const machine = (addr) => (addr.includes("/") ? addr.split("/")[0] : "");
    const heard = new Set(all.map((k) => machine(k.address)));
    const live = new Set(all.filter((k) => k.state === "live").map((k) => k.address));
    const kept = this.pins.filter((p) => !heard.has(machine(p)) || live.has(p));
    if (kept.length !== this.pins.length) this.setPins(kept);
    const ended = Object.keys(this.folded).filter((k) => !/^(sp-|sec-|pinned$)/.test(k) && heard.has(machine(k)) && !live.has(k));
    for (const k of ended) delete this.folded[k];
    if (ended.length) localStorage.setItem("folded", JSON.stringify(this.folded));
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  hold(list) {
    const cur = list.find((a) => a.focused);
    const same = cur && cur.address === this.held?.address;
    if (!same || cur.status !== "idle") this.held = cur ? { address: cur.address, rank: RANK[cur.status] ?? 0 } : null;
  }

  word(a) {
    const sawDone = a.address === this.held?.address && this.held.rank === RANK.done && a.status === "idle";
    return sawDone ? "done" : a.status;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(4)
      .bg(t.popover)
      .text_size(13)
      .child(div().px(8).pt(4).pb(8).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(30)
        .px(8)
        .gap(8)
        .rounded(8)
        .items_center()
        .text_color(t.foreground)
        .when(s.id === on, el => el.bg(t.selected))
        .when(s.id !== on, el => el.hover(st => st.bg(t.hover)))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, depth: lead.length + 1, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, shown) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    const name = k.name || k.template || k.program?.name || k.address;
    return h_flex()
      .id(`sub-${k.address}`)
      .relative()
      .pl(8 + s.depth * 20)
      .pr(8)
      .rounded(8)
      .h(30)
      .flex_none()
      .items_center()
      .gap(8)
      .text_size(13)
      .role("button").accessibility_label(name)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, el => el.hover(st => st.bg(t.hover)))
      .on_click(() => this.peek(k.address))
      .children(s.lines.flatMap((l, j) => [
        l === "│" || l === "├" ? div().absolute().left(16.25 + 20 * j).top(0).bottom(0).w(1.5).bg(t.input) : null,
        l === "├" || l === "└" ? div().absolute().left(16.25 + 20 * j).top(-4).h(19).w(9.75).border_l(1.5).border_b(1.5).rounded_bl(6).border_color(t.input) : null,
      ].filter(Boolean)))
      .child(h_flex().size(18).flex_none().items_center().justify_center()
        .when(Boolean(pic), el => el.child(pic)))
      .child(h_flex().flex_1().min_w(0).overflow_hidden()
        .child(div().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child(name)))
      .child(this.status(t, { status: st }).id(`sub-status-${k.address}`));
  }

  status(t, a, note = "") {
    const color = t[a.status] ?? t.dim;
    let mark;
    if (a.status === "working") mark = svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    else if (a.status === "blocked") mark = div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(11).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    else if (a.status === "idle") mark = div().size(7).mx(3.5).flex_none().rounded_full().border(1.5).border_color(t.idle ?? t.dim);
    else mark = div().size(7).mx(3.5).flex_none().rounded_full().bg(a.status === "done" ? color : t.dim + "00");
    const label = (SECTION[RANK[a.status]] ?? "Unknown") + note;
    return h_flex().size(20).flex_none().items_center().justify_end()
      .role("status").accessibility_label(label).child(mark);
  }

  render() {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    const sort = sortOf();
    let list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    this.hold(list);
    const byPriority = sort.id === "priority";
    const under = subAgents(list, all);
    const kidsOf = new Map(list.map((a) => [a.address, under(a.address)]));
    const own = (a) => ownStatus(a.status, a.address, all);
    const shownStatus = (a) => treeStatus(own(a), kidsOf.get(a.address));
    const urgency = new Map(list.map((a) => [a.address, RANK[treeStatus(ownStatus(this.word(a), a.address, all), kidsOf.get(a.address))] ?? 0]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    this.prune(all);
    const pinned = this.pins.map((p) => list.find((a) => a.address === p)).filter(Boolean);
    const rest = list.filter((a) => !this.pins.includes(a.address));
    list = [...pinned, ...rest];
    const find = (n) => n?.id === "sidebar-lists" ? n : (n?.children ?? []).map(find).find(Boolean);
    if (!checking() && find(layout())?.active !== "inbox") setAgentOrder(list.map((a) => a.address));

    const withKids = (a, i) => {
      const subs = this.tree(all, a.address);
      const r = row(a, i, subs);
      if (!this.isFolded(a.address)) return [r, ...subs.map((s) => this.subRow(t, s, shown))];
      const stuck = subs.filter((s) => kidStatus(s.t, this.listed) === "blocked");
      return [r, ...stuck.map((s, j) => this.subRow(t, { t: s.t, depth: 1, lines: [j === stuck.length - 1 ? "└" : "├"] }, shown))];
    };

    const glow = (id) => (on, cx) => {
      if (on) this.hot = id;
      else if (this.hot === id) this.hot = null;
      cx.notify();
    };
    const lit = (id) => (this.hot === id ? t.foreground : t.dim);
    const fold = (a, subs) => {
      const open = !this.isFolded(a.address), id = `fold-${a.address}`;
      return div()
        .id(id)
        .h(20).min_w(20).flex_none()
        .px(4)
        .gap(3)
        .flex()
        .items_center()
        .justify_center()
        .rounded(4)
        .text_size(11)
        .role("button").accessibility_label(open ? "Collapse sub-agents" : "Expand sub-agents")
        .text_color(lit(id))
        .on_hover(glow(id))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.toggleFold(a.address, cx);
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none().text_color(lit(id)))
        .when(!open, (el) => el.child(String(subs.length)));
    };

    const label = namer();
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, _i, subs = []) => {
      const pic = icon(a.program, 16, t.foreground);
      const more = detail.get(a.address);
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      const st = shownStatus(a);
      const idle = st === "idle" && !a.focused;
      const isPinned = this.pins.includes(a.address);
      const pin = div().id(`pin-${a.address}`).role("button")
        .size(20).flex_none().flex().items_center().justify_center()
        .rounded(4)
        .accessibility_label(isPinned ? "Unpin" : "Pin")
        .on_hover(glow(`pin-${a.address}`))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.hovered = this.hot = null;
          this.setPins(isPinned ? this.pins.filter((p) => p !== a.address) : [...this.pins, a.address]);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(14).flex_none().text_color(lit(`pin-${a.address}`)));
      const full = byPriority || isPinned;
      const name = full ? more ?? (a.space_name || label(a)) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      const where = full && more && a.space_name && a.space_name !== more ? a.space_name : null;
      const fromKid = st !== own(a);
      const when = this.since(a);
      return h_flex()
        .id(`ag-${a.address}`)
        .relative()
        .w_full().min_w(0)
        .px(8)
        .h(30)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(8)
        .when(a.focused, (el) => el.bg(t.selected))
        .role("button").accessibility_label(label(a) || a.program?.name || a.address)
        .when(!a.focused, el => el.hover(s => s.bg(t.hover)))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("agent.focus", { terminal: a.address }))
        .child(h_flex().id(`agent-fold-${a.address}`).size(18).flex_none().items_center().justify_center()
          .when(subs.length > 0, el => el.accessibility_label(this.isFolded(a.address) ? "Expand sub-agents" : "Collapse sub-agents").on_click((_e, cx) => {
            cx.stop_propagation();
            this.toggleFold(a.address, cx);
          })).when(Boolean(pic), el => el.child(pic)))
        .child(h_flex().flex_1().min_w(0).gap(8).items_center()
          .child(div().min_w(0).truncate().text_color(idle ? t.muted : t.foreground).child(name))
          .when(Boolean(where), el => el.child(div().flex_1().flex_shrink(1000).min_w(0).truncate().text_size(12).text_color(t.dim).child(where))))
        .when(Boolean(machine), el => el.child(div().text_size(11).text_color(t.dim).child(machine)))
        .child(h_flex().id(`controls-${a.address}`).flex_none().items_center().gap(4)
          .when(subs.length > 0, el => el.child(fold(a, subs)))
          .child(this.hovered === a.address ? pin
            : h_flex().id(`when-${a.address}`).min_w(20).flex_none().justify_end().text_size(11).text_color(t.dim).when(Boolean(when), el => el.child(duration(now - when))))
          .child(this.status(t, { status: st }, fromKid ? " (sub-agent)" : "").id(`status-${a.address}`)));
    };

    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    const header = (g, i) => {
      const initial = g.id === "sec-1";
      const open = !this.isFolded(g.id, initial);
      const top = g.members.map(shownStatus).reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .when(i > 0, (el) => el.pt(8))
        .h(i > 0 ? 30 : 22)
        .flex_none()
        .gap(4)
        .items_center()
        .text_size(11)
        .font_medium()
        .on_click((_e, cx) => this.toggleFold(g.id, cx, initial))
        .child(div().min_w(0).truncate().text_color(g.status ? t[g.status] : t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top })))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(12).flex_none().text_color(t.dim)));
    };
    const rows = groups.flatMap((g, i) => [header(g, i), ...(this.isFolded(g.id, g.id === "sec-1") ? [] : g.members.flatMap(withKids))]);

    return v_flex()
      .id("agents-collapsible-root")
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .child(
        h_flex()
          .id("agents-heading")
          .pl(16).pr(10)
          .h(31)
          .flex_none()
          .gap(6)
          .items_center()
          .role("button")
          .accessibility_label(this.collapsed ? "Expand agents" : "Collapse agents")
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.toggleCollapsed(cx))
          .child(div().text_size(12).font_medium().text_color(t.muted).child("Agents"))
          .when(list.length > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(list.length))))
          .child(div().flex_1())
          .when(!this.collapsed, (el) => el.child(
            div()
              .id("ag-sort")
              .size(26).flex_none().flex().items_center().justify_center().rounded(6)
              .role("button").accessibility_label("Sort agents")
              .text_size(11)
              .text_color(t.dim)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation();
                openOverlay({ mod: "agents-collapsible", kind: "popup", width: 200, height: 140, props: { sortMenu: true } });
              })
              .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
          ))
          .child(svg(`mods/workspace-chrome/chevron-${this.collapsed ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim)),
      )
      .when(!this.collapsed && list.length === 0, (el) =>
        el.child(div().px(16).text_size(12).text_color(t.dim).child("No agent status yet. Agents appear here when they report status.")),
      )
      .when(!this.collapsed, (el) => el.child(v_flex().id("ag-list").flex_1().min_h(0).px(8).overflow_y_scroll().children(rows)));
  }
}
