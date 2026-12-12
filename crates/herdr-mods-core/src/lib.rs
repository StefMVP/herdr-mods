pub mod config;
pub mod error;
pub mod layout;
pub mod ports;
pub mod state;
pub mod sync;
pub mod view;

pub use config::{
    BotsConfig, FolioLinksConfig, HerdrModsConfig, LayoutConfig, QuickFolder, ReaderConfig,
    ReportsConfig, SidebarFlowConfig, SignalsConfig, SpaceCreateConfig, SpacesWorkingConfig,
    default_config_toml, effective_enabled_mods, load_config, runtime_config_json,
};
pub use error::CoreError;
pub use layout::patch_layout_json;
pub use ports::{
    CliHerdrChecker, FsPort, HerdrCheckerPort, InMemoryChecker, MemFsAdapter, OsFsAdapter,
};
pub use state::{
    ActivityReadMode, AgentsPanelMode, CheckStatus, InstallOp, LayoutPatchState,
    LonePaneHeaderMode, ModSyncState, ReaderViewMode, SharedParityState, SidebarMode, ToastMode,
};
pub use sync::{
    MANAGED_MODS, ModCheckResult, ModStatusReport, RUNTIME_CONFIG_FILENAME, SharedStatusReport,
    StatusReport, SyncPlan, SyncResult, apply_sync, check_repo_mods, inspect_status, plan_sync,
};
pub use view::prune_view_json;
