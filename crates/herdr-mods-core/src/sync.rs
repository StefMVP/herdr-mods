use crate::config::{HerdrModsConfig, effective_enabled_mods, runtime_config_json};
use crate::error::CoreError;
use crate::layout::patch_layout_json;
use crate::ports::{FsPort, HerdrCheckerPort};
use crate::state::{CheckStatus, InstallOp, LayoutPatchState, ModSyncState, SharedParityState};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

pub const RUNTIME_CONFIG_FILENAME: &str = ".herdr-mods-config.json";
const HERDR_GENERATED_FILES: &[&str] = &["gpui-kit.d.ts", "jsconfig.json"];

pub struct ManagedModSpec {
    pub name: &'static str,
    pub shared: &'static [&'static str],
}

pub const MANAGED_MODS: &[ManagedModSpec] = &[
    ManagedModSpec {
        name: "sidebar-flow",
        shared: &[
            "activity.js",
            "desktop-activity.js",
            "runtime-config.js",
            "ui-kit.js",
            "ports/bots-port.js",
            "ports/reports-port.js",
            "ports/signals-port.js",
        ],
    },
    ManagedModSpec {
        name: "clean-reader",
        shared: &[
            "runtime-config.js",
            "ui-kit.js",
            "ports/hc-message-port.js",
            "ports/transcript-port.js",
        ],
    },
    ManagedModSpec {
        name: "reports",
        shared: &["runtime-config.js", "ui-kit.js", "ports/reports-port.js"],
    },
    ManagedModSpec {
        name: "spaces-working",
        shared: &[
            "activity.js",
            "desktop-activity.js",
            "runtime-config.js",
            "ui-kit.js",
            "ports/bots-port.js",
        ],
    },
    ManagedModSpec {
        name: "space-create",
        shared: &["runtime-config.js", "ports/agent-catalog-port.js"],
    },
    ManagedModSpec {
        name: "bots",
        shared: &[
            "activity.js",
            "desktop-activity.js",
            "runtime-config.js",
            "ui-kit.js",
            "ports/bots-port.js",
        ],
    },
    ManagedModSpec {
        name: "bot-config",
        shared: &["runtime-config.js", "ports/agent-catalog-port.js"],
    },
    ManagedModSpec {
        name: "agents-collapsible",
        shared: &[
            "activity.js",
            "desktop-activity.js",
            "tree.js",
            "name.js",
            "ui-kit.js",
        ],
    },
    ManagedModSpec {
        name: "toast-muted",
        shared: &[],
    },
    ManagedModSpec {
        name: "folio-links",
        shared: &["runtime-config.js", "ui-kit.js"],
    },
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SharedStatusReport {
    pub filename: String,
    pub state: SharedParityState,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ModStatusReport {
    pub name: String,
    pub state: ModSyncState,
    pub missing_files: Vec<String>,
    pub drifted_files: Vec<String>,
    pub extra_files: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LayoutStatusReport {
    pub target: Option<String>,
    pub state: LayoutPatchState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StatusReport {
    pub app_home: PathBuf,
    pub runtime_config_state: ModSyncState,
    pub shared: Vec<SharedStatusReport>,
    pub mods: Vec<ModStatusReport>,
    pub layout: LayoutStatusReport,
    pub all_in_sync: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SyncPlan {
    pub operations: Vec<InstallOp>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ModCheckResult {
    pub name: String,
    pub status: CheckStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SyncResult {
    pub applied_ops: Vec<InstallOp>,
    pub checks: Vec<ModCheckResult>,
    pub report: StatusReport,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn find_mod_spec(name: &str) -> Result<&'static ManagedModSpec, CoreError> {
    MANAGED_MODS
        .iter()
        .find(|spec| spec.name == name)
        .ok_or_else(|| CoreError::UnknownMod(name.to_string()))
}

fn list_relative_files(
    fs: &dyn FsPort,
    root: &Path,
    prefix: &str,
    out: &mut Vec<String>,
) -> Result<(), CoreError> {
    for entry in fs.list_dir(root)? {
        let path = root.join(&entry);
        let rel = if prefix.is_empty() {
            entry
        } else {
            format!("{prefix}/{entry}")
        };
        if fs.is_file(&path) {
            out.push(rel);
        } else if fs.is_dir(&path) {
            list_relative_files(fs, &path, &rel, out)?;
        }
    }
    Ok(())
}

fn expected_mod_files(
    fs: &dyn FsPort,
    repo_dir: &Path,
    spec: &ManagedModSpec,
) -> Result<BTreeMap<String, Vec<u8>>, CoreError> {
    let mod_dir = repo_dir.join("mods").join(spec.name);
    if !fs.is_dir(&mod_dir) {
        return Err(CoreError::MissingSource(mod_dir));
    }
    let mut files = BTreeMap::new();
    let mut rel_files = Vec::new();
    list_relative_files(fs, &mod_dir, "", &mut rel_files)?;
    for rel in rel_files {
        let src = mod_dir.join(&rel);
        files.insert(rel, fs.read_bytes(&src)?);
    }
    for shared_name in spec.shared {
        let shared_path = repo_dir.join("shared").join(shared_name);
        if !fs.is_file(&shared_path) {
            return Err(CoreError::MissingSource(shared_path));
        }
        files.insert((*shared_name).to_string(), fs.read_bytes(&shared_path)?);
    }
    Ok(files)
}

fn inspect_shared(
    fs: &dyn FsPort,
    repo_dir: &Path,
    app_home: &Path,
    enabled: &[String],
) -> Result<Vec<SharedStatusReport>, CoreError> {
    let mut needed = BTreeSet::new();
    for mod_name in enabled {
        let spec = find_mod_spec(mod_name)?;
        for s in spec.shared {
            needed.insert((*s).to_string());
        }
    }
    let mut reports = Vec::new();
    for filename in needed {
        let src_path = repo_dir.join("shared").join(&filename);
        if !fs.is_file(&src_path) {
            reports.push(SharedStatusReport {
                filename,
                state: SharedParityState::Missing,
                sha256: None,
            });
            continue;
        }
        let src_bytes = fs.read_bytes(&src_path)?;
        let digest = sha256_hex(&src_bytes);
        let mut any_missing = false;
        let mut any_drifted = false;
        for mod_name in enabled {
            let spec = find_mod_spec(mod_name)?;
            if !spec.shared.contains(&filename.as_str()) {
                continue;
            }
            let dest = app_home.join("mods").join(mod_name).join(&filename);
            if !fs.is_file(&dest) {
                any_missing = true;
            } else if fs.read_bytes(&dest)? != src_bytes {
                any_drifted = true;
            }
        }
        let state = if any_missing {
            SharedParityState::Missing
        } else if any_drifted {
            SharedParityState::Drifted
        } else {
            SharedParityState::InSync
        };
        reports.push(SharedStatusReport {
            filename,
            state,
            sha256: Some(digest),
        });
    }
    Ok(reports)
}

fn inspect_layout_status(
    fs: &dyn FsPort,
    repo_dir: &Path,
    app_home: &Path,
    cfg: &HerdrModsConfig,
) -> Result<LayoutStatusReport, CoreError> {
    let Some(target) = cfg.layout.target.as_ref() else {
        return Ok(LayoutStatusReport {
            target: None,
            state: LayoutPatchState::AlreadyMatches,
        });
    };
    let layout_path = app_home.join("layouts").join(target);
    if !fs.is_file(&layout_path) {
        let bundled = repo_dir.join("layouts").join(target);
        let state = if fs.is_file(&bundled) {
            LayoutPatchState::NeedsInstall
        } else {
            LayoutPatchState::LayoutMissing
        };
        return Ok(LayoutStatusReport {
            target: Some(target.clone()),
            state,
        });
    }
    let bytes = fs.read_bytes(&layout_path)?;
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| CoreError::JsonParse {
            path: layout_path,
            detail: e.to_string(),
        })?;
    let (_, state) = patch_layout_json(&value, &cfg.layout);
    Ok(LayoutStatusReport {
        target: Some(target.clone()),
        state,
    })
}

fn runtime_config_bytes(cfg: &HerdrModsConfig) -> Vec<u8> {
    let mut s = serde_json::to_string_pretty(&runtime_config_json(cfg)).unwrap_or_default();
    s.push('\n');
    s.into_bytes()
}

pub fn inspect_status(
    fs: &dyn FsPort,
    repo_dir: &Path,
    app_home: &Path,
    cfg: &HerdrModsConfig,
) -> Result<StatusReport, CoreError> {
    let enabled = effective_enabled_mods(cfg);
    let shared = inspect_shared(fs, repo_dir, app_home, &enabled)?;

    let cfg_dest = app_home.join("mods").join(RUNTIME_CONFIG_FILENAME);
    let expected_cfg = runtime_config_bytes(cfg);
    let runtime_config_state = if !fs.is_file(&cfg_dest) {
        ModSyncState::Missing
    } else if fs.read_bytes(&cfg_dest)? != expected_cfg {
        ModSyncState::Drifted
    } else {
        ModSyncState::InSync
    };

    let mut mods = Vec::new();
    for mod_name in &enabled {
        let spec = find_mod_spec(mod_name)?;
        let expected = expected_mod_files(fs, repo_dir, spec)?;
        let target_dir = app_home.join("mods").join(mod_name);
        if !fs.is_dir(&target_dir) {
            mods.push(ModStatusReport {
                name: mod_name.clone(),
                state: ModSyncState::Missing,
                missing_files: expected.keys().cloned().collect(),
                drifted_files: Vec::new(),
                extra_files: Vec::new(),
            });
            continue;
        }
        let mut missing_files = Vec::new();
        let mut drifted_files = Vec::new();
        for (filename, expected_bytes) in &expected {
            let dest = target_dir.join(filename);
            if !fs.is_file(&dest) {
                missing_files.push(filename.clone());
            } else if fs.read_bytes(&dest)? != *expected_bytes {
                drifted_files.push(filename.clone());
            }
        }
        let mut existing_files = Vec::new();
        list_relative_files(fs, &target_dir, "", &mut existing_files)?;
        let mut extra_files = Vec::new();
        for entry in existing_files {
            if !expected.contains_key(&entry) && !HERDR_GENERATED_FILES.contains(&entry.as_str()) {
                extra_files.push(entry);
            }
        }
        let state =
            if missing_files.is_empty() && drifted_files.is_empty() && extra_files.is_empty() {
                ModSyncState::InSync
            } else {
                ModSyncState::Drifted
            };
        mods.push(ModStatusReport {
            name: mod_name.clone(),
            state,
            missing_files,
            drifted_files,
            extra_files,
        });
    }

    let layout = inspect_layout_status(fs, repo_dir, app_home, cfg)?;
    let all_in_sync = runtime_config_state == ModSyncState::InSync
        && shared.iter().all(|s| s.state == SharedParityState::InSync)
        && mods.iter().all(|m| m.state == ModSyncState::InSync)
        && layout.state == LayoutPatchState::AlreadyMatches;

    Ok(StatusReport {
        app_home: app_home.to_path_buf(),
        runtime_config_state,
        shared,
        mods,
        layout,
        all_in_sync,
    })
}

pub fn plan_sync(
    fs: &dyn FsPort,
    repo_dir: &Path,
    app_home: &Path,
    cfg: &HerdrModsConfig,
) -> Result<SyncPlan, CoreError> {
    let enabled = effective_enabled_mods(cfg);
    let mut operations = Vec::new();

    // 1. Runtime config
    let cfg_dest = app_home.join("mods").join(RUNTIME_CONFIG_FILENAME);
    let expected_cfg = runtime_config_bytes(cfg);
    if fs.is_file(&cfg_dest) && fs.read_bytes(&cfg_dest)? == expected_cfg {
        operations.push(InstallOp::Skip { path: cfg_dest });
    } else {
        operations.push(InstallOp::WriteFile { path: cfg_dest });
    }

    // 2. Enabled mods
    for mod_name in &enabled {
        let spec = find_mod_spec(mod_name)?;
        let expected = expected_mod_files(fs, repo_dir, spec)?;
        let target_dir = app_home.join("mods").join(mod_name);

        for (filename, expected_bytes) in &expected {
            let dest = target_dir.join(filename);
            if fs.is_file(&dest) && fs.read_bytes(&dest)? == *expected_bytes {
                operations.push(InstallOp::Skip { path: dest });
            } else {
                operations.push(InstallOp::WriteFile { path: dest });
            }
        }

        if fs.is_dir(&target_dir) {
            let mut existing_files = Vec::new();
            list_relative_files(fs, &target_dir, "", &mut existing_files)?;
            for entry in existing_files {
                if !expected.contains_key(&entry)
                    && !HERDR_GENERATED_FILES.contains(&entry.as_str())
                {
                    operations.push(InstallOp::RemoveFile {
                        path: target_dir.join(entry),
                    });
                }
            }
        }
    }

    // 3. Layout seed or patch
    if let Some(target) = cfg.layout.target.as_ref() {
        let layout_path = app_home.join("layouts").join(target);
        if fs.is_file(&layout_path) {
            let bytes = fs.read_bytes(&layout_path)?;
            let value: serde_json::Value =
                serde_json::from_slice(&bytes).map_err(|e| CoreError::JsonParse {
                    path: layout_path.clone(),
                    detail: e.to_string(),
                })?;
            let (_, state) = patch_layout_json(&value, &cfg.layout);
            match state {
                LayoutPatchState::NeedsPatch => {
                    operations.push(InstallOp::PatchLayout { path: layout_path });
                }
                LayoutPatchState::AlreadyMatches
                | LayoutPatchState::NeedsInstall
                | LayoutPatchState::LayoutMissing => {
                    operations.push(InstallOp::Skip { path: layout_path });
                }
            }
        } else if fs.is_file(&repo_dir.join("layouts").join(target)) {
            operations.push(InstallOp::WriteFile { path: layout_path });
        }
    }

    Ok(SyncPlan { operations })
}

pub fn apply_sync(
    fs: &dyn FsPort,
    checker: &dyn HerdrCheckerPort,
    repo_dir: &Path,
    app_home: &Path,
    cfg: &HerdrModsConfig,
    check_mods: bool,
) -> Result<SyncResult, CoreError> {
    let enabled = effective_enabled_mods(cfg);
    let mut applied_ops = Vec::new();

    // 1. Write runtime config
    let mods_root = app_home.join("mods");
    fs.create_dir_all(&mods_root)?;
    let cfg_dest = mods_root.join(RUNTIME_CONFIG_FILENAME);
    let expected_cfg = runtime_config_bytes(cfg);
    if fs.is_file(&cfg_dest) && fs.read_bytes(&cfg_dest)? == expected_cfg {
        applied_ops.push(InstallOp::Skip { path: cfg_dest });
    } else {
        fs.write_atomic(&cfg_dest, &expected_cfg)?;
        applied_ops.push(InstallOp::WriteFile { path: cfg_dest });
    }

    // 2. Sync mods
    let mut checks = Vec::new();
    for mod_name in &enabled {
        let spec = find_mod_spec(mod_name)?;
        let expected = expected_mod_files(fs, repo_dir, spec)?;
        let target_dir = mods_root.join(mod_name);
        fs.create_dir_all(&target_dir)?;

        for (filename, expected_bytes) in &expected {
            let dest = target_dir.join(filename);
            if fs.is_file(&dest) && fs.read_bytes(&dest)? == *expected_bytes {
                applied_ops.push(InstallOp::Skip { path: dest });
            } else {
                fs.write_atomic(&dest, expected_bytes)?;
                applied_ops.push(InstallOp::WriteFile { path: dest });
            }
        }

        let mut existing_files = Vec::new();
        list_relative_files(fs, &target_dir, "", &mut existing_files)?;
        for entry in existing_files {
            if !expected.contains_key(&entry) && !HERDR_GENERATED_FILES.contains(&entry.as_str()) {
                let stale = target_dir.join(entry);
                fs.remove_entry(&stale)?;
                applied_ops.push(InstallOp::RemoveFile { path: stale });
            }
        }

        if check_mods {
            checks.push(ModCheckResult {
                name: mod_name.clone(),
                status: checker.check_mod(&target_dir),
            });
        }
    }

    // 3. Seed bundled layout if missing, or patch existing layout
    if let Some(target) = cfg.layout.target.as_ref() {
        let layouts_dir = app_home.join("layouts");
        let layout_path = layouts_dir.join(target);
        if fs.is_file(&layout_path) {
            let bytes = fs.read_bytes(&layout_path)?;
            let value: serde_json::Value =
                serde_json::from_slice(&bytes).map_err(|e| CoreError::JsonParse {
                    path: layout_path.clone(),
                    detail: e.to_string(),
                })?;
            let (patched, state) = patch_layout_json(&value, &cfg.layout);
            match state {
                LayoutPatchState::NeedsPatch => {
                    let mut out = serde_json::to_string_pretty(&patched).unwrap_or_default();
                    out.push('\n');
                    fs.write_atomic(&layout_path, out.as_bytes())?;
                    applied_ops.push(InstallOp::PatchLayout { path: layout_path });
                }
                LayoutPatchState::AlreadyMatches
                | LayoutPatchState::NeedsInstall
                | LayoutPatchState::LayoutMissing => {
                    applied_ops.push(InstallOp::Skip { path: layout_path });
                }
            }
        } else {
            let bundled = repo_dir.join("layouts").join(target);
            if fs.is_file(&bundled) {
                let bytes = fs.read_bytes(&bundled)?;
                let value: serde_json::Value =
                    serde_json::from_slice(&bytes).map_err(|e| CoreError::JsonParse {
                        path: bundled,
                        detail: e.to_string(),
                    })?;
                let (patched, _) = patch_layout_json(&value, &cfg.layout);
                let mut out = serde_json::to_string_pretty(&patched).unwrap_or_default();
                out.push('\n');
                fs.create_dir_all(&layouts_dir)?;
                fs.write_atomic(&layout_path, out.as_bytes())?;
                applied_ops.push(InstallOp::WriteFile { path: layout_path });
            }
        }
    }

    let report = inspect_status(fs, repo_dir, app_home, cfg)?;
    Ok(SyncResult {
        applied_ops,
        checks,
        report,
    })
}

pub fn check_repo_mods(
    fs: &dyn FsPort,
    checker: &dyn HerdrCheckerPort,
    repo_dir: &Path,
    staging_root: &Path,
) -> Result<Vec<ModCheckResult>, CoreError> {
    let mut results = Vec::new();
    for spec in MANAGED_MODS {
        let files = expected_mod_files(fs, repo_dir, spec)?;
        let staged_dir = staging_root.join(spec.name);
        fs.create_dir_all(&staged_dir)?;
        for (filename, bytes) in files {
            fs.write_atomic(&staged_dir.join(filename), &bytes)?;
        }
        results.push(ModCheckResult {
            name: spec.name.to_string(),
            status: checker.check_mod(&staged_dir),
        });
    }
    Ok(results)
}
