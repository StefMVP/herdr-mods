use herdr_mods_core::{
    ActivityReadMode, AgentsPanelMode, FsPort, HerdrModsConfig, InMemoryChecker, InstallOp,
    LayoutPatchState, LonePaneHeaderMode, MemFsAdapter, QuickFolder, SidebarMode, ToastMode,
    apply_sync, inspect_status, patch_layout_json, plan_sync,
};
use serde_json::json;
use std::env;
use std::path::Path;
use std::process::ExitCode;

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_add(0x9E37_79B9_7F4A_7C15))
    }

    fn next_u64(&mut self) -> u64 {
        let mut z = self.0;
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn next_bool(&mut self) -> bool {
        (self.next_u64() & 1) == 1
    }

    fn next_range(&mut self, max: usize) -> usize {
        if max == 0 {
            return 0;
        }
        usize::try_from(self.next_u64() % (max as u64)).unwrap_or(0)
    }
}

fn emit_event(kind: &str, detail: &serde_json::Value) {
    println!("{}", json!({ "event": kind, "detail": detail }));
}

fn fail_invariant(name: &str, detail: &str) -> ExitCode {
    println!(
        "{}",
        json!({ "event": "invariant", "name": name, "detail": detail })
    );
    ExitCode::from(1)
}

fn seed_repo(fs: &MemFsAdapter, repo: &Path, seed: u64) {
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
            format!("// shared {shared} v{seed}\n").into_bytes(),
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
            format!("// {mod_name} {entry} v{seed}\n").into_bytes(),
        );
    }
}

#[allow(clippy::too_many_lines)]
fn main() -> ExitCode {
    let args: Vec<String> = env::args().collect();
    let mut seed: u64 = 1;
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--seed" && i + 1 < args.len() {
            seed = args[i + 1].parse().unwrap_or(1);
            i += 2;
        } else {
            i += 1;
        }
    }

    let mut rng = Rng::new(seed);
    let fs = MemFsAdapter::new();
    let repo = Path::new("/sim/repo");
    let app_home = Path::new("/sim/app");
    seed_repo(&fs, repo, seed);

    let mut cfg = HerdrModsConfig::default();
    cfg.layout.target = Some("sim-layout.json".to_string());
    cfg.layout.agents_panel = if rng.next_bool() {
        AgentsPanelMode::Hidden
    } else {
        AgentsPanelMode::Collapsible
    };
    cfg.layout.toast_mode = if rng.next_bool() {
        ToastMode::Muted
    } else {
        ToastMode::Default
    };
    cfg.layout.lone_pane_header = if rng.next_bool() {
        LonePaneHeaderMode::Hide
    } else {
        LonePaneHeaderMode::Show
    };
    cfg.layout.sidebar_mode = SidebarMode::Flow;
    cfg.enabled_mods.push("spaces-working".to_string());
    cfg.enabled_mods.push("reports".to_string());
    cfg.layout.link_handlers = if rng.next_bool() {
        vec!["folio-links".to_string()]
    } else {
        vec![]
    };
    cfg.spaces_working.activity_read_mode = if rng.next_bool() {
        ActivityReadMode::InProcessThenHc
    } else {
        ActivityReadMode::HcOnly
    };
    cfg.space_create.quick_folders = vec![QuickFolder {
        label: "Work".to_string(),
        path: format!("~/Work/s{seed}"),
    }];

    let initial_layout = json!({
        "id": "root",
        "type": "row",
        "custom_meta": format!("seed-{seed}"),
        "link_handlers": ["user-custom"],
        "children": [
            { "id": "spaces", "type": "block" },
            { "id": "agents", "type": "block", "size": { "px": 32 } },
            { "id": "content", "type": "pane" }
        ]
    });
    let layout_path = app_home.join("layouts/sim-layout.json");
    fs.seed_file(
        &layout_path,
        serde_json::to_vec_pretty(&initial_layout).expect("layout bytes"),
    );

    // Plant stale file (including nested stale port) and generated file
    let stale_path = app_home.join("mods/spaces-working/stale-old.js");
    let gen_path = app_home.join("mods/spaces-working/gpui-kit.d.ts");
    fs.seed_file(&stale_path, b"// stale\n".to_vec());
    fs.seed_file(&gen_path, b"// generated\n".to_vec());

    emit_event("start", &json!({ "seed": seed }));

    // Invariant 1: dry run causes zero writes
    let before_snap = fs.snapshot();
    fs.reset_write_count();
    let _ = plan_sync(&fs, repo, app_home, &cfg).expect("plan");
    let _ = inspect_status(&fs, repo, app_home, &cfg).expect("inspect");
    if fs.write_count() != 0 || fs.snapshot() != before_snap {
        return fail_invariant(
            "dry_run_no_mutation",
            "plan_sync or inspect_status mutated state",
        );
    }

    // Invariant 2: fault mid-sync then restart converges cleanly
    let fault_at = 1 + rng.next_range(6);
    fs.set_fail_on_write(Some(fault_at));
    let checker = InMemoryChecker::passing();
    let fault_res = apply_sync(&fs, &checker, repo, app_home, &cfg, true);
    if fault_res.is_ok() {
        return fail_invariant(
            "fault_recovery_converges",
            "expected injected fault to fail sync",
        );
    }
    emit_event("fault_injected", &json!({ "write": fault_at }));

    fs.set_fail_on_write(None);
    let recovered = match apply_sync(&fs, &checker, repo, app_home, &cfg, true) {
        Ok(r) => r,
        Err(e) => return fail_invariant("fault_recovery_converges", &e.to_string()),
    };
    if !recovered.report.all_in_sync {
        return fail_invariant("fault_recovery_converges", "status not in sync after retry");
    }

    // Invariant 2b: sidebar-flow and reports shared ports synced cleanly
    let required_ports = [
        app_home.join("mods/sidebar-flow/ports/bots-port.js"),
        app_home.join("mods/sidebar-flow/ports/reports-port.js"),
        app_home.join("mods/sidebar-flow/ports/signals-port.js"),
        app_home.join("mods/clean-reader/ports/transcript-port.js"),
        app_home.join("mods/reports/ports/reports-port.js"),
    ];
    for p in required_ports {
        if !fs.is_file(&p) {
            return fail_invariant(
                "shared_ports_synced",
                &format!("missing synced shared port {}", p.display()),
            );
        }
    }

    // Invariant 3: stale files removed, generated files preserved
    if fs.is_file(&stale_path) {
        return fail_invariant(
            "stale_files_removed_generated_preserved",
            "stale file survived sync",
        );
    }
    if !fs.is_file(&gen_path) {
        return fail_invariant(
            "stale_files_removed_generated_preserved",
            "generated gpui-kit.d.ts was deleted",
        );
    }

    // Invariant 4: layout patch preserves unrelated fields, sets lone_pane_header, and is idempotent
    let layout_bytes = fs.read_bytes(&layout_path).expect("read patched layout");
    let layout_val: serde_json::Value =
        serde_json::from_slice(&layout_bytes).expect("parse layout");
    if layout_val["custom_meta"] != format!("seed-{seed}") {
        return fail_invariant(
            "layout_patch_idempotent_and_non_destructive",
            "custom_meta lost",
        );
    }
    if layout_val
        .get("options")
        .and_then(|o| o.get("agents_panel"))
        .is_none()
    {
        return fail_invariant(
            "layout_patch_idempotent_and_non_destructive",
            "agents_panel option missing when agents node exists",
        );
    }
    if layout_val
        .get("options")
        .and_then(|o| o.get("lone_pane_header"))
        .is_some()
    {
        return fail_invariant(
            "layout_patch_idempotent_and_non_destructive",
            "invalid options.lone_pane_header must not be emitted",
        );
    }
    let minimal_like = json!({
        "id": "root",
        "type": "row",
        "children": [
            { "id": "main", "type": "block", "content": { "tab": "active", "pane": {} } }
        ]
    });
    let (minimal_patched, _) = patch_layout_json(&minimal_like, &cfg.layout);
    if minimal_patched.get("options").is_some() {
        return fail_invariant(
            "layout_patch_idempotent_and_non_destructive",
            "options block emitted for layout without agents node",
        );
    }
    let expected_lone = matches!(cfg.layout.lone_pane_header, LonePaneHeaderMode::Show);
    if layout_val["children"][2]["pane"]["lone"] != json!(expected_lone) {
        return fail_invariant(
            "layout_patch_idempotent_and_non_destructive",
            "content.pane.lone mismatch",
        );
    }
    let (re_patched, re_state) = patch_layout_json(&layout_val, &cfg.layout);
    if re_state != LayoutPatchState::AlreadyMatches || re_patched != layout_val {
        return fail_invariant(
            "layout_patch_idempotent_and_non_destructive",
            "layout patch not idempotent",
        );
    }

    // Invariant 5: second apply is a pure no-op
    fs.reset_write_count();
    let second = apply_sync(&fs, &checker, repo, app_home, &cfg, false).expect("second apply");
    let non_skip = second
        .applied_ops
        .iter()
        .filter(|op| !matches!(op, InstallOp::Skip { .. }))
        .count();
    if fs.write_count() != 0 || non_skip != 0 {
        return fail_invariant(
            "idempotent_converged_sync",
            "second apply performed mutations",
        );
    }

    emit_event(
        "pass",
        &json!({ "seed": seed, "ops": recovered.applied_ops.len() }),
    );
    ExitCode::SUCCESS
}
