use clap::{Parser, Subcommand};
use herdr_mods_core::{
    CheckStatus, CliHerdrChecker, FsPort, HerdrCheckerPort, LayoutPatchState, ModSyncState,
    OsFsAdapter, SharedParityState, StatusReport, apply_sync, check_repo_mods, default_config_toml,
    inspect_status, load_config, plan_sync, prune_view_json,
};
use std::collections::BTreeSet;
use std::env;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

#[derive(Debug, Parser)]
#[command(
    name = "herdr-mods",
    about = "Manage, sync, and verify Herdr desktop mods"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Inspect sync status of managed mods, shared modules, runtime config, and layout
    Status {
        #[arg(long)]
        repo: Option<PathBuf>,
        #[arg(long)]
        app_home: Option<PathBuf>,
        #[arg(long)]
        config: Option<PathBuf>,
        #[arg(long)]
        json: bool,
    },
    /// Plan or apply mod sync, layout patching, and optional view.json pruning
    Sync {
        #[arg(long, conflicts_with = "apply")]
        check: bool,
        #[arg(long, conflicts_with = "check")]
        apply: bool,
        #[arg(long)]
        repo: Option<PathBuf>,
        #[arg(long)]
        app_home: Option<PathBuf>,
        #[arg(long)]
        config: Option<PathBuf>,
        #[arg(long)]
        prune_view: bool,
        #[arg(long)]
        no_herdr_check: bool,
        #[arg(long)]
        json: bool,
    },
    /// Run herdr-app check against every managed mod in the repository
    Check {
        #[arg(long)]
        repo: Option<PathBuf>,
        #[arg(long)]
        json: bool,
    },
    /// Write a default configuration file
    InitConfig {
        #[arg(long)]
        config: Option<PathBuf>,
        #[arg(long)]
        force: bool,
    },
}

fn home_dir() -> PathBuf {
    env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn resolve_app_home(explicit: Option<PathBuf>) -> PathBuf {
    explicit
        .or_else(|| env::var_os("HERDR_APP_HOME").map(PathBuf::from))
        .unwrap_or_else(|| home_dir().join(".config/herdr-app"))
}

fn resolve_config_path(explicit: Option<PathBuf>) -> PathBuf {
    explicit.unwrap_or_else(|| home_dir().join(".config/herdr-mods/config.toml"))
}

fn resolve_repo_dir(explicit: Option<PathBuf>) -> PathBuf {
    if let Some(dir) = explicit {
        return dir;
    }
    if let Ok(cwd) = env::current_dir()
        && cwd.join("mods").is_dir()
        && cwd.join("shared").is_dir()
    {
        return cwd;
    }
    if let Ok(exe) = env::current_exe() {
        for ancestor in exe.ancestors().skip(1) {
            if ancestor.join("mods").is_dir() && ancestor.join("shared").is_dir() {
                return ancestor.to_path_buf();
            }
        }
    }
    PathBuf::from(".")
}

fn format_mod_state(state: ModSyncState) -> &'static str {
    match state {
        ModSyncState::Missing => "missing",
        ModSyncState::Drifted => "drifted",
        ModSyncState::InSync => "in_sync",
    }
}

fn format_shared_state(state: SharedParityState) -> &'static str {
    match state {
        SharedParityState::Missing => "missing",
        SharedParityState::Drifted => "drifted",
        SharedParityState::InSync => "in_sync",
    }
}

fn format_layout_state(state: LayoutPatchState) -> &'static str {
    match state {
        LayoutPatchState::AlreadyMatches => "already_matches",
        LayoutPatchState::NeedsPatch => "needs_patch",
        LayoutPatchState::LayoutMissing => "layout_missing",
    }
}

fn print_status(report: &StatusReport) {
    println!("Herdr app home: {}", report.app_home.display());
    println!(
        "  runtime config: {}",
        format_mod_state(report.runtime_config_state)
    );
    for s in &report.shared {
        println!("  shared/{}: {}", s.filename, format_shared_state(s.state));
    }
    for m in &report.mods {
        let mut details = Vec::new();
        if !m.missing_files.is_empty() {
            details.push(format!("missing={}", m.missing_files.join(",")));
        }
        if !m.drifted_files.is_empty() {
            details.push(format!("drifted={}", m.drifted_files.join(",")));
        }
        if !m.extra_files.is_empty() {
            details.push(format!("extra={}", m.extra_files.join(",")));
        }
        if details.is_empty() {
            println!("  mod/{}: {}", m.name, format_mod_state(m.state));
        } else {
            println!(
                "  mod/{}: {} ({})",
                m.name,
                format_mod_state(m.state),
                details.join("; ")
            );
        }
    }
    if let Some(target) = &report.layout.target {
        println!(
            "  layout/{}: {}",
            target,
            format_layout_state(report.layout.state)
        );
    }
    println!(
        "Status: {}",
        if report.all_in_sync {
            "IN_SYNC"
        } else {
            "DRIFT_DETECTED"
        }
    );
}

fn live_terminals_from_hc() -> Option<BTreeSet<String>> {
    let out = Command::new("hc").args(["ls", "--json"]).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let val: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
    let list = val
        .as_array()
        .or_else(|| val.get("terminals").and_then(serde_json::Value::as_array))?;
    let mut live = BTreeSet::new();
    for item in list {
        if item.get("state").and_then(serde_json::Value::as_str) == Some("live")
            && let Some(addr) = item.get("address").and_then(serde_json::Value::as_str)
        {
            live.insert(addr.to_string());
        }
    }
    Some(live)
}

fn maybe_prune_view(fs: &dyn FsPort, app_home: &Path, apply: bool) -> Result<usize, String> {
    let view_path = app_home.join("view.json");
    if !fs.is_file(&view_path) {
        return Ok(0);
    }
    let Some(live) = live_terminals_from_hc() else {
        return Ok(0);
    };
    let bytes = fs.read_bytes(&view_path).map_err(|e| e.to_string())?;
    let val: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid view.json: {e}"))?;
    let (pruned, count) = prune_view_json(&val, &live);
    if apply && count > 0 {
        let mut out = serde_json::to_string_pretty(&pruned).unwrap_or_default();
        out.push('\n');
        fs.write_atomic(&view_path, out.as_bytes())
            .map_err(|e| e.to_string())?;
    }
    Ok(count)
}

fn run() -> Result<ExitCode, String> {
    let cli = Cli::parse();
    let fs = OsFsAdapter;
    let checker = CliHerdrChecker::default();

    match cli.command {
        Commands::Status {
            repo,
            app_home,
            config,
            json,
        } => {
            let repo_dir = resolve_repo_dir(repo);
            let app_home = resolve_app_home(app_home);
            let cfg_path = resolve_config_path(config);
            let cfg = load_config(&fs, &cfg_path).map_err(|e| e.to_string())?;
            let report =
                inspect_status(&fs, &repo_dir, &app_home, &cfg).map_err(|e| e.to_string())?;
            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&report).unwrap_or_default()
                );
            } else {
                print_status(&report);
            }
            Ok(ExitCode::SUCCESS)
        }
        Commands::Sync {
            check,
            apply,
            repo,
            app_home,
            config,
            prune_view,
            no_herdr_check,
            json,
        } => {
            let repo_dir = resolve_repo_dir(repo);
            let app_home = resolve_app_home(app_home);
            let cfg_path = resolve_config_path(config);
            let cfg = load_config(&fs, &cfg_path).map_err(|e| e.to_string())?;

            if apply {
                let res = apply_sync(&fs, &checker, &repo_dir, &app_home, &cfg, !no_herdr_check)
                    .map_err(|e| e.to_string())?;
                let pruned = if prune_view {
                    maybe_prune_view(&fs, &app_home, true)?
                } else {
                    0
                };
                let failed_check = res
                    .checks
                    .iter()
                    .any(|c| matches!(c.status, CheckStatus::Failed { .. }));
                if json {
                    let payload = serde_json::json!({
                        "applied_ops": res.applied_ops,
                        "checks": res.checks,
                        "report": res.report,
                        "pruned_view_entries": pruned,
                    });
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&payload).unwrap_or_default()
                    );
                } else {
                    print_status(&res.report);
                    if pruned > 0 {
                        println!("Pruned {pruned} stale attention entries from view.json");
                    }
                    for c in &res.checks {
                        match &c.status {
                            CheckStatus::Passed => println!("  check/{}: passed", c.name),
                            CheckStatus::SkippedNoApp => {
                                println!("  check/{}: skipped (herdr-app not found)", c.name)
                            }
                            CheckStatus::Failed { code, detail } => {
                                eprintln!("  check/{}: failed (code {code}): {detail}", c.name);
                            }
                        }
                    }
                }
                if res.report.all_in_sync && !failed_check {
                    Ok(ExitCode::SUCCESS)
                } else {
                    Ok(ExitCode::FAILURE)
                }
            } else {
                let plan = plan_sync(&fs, &repo_dir, &app_home, &cfg).map_err(|e| e.to_string())?;
                let report =
                    inspect_status(&fs, &repo_dir, &app_home, &cfg).map_err(|e| e.to_string())?;
                let pruned = if prune_view {
                    maybe_prune_view(&fs, &app_home, false)?
                } else {
                    0
                };
                if json {
                    let payload = serde_json::json!({
                        "plan": plan,
                        "report": report,
                        "prunable_view_entries": pruned,
                    });
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&payload).unwrap_or_default()
                    );
                } else {
                    print_status(&report);
                    if pruned > 0 {
                        println!("Would prune {pruned} stale attention entries from view.json");
                    }
                }
                if check && !report.all_in_sync {
                    Ok(ExitCode::FAILURE)
                } else {
                    Ok(ExitCode::SUCCESS)
                }
            }
        }
        Commands::Check { repo, json } => {
            let repo_dir = resolve_repo_dir(repo);
            let staging = tempfile::tempdir().map_err(|e| e.to_string())?;
            let results = check_repo_mods(&fs, &checker, &repo_dir, staging.path())
                .map_err(|e| e.to_string())?;
            let any_failed = results
                .iter()
                .any(|r| matches!(r.status, CheckStatus::Failed { .. }));
            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&results).unwrap_or_default()
                );
            } else {
                for r in &results {
                    match &r.status {
                        CheckStatus::Passed => println!("  {}: passed", r.name),
                        CheckStatus::SkippedNoApp => {
                            println!("  {}: skipped (herdr-app not found)", r.name);
                        }
                        CheckStatus::Failed { code, detail } => {
                            eprintln!("  {}: failed (code {code}): {detail}", r.name);
                        }
                    }
                }
            }
            if any_failed {
                Ok(ExitCode::FAILURE)
            } else {
                Ok(ExitCode::SUCCESS)
            }
        }
        Commands::InitConfig { config, force } => {
            let cfg_path = resolve_config_path(config);
            if fs.exists(&cfg_path) && !force {
                return Err(format!(
                    "Config already exists at {} (use --force to overwrite)",
                    cfg_path.display()
                ));
            }
            let content = default_config_toml();
            fs.write_atomic(&cfg_path, content.as_bytes())
                .map_err(|e| e.to_string())?;
            println!("Wrote default config to {}", cfg_path.display());
            Ok(ExitCode::SUCCESS)
        }
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(code) => code,
        Err(err) => {
            eprintln!("error: {err}");
            ExitCode::FAILURE
        }
    }
}
