import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SHARED_FILES = new Set(["activity.js", "desktop-activity.js", "runtime-config.js", "tree.js", "name.js"]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "herdr" || specifier === "gpui-kit" || specifier === "gpui-base") {
      return { url: "herdr-virtual:" + specifier, shortCircuit: true };
    }
    if (specifier.startsWith("./") && context.parentURL && context.parentURL.includes("/mods/")) {
      const base = specifier.slice(2);
      if (SHARED_FILES.has(base)) {
        return { url: pathToFileURL(path.join(REPO_ROOT, "shared", base)).href, shortCircuit: true };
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
          class El {
            size() { return this; }
            opacity() { return this; }
            child() { return this; }
            children() { return this; }
            when() { return this; }
          }
          export class View {}
          export const div = () => new El();
          export const svg = () => new El();
          export const image = () => new El();
        `,
      };
    }
    if (url === "herdr-virtual:gpui-base") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          class El {
            child() { return this; }
            children() { return this; }
            when() { return this; }
          }
          export const v_flex = () => new El();
          export const h_flex = () => new El();
          export const InputState = { new: (o) => ({ value: () => o?.value ?? "", set_value() {}, on() {}, focus() {} }) };
          export const Input = { new: () => new El() };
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
