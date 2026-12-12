import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  appHome, props, spaces, home, knownAgents, pickFolder,
  exec, readTextFile, shared, closeOverlay, theme, checking,
} from "herdr";
import { loadRuntimeConfig, parseRuntimeConfig } from "./runtime-config.js";

const RECENTS = "space-create.folders";
const CLIENT_LABELS = {
  agy: "AG",
  antigravity: "AG",
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
};

const NOTIFY_POLICIES = [
  { key: "only_if_actionable", label: "Only if needed" },
  { key: "on_outcome", label: "On outcome" },
  { key: "always", label: "Always" },
];

export function clientsFromFleet(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const c of raw) {
    if (!c || !c.id || c.id.endsWith("-headless")) continue;
    if (c.enabled === false || c.installed === false) continue;
    const executable = c.executable || c.id;
    const argv = c.id === "agy" && c.default_model
      ? [executable, "--model", c.default_model]
      : [executable];
    out.push({
      key: c.id,
      aliases: Array.isArray(c.aliases) ? c.aliases : [],
      label: CLIENT_LABELS[c.id] ?? c.id,
      argv,
    });
  }
  return out;
}

export function clientsFromKnownAgents(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(a => a && a.key && a.installed !== false)
    .map(a => ({
      key: a.key,
      aliases: [a.key],
      label: CLIENT_LABELS[a.key] ?? a.name ?? a.key,
      argv: Array.isArray(a.run) && a.run.length ? a.run : [a.key],
    }));
}

export function matchAgentKey(cmd, clients) {
  if (!cmd || !Array.isArray(clients) || clients.length === 0) return clients?.[0]?.key ?? "";
  const hit = clients.find(c =>
    c.key === cmd || c.argv[0] === cmd || (c.aliases ?? []).includes(cmd));
  return hit ? hit.key : clients[0].key;
}

export function recentFolders(sharedFolders, spaceList) {
  return [...new Set([
    ...(sharedFolders?.[""] ?? []),
    ...(spaceList ?? []).filter(s => !s.machine).map(s => s.folder).filter(Boolean),
  ])].slice(0, 5);
}

export default class BotConfig extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.config = parseRuntimeConfig(null);
    this.cli = this.config.bots.cli;
    this.mode = p.mode === "edit" ? "edit" : "new";
    this.editName = p.name ?? "";
    this.userHome = home();
    this.work = `${this.userHome}/Work`;
    this.name = InputState.new({ value: this.editName, placeholder: "e.g. ops-monitor" });
    this.folder = InputState.new({ value: this.work, placeholder: `${this.work}/...` });
    this.schedule = InputState.new({ value: "", placeholder: "e.g. *-*-* 19:00:00 America/Chicago (optional)" });
    this.gate = InputState.new({ value: "", placeholder: "Optional no-AI gate command (exit 3 = silent)" });
    this.role = InputState.new({ value: "", placeholder: "Short instructions for this bot's ROLE.md" });
    this.clients = [];
    this.agentKey = "";
    this.pendingAgentCmd = null;
    this.recents = recentFolders(shared(RECENTS), spaces());
    this.warm = false;
    this.notifyPolicy = "only_if_actionable";
    this.existingTriggers = [];
    this.phase = "idle"; // "idle" | "loading" | "saving" | "error" | "closed"
    this.error = null;

    for (const input of [this.name, this.folder, this.schedule, this.gate, this.role]) {
      input.on("change", (_e, cx) => cx.notify());
    }
    if (checking()) return;

    this.phase = "loading";
    cx.spawn(async cx => {
      this.config = await loadRuntimeConfig(readTextFile, appHome());
      this.cli = this.config.bots.cli;
      await this.loadClients();
      if (this.mode === "edit" && this.editName) {
        await this.loadExisting();
      } else if (this.phase !== "closed") {
        this.name.focus();
      }
      if (this.phase === "loading") this.phase = "idle";
      if (this.phase !== "closed") cx.notify();
    });
  }

  async loadClients() {
    let list = [];
    try {
      const res = await exec("fleet", ["clients", "--json"], { timeout: 5000 });
      if (res.code === 0 && res.stdout.trim()) {
        list = clientsFromFleet(JSON.parse(res.stdout));
      }
    } catch (_) {}
    if (list.length === 0) {
      try {
        list = clientsFromKnownAgents(await knownAgents());
      } catch (_) {}
    }
    if (this.phase !== "closed") {
      this.clients = list;
      this.agentKey = matchAgentKey(this.pendingAgentCmd || this.agentKey, list);
    }
  }

  async loadExisting() {
    try {
      const res = await exec(this.cli, ["get", this.editName], { timeout: 5000 });
      if (res.code === 0 && res.stdout.trim()) {
        const cfg = JSON.parse(res.stdout);
        this.folder.set_value(cfg.cwd || this.work);
        this.warm = Boolean(cfg.warm);
        this.notifyPolicy = cfg.notify_policy || "only_if_actionable";
        const cmd = cfg.agent?.[0] || "";
        this.pendingAgentCmd = cmd;
        if (this.clients.length > 0) this.agentKey = matchAgentKey(cmd, this.clients);
        this.existingTriggers = Array.isArray(cfg.triggers) ? cfg.triggers : [];
        if (this.existingTriggers.length > 0) {
          this.schedule.set_value(this.existingTriggers[0].schedule || "");
          this.gate.set_value(this.existingTriggers[0].gate || "");
        }
        if (cfg.role_text) this.role.set_value(cfg.role_text.trim());
      }
    } catch (err) {
      if (this.phase !== "closed") {
        this.phase = "error";
        this.error = String(err.message ?? err);
      }
    }
  }

  close() {
    this.phase = "closed";
  }

  cancel() {
    this.phase = "closed";
    closeOverlay(props().overlay);
  }

  browse(cx) {
    cx.spawn(async cx => {
      try {
        const picked = await pickFolder({ prompt: "Choose bot folder" });
        if (picked && this.phase !== "closed") this.folder.set_value(picked);
      } catch (_) {}
      if (this.phase !== "closed") cx.notify();
    });
  }

  save(cx) {
    if (this.phase === "saving" || this.phase === "closed") return;
    const botName = (this.mode === "edit" ? this.editName : this.name.value()).trim();
    if (!botName) {
      this.phase = "error";
      this.error = "Bot name is required.";
      cx.notify();
      return;
    }
    const chosen = this.clients.find(a => a.key === this.agentKey) ?? this.clients[0];
    if (!chosen) {
      this.phase = "error";
      this.error = "No enabled agent client available.";
      cx.notify();
      return;
    }
    this.phase = "saving";
    this.error = null;
    cx.notify();
    const sched = this.schedule.value().trim();
    const gate = this.gate.value().trim();
    let triggers = [...this.existingTriggers];
    if (sched || gate) {
      if (triggers.length === 0) {
        triggers = [{ id: "scheduled", schedule: sched, gate, prompt: `Run scheduled check for ${botName} and finish with ${this.cli} finish ${botName} --quiet or --notify.` }];
      } else {
        triggers[0] = { ...triggers[0], schedule: sched, gate };
      }
    }
    const payload = {
      name: botName,
      cwd: this.folder.value().trim() || this.work,
      warm: this.warm,
      agent: chosen.argv,
      notify_policy: this.notifyPolicy,
      triggers,
      role_text: this.role.value().trim() || `# ${botName} Bot\n`,
    };
    cx.spawn(async cx => {
      try {
        const res = await exec(this.cli, ["save", JSON.stringify(payload)], { timeout: 10000 });
        if (res.code !== 0) throw new Error(res.stderr || res.stdout || "Save failed");
        this.cancel();
      } catch (err) {
        if (this.phase !== "closed") {
          this.phase = "error";
          this.error = String(err.message ?? err);
          cx.notify();
        }
      }
    });
  }

  btn(id, label, onClick, selected = false) {
    const t = theme();
    return h_flex().id(id).h(28).px(10).items_center().justify_center().rounded(6)
      .border_1().border_color(selected ? t.accent : t.input)
      .bg(selected ? t.selected : t.raised).text_color(t.foreground).text_size(12)
      .cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => onClick(cx))
      .child(label);
  }

  render() {
    const t = theme();
    const label = text => div().text_size(11).font_medium().text_color(t.muted).child(text);
    const field = state => Input.new(state).h(32).px(10).rounded(7).border_1().border_color(t.input)
      .bg(t.background).text_size(13).text_color(t.foreground);
    return v_flex().id("bot-config-root").w_full().p(16).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, _cx) => {
        if (e.key === "escape") this.cancel();
      })
      .child(div().text_size(15).font_semibold().child(this.mode === "edit" ? `Configure ${this.editName}` : "New Bot"))
      .when(this.mode === "new", el => el.child(
        v_flex().gap(4).child(label("Name")).child(field(this.name)),
      ))
      .child(
        v_flex().gap(6)
          .child(label("Folder"))
          .child(h_flex().gap(6)
            .child(div().flex_1().child(field(this.folder)))
            .child(this.btn("bc-work", "Work", cx => { this.folder.set_value(this.work); cx.notify(); }))
            .child(this.btn("bc-browse", "Browse…", cx => this.browse(cx))))
          .when(this.recents.length > 0, el => el.child(
            v_flex().gap(2).children(this.recents.map((folder, index) => div().id(`bc-recent-${index}`)
              .h(22).px(6).rounded(5).text_size(11.5).text_color(t.muted).truncate().cursor_pointer()
              .hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.folder.set_value(folder); cx.notify(); }).child(folder))),
          )),
      )
      .child(
        v_flex().gap(6)
          .child(label("Lead Agent"))
          .child(this.clients.length > 0
            ? h_flex().gap(6).children(this.clients.map(a =>
              this.btn(`bc-ag-${a.key}`, a.label, cx => { this.agentKey = a.key; cx.notify(); }, this.agentKey === a.key),
            ))
            : div().text_size(12).text_color(t.muted).child("Loading enabled agents…")),
      )
      .child(
        h_flex().gap(16)
          .child(v_flex().gap(6)
            .child(label("Session"))
            .child(h_flex().gap(6)
              .child(this.btn("bc-warm", "Warm", cx => { this.warm = true; cx.notify(); }, this.warm))
              .child(this.btn("bc-lazy", "On click", cx => { this.warm = false; cx.notify(); }, !this.warm))))
          .child(v_flex().gap(6)
            .child(label("Notify"))
            .child(h_flex().gap(6).children(NOTIFY_POLICIES.map(np =>
              this.btn(`bc-np-${np.key}`, np.label, cx => { this.notifyPolicy = np.key; cx.notify(); }, this.notifyPolicy === np.key),
            )))),
      )
      .child(
        v_flex().gap(4)
          .child(label("Primary Trigger Schedule (systemd OnCalendar, optional)"))
          .child(field(this.schedule)),
      )
      .child(
        v_flex().gap(4)
          .child(label("No-AI Gate Command (optional, exit 3 = silent)"))
          .child(field(this.gate)),
      )
      .child(
        v_flex().gap(4)
          .child(label("Role / Instructions (ROLE.md)"))
          .child(field(this.role)),
      )
      .when(this.phase === "error" && Boolean(this.error), el => el.child(div().text_size(12).text_color("#cf222e").child(this.error)))
      .child(
        h_flex().justify_end().gap(8).pt(4)
          .child(this.btn("bc-cancel", "Cancel", () => this.cancel()))
          .child(this.btn("bc-save", this.phase === "saving" ? "Saving…" : "Save", cx => this.save(cx), true)),
      );
  }
}
