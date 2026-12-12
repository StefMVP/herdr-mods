use herdr_mods_core::{
    ActivityReadMode, AgentsPanelMode, CheckStatus, CoreError, FsPort, HerdrModsConfig,
    InMemoryChecker, InstallOp, LayoutConfig, LayoutPatchState, LonePaneHeaderMode, MemFsAdapter,
    ModSyncState, OsFsAdapter, QuickFolder, RUNTIME_CONFIG_FILENAME, SharedParityState,
    SidebarMode, ToastMode, apply_sync, check_repo_mods, default_config_toml,
    effective_enabled_mods, inspect_status, load_config, patch_layout_json, plan_sync,
    prune_view_json, runtime_config_json,
};
use serde_json::json;
use std::collections::BTreeSet;
use std::path::Path;

fn find_by_id<'a>(v: &'a serde_json::Value, id: &str) -> Option<&'a serde_json::Value> {
    if v.get("id").and_then(serde_json::Value::as_str) == Some(id) {
        return Some(v);
    }
    v.get("children")
        .and_then(serde_json::Value::as_array)?
        .iter()
        .find_map(|c| find_by_id(c, id))
}

fn seed_repo(fs: &MemFsAdapter, repo: &Path) {
    for shared in [
        "activity.js",
        "desktop-activity.js",
        "tree.js",
        "name.js",
        "runtime-config.js",
        "ui-kit.js",
        "ports/agent-catalog-port.js",
        "ports/bots-port.js",
        "ports/reports-port.js",
        "ports/signals-port.js",
        "ports/hc-message-port.js",
        "ports/transcript-port.js",
    ] {
        fs.seed_file(
            repo.join("shared").join(shared),
            format!("// shared {shared}\n").into_bytes(),
        );
    }
    for (mod_name, entry) in [
        ("sidebar-flow", "main.js"),
        ("clean-reader", "main.js"),
        ("reports", "main.js"),
        ("spaces-working", "main.js"),
        ("space-create", "main.js"),
        ("bots", "main.js"),
        ("bot-config", "main.js"),
        ("agents-collapsible", "main.js"),
        ("toast-muted", "main.js"),
        ("folio-links", "link.js"),
    ] {
        fs.seed_file(
            repo.join("mods").join(mod_name).join("mod.json"),
            format!("{{\"place\":\"none\",\"title\":\"{mod_name}\"}}\n").into_bytes(),
        );
        fs.seed_file(
            repo.join("mods").join(mod_name).join(entry),
            format!("// {mod_name} {entry}\n").into_bytes(),
        );
    }
}

#[test]
fn config_roundtrip_and_effective_mods() {
    let toml_text = default_config_toml();
    let parsed: HerdrModsConfig = toml::from_str(&toml_text).expect("valid default toml");
    assert_eq!(parsed, HerdrModsConfig::default());

    let mods_default = effective_enabled_mods(&parsed);
    assert!(!mods_default.contains(&"agents-collapsible".to_string()));
    assert!(mods_default.contains(&"sidebar-flow".to_string()));
    assert!(mods_default.contains(&"clean-reader".to_string()));
    assert!(mods_default.contains(&"toast-muted".to_string()));
    assert!(mods_default.contains(&"folio-links".to_string()));
    assert_eq!(parsed.layout.target.as_deref(), Some("minimal.json"));
    assert_eq!(parsed.layout.sidebar_mode, SidebarMode::Flow);
    assert_eq!(parsed.folio_links.folio_url, "");
    assert_eq!(parsed.reports.api_url, "");
    assert_eq!(parsed.reports.viewer_url, "");
    assert!(!parsed.signals.enabled);

    let mut split = parsed.clone();
    split.enabled_mods = vec!["spaces-working".to_string(), "space-create".to_string()];
    split.layout.agents_panel = AgentsPanelMode::Collapsible;
    split.layout.sidebar_mode = SidebarMode::Split;
    let mods_split = effective_enabled_mods(&split);
    assert!(mods_split.contains(&"agents-collapsible".to_string()));
    assert!(!mods_split.contains(&"sidebar-flow".to_string()));
    assert!(!mods_split.contains(&"clean-reader".to_string()));

    let rt = runtime_config_json(&parsed);
    assert_eq!(
        rt["spaces_working"]["activity_read_mode"],
        "in_process_then_hc"
    );
    assert_eq!(rt["space_create"]["quick_folders"][0]["label"], "Work");
    assert_eq!(rt["reports"]["limit"], 5);
    assert_eq!(rt["reports"]["api_url"], "");
    assert_eq!(rt["folio_links"]["folio_url"], "");
    assert_eq!(rt["signals"]["enabled"], false);
    assert_eq!(rt["signals"]["poll_ms"], 30_000);
    assert_eq!(rt["sidebar_flow"]["show_reports"], true);
    assert_eq!(rt["reader"]["default_mode"], "tty");
    assert_eq!(rt["reader"]["history_lines"], 240);
}

#[test]
fn layout_patch_idempotent_and_preserves_fields() {
    let raw = json!({
        "id": "root",
        "type": "row",
        "background": "canvas",
        "children": [
            {
                "id": "sidebar",
                "type": "column",
                "children": [
                    { "id": "spaces", "type": "block" },
                    { "id": "agents", "type": "block", "size": { "px": 32 } }
                ]
            },
            {
                "id": "content",
                "type": "pane"
            }
        ],
        "link_handlers": ["custom-handler"]
    });

    let cfg = LayoutConfig {
        target: Some("main.json".to_string()),
        agents_panel: AgentsPanelMode::Hidden,
        toast_mode: ToastMode::Muted,
        lone_pane_header: LonePaneHeaderMode::Hide,
        sidebar_mode: SidebarMode::Flow,
        link_handlers: vec!["folio-links".to_string()],
    };

    let (patched, state) = patch_layout_json(&raw, &cfg);
    assert_eq!(state, LayoutPatchState::NeedsPatch);
    assert_eq!(patched["background"], "canvas");
    assert_eq!(patched["toast"], "toast-muted");
    assert_eq!(patched["options"]["agents_panel"]["kind"], "switch");
    assert_eq!(patched["options"]["agents_panel"]["default"], false);
    assert!(patched["options"].get("lone_pane_header").is_none());
    assert_eq!(patched["children"][0]["children"][1]["hidden"], true);
    assert_eq!(patched["children"][1]["pane"]["lone"], false);
    assert_eq!(
        patched["link_handlers"],
        json!(["folio-links", "custom-handler"])
    );

    let (patched2, state2) = patch_layout_json(&patched, &cfg);
    assert_eq!(state2, LayoutPatchState::AlreadyMatches);
    assert_eq!(patched2, patched);

    let cfg_default = LayoutConfig {
        target: Some("main.json".to_string()),
        agents_panel: AgentsPanelMode::Collapsible,
        toast_mode: ToastMode::Default,
        lone_pane_header: LonePaneHeaderMode::Show,
        sidebar_mode: SidebarMode::Split,
        link_handlers: vec![],
    };
    let (restored, state3) = patch_layout_json(&patched, &cfg_default);
    assert_eq!(state3, LayoutPatchState::NeedsPatch);
    assert!(restored.get("toast").is_none());
    assert_eq!(restored["options"]["agents_panel"]["default"], true);
    assert!(restored["options"].get("lone_pane_header").is_none());
    assert_eq!(restored["children"][1]["pane"]["lone"], true);
    assert!(
        restored["children"][0]["children"][1]
            .get("hidden")
            .is_none()
    );
    assert_eq!(restored["link_handlers"], json!(["custom-handler"]));
}

#[test]
fn prune_view_removes_only_stale_attention_entries() {
    let view = json!({
        "active": "sp1",
        "spaces": { "sp1": "tb1" },
        "attention": {
            "t1": { "word": "working", "seen": true },
            "t2": { "word": "done", "seen": false },
            "t3": { "word": "idle", "seen": true }
        }
    });
    let live: BTreeSet<String> = ["t1".to_string(), "t3".to_string()].into_iter().collect();
    let (pruned, removed) = prune_view_json(&view, &live);
    assert_eq!(removed, 1);
    assert_eq!(pruned["active"], "sp1");
    assert!(pruned["attention"].get("t1").is_some());
    assert!(pruned["attention"].get("t2").is_none());
    assert!(pruned["attention"].get("t3").is_some());

    let (pruned2, removed2) = prune_view_json(&pruned, &live);
    assert_eq!(removed2, 0);
    assert_eq!(pruned2, pruned);
}

#[test]
fn sync_lifecycle_drift_stale_cleanup_and_fault_recovery() {
    let fs = MemFsAdapter::new();
    let repo = Path::new("/repo");
    let app_home = Path::new("/app");
    seed_repo(&fs, repo);

    let mut cfg = HerdrModsConfig::default();
    cfg.layout.target = Some("personal.json".to_string());
    cfg.layout.sidebar_mode = SidebarMode::Flow;
    cfg.enabled_mods.push("reports".to_string());
    cfg.spaces_working.activity_read_mode = ActivityReadMode::HcOnly;
    cfg.space_create.quick_folders.push(QuickFolder {
        label: "Docs".to_string(),
        path: "~/Docs".to_string(),
    });

    fs.seed_file(
        app_home.join("layouts/personal.json"),
        b"{\"id\":\"root\",\"type\":\"row\",\"children\":[{\"id\":\"agents\",\"type\":\"block\"},{\"id\":\"content\",\"type\":\"pane\"}]}\n"
            .to_vec(),
    );
    fs.seed_file(
        app_home.join("mods/toast-muted/gpui-kit.d.ts"),
        b"// generated\n".to_vec(),
    );
    fs.seed_file(
        app_home.join("mods/toast-muted/stale-extra.js"),
        b"// stale\n".to_vec(),
    );

    let before = inspect_status(&fs, repo, app_home, &cfg).expect("status before");
    assert!(!before.all_in_sync);
    assert_eq!(before.runtime_config_state, ModSyncState::Missing);
    assert_eq!(before.layout.state, LayoutPatchState::NeedsPatch);

    // Dry-run plan must not write
    fs.reset_write_count();
    let plan = plan_sync(&fs, repo, app_home, &cfg).expect("plan");
    assert_eq!(fs.write_count(), 0);
    assert!(
        plan.operations
            .iter()
            .any(|op| matches!(op, InstallOp::RemoveFile { .. }))
    );

    // Inject fault on write #3, verify error, then recover
    fs.set_fail_on_write(Some(3));
    let checker = InMemoryChecker::passing();
    let err = apply_sync(&fs, &checker, repo, app_home, &cfg, true).unwrap_err();
    assert!(matches!(err, CoreError::InjectedFault { .. }));

    fs.set_fail_on_write(None);
    let res = apply_sync(&fs, &checker, repo, app_home, &cfg, true).expect("apply recovery");
    assert!(res.report.all_in_sync);
    assert!(
        res.report
            .shared
            .iter()
            .all(|s| s.state == SharedParityState::InSync)
    );
    assert!(fs.is_file(&app_home.join("mods").join(RUNTIME_CONFIG_FILENAME)));
    assert!(fs.is_file(&app_home.join("mods/sidebar-flow/ports/reports-port.js")));
    assert!(fs.is_file(&app_home.join("mods/clean-reader/ports/transcript-port.js")));
    assert!(fs.is_file(&app_home.join("mods/reports/ports/reports-port.js")));
    assert!(fs.is_file(&app_home.join("mods/toast-muted/gpui-kit.d.ts")));
    assert!(!fs.is_file(&app_home.join("mods/toast-muted/stale-extra.js")));

    // Second apply is a no-op
    fs.reset_write_count();
    let res2 = apply_sync(&fs, &checker, repo, app_home, &cfg, false).expect("second apply");
    assert_eq!(fs.write_count(), 0);
    assert!(
        res2.applied_ops
            .iter()
            .all(|op| matches!(op, InstallOp::Skip { .. }))
    );
}

#[test]
fn os_fs_adapter_real_tempdir_roundtrip() {
    let dir = tempfile::tempdir().expect("tempdir");
    let fs = OsFsAdapter;
    let cfg_path = dir.path().join("config.toml");
    assert_eq!(
        load_config(&fs, &cfg_path).expect("missing default"),
        HerdrModsConfig::default()
    );

    fs.write_atomic(&cfg_path, default_config_toml().as_bytes())
        .expect("write config");
    assert_eq!(
        load_config(&fs, &cfg_path).expect("loaded config"),
        HerdrModsConfig::default()
    );

    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let staging = tempfile::tempdir().expect("staging");
    let checks = check_repo_mods(&fs, &InMemoryChecker::passing(), &repo, staging.path())
        .expect("check_repo_mods");
    assert_eq!(checks.len(), 10);
    assert!(checks.iter().all(|c| c.status == CheckStatus::Passed));

    // Verify optional minimal layout template parses and patches cleanly
    // without emitting invalid Herdr 0.1.20 options.*.set entries.
    let minimal_path = repo.join("layouts/minimal.json");
    let minimal_bytes = fs.read_bytes(&minimal_path).expect("read minimal layout");
    let minimal_val: serde_json::Value =
        serde_json::from_slice(&minimal_bytes).expect("parse minimal layout");
    assert_eq!(minimal_val["toast"], "toast-muted");
    assert_eq!(minimal_val["link_handlers"], json!(["folio-links"]));
    assert!(minimal_val.get("options").is_none());
    assert!(
        find_by_id(&minimal_val, "sheet")
            .and_then(|s| s.get("corners"))
            .is_none()
    );
    assert!(find_by_id(&minimal_val, "main-stack").is_some());
    assert!(find_by_id(&minimal_val, "reader").is_some());
    assert!(find_by_id(&minimal_val, "view-toggle").is_some());

    let default_minimal_cfg = LayoutConfig::default();
    let (unchanged_minimal, unchanged_state) =
        patch_layout_json(&minimal_val, &default_minimal_cfg);
    assert_eq!(unchanged_state, LayoutPatchState::AlreadyMatches);
    assert!(unchanged_minimal.get("options").is_none());

    let show_cfg = LayoutConfig {
        lone_pane_header: LonePaneHeaderMode::Show,
        ..Default::default()
    };
    let (patched_minimal, state) = patch_layout_json(&minimal_val, &show_cfg);
    assert_eq!(state, LayoutPatchState::NeedsPatch);
    assert!(patched_minimal.get("options").is_none());
    let main_node = find_by_id(&patched_minimal, "main").expect("main node");
    assert_eq!(main_node["content"]["pane"]["lone"], true);

    // Stale options referencing absent nodes or non-look pane.lone are stripped.
    let mut dirty_minimal = minimal_val;
    dirty_minimal["options"] = json!({
        "agents_panel": { "kind": "switch", "default": false },
        "lone_pane_header": { "kind": "switch", "default": false }
    });
    let (cleaned_minimal, cleaned_state) = patch_layout_json(&dirty_minimal, &default_minimal_cfg);
    assert_eq!(cleaned_state, LayoutPatchState::NeedsPatch);
    assert!(cleaned_minimal.get("options").is_none());

    // Bundled layout seeding: default config targets minimal.json and installs it automatically.
    let seeded_app = tempfile::tempdir().expect("seeded_app");
    let default_cfg = HerdrModsConfig::default();
    let status_before =
        inspect_status(&fs, &repo, seeded_app.path(), &default_cfg).expect("status before seed");
    assert_eq!(status_before.layout.state, LayoutPatchState::NeedsInstall);
    let seeded_res = apply_sync(
        &fs,
        &InMemoryChecker::passing(),
        &repo,
        seeded_app.path(),
        &default_cfg,
        false,
    )
    .expect("apply seed");
    assert!(seeded_res.report.all_in_sync);
    assert_eq!(
        seeded_res.report.layout.state,
        LayoutPatchState::AlreadyMatches
    );
    assert!(seeded_app.path().join("layouts/minimal.json").is_file());
}
