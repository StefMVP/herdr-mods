use std::fs;
use std::path::PathBuf;
use std::process::Command;

fn bin_path() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_herdr-mods"))
}

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

#[test]
fn cli_init_status_sync_and_idempotency() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let app_home = tmp.path().join("herdr-app");
    let cfg_path = tmp.path().join("config.toml");
    fs::create_dir_all(app_home.join("layouts")).expect("layouts dir");
    fs::write(
        app_home.join("layouts/custom.json"),
        r#"{"id":"root","type":"row","children":[{"id":"agents","type":"block"}]}"#,
    )
    .expect("write layout");

    // 1. init-config
    let init = Command::new(bin_path())
        .args(["init-config", "--config", cfg_path.to_str().unwrap()])
        .output()
        .expect("run init-config");
    assert!(
        init.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&init.stderr)
    );
    assert!(cfg_path.is_file());

    // Patch config to target custom.json (replacing default target = "minimal.json")
    let mut cfg_text = fs::read_to_string(&cfg_path).expect("read cfg");
    cfg_text = cfg_text.replace("target = \"minimal.json\"", "target = \"custom.json\"");
    fs::write(&cfg_path, cfg_text).expect("update cfg");

    // 2. sync --check fails before apply
    let check_before = Command::new(bin_path())
        .args([
            "sync",
            "--check",
            "--repo",
            repo_root().to_str().unwrap(),
            "--app-home",
            app_home.to_str().unwrap(),
            "--config",
            cfg_path.to_str().unwrap(),
        ])
        .output()
        .expect("run sync --check before");
    assert!(!check_before.status.success());

    // 3. sync --apply --no-herdr-check --json succeeds
    let apply = Command::new(bin_path())
        .args([
            "sync",
            "--apply",
            "--no-herdr-check",
            "--json",
            "--repo",
            repo_root().to_str().unwrap(),
            "--app-home",
            app_home.to_str().unwrap(),
            "--config",
            cfg_path.to_str().unwrap(),
        ])
        .output()
        .expect("run sync --apply");
    assert!(
        apply.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&apply.stderr)
    );
    let parsed: serde_json::Value = serde_json::from_slice(&apply.stdout).expect("valid json");
    assert_eq!(parsed["report"]["all_in_sync"], true);

    // 4. sync --check succeeds after apply
    let check_after = Command::new(bin_path())
        .args([
            "sync",
            "--check",
            "--repo",
            repo_root().to_str().unwrap(),
            "--app-home",
            app_home.to_str().unwrap(),
            "--config",
            cfg_path.to_str().unwrap(),
        ])
        .output()
        .expect("run sync --check after");
    assert!(check_after.status.success());
}
