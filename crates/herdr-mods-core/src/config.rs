use crate::error::CoreError;
use crate::ports::FsPort;
use crate::state::{
    ActivityReadMode, AgentsPanelMode, LonePaneHeaderMode, ReaderViewMode, SidebarMode, ToastMode,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeSet;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuickFolder {
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct LayoutConfig {
    pub target: Option<String>,
    pub agents_panel: AgentsPanelMode,
    pub toast_mode: ToastMode,
    pub lone_pane_header: LonePaneHeaderMode,
    pub sidebar_mode: SidebarMode,
    pub link_handlers: Vec<String>,
}

impl Default for LayoutConfig {
    fn default() -> Self {
        Self {
            target: None,
            agents_panel: AgentsPanelMode::Hidden,
            toast_mode: ToastMode::Muted,
            lone_pane_header: LonePaneHeaderMode::Hide,
            sidebar_mode: SidebarMode::Split,
            link_handlers: vec!["folio-links".to_string()],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpaceCreateConfig {
    pub default_agent: String,
    pub quick_folders: Vec<QuickFolder>,
}

impl Default for SpaceCreateConfig {
    fn default() -> Self {
        Self {
            default_agent: "claude".to_string(),
            quick_folders: vec![QuickFolder {
                label: "Work".to_string(),
                path: "~/Work".to_string(),
            }],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct BotsConfig {
    pub state_dir: String,
    pub cli: String,
}

impl Default for BotsConfig {
    fn default() -> Self {
        Self {
            state_dir: "~/.local/share/herdr-bots".to_string(),
            cli: "herdr-bot".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct FolioLinksConfig {
    pub folio_url: String,
    pub roots: Vec<String>,
}

impl Default for FolioLinksConfig {
    fn default() -> Self {
        Self {
            folio_url: "http://127.0.0.1:4173".to_string(),
            roots: vec!["~/Notes".to_string()],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReportsConfig {
    pub enabled: bool,
    pub limit: usize,
    pub api_url: String,
    pub viewer_url: String,
    pub roots: Vec<String>,
}

impl Default for ReportsConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            limit: 5,
            api_url: "http://127.0.0.1:7795/api/reports".to_string(),
            viewer_url: "http://127.0.0.1:7795".to_string(),
            roots: vec!["~/Notes".to_string()],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SignalsConfig {
    pub enabled: bool,
    pub poll_ms: u64,
}

impl Default for SignalsConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            poll_ms: 30_000,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SidebarFlowConfig {
    pub show_reports: bool,
    pub show_bots: bool,
    pub show_signals: bool,
}

impl Default for SidebarFlowConfig {
    fn default() -> Self {
        Self {
            show_reports: true,
            show_bots: true,
            show_signals: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpacesWorkingConfig {
    pub activity_read_mode: ActivityReadMode,
    pub hide_bot_spaces: bool,
}

impl Default for SpacesWorkingConfig {
    fn default() -> Self {
        Self {
            activity_read_mode: ActivityReadMode::InProcessThenHc,
            hide_bot_spaces: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReaderConfig {
    pub default_mode: ReaderViewMode,
    pub poll_working_ms: u64,
    pub poll_idle_ms: u64,
    pub history_lines: u32,
}

impl Default for ReaderConfig {
    fn default() -> Self {
        Self {
            default_mode: ReaderViewMode::Tty,
            poll_working_ms: 500,
            poll_idle_ms: 2000,
            history_lines: 240,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct HerdrModsConfig {
    pub enabled_mods: Vec<String>,
    pub layout: LayoutConfig,
    pub space_create: SpaceCreateConfig,
    pub bots: BotsConfig,
    pub folio_links: FolioLinksConfig,
    pub reports: ReportsConfig,
    pub signals: SignalsConfig,
    pub sidebar_flow: SidebarFlowConfig,
    pub spaces_working: SpacesWorkingConfig,
    pub reader: ReaderConfig,
}

impl Default for HerdrModsConfig {
    fn default() -> Self {
        Self {
            enabled_mods: vec![
                "spaces-working".to_string(),
                "space-create".to_string(),
                "bots".to_string(),
                "bot-config".to_string(),
                "toast-muted".to_string(),
                "folio-links".to_string(),
            ],
            layout: LayoutConfig::default(),
            space_create: SpaceCreateConfig::default(),
            bots: BotsConfig::default(),
            folio_links: FolioLinksConfig::default(),
            reports: ReportsConfig::default(),
            signals: SignalsConfig::default(),
            sidebar_flow: SidebarFlowConfig::default(),
            spaces_working: SpacesWorkingConfig::default(),
            reader: ReaderConfig::default(),
        }
    }
}

#[must_use]
pub fn effective_enabled_mods(cfg: &HerdrModsConfig) -> Vec<String> {
    let mut set: BTreeSet<String> = cfg.enabled_mods.iter().cloned().collect();
    match cfg.layout.sidebar_mode {
        SidebarMode::Flow => {
            set.insert("sidebar-flow".to_string());
            set.insert("clean-reader".to_string());
        }
        SidebarMode::Split => {}
    }
    match cfg.layout.agents_panel {
        AgentsPanelMode::Collapsible => {
            set.insert("agents-collapsible".to_string());
        }
        AgentsPanelMode::Hidden => {}
    }
    match cfg.layout.toast_mode {
        ToastMode::Muted => {
            set.insert("toast-muted".to_string());
        }
        ToastMode::Default => {}
    }
    if cfg.layout.link_handlers.iter().any(|h| h == "folio-links") {
        set.insert("folio-links".to_string());
    }
    set.into_iter().collect()
}

#[must_use]
pub fn runtime_config_json(cfg: &HerdrModsConfig) -> serde_json::Value {
    let read_mode = match cfg.spaces_working.activity_read_mode {
        ActivityReadMode::InProcessThenHc => "in_process_then_hc",
        ActivityReadMode::HcOnly => "hc_only",
    };
    let reader_default_mode = match cfg.reader.default_mode {
        ReaderViewMode::Tty => "tty",
        ReaderViewMode::Clean => "clean",
    };
    json!({
        "space_create": {
            "default_agent": cfg.space_create.default_agent,
            "quick_folders": cfg.space_create.quick_folders,
        },
        "bots": {
            "state_dir": cfg.bots.state_dir,
            "cli": cfg.bots.cli,
        },
        "folio_links": {
            "folio_url": cfg.folio_links.folio_url,
            "roots": cfg.folio_links.roots,
        },
        "reports": {
            "enabled": cfg.reports.enabled,
            "limit": cfg.reports.limit,
            "api_url": cfg.reports.api_url,
            "viewer_url": cfg.reports.viewer_url,
            "roots": cfg.reports.roots,
        },
        "signals": {
            "enabled": cfg.signals.enabled,
            "poll_ms": cfg.signals.poll_ms,
        },
        "sidebar_flow": {
            "show_reports": cfg.sidebar_flow.show_reports,
            "show_bots": cfg.sidebar_flow.show_bots,
            "show_signals": cfg.sidebar_flow.show_signals,
        },
        "spaces_working": {
            "activity_read_mode": read_mode,
            "hide_bot_spaces": cfg.spaces_working.hide_bot_spaces,
        },
        "reader": {
            "default_mode": reader_default_mode,
            "poll_working_ms": cfg.reader.poll_working_ms,
            "poll_idle_ms": cfg.reader.poll_idle_ms,
            "history_lines": cfg.reader.history_lines,
        },
    })
}

#[must_use]
pub fn default_config_toml() -> String {
    let cfg = HerdrModsConfig::default();
    toml::to_string_pretty(&cfg).unwrap_or_default()
}

pub fn load_config(fs: &dyn FsPort, path: &Path) -> Result<HerdrModsConfig, CoreError> {
    if !fs.exists(path) {
        return Ok(HerdrModsConfig::default());
    }
    let bytes = fs.read_bytes(path)?;
    let text = String::from_utf8(bytes).map_err(|e| CoreError::ConfigParse {
        path: path.to_path_buf(),
        detail: e.to_string(),
    })?;
    toml::from_str(&text).map_err(|e| CoreError::ConfigParse {
        path: path.to_path_buf(),
        detail: e.to_string(),
    })
}
