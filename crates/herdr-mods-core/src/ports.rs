use crate::error::CoreError;
use crate::state::CheckStatus;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

pub trait FsPort {
    fn exists(&self, path: &Path) -> bool;
    fn is_dir(&self, path: &Path) -> bool;
    fn is_file(&self, path: &Path) -> bool;
    fn read_bytes(&self, path: &Path) -> Result<Vec<u8>, CoreError>;
    fn write_atomic(&self, path: &Path, bytes: &[u8]) -> Result<(), CoreError>;
    fn remove_entry(&self, path: &Path) -> Result<(), CoreError>;
    fn list_dir(&self, path: &Path) -> Result<Vec<String>, CoreError>;
    fn create_dir_all(&self, path: &Path) -> Result<(), CoreError>;
}

pub trait HerdrCheckerPort {
    fn check_mod(&self, mod_dir: &Path) -> CheckStatus;
}

#[derive(Debug, Default)]
pub struct OsFsAdapter;

impl FsPort for OsFsAdapter {
    fn exists(&self, path: &Path) -> bool {
        path.exists()
    }

    fn is_dir(&self, path: &Path) -> bool {
        path.is_dir()
    }

    fn is_file(&self, path: &Path) -> bool {
        path.is_file()
    }

    fn read_bytes(&self, path: &Path) -> Result<Vec<u8>, CoreError> {
        fs::read(path).map_err(|e| CoreError::Io {
            path: path.to_path_buf(),
            detail: e.to_string(),
        })
    }

    fn write_atomic(&self, path: &Path, bytes: &[u8]) -> Result<(), CoreError> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| CoreError::Io {
                path: parent.to_path_buf(),
                detail: e.to_string(),
            })?;
        }
        let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
        let tmp = path.with_file_name(format!(".{file_name}.{}.tmp", std::process::id()));
        fs::write(&tmp, bytes).map_err(|e| CoreError::Io {
            path: tmp.clone(),
            detail: e.to_string(),
        })?;
        fs::rename(&tmp, path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            CoreError::Io {
                path: path.to_path_buf(),
                detail: e.to_string(),
            }
        })
    }

    fn remove_entry(&self, path: &Path) -> Result<(), CoreError> {
        if !path.exists() {
            return Ok(());
        }
        if path.is_dir() {
            fs::remove_dir_all(path)
        } else {
            fs::remove_file(path)
        }
        .map_err(|e| CoreError::Io {
            path: path.to_path_buf(),
            detail: e.to_string(),
        })
    }

    fn list_dir(&self, path: &Path) -> Result<Vec<String>, CoreError> {
        let mut names = Vec::new();
        let entries = fs::read_dir(path).map_err(|e| CoreError::Io {
            path: path.to_path_buf(),
            detail: e.to_string(),
        })?;
        for entry in entries {
            let entry = entry.map_err(|e| CoreError::Io {
                path: path.to_path_buf(),
                detail: e.to_string(),
            })?;
            if let Some(name) = entry.file_name().to_str() {
                names.push(name.to_string());
            }
        }
        names.sort();
        Ok(names)
    }

    fn create_dir_all(&self, path: &Path) -> Result<(), CoreError> {
        fs::create_dir_all(path).map_err(|e| CoreError::Io {
            path: path.to_path_buf(),
            detail: e.to_string(),
        })
    }
}

#[derive(Debug, Default)]
struct MemFsState {
    files: BTreeMap<PathBuf, Vec<u8>>,
    dirs: BTreeSet<PathBuf>,
    write_count: usize,
    fail_on_write: Option<usize>,
}

#[derive(Debug, Default)]
pub struct MemFsAdapter {
    state: Mutex<MemFsState>,
}

impl MemFsAdapter {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn seed_file(&self, path: impl Into<PathBuf>, bytes: impl Into<Vec<u8>>) {
        let path = path.into();
        let mut guard = self.state.lock().expect("memfs lock");
        let mut cur = path.parent();
        while let Some(dir) = cur {
            if dir.as_os_str().is_empty() {
                break;
            }
            guard.dirs.insert(dir.to_path_buf());
            cur = dir.parent();
        }
        guard.files.insert(path, bytes.into());
    }

    pub fn set_fail_on_write(&self, nth: Option<usize>) {
        let mut guard = self.state.lock().expect("memfs lock");
        guard.fail_on_write = nth;
    }

    pub fn reset_write_count(&self) {
        let mut guard = self.state.lock().expect("memfs lock");
        guard.write_count = 0;
    }

    #[must_use]
    pub fn write_count(&self) -> usize {
        self.state.lock().expect("memfs lock").write_count
    }

    #[must_use]
    pub fn snapshot(&self) -> BTreeMap<PathBuf, Vec<u8>> {
        self.state.lock().expect("memfs lock").files.clone()
    }
}

impl FsPort for MemFsAdapter {
    fn exists(&self, path: &Path) -> bool {
        let guard = self.state.lock().expect("memfs lock");
        guard.files.contains_key(path) || guard.dirs.contains(path)
    }

    fn is_dir(&self, path: &Path) -> bool {
        let guard = self.state.lock().expect("memfs lock");
        guard.dirs.contains(path)
    }

    fn is_file(&self, path: &Path) -> bool {
        let guard = self.state.lock().expect("memfs lock");
        guard.files.contains_key(path)
    }

    fn read_bytes(&self, path: &Path) -> Result<Vec<u8>, CoreError> {
        let guard = self.state.lock().expect("memfs lock");
        guard.files.get(path).cloned().ok_or_else(|| CoreError::Io {
            path: path.to_path_buf(),
            detail: "not found".to_string(),
        })
    }

    fn write_atomic(&self, path: &Path, bytes: &[u8]) -> Result<(), CoreError> {
        let mut guard = self.state.lock().expect("memfs lock");
        guard.write_count += 1;
        if guard.fail_on_write == Some(guard.write_count) {
            return Err(CoreError::InjectedFault {
                path: path.to_path_buf(),
                detail: format!(
                    "simulated atomic write failure on write #{}",
                    guard.write_count
                ),
            });
        }
        let mut cur = path.parent();
        while let Some(dir) = cur {
            if dir.as_os_str().is_empty() {
                break;
            }
            guard.dirs.insert(dir.to_path_buf());
            cur = dir.parent();
        }
        guard.files.insert(path.to_path_buf(), bytes.to_vec());
        Ok(())
    }

    fn remove_entry(&self, path: &Path) -> Result<(), CoreError> {
        let mut guard = self.state.lock().expect("memfs lock");
        guard.files.remove(path);
        guard.dirs.remove(path);
        guard.files.retain(|k, _| !k.starts_with(path));
        guard.dirs.retain(|k| !k.starts_with(path));
        Ok(())
    }

    fn list_dir(&self, path: &Path) -> Result<Vec<String>, CoreError> {
        let guard = self.state.lock().expect("memfs lock");
        if !guard.dirs.contains(path) {
            return Err(CoreError::Io {
                path: path.to_path_buf(),
                detail: "directory not found".to_string(),
            });
        }
        let mut names = BTreeSet::new();
        for key in guard.files.keys().chain(guard.dirs.iter()) {
            if let Ok(rel) = key.strip_prefix(path)
                && let Some(first) = rel.components().next()
                && let Some(s) = first.as_os_str().to_str()
            {
                names.insert(s.to_string());
            }
        }
        Ok(names.into_iter().collect())
    }

    fn create_dir_all(&self, path: &Path) -> Result<(), CoreError> {
        let mut guard = self.state.lock().expect("memfs lock");
        let mut cur = Some(path);
        while let Some(dir) = cur {
            if dir.as_os_str().is_empty() {
                break;
            }
            guard.dirs.insert(dir.to_path_buf());
            cur = dir.parent();
        }
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct CliHerdrChecker {
    pub binary: String,
}

impl Default for CliHerdrChecker {
    fn default() -> Self {
        Self {
            binary: "herdr-app".to_string(),
        }
    }
}

impl HerdrCheckerPort for CliHerdrChecker {
    fn check_mod(&self, mod_dir: &Path) -> CheckStatus {
        match Command::new(&self.binary)
            .arg("check")
            .arg(mod_dir)
            .output()
        {
            Ok(out) if out.status.success() => CheckStatus::Passed,
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let detail = if stderr.is_empty() { stdout } else { stderr };
                CheckStatus::Failed {
                    code: out.status.code().unwrap_or(1),
                    detail,
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => CheckStatus::SkippedNoApp,
            Err(err) => CheckStatus::Failed {
                code: 1,
                detail: err.to_string(),
            },
        }
    }
}

#[derive(Debug, Clone)]
pub struct InMemoryChecker {
    pub status: CheckStatus,
}

impl InMemoryChecker {
    #[must_use]
    pub fn passing() -> Self {
        Self {
            status: CheckStatus::Passed,
        }
    }
}

impl HerdrCheckerPort for InMemoryChecker {
    fn check_mod(&self, _mod_dir: &Path) -> CheckStatus {
        self.status.clone()
    }
}
