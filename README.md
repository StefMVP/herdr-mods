<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/banner-dark.webp">
  <img src="docs/readme/banner-light.webp" width="100%" alt="herdr-mods showing sidebar-flow, space-create, and a Claude Code thread in clean-reader">
</picture>

# herdr-mods

Native UI mods, minimal layout, and Rust sync CLI for [Herdr](https://github.com/herdrdev/herdr-app). Pick what you want in one TOML file.

<table>
  <tr>
    <td align="center" width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/readme/mod-clean-reader-dark.webp">
        <img src="docs/readme/mod-clean-reader-light.webp" alt="Annotated clean-reader mod showing a Claude Code thread with Clean and TTY toggle, collapsed tool bursts, highlighted entities, and auto-focused reply input">
      </picture>
      <br><b><code>clean-reader</code></b><br><sub>Claude Code &amp; agent threads, 1-click TTY</sub>
    </td>
    <td align="center" width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/readme/mod-sidebar-flow-dark.webp">
        <img src="docs/readme/mod-sidebar-flow-light.webp" alt="Annotated sidebar-flow mod showing Spaces with working counts, inline Bots with unread summary, recent Reports, and event-only failure chip">
      </picture>
      <br><b><code>sidebar-flow</code></b><br><sub>Spaces, Bots, and Reports in one scroll</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/readme/mod-dialogs-dark.webp">
        <img src="docs/readme/mod-dialogs-light.webp" alt="Annotated space-create and bot-config dialogs showing live agent discovery, quick folders, and scheduled bot triggers">
      </picture>
      <br><b><code>space-create</code> &amp; <code>bot-config</code></b><br><sub>Live agent picker, quick folders, and bot triggers</sub>
    </td>
    <td align="center" width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/readme/mod-quiet-canvas-dark.webp">
        <img src="docs/readme/mod-quiet-canvas-light.webp" alt="Annotated minimal layout canvas, folio-links report link, toast-muted zero-flash suppression, and herdr-mods sync CLI output">
      </picture>
      <br><b><code>minimal</code>, <code>toast-muted</code> &amp; <code>folio-links</code></b><br><sub>Square canvas, zero-flash mute, and local report links</sub>
    </td>
  </tr>
</table>

## Why

- **Cleaner agent threads.** Toggle Claude Code, Codex, Antigravity, or OpenCode between Clean Reader and Raw TTY.
- **One calm sidebar.** Spaces, Bots, and recent Reports scroll together with zero drawer juggling.
- **One declarative config.** A single TOML file syncs mods, patches your layout, and checks drift.

## Works with your phone

Pair with [herdr-mobile](https://github.com/StefMVP/herdr-mobile) for the same Clean Reader, unified inbox, voice replies, and reports on your phone over Tailscale.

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
| `clean-reader` | Top-right `Clean` / `TTY` toggle and native GPUI structured transcript reader with auto-focused composer |
| `space-create` | New-space dialog with configurable quick folders and `AgentCatalogPort` discovery |
| `toast-muted` | Synchronous notification overlay suppressor with zero flash |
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
