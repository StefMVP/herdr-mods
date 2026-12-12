// Standalone Reports sidebar block using ReportProvider port and shared UI kit.
// Pauses polling while the window is hidden.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, exec, home, readTextFile, theme, window } from "herdr";
import { loadRuntimeConfig, parseRuntimeConfig } from "./runtime-config.js";
import { openExternalTarget, sectionHeading } from "./ui-kit.js";
import { loadReports, reportOpenTarget } from "./ports/reports-port.js";

const POLL_MS = 30_000;

export default class Reports extends View {
  init(_props, cx) {
    this.config = parseRuntimeConfig(null);
    this.state = { kind: "idle" };
    this.loading = false;
    this.alive = true;
    this.pausedWhileHidden = false;
    if (checking()) return;
    cx.spawn(async cx => {
      this.config = await loadRuntimeConfig(readTextFile, appHome());
      this.refresh(cx);
    });
    cx.timer.every(POLL_MS, cx => this.refresh(cx));
  }

  close() {
    this.alive = false;
  }

  refresh(cx) {
    if (this.loading || !this.alive) return;
    if (window()?.visible === false) {
      this.pausedWhileHidden = true;
      return;
    }
    this.loading = true;
    cx.spawn(async cx => {
      try {
        this.state = await loadReports(this.config, { execFn: exec, homeDir: home(), now: Date.now() });
      } catch {
        this.state = { kind: "empty" };
      }
      this.loading = false;
      if (this.alive) cx.notify();
    });
  }

  row(report, source, t) {
    const target = reportOpenTarget(report, this.config, source);
    return h_flex()
      .id(`report-${report.id}`)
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

  render(cx) {
    if (!checking() && this.pausedWhileHidden && window()?.visible !== false) {
      this.pausedWhileHidden = false;
      this.refresh(cx);
    }
    const t = theme();
    const items = this.state.kind === "ready" ? this.state.items : [];
    const source = this.state.kind === "ready" ? this.state.source : "http";
    return v_flex()
      .id("reports-root")
      .size_full().min_h(0).bg(t.chrome).border_t(1).border_color(t.border).text_size(13)
      .child(sectionHeading("reports-heading", "Reports", null, t))
      .child(
        v_flex().id("reports-list").flex_1().min_h(0).overflow_y_scroll().px(8).pb(6)
          .when(items.length === 0, el => el.child(div().px(8).text_size(12).text_color(t.dim).child("No recent reports.")))
          .children(items.map(r => this.row(r, source, t))),
      );
  }
}
