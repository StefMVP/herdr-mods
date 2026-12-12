import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  appHome, checking, props, spaces, home, knownAgents, pickFolder,
  exec, readTextFile, shared, setShared, run, closeOverlay, theme,
} from "herdr";
import { expandHome, loadRuntimeConfig, parseRuntimeConfig } from "./runtime-config.js";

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
      installed: true,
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
      installed: true,
    }));
}

export function resolveQuickFolders(config, userHome) {
  const configured = config?.space_create?.quick_folders ?? [];
  return configured
    .filter(f => f && typeof f.label === "string" && typeof f.path === "string")
    .map(f => ({
      label: f.label,
      path: userHome ? expandHome(f.path, userHome) : f.path,
    }))
    .filter(f => Boolean(f.path));
}

export function resolveDefaultAgent(config, clients) {
  const preferred = config?.space_create?.default_agent ?? "";
  if (!Array.isArray(clients) || clients.length === 0) return preferred;
  const hit = clients.find(c =>
    c.key === preferred || c.argv?.[0] === preferred || (c.aliases ?? []).includes(preferred));
  return hit ? hit.key : clients[0].key;
}

export default class CreateSpace extends View {
  init(_props, cx) {
    this.config = parseRuntimeConfig(null);
    this.machine = props()?.machine ?? spaces().find(s => s.active)?.machine ?? "";
    this.phase = "ready"; // "ready" | "picking" | "submitting" | "error" | "closed"
    this.error = null;
    this.clients = [];
    this.selected = this.config.space_create.default_agent;
    this.userHome = this.machine ? null : home();
    const initialFolders = resolveQuickFolders(this.config, this.userHome);
    const defaultFolder = initialFolders[0]?.path ?? (this.userHome ? `${this.userHome}/Work` : "");
    this.name = InputState.new({ value: "" });
    this.folder = InputState.new({ value: defaultFolder });
    this.handle = cx.focus_handle();
    this.nameFocused = true;
    this.name.on("focus", (_e, cx) => { this.nameFocused = true; cx.notify(); });
    this.name.on("blur", (_e, cx) => { this.nameFocused = false; cx.notify(); });
    for (const input of [this.name, this.folder]) {
      input.on("change", (_e, cx) => cx.notify());
      input.on("submit", (_e, cx) => this.create(cx));
    }
    this.recents = [...new Set([
      ...(shared(RECENTS)?.[this.machine] ?? []),
      ...spaces().filter(s => (s.machine ?? "") === this.machine).map(s => s.folder).filter(Boolean),
    ])].slice(0, 5);

    if (checking()) return;

    this.name.focus();
    cx.timer.after(100, () => { if (this.phase !== "closed") this.name.focus(); });
    cx.spawn(async cx => {
      try {
        this.config = await loadRuntimeConfig(readTextFile, appHome());
        if (this.machine) {
          const result = await exec("sh", ["-c", 'printf "%s\\n" "$HOME"'], { on: this.machine });
          if (result.code !== 0) throw new Error("Could not read the machine's home folder.");
          const remoteHome = result.stdout.trim();
          if (!remoteHome.startsWith("/")) throw new Error("Could not read the machine's home folder.");
          this.userHome = remoteHome;
        }
        const quick = resolveQuickFolders(this.config, this.userHome);
        if (this.phase !== "closed" && !this.folder.value() && quick[0]?.path) {
          this.folder.set_value(quick[0].path);
        }

        let list = [];
        try {
          const fleetRes = await exec(
            "fleet",
            ["clients", "--json"],
            this.machine ? { on: this.machine, timeout: 5000 } : { timeout: 5000 },
          );
          if (fleetRes.code === 0 && fleetRes.stdout.trim()) {
            list = clientsFromFleet(JSON.parse(fleetRes.stdout));
          }
        } catch {}
        if (list.length === 0) {
          list = clientsFromKnownAgents(await knownAgents({ on: this.machine || null }));
        }
        if (this.phase !== "closed") {
          this.clients = list;
          this.selected = resolveDefaultAgent(this.config, list);
        }
      } catch (error) {
        if (this.phase !== "closed") {
          this.phase = "error";
          this.error = String(error.message ?? error);
        }
      }
      if (this.phase !== "closed") cx.notify();
    });
  }

  close() { this.phase = "closed"; }
  cancel() { this.phase = "closed"; closeOverlay(props().overlay); }

  chooseFolder(folder, cx) {
    this.folder.set_value(folder);
    cx.notify();
  }

  browse(cx) {
    if (this.machine || this.phase === "picking" || this.phase === "submitting" || this.phase === "closed") return;
    this.phase = "picking";
    cx.notify();
    cx.spawn(async cx => {
      try {
        const folder = await pickFolder({ prompt: "Use folder" });
        if (folder && this.phase !== "closed") this.folder.set_value(folder);
        if (this.phase !== "closed") this.phase = "ready";
      } catch (error) {
        if (this.phase !== "closed") {
          this.phase = "error";
          this.error = String(error.message ?? error);
        }
      }
      if (this.phase !== "closed") cx.notify();
    });
  }

  chosen() { return this.clients.find(a => a.key === this.selected && a.installed); }

  canCreate() {
    return (this.phase === "ready" || this.phase === "error") && !!this.chosen() && !!this.folder.value().trim();
  }

  create(cx) {
    if (!this.canCreate()) return;
    this.phase = "submitting";
    this.error = null;
    const folder = this.folder.value().trim();
    try {
      run("space.new", { name: this.name.value().trim(), machine: this.machine, folder, argv: this.chosen().argv });
    } catch (error) {
      this.phase = "error";
      this.error = String(error.message ?? error);
      cx.notify();
      return;
    }
    setShared(RECENTS, { ...shared(RECENTS), [this.machine]: [folder, ...this.recents.filter(f => f !== folder)].slice(0, 5) });
    this.cancel();
  }

  button(id, label, action, selected = false, enabled = true) {
    const t = theme();
    return h_flex().id(id).h(30).px(10).items_center().justify_center().rounded(7)
      .border_1().border_color(selected ? t.accent : t.input)
      .bg(selected ? t.selected : t.raised).text_color(enabled ? t.foreground : t.dim)
      .text_size(12).when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { if (enabled) action(cx); }).child(label);
  }

  render() {
    const t = theme();
    const quickFolders = resolveQuickFolders(this.config, this.userHome);
    const input = state => Input.new(state).h(34).px(10).rounded(7).border_1().border_color(state === this.name && this.nameFocused ? t.accent : t.input)
      .bg(t.background).text_size(13).text_color(t.foreground);
    const label = text => div().pt(12).pb(6).text_size(11.5).text_color(t.muted).child(text);
    return v_flex().id("space-create").track_focus(this.handle).w_full().p(16).bg(t.popover).text_color(t.foreground)
      .on_key_down((event, cx) => {
        if (event.key === "escape") { this.cancel(); cx.stop_propagation(); }
      })
      .child(div().text_size(15).font_semibold().child(this.machine ? `New space on ${this.machine}` : "New space"))
      .child(label("Name")).child(input(this.name))
      .child(label("Agent"))
      .child(h_flex().gap(6).children(this.clients.map(client => this.button(
        `agent-${client.key}`,
        client.label,
        cx => { this.selected = client.key; cx.notify(); },
        this.selected === client.key,
        client.installed,
      ))))
      .child(label("Folder"))
      .child(h_flex().gap(6).child(div().flex_1().child(input(this.folder)))
        .when(!this.machine, el => el.child(this.button("folder-browse", "Browse", cx => this.browse(cx), false, this.phase !== "picking"))))
      .when(quickFolders.length > 0, el => el.child(h_flex().pt(6).gap(6).children(
        quickFolders.map((qf, idx) => this.button(
          `folder-quick-${idx}`,
          qf.label,
          cx => this.chooseFolder(qf.path, cx),
          false,
          Boolean(this.userHome || qf.path.startsWith("/")),
        )),
      )))
      .when(this.recents.length > 0, el => el.child(label("Recent folders"))
        .child(v_flex().gap(2).children(this.recents.map((folder, index) => div().id(`folder-recent-${index}`)
          .h(24).px(6).rounded(5).text_size(12).text_color(t.muted).truncate().cursor_pointer()
          .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.chooseFolder(folder, cx)).child(folder)))))
      .when(this.phase === "error" && Boolean(this.error), el => el.child(div().pt(8).text_size(12).text_color(t.blocked).child(this.error)))
      .when(this.phase !== "error" && !this.chosen(), el => el.child(div().pt(8).text_size(12).text_color(t.muted)
        .child(this.clients.length ? "Selected agent is not installed on this machine." : "Checking installed agents…")))
      .child(h_flex().pt(14).gap(8).justify_end()
        .child(this.button("space-cancel", "Cancel", () => this.cancel()))
        .child(this.button("space-create-save", "Create space", cx => this.create(cx), true, this.canCreate())));
  }
}
