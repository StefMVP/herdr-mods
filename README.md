# herdr-mods

**A curated mod pack and Rust CLI installer for [Herdr](https://github.com/herdrdev/herdr-app).**
Sync desktop mods, patch any Herdr layout JSON, and keep shared JavaScript helpers consistent from one TOML config.

## Why

- **Single source of truth for shared helpers.** Canonical `shared/*.js` modules sync atomically into every mod that imports them.
- **Non-destructive layout patching.** Toggle muted toasts, hide or collapse the agents panel, and wire `link_handlers` on any layout JSON without losing custom fields.
- **In-process terminal activity reads.** `spaces-working` reads attached terminals via Herdr `0.1.20` `terminalRows()` and falls back to `hc read` for remote panes, pausing timers when the window is hidden.
- **Zero-flash muted notifications.** `toast-muted` closes notification overlays synchronously in `init()`.
- **Configurable personal defaults.** Quick folders, bot state paths, and Folio link roots live in `~/.config/herdr-mods/config.toml` rather than mod source code.

## Mods

| Mod | Role |
| --- | --- |
| `spaces-working` | Space list with working-agent counts, worktree nesting, and multi-machine grouping |
| `space-create` | New-space dialog with configurable quick folders and agent discovery |
| `bots` | Dedicated Bots sidebar panel with working counts and unread indicators |
| `bot-config` | Dialog to create and edit bot definitions and schedules |
| `agents-collapsible` | Optional collapsible agents panel grouped by space or priority |
| `toast-muted` | Synchronous notification overlay suppressor |
| `folio-links` | Herdr `link_handlers` mod that opens local Markdown and HTML files under configured roots in Folio |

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
link_handlers = ["folio-links"]

[space_create]
default_agent = "claude"

[[space_create.quick_folders]]
label = "Work"
path = "~/Work"

[bots]
state_dir = "~/.local/share/herdr-bots"
cli = "herdr-bot"

[folio_links]
folio_url = "http://127.0.0.1:4173"
roots = ["~/Notes"]

[spaces_working]
activity_read_mode = "in_process_then_hc" # "in_process_then_hc" | "hc_only"
hide_bot_spaces = true
```

<details>
<summary>CLI commands and runtime config</summary>

- `herdr-mods status [--repo DIR] [--app-home DIR] [--config PATH] [--json]` — inspect sync state for mods, shared modules, runtime config, and layout.
- `herdr-mods sync [--check | --apply] [--repo DIR] [--app-home DIR] [--config PATH] [--prune-view] [--json]` — dry-run, fail on drift (`--check`), or apply atomic sync (`--apply`). Pass `--prune-view` to remove stale terminal keys from `view.json`.
- `herdr-mods check [--repo DIR] [--json]` — stage each mod with its shared modules and run `herdr-app check`.
- `herdr-mods init-config [--config PATH] [--force]` — write the default TOML config.

On `--apply`, `herdr-mods` writes `~/.config/herdr-app/mods/.herdr-mods-config.json` so mods read user settings through `readTextFile`.

</details>

## Develop

```sh
cargo test --workspace
node --import ./tests/herdr-loader.mjs --test tests/*.test.mjs
herdr-mods check --repo .
```

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for attribution to `herdrdev/herdr-app` for the derived `spaces`, `agents`, and `toast` mod bases.
