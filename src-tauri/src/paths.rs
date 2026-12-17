use crate::error::AppError;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const DEFAULT_DATA_DIR_NAME: &str = "DCT_Data";
pub const LOCATION_FILE_NAME: &str = "data_location.json";
pub const DB_FILE_NAME: &str = "app.db";

static ACTIVE_ROOT: OnceLock<PathBuf> = OnceLock::new();

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RootSource {
    Cli,
    Env,
    LocationFile,
    Default,
}

impl RootSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Cli => "command line",
            Self::Env => "DCT_DATA_DIR environment variable",
            Self::LocationFile => "data_location.json",
            Self::Default => "default",
        }
    }
}

#[derive(Debug, Clone)]
pub struct RootCandidate {
    pub root: PathBuf,
    pub source: RootSource,
}

pub enum ResolveOutcome {
    Candidate(RootCandidate),
    InvalidLocation(String),
}

/// Removes the Windows extended-length prefix so paths are pleasant to display and compare.
pub fn clean_prefix(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

pub fn absolutize(path: &Path, base: &Path) -> PathBuf {
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        base.join(path)
    };
    if let Ok(canonical) = fs::canonicalize(&joined) {
        clean_prefix(&canonical)
    } else {
        clean_prefix(&joined)
    }
}

/// The folder that contains the running executable. The portable default data folder lives here.
pub fn exe_dir() -> Result<PathBuf, AppError> {
    let exe = std::env::current_exe().map_err(|e| {
        AppError::other(format!("Could not locate the application executable: {e}"))
    })?;
    let parent = exe
        .parent()
        .ok_or_else(|| AppError::other("The application executable has no parent folder."))?;
    Ok(absolutize(parent, parent))
}

pub fn default_root() -> Result<PathBuf, AppError> {
    Ok(exe_dir()?.join(DEFAULT_DATA_DIR_NAME))
}

pub fn location_file() -> Result<PathBuf, AppError> {
    Ok(exe_dir()?.join(LOCATION_FILE_NAME))
}

/// Sets the active data root once per process. All file paths are derived from data_root().
pub fn set_data_root(root: &Path) -> Result<(), AppError> {
    let normalized = absolutize(
        root,
        &std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
    );
    if let Some(existing) = ACTIVE_ROOT.get() {
        if same_path(existing, &normalized) {
            return Ok(());
        }
        return Err(AppError::other(
            "The data folder cannot be changed inside the running process.",
        ));
    }
    ACTIVE_ROOT
        .set(normalized)
        .map_err(|_| AppError::other("The data folder was already initialised."))
}

pub fn is_data_root_set() -> bool {
    ACTIVE_ROOT.get().is_some()
}

/// The single source of truth for the active data folder. Never use shell/profile path helpers.
pub fn data_root() -> Result<PathBuf, AppError> {
    ACTIVE_ROOT
        .get()
        .cloned()
        .ok_or_else(|| AppError::DataUnavailable("No data folder has been selected yet.".into()))
}

pub fn settings_path(root: &Path) -> PathBuf {
    root.join("settings.json")
}

/// Creates the complete folder layout under a data root.
pub fn ensure_layout(root: &Path) -> Result<(), AppError> {
    crate::legacy::protect(root)?;
    for dir in ["", "webview", "backups", "exports", "logs", "tmp"] {
        let path = if dir.is_empty() {
            root.to_path_buf()
        } else {
            root.join(dir)
        };
        fs::create_dir_all(&path).map_err(|e| {
            AppError::other(format!(
                "Could not create data folder '{}': {e}",
                path.display()
            ))
        })?;
    }
    Ok(())
}

/// Removes temporary files on exit. The folder is recreated at the next startup.
pub fn cleanup_tmp() {
    let Ok(root) = data_root() else {
        return;
    };
    let tmp = root.join("tmp");
    if tmp.exists() {
        if let Err(error) = fs::remove_dir_all(&tmp) {
            crate::logger::warn(format!("Could not clean tmp folder: {error}"));
        }
    }
}

/// Writes bytes atomically using a temporary file in the same folder, then renames it.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::other("Target path has no parent folder."))?;
    fs::create_dir_all(parent)?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| AppError::other("Target path has no file name."))?;
    let tmp = parent.join(format!("{file_name}.{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = File::create_new(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(tmp);
        return Err(e.into());
    }
    Ok(())
}

pub fn sha256_file(path: &Path) -> Result<String, AppError> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Case-insensitive comparison key for a Windows path. `.` and `..` segments are resolved
/// lexically (without touching the file system) so that `D:\Data\..\other` is correctly seen
/// as outside `D:\Data`, even when the target does not exist yet.
fn path_key(path: &Path) -> String {
    let text = clean_prefix(path).to_string_lossy().replace('/', "\\");
    let raw: Vec<&str> = text.split('\\').collect();
    let mut parts: Vec<&str> = Vec::with_capacity(raw.len());
    let mut locked = 0usize;
    for (index, part) in raw.iter().copied().enumerate() {
        if index == 0 {
            if !part.is_empty() {
                parts.push(part);
                locked = 1;
            }
            continue;
        }
        match part {
            "" | "." => {}
            ".." => {
                if parts.len() > locked {
                    parts.pop();
                } else if index > 0 && raw.first().copied() == Some("") {
                    // `..` above a drive-less root stays at the root.
                } else if parts.len() == 1 && parts[0].ends_with(':') {
                    // `..` above a drive root (C:\) stays at the drive root.
                } else {
                    parts.push("..");
                    locked = parts.len();
                }
            }
            other => parts.push(other),
        }
    }
    parts.join("\\").trim_end_matches('\\').to_lowercase()
}

pub fn same_path(a: &Path, b: &Path) -> bool {
    path_key(a) == path_key(b)
}

/// True when `child` is the same as, or nested inside, `parent`.
pub fn is_inside(child: &Path, parent: &Path) -> bool {
    let child_key = path_key(child);
    let parent_key = path_key(parent);
    if child_key == parent_key {
        return true;
    }
    if parent_key.is_empty() {
        return false;
    }
    let prefix = if parent_key.ends_with('\\') {
        parent_key
    } else {
        format!("{parent_key}\\")
    };
    child_key.starts_with(&prefix)
}

pub fn is_drive_root(path: &Path) -> bool {
    path.parent().is_none()
}

/// Parses `--data-dir <path>` or `--data-dir=<path>` from process arguments.
pub fn parse_data_dir_arg(args: &[String]) -> Option<String> {
    let mut index = 0;
    while index < args.len() {
        let arg = &args[index];
        if arg == "--data-dir" {
            if let Some(value) = args.get(index + 1) {
                let trimmed = value.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
            return None;
        }
        if let Some(value) = arg.strip_prefix("--data-dir=") {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
            return None;
        }
        index += 1;
    }
    None
}

pub fn has_flag(args: &[String], flag: &str) -> bool {
    args.iter().any(|a| a == flag)
}

/// Removes data-directory override arguments before a clean relaunch.
pub fn args_without_data_dir(args: &[String]) -> Vec<String> {
    let mut result = Vec::new();
    let mut index = 0;
    let mut skip_next = false;
    for arg in args {
        if skip_next {
            skip_next = false;
            continue;
        }
        if index == 0 {
            result.push(arg.clone());
            index += 1;
            continue;
        }
        if arg == "--data-dir" {
            skip_next = true;
            index += 1;
            continue;
        }
        if arg.starts_with("--data-dir=") {
            index += 1;
            continue;
        }
        result.push(arg.clone());
        index += 1;
    }
    result
}

pub fn read_location_file_from(exe_dir: &Path) -> Result<Option<PathBuf>, String> {
    let file = exe_dir.join(LOCATION_FILE_NAME);
    if !file.exists() {
        return Ok(None);
    }
    let text =
        fs::read_to_string(&file).map_err(|e| format!("Could not read data_location.json: {e}"))?;
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| format!("data_location.json is not valid JSON: {e}"))?;
    let raw = value
        .get("data_root")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| {
            "data_location.json is missing a non-empty 'data_root' field.".to_string()
        })?;
    let path = PathBuf::from(raw);
    Ok(Some(absolutize(&path, exe_dir)))
}

/// Writes the only bootstrap file the app is allowed to create outside the data folder.
pub fn write_location_file(path: &Path) -> Result<(), AppError> {
    let file = location_file()?;
    let body = serde_json::to_vec(&serde_json::json!({ "data_root": path.to_string_lossy() }))?;
    let mut bytes = body;
    bytes.push(b'\n');
    atomic_write(&file, &bytes)
}

pub fn remove_location_file() -> Result<(), AppError> {
    let file = location_file()?;
    if file.exists() {
        fs::remove_file(&file)?;
    }
    Ok(())
}

/// Resolves the data root candidate with the documented priority:
/// --data-dir > DCT_DATA_DIR > data_location.json > DCT_Data next to the executable.
pub fn resolve_candidate(
    args: &[String],
    env_value: Option<&str>,
    exe_dir: &Path,
) -> ResolveOutcome {
    let cwd = std::env::current_dir().unwrap_or_else(|_| exe_dir.to_path_buf());
    if let Some(raw) = parse_data_dir_arg(args) {
        return ResolveOutcome::Candidate(RootCandidate {
            root: absolutize(Path::new(&raw), &cwd),
            source: RootSource::Cli,
        });
    }
    if let Some(raw) = env_value.map(str::trim).filter(|v| !v.is_empty()) {
        return ResolveOutcome::Candidate(RootCandidate {
            root: absolutize(Path::new(raw), &cwd),
            source: RootSource::Env,
        });
    }
    match read_location_file_from(exe_dir) {
        Ok(Some(root)) => ResolveOutcome::Candidate(RootCandidate {
            root,
            source: RootSource::LocationFile,
        }),
        Ok(None) => ResolveOutcome::Candidate(RootCandidate {
            root: absolutize(&exe_dir.join(DEFAULT_DATA_DIR_NAME), exe_dir),
            source: RootSource::Default,
        }),
        Err(message) => ResolveOutcome::InvalidLocation(message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parses_both_data_dir_forms() {
        assert_eq!(
            parse_data_dir_arg(&strings(&["app.exe", "--data-dir", "D:\\Data"])),
            Some("D:\\Data".into())
        );
        assert_eq!(
            parse_data_dir_arg(&strings(&["app.exe", "--data-dir=D:\\Data"])),
            Some("D:\\Data".into())
        );
        assert_eq!(parse_data_dir_arg(&strings(&["app.exe"])), None);
    }

    #[test]
    fn strips_data_dir_for_relaunch() {
        let cleaned = args_without_data_dir(&strings(&[
            "app.exe",
            "--data-dir",
            "D:\\Data",
            "--smoke-test",
        ]));
        assert_eq!(cleaned, strings(&["app.exe", "--smoke-test"]));
        let cleaned = args_without_data_dir(&strings(&["app.exe", "--data-dir=D:\\Data"]));
        assert_eq!(cleaned, strings(&["app.exe"]));
    }

    #[test]
    fn priority_is_cli_then_env_then_file_then_default() {
        let temp = tempfile::tempdir().expect("tempdir");
        let outcome = resolve_candidate(
            &strings(&["app.exe", "--data-dir", "cli-dir"]),
            Some("env-dir"),
            temp.path(),
        );
        match outcome {
            ResolveOutcome::Candidate(c) => {
                assert_eq!(c.source, RootSource::Cli);
                assert!(c.root.ends_with("cli-dir"));
            }
            _ => panic!("expected candidate"),
        }
        let outcome = resolve_candidate(&strings(&["app.exe"]), Some("env-dir"), temp.path());
        match outcome {
            ResolveOutcome::Candidate(c) => assert_eq!(c.source, RootSource::Env),
            _ => panic!("expected candidate"),
        }
        fs::write(
            temp.path().join(LOCATION_FILE_NAME),
            r#"{"data_root":"custom-dir"}"#,
        )
        .expect("write bootstrap");
        let outcome = resolve_candidate(&strings(&["app.exe"]), None, temp.path());
        match outcome {
            ResolveOutcome::Candidate(c) => {
                assert_eq!(c.source, RootSource::LocationFile);
                assert!(c.root.ends_with("custom-dir"));
            }
            _ => panic!("expected candidate"),
        }
    }

    #[test]
    fn default_root_is_next_to_exe() {
        let temp = tempfile::tempdir().expect("tempdir");
        let outcome = resolve_candidate(&strings(&["app.exe"]), None, temp.path());
        match outcome {
            ResolveOutcome::Candidate(c) => {
                assert_eq!(c.source, RootSource::Default);
                assert!(c.root.ends_with(DEFAULT_DATA_DIR_NAME));
            }
            _ => panic!("expected candidate"),
        }
    }

    #[test]
    fn invalid_location_file_is_reported() {
        let temp = tempfile::tempdir().expect("tempdir");
        fs::write(temp.path().join(LOCATION_FILE_NAME), "{not json").expect("write");
        assert!(matches!(
            resolve_candidate(&strings(&["app.exe"]), None, temp.path()),
            ResolveOutcome::InvalidLocation(_)
        ));
    }

    #[test]
    fn inside_checks_are_case_insensitive_and_component_aware() {
        assert!(is_inside(
            Path::new(r"D:\Data\sub\file.db"),
            Path::new(r"d:\data")
        ));
        assert!(!is_inside(
            Path::new(r"D:\Data2\file.db"),
            Path::new(r"D:\Data")
        ));
        assert!(is_inside(Path::new(r"D:\Data"), Path::new(r"D:\Data")));
    }

    #[test]
    fn inside_checks_resolve_parent_and_current_segments() {
        // A sibling folder reached through `..` is outside, even if the path starts with the root.
        assert!(!is_inside(
            Path::new(r"D:\Data\..\smoke-external\dct-tasks.csv"),
            Path::new(r"D:\Data")
        ));
        assert!(!is_inside(
            Path::new(r"D:\Data\..\Data2"),
            Path::new(r"D:\Data")
        ));
        // `..` that stays inside the root is still inside.
        assert!(is_inside(
            Path::new(r"D:\Data\sub\..\exports\file.json"),
            Path::new(r"D:\Data")
        ));
        assert!(same_path(
            Path::new(r"D:\Data\.\sub\.."),
            Path::new(r"d:\data")
        ));
        assert!(!same_path(Path::new(r"D:\Data"), Path::new(r"D:\Data\..")));
        // `..` never climbs above a drive root.
        assert!(same_path(Path::new(r"D:\..\Data"), Path::new(r"D:\Data")));
        assert!(same_path(
            Path::new(r"D:\Data\sub\..\..\..\Data"),
            Path::new(r"d:\data")
        ));
    }

    #[test]
    fn atomic_write_replaces_existing_file() {
        let temp = tempfile::tempdir().expect("tempdir");
        let target = temp.path().join("settings.json");
        atomic_write(&target, b"one").expect("write one");
        atomic_write(&target, b"two").expect("write two");
        assert_eq!(fs::read_to_string(&target).expect("read"), "two");
        assert!(!temp.path().join("settings.json.tmp").exists());
    }
}
