use crate::error::CoreError;
use crate::ports::FsPort;
use crate::state::{ActivityReadMode, AgentsPanelMode, ToastMode};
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
    pub link_handlers: Vec<String>,
}

impl Default for LayoutConfig {
    fn default() -> Self {
        Self {
            target: None,
            agents_panel: AgentsPanelMode::Hidden,
            toast_mode: ToastMode::Muted,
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
pub struct HerdrModsConfig {
    pub enabled_mods: Vec<String>,
    pub layout: LayoutConfig,
    pub space_create: SpaceCreateConfig,
    pub bots: BotsConfig,
    pub folio_links: FolioLinksConfig,
    pub spaces_working: SpacesWorkingConfig,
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
            spaces_working: SpacesWorkingConfig::default(),
        }
    }
}

#[must_use]
pub fn effective_enabled_mods(cfg: &HerdrModsConfig) -> Vec<String> {
    let mut set: BTreeSet<String> = cfg.enabled_mods.iter().cloned().collect();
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
        "spaces_working": {
            "activity_read_mode": read_mode,
            "hide_bot_spaces": cfg.spaces_working.hide_bot_spaces,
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
