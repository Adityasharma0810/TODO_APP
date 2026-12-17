use chrono::{SecondsFormat, Utc};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const MAX_BYTES: u64 = 1024 * 1024;
const MAX_FILES: usize = 5;
const LOG_FILE: &str = "dct.log";

struct LoggerState {
    dir: PathBuf,
    file: Option<File>,
}

static LOGGER: OnceLock<Mutex<LoggerState>> = OnceLock::new();

/// Initialises the rotating logger inside `<data_root>/logs`.
/// Safe to call more than once; later calls are ignored.
pub fn init(logs_dir: &Path) {
    if LOGGER.get().is_some() {
        return;
    }
    let _ = fs::create_dir_all(logs_dir);
    let state = LoggerState {
        dir: logs_dir.to_path_buf(),
        file: open_log(logs_dir).ok(),
    };
    let _ = LOGGER.set(Mutex::new(state));
}

fn log_path(dir: &Path) -> PathBuf {
    dir.join(LOG_FILE)
}

fn rotated_path(dir: &Path, index: usize) -> PathBuf {
    dir.join(format!("{LOG_FILE}.{index}"))
}

fn open_log(dir: &Path) -> std::io::Result<File> {
    fs::create_dir_all(dir)?;
    OpenOptions::new().create(true).append(true).open(log_path(dir))
}

fn rotate(dir: &Path) {
    let _ = fs::remove_file(rotated_path(dir, MAX_FILES - 1));
    for index in (1..MAX_FILES - 1).rev() {
        let from = rotated_path(dir, index);
        let to = rotated_path(dir, index + 1);
        if from.exists() {
            let _ = fs::rename(from, to);
        }
    }
    let current = log_path(dir);
    if current.exists() {
        let _ = fs::rename(current, rotated_path(dir, 1));
    }
}

fn write_line(level: &str, message: &str) {
    let Some(lock) = LOGGER.get() else {
        return;
    };
    let Ok(mut guard) = lock.lock() else {
        return;
    };
    // Keep each line comfortably below the per-file limit.
    let mut clean: String = message.chars().take(16_000).collect();
    clean = clean.replace(['\r', '\n'], " ");
    let stamp = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let line = format!("[{stamp}] [{level}] {clean}\n");

    let current_len = fs::metadata(log_path(&guard.dir))
        .map(|m| m.len())
        .unwrap_or(0);
    if current_len + line.len() as u64 > MAX_BYTES {
        guard.file = None;
        rotate(&guard.dir);
        guard.file = open_log(&guard.dir).ok();
    }
    if guard.file.is_none() {
        guard.file = open_log(&guard.dir).ok();
    }
    if let Some(file) = guard.file.as_mut() {
        let _ = file.write_all(line.as_bytes());
        let _ = file.flush();
    }
}

pub fn info(message: impl AsRef<str>) {
    write_line("INFO", message.as_ref());
}

pub fn warn(message: impl AsRef<str>) {
    write_line("WARN", message.as_ref());
}

pub fn error(message: impl AsRef<str>) {
    write_line("ERROR", message.as_ref());
}


