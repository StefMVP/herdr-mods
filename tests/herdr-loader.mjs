import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SHARED_FILES = new Set([
  "activity.js",
  "desktop-activity.js",
  "runtime-config.js",
  "tree.js",
  "name.js",
  "ui-kit.js",
  "ports/agent-catalog-port.js",
  "ports/bots-port.js",
  "ports/reports-port.js",
  "ports/signals-port.js",
  "ports/hc-message-port.js",
  "ports/transcript-port.js",
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "herdr" || specifier === "gpui-kit" || specifier === "gpui-base") {
      return { url: "herdr-virtual:" + specifier, shortCircuit: true };
    }
    if (specifier.startsWith("./") && context.parentURL && context.parentURL.includes("/mods/")) {
      const rel = specifier.slice(2);
      if (SHARED_FILES.has(rel)) {
        return { url: pathToFileURL(path.join(REPO_ROOT, "shared", rel)).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "herdr-virtual:gpui-kit") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          const makeEl = () => new Proxy({}, {
            get(_target, prop) {
              if (prop === "then") return undefined;
              return () => makeEl();
            },
          });
          export class View {}
          export const div = () => makeEl();
          export const svg = () => makeEl();
          export const image = () => makeEl();
        `,
      };
    }
    if (url === "herdr-virtual:gpui-base") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          const makeEl = () => new Proxy({}, {
            get(_target, prop) {
              if (prop === "then") return undefined;
              return () => makeEl();
            },
          });
          export const v_flex = () => makeEl();
          export const h_flex = () => makeEl();
          export const InputState = { new: (o) => ({ value: () => o?.value ?? "", set_value() {}, on() {}, focus() {}, release() {} }) };
          export const Input = { new: () => makeEl() };
          export const TextView = { markdown: () => makeEl(), html: () => makeEl() };
          export const ScrollHandle = { new: () => ({ scroll_to_item() {}, offset: () => ({ x: 0, y: 0 }), content_size: () => ({ width: 0, height: 0 }), viewport_size: () => ({ width: 0, height: 0 }) }) };
        `,
      };
    }
    if (url === "herdr-virtual:herdr") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          const host = () => globalThis.__herdrHost ?? {};
          export const appHome = () => host().appHome?.() ?? "/tmp/herdr-app";
          export const home = () => host().home?.() ?? "/tmp/home";
          export const checking = () => host().checking?.() ?? false;
          export const props = () => host().props?.() ?? {};
          export const closeOverlay = (id) => host().closeOverlay?.(id) ?? null;
          export const openOverlay = (s) => host().openOverlay?.(s) ?? "ov1";
          export const run = (n, a) => host().run?.(n, a) ?? null;
          export const spaces = () => host().spaces?.() ?? [];
          export const machines = () => host().machines?.() ?? [];
          export const panes = () => host().panes?.() ?? [];
          export const agents = () => host().agents?.() ?? [];
          export const terminals = () => host().terminals?.() ?? [];
          export const terminalRows = (t, f, c) => host().terminalRows?.(t, f, c) ?? null;
          export const focused = () => host().focused?.() ?? null;
          export const layout = () => host().layout?.() ?? null;
          export const theme = () => host().theme?.() ?? {};
          export const settings = () => host().settings?.() ?? { font_family: "JetBrains Mono", zoom: 1 };
          export const nextCommand = () => host().nextCommand ? host().nextCommand() : new Promise(() => {});
          export const updates = () => host().updates?.() ?? { app: { ready: false } };
          export const window = () => host().window ? host().window() : { platform: "linux", visible: true, active: true };
          export const shared = (k) => host().shared?.(k) ?? null;
          export const setShared = (k, v) => host().setShared?.(k, v) ?? null;
          export const setAgentOrder = () => null;
          export const exec = (c, a, o) => host().exec ? host().exec(c, a, o) : Promise.resolve({ code: 1, stdout: "", stderr: "" });
          export const hc = (a) => host().hc ? host().hc(a) : Promise.resolve({ code: 1, stdout: "", stderr: "" });
          export const readTextFile = (p, o) => host().readTextFile ? host().readTextFile(p, o) : Promise.resolve(null);
          export const knownAgents = (o) => host().knownAgents ? host().knownAgents(o) : Promise.resolve([]);
          export const pickFolder = (o) => host().pickFolder ? host().pickFolder(o) : Promise.resolve(null);
          export const watchFolder = () => Promise.resolve([]);
        `,
      };
    }
    return nextLoad(url, context);
  },
});
