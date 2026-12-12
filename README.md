# herdr-mods

**Curated mod pack and Rust CLI installer for [Herdr](https://github.com/herdrdev/herdr-app).**
Sync mods, patch layouts, and manage shared ports and UI helpers from one TOML config.

## Why

- **Ports, adapters, and one UI kit.** Shared `shared/ui-kit.js` and `shared/ports/*.js` modules eliminate duplicated helpers and hardcoded colors; every badge, dot, and heading derives from the active Herdr theme.
- **Flowing minimal sidebar (`sidebar-flow`).** One unified scrollable vertical stack (`Spaces` -> `Bots` -> `Reports`) with a pinned `32px` gear-only footer and an event-only Fleet/Land failure signal that renders nothing when healthy.
- **Configurable Reports port.** `ReportProvider` reads recent reports via `FolioHttpReportAdapter` (configurable HTTP endpoint) and falls back to `FilesystemReportAdapter` across configured roots.
- **Non-destructive layout patching.** Toggle muted toasts, hide or collapse the agents panel (`options.agents_panel` when an `agents` block exists), hide lone pane headers (`content.pane.lone`), and wire `link_handlers` on any layout JSON without losing custom fields.
- **In-process terminal activity reads.** `spaces-working` and `sidebar-flow` read attached terminals via Herdr `0.1.20` `terminalRows()`, fall back to `hc read` for remote panes, and pause timers while the window is hidden.
- **Optional zero-third-party layout (`layouts/minimal.json`).** Copy `layouts/minimal.json` into `~/.config/herdr-app/layouts/` to use a full-bleed square terminal canvas (`terminal_padding: [12, 16]`), `sidebar-flow`, top-right `Clean` | `TTY` toggle (`clean-reader`), shipped `sheet-tabs` and `sheet-pane` (`lone: false`), `toast-muted`, and `folio-links` without third-party layouts.
- **Native Clean Reader / Raw TTY toggle (`clean-reader`).** Toggle any single-pane agent tab (`Claude Code`, `Codex`, `Antigravity`, `OpenCode`) between structured Markdown/tool-call reading and the live Raw TTY via `main-stack` (`layout.select`), with automatic Raw TTY fallback for interactive shells and split panes.
- **Zero-flash muted notifications.** `toast-muted` closes notification overlays synchronously in `init()`.

## Mods

| Mod | Role |
| --- | --- |
| `sidebar-flow` | Unified flowing sidebar (`Spaces`, `Bots`, `Reports`), gear-only footer, and event-only failure signal |
| `clean-reader` | Top-right `Clean` / `TTY` toggle and native GPUI structured transcript reader with composer |
| `reports` | Standalone Reports block powered by `ReportProvider` for custom split layouts |
| `spaces-working` | Space list with theme-aware working-agent counts, worktree nesting, and multi-machine grouping |
| `space-create` | New-space dialog with configurable quick folders and `AgentCatalogPort` discovery |
| `bots` | Dedicated Bots sidebar panel with working counts, relative age, and unread 1-line summaries |
| `bot-config` | Dialog to create and edit bot definitions and schedules |
| `agents-collapsible` | Optional collapsible agents panel grouped by space or priority |
| `toast-muted` | Synchronous notification overlay suppressor |
| `folio-links` | Herdr `link_handlers` mod that opens local Markdown and HTML files under configured roots |

## Architecture

```text
shared/
  ui-kit.js                 # workingBadge, unreadDot, relativeAge, findLayoutNode, sectionHeading
  runtime-config.js         # .herdr-mods-config.json parser with safe defaults
  activity.js               # terminal activity classifier and working-unit counter
  desktop-activity.js       # in-process terminalRows() + hc read screen sampler
  ports/
    agent-catalog-port.js   # fleet clients + knownAgents fallback
    bots-port.js            # bot state, space resolution, working counts, unread summary
    reports-port.js         # FolioHttpReportAdapter + FilesystemReportAdapter
    signals-port.js         # event-only FleetSignalAdapter + LandSignalAdapter
    hc-message-port.js      # <hc from="..."> inter-agent message parser & report link extractor
    transcript-port.js      # Codex, Claude Code, Antigravity, OpenCode transcript parser & router
```

`herdr-mods sync --apply` copies each mod's required `shared/` and `shared/ports/` modules atomically into `~/.config/herdr-app/mods/<mod>/` and verifies SHA-256 parity.

## Quick start

Requires Rust 1.85+ (for the CLI), Herdr `0.1.20+` (for `herdr-app check` and runtime), and optionally Node.js 22+ for mod unit tests.

```sh
cargo install --path crates/herdr-mods-cli
herdr-mods init-config
herdr-mods sync --apply
```

Run `herdr-mods status` at any time to inspect drift between the repository and `~/.config/herdr-app`.

## Configure

Edit `~/.config/herdr-mods/config.toml` (created by `herdr-mods init-config`):

```toml
enabled_mods = [
  "spaces-working",
  "space-create",
  "bots",
  "bot-config",
  "toast-muted",
  "folio-links",
]

[layout]
# Optional layout filename under ~/.config/herdr-app/layouts/
target = "main.json"
agents_panel = "hidden"       # "hidden" | "collapsible"
toast_mode = "muted"          # "muted" | "default"
lone_pane_header = "hide"     # "hide" | "show"
sidebar_mode = "split"        # "split" | "flow"
link_handlers = ["folio-links"]

[space_create]
default_agent = "claude"

[[space_create.quick_folders]]
label = "Work"
path = "~/Work"

[bots]
state_dir = "~/.local/share/herdr-bots"
cli = "herdr-bot"

[reports]
enabled = true
limit = 5
api_url = "http://127.0.0.1:7795/api/reports"
viewer_url = "http://127.0.0.1:7795"
roots = ["~/Notes"]

[signals]
enabled = true
poll_ms = 30000

[sidebar_flow]
show_reports = true
show_bots = true
show_signals = true

[spaces_working]
activity_read_mode = "in_process_then_hc" # "in_process_then_hc" | "hc_only"
hide_bot_spaces = true

[reader]
default_mode = "tty"          # "tty" | "clean"
poll_working_ms = 500
poll_idle_ms = 2000
history_lines = 240
```

<details>
<summary>CLI commands and runtime config</summary>

- `herdr-mods status [--repo DIR] [--app-home DIR] [--config PATH] [--json]`: inspect sync state for mods, shared modules, runtime config, and layout.
- `herdr-mods sync [--check | --apply] [--repo DIR] [--app-home DIR] [--config PATH] [--prune-view] [--json]`: dry-run, fail on drift (`--check`), or apply atomic sync (`--apply`). Pass `--prune-view` to remove stale terminal keys from `view.json`.
- `herdr-mods check [--repo DIR] [--json]`: stage each mod with its shared modules and run `herdr-app check`.
- `herdr-mods init-config [--config PATH] [--force]`: write the default TOML config.

On `--apply`, `herdr-mods` writes `~/.config/herdr-app/mods/.herdr-mods-config.json` so mods read user settings through `readTextFile`.

</details>

## Develop

```sh
cargo test --workspace
node --import ./tests/herdr-loader.mjs --test tests/*.test.mjs
herdr-mods check --repo .
```

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for attribution to `herdrdev/herdr-app` for the derived `spaces-working` and `agents-collapsible` mods.
