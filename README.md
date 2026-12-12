<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/banner-dark.webp">
  <img src="docs/readme/banner-light.webp" width="100%" alt="herdr-mods desktop layout showing the unified flowing sidebar, Clean Reader transcript view, and top-right Clean and TTY toggle">
</picture>

# herdr-mods

**Minimal desktop layout, Clean Reader, and Rust sync CLI for [Herdr](https://github.com/herdrdev/herdr-app).**
Configure mods, shared ports, and non-destructive layout patches from one TOML file.

## Why

- **One flowing sidebar (`sidebar-flow`).** Spaces, Bots, and recent Reports share one clean scrollable stack with a pinned gear-only footer and event-only failure alerts that render nothing when healthy.
- **Native Clean Reader or Raw TTY (`clean-reader`).** Toggle any single-pane agent tab (`Claude Code`, `Codex`, `Antigravity`, `OpenCode`) between open Markdown prose with inline entity highlights, collapsed tool and diff bursts, `<hc>` worker cards, a 1-line live badge, and an auto-focused composer, or the live Raw TTY; interactive shells and split panes stay in Raw TTY automatically.
- **Square full-bleed terminal canvas (`layouts/minimal.json`).** Sync installs and patches `minimal.json` automatically with `1px` dividers, `terminal_padding: [12, 16]`, hidden lone pane headers, and zero third-party layouts.
- **Zero-flash muted notifications (`toast-muted`).** Closes notification overlays synchronously in `init()` without a one-frame flash.
- **Zero-config local reports and atomic sync.** Scans `~/reports` on Linux and macOS out of the box (with optional [Folio](https://github.com/StefMVP/folio) HTTP viewer support), copies each mod's shared modules atomically, and checks SHA-256 parity.

<table>
  <tr>
    <td align="center" width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/readme/clean-reader-dark.webp">
        <img src="docs/readme/clean-reader-light.webp" alt="Herdr minimal layout with Clean Reader showing open prose with highlighted entities, semantic tool bursts, a structured worker card, 1-line live badge, and focused reply bar">
      </picture>
      <br><b>Clean Reader</b><br><sub>Open prose, tool bursts, and live reply bar</sub>
    </td>
    <td align="center" width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/readme/minimal-tty-dark.webp">
        <img src="docs/readme/minimal-tty-light.webp" alt="Herdr minimal layout with flowing sidebar and full-bleed Raw TTY terminal canvas">
      </picture>
      <br><b>Minimal layout</b><br><sub>Flowing sidebar and full-bleed TTY</sub>
    </td>
  </tr>
</table>

## Quick start

Requires Rust 1.85+ and [Herdr](https://github.com/herdrdev/herdr-app) `0.1.20+` (Linux or macOS).

```sh
cargo install --path crates/herdr-mods-cli
herdr-mods init-config
herdr-mods sync --apply
```

Open Herdr and select the **minimal** layout in Settings. Run `herdr-mods status` at any time to check sync state.

## Configure

Edit `~/.config/herdr-mods/config.toml` (created by `herdr-mods init-config`):

```toml
enabled_mods = [
  "sidebar-flow",
  "clean-reader",
  "space-create",
  "toast-muted",
  "folio-links",
]

[layout]
target = "minimal.json"       # auto-installed from layouts/minimal.json if missing
agents_panel = "hidden"       # "hidden" | "collapsible"
toast_mode = "muted"          # "muted" | "default"
lone_pane_header = "hide"     # "hide" | "show"
sidebar_mode = "flow"         # "flow" | "split"
link_handlers = ["folio-links"]

[space_create]
default_agent = "claude"

[[space_create.quick_folders]]
label = "Work"
path = "~/Work"

[reports]
enabled = true
limit = 5
roots = ["~/reports"]
api_url = ""                  # optional: e.g. "http://127.0.0.1:7795/api/reports"
viewer_url = ""               # optional: e.g. "http://127.0.0.1:7795"

[signals]
enabled = false               # opt-in: poll Fleet and Land for failure alerts
poll_ms = 30000

[reader]
default_mode = "tty"          # "tty" | "clean"
poll_working_ms = 500
poll_idle_ms = 2000
history_lines = 240
```

<details>
<summary><b>Included mods</b></summary>

| Mod | Role |
| --- | --- |
| `sidebar-flow` | Unified flowing sidebar (`Spaces`, `Bots`, `Reports`), gear-only footer, and event-only failure signal |
| `clean-reader` | Top-right `Clean` / `TTY` toggle and native GPUI structured transcript reader with composer |
| `space-create` | New-space dialog with configurable quick folders and `AgentCatalogPort` discovery |
| `toast-muted` | Synchronous notification overlay suppressor |
| `folio-links` | Herdr `link_handlers` mod that opens local Markdown and HTML files under configured roots |
| `spaces-working` | Standalone space list with theme-aware working-agent counts for split sidebars |
| `bots` | Standalone Bots sidebar panel with working counts, relative age, and unread summaries |
| `reports` | Standalone Reports sidebar block powered by `ReportProvider` |
| `bot-config` | Dialog to create and edit bot definitions and schedules |
| `agents-collapsible` | Optional collapsible agents panel grouped by space or priority |

</details>

<details>
<summary><b>CLI commands and architecture</b></summary>

- `herdr-mods status [--repo DIR] [--app-home DIR] [--config PATH] [--json]`: inspect sync parity across mods, shared modules, runtime config, and layout.
- `herdr-mods sync [--check | --apply] [--repo DIR] [--app-home DIR] [--config PATH] [--prune-view] [--json]`: dry-run, fail on drift (`--check`), or apply atomic sync (`--apply`).
- `herdr-mods check [--repo DIR] [--json]`: stage every managed mod with its shared modules and run `herdr-app check`.
- `herdr-mods init-config [--config PATH] [--force]`: write the default TOML config.

```text
shared/
  ui-kit.js                 # theme-derived badges, dots, relativeAge, layout lookup
  runtime-config.js         # .herdr-mods-config.json parser with safe defaults
  activity.js               # terminal activity classifier and working-unit counter
  desktop-activity.js       # in-process terminalRows() + hc read screen sampler
  ports/
    agent-catalog-port.js   # fleet clients + knownAgents fallback
    bots-port.js            # bot state, space resolution, working counts, unread summary
    reports-port.js         # FolioHttpReportAdapter + portable FilesystemReportAdapter
    signals-port.js         # event-only FleetSignalAdapter + LandSignalAdapter
    hc-message-port.js      # <hc from="..."> message parser & report link extractor
    transcript-port.js      # Codex, Claude Code, Antigravity, OpenCode parser & router
```

</details>

## Develop

```sh
cargo test --workspace
node --import ./tests/herdr-loader.mjs --test tests/*.test.mjs
herdr-mods check --repo .
scripts/readme-media.sh
```

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for attribution to `herdrdev/herdr-app` for the derived `spaces-working` and `agents-collapsible` mods.
