use crate::backup;
use crate::db;
use crate::error::AppError;
use crate::logger;
use crate::paths;
use crate::settings::Settings;
use crate::state::AppState;
use crate::windows::{MAIN_LABEL, WIDGET_LABEL};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelocateResult {
    pub new_root: String,
    pub files_copied: usize,
    pub bytes_copied: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteOldResult {
    pub removed: Vec<String>,
    pub message: String,
}

fn collect_entries(source: &Path) -> Result<Vec<PathBuf>, AppError> {
    let mut files = Vec::new();
    let mut dirs = Vec::new();
    fn walk(
        root: &Path,
        current: &Path,
        files: &mut Vec<PathBuf>,
        dirs: &mut Vec<PathBuf>,
    ) -> Result<(), AppError> {
        for entry in fs::read_dir(current)? {
            let entry = entry?;
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let relative = path.strip_prefix(root).unwrap_or(&path).to_path_buf();
            if relative.components().count() == 1 {
                // tmp is recreated empty on the next start; logs are copied normally.
                if matches!(name.as_str(), "tmp" | "webview") {
                    continue;
                }
                if name == "app.db-wal"
                    || name == "app.db-shm"
                    || name == "app.db.restore.tmp"
                    || name == "app.db.tmp"
                {
                    continue;
                }
            }
            let file_type = entry.file_type()?;
            if file_type.is_dir() {
                dirs.push(relative);
                walk(root, &path, files, dirs)?;
            } else if file_type.is_file() {
                files.push(relative);
            }
        }
        Ok(())
    }
    walk(source, source, &mut files, &mut dirs)?;
    dirs.sort();
    files.sort();
    Ok(dirs.into_iter().chain(files).collect())
}

fn remove_partial_target(target: &Path) {
    if target.is_dir() {
        if let Err(error) = fs::remove_dir_all(target) {
            logger::warn(format!(
                "Could not clean up incomplete target folder '{}': {error}",
                target.display()
            ));
        }
    }
}

fn is_empty_dir(path: &Path) -> Result<bool, AppError> {
    let mut entries = fs::read_dir(path)?;
    Ok(entries.next().is_none())
}

/// Copies the complete data folder to a new, empty location, verifies every copied file
/// with SHA-256, rewrites the bootstrap file and relaunches the app from the new folder.
pub fn change_data_folder(app: &AppHandle, new_path: &str) -> Result<RelocateResult, AppError> {
    let state = app.state::<AppState>();
    let old_root = paths::data_root()?;
    let exe_dir = paths::exe_dir()?;
    let default_root = paths::absolutize(&exe_dir.join(paths::DEFAULT_DATA_DIR_NAME), &exe_dir);

    let raw = new_path.trim();
    if raw.is_empty() {
        return Err(AppError::validation("Choose a new data folder."));
    }
    let base = std::env::current_dir().unwrap_or_else(|_| old_root.clone());
    let target = paths::absolutize(Path::new(raw), &base);
    crate::legacy::protect(&target)?;
    if target.file_name().is_none() || paths::is_drive_root(&target) {
        return Err(AppError::validation(
            "Choose a folder (for example D:\\DCT_Data), not the root of a drive.",
        ));
    }
    if paths::same_path(&old_root, &target) {
        return Err(AppError::validation(
            "The new folder is already the current data folder.",
        ));
    }
    if paths::is_inside(&target, &old_root) {
        return Err(AppError::validation(
            "The new folder cannot be inside the current data folder. Choose a separate, empty folder.",
        ));
    }
    if paths::is_inside(&old_root, &target) {
        return Err(AppError::validation(
            "The new folder cannot contain the current data folder. Choose a separate, empty folder.",
        ));
    }
    if target.exists() {
        if !target.is_dir() {
            return Err(AppError::validation(
                "The selected path is a file, not a folder.",
            ));
        }
        if !is_empty_dir(&target)? {
            return Err(AppError::validation(
                "The selected folder is not empty. To protect your files, choose an empty or new folder.",
            ));
        }
    }

    // Do not allow two migrations at once.
    if state.migrating.swap(true, Ordering::SeqCst) {
        return Err(AppError::DataUnavailable(
            "The data folder is already being moved.".into(),
        ));
    }

    // Validation happening after this point can fail cleanly; windows are only destroyed
    // once the target exists and the copy is about to start.
    run_migration(app, &old_root, &target, &default_root)
}

fn run_migration(
    app: &AppHandle,
    old_root: &Path,
    target: &Path,
    default_root: &Path,
) -> Result<RelocateResult, AppError> {
    let state = app.state::<AppState>();
    let created_target = !target.exists();

    // Phase 1: everything here can fail while the main window is still alive and usable.
    let preparation = (|| -> Result<Vec<PathBuf>, AppError> {
        fs::create_dir_all(target)?;
        // Flush the WAL so app.db is complete on disk.
        {
            let mut inner = state.lock()?;
            let database = inner.db.as_mut().ok_or_else(|| {
                AppError::DataUnavailable("The task database is not open.".into())
            })?;
            db::checkpoint(&database.conn)?;
        }
        let entries = collect_entries(old_root)?;
        // Pre-flight: every source file must be readable before any window is closed.
        for relative in &entries {
            let source = old_root.join(relative);
            if source.is_file() {
                fs::File::open(&source).map_err(|e| {
                    AppError::other(format!(
                        "Cannot read '{}' before moving: {e}. Close any program using the file and try again.",
                        source.display()
                    ))
                })?;
            }
        }
        Ok(entries)
    })();

    let entries = match preparation {
        Ok(entries) => entries,
        Err(error) => {
            state.migrating.store(false, Ordering::SeqCst);
            if created_target {
                remove_partial_target(target);
            }
            return Err(error);
        }
    };

    // Phase 2: both windows are destroyed from here on, so failures trigger a relaunch:
    // the old folder is untouched on failure (only the bootstrap file would switch it, and
    // that is written last). The migrating flag stays set until the process exits so the
    // event loop does not quit while the replacement process is being spawned.
    // Destroy both windows so WebView2 releases every file in webview/.
    logger::info(format!(
        "Starting data folder move from '{}' to '{}'",
        old_root.display(),
        target.display()
    ));
    for label in ["reminders", WIDGET_LABEL, MAIN_LABEL] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.destroy();
        }
    }
    thread::sleep(Duration::from_millis(350));

    // 3. Copy everything except tmp and stale SQLite sidecars, verifying SHA-256 per file.
    let mut files_copied = 0usize;
    let mut bytes_copied = 0u64;
    let copy_result = (|| -> Result<(), AppError> {
        for relative in &entries {
            let source = old_root.join(relative);
            let destination = target.join(relative);
            if source.is_dir() {
                fs::create_dir_all(&destination)?;
            } else if source.is_file() {
                backup::copy_verified(&source, &destination)?;
                files_copied += 1;
                bytes_copied += fs::metadata(&source).map(|m| m.len()).unwrap_or(0);
            }
        }
        // 4. Prepare settings in the new folder: remember the old folder for later deletion.
        let mut new_settings = Settings::load(target);
        new_settings.pending_old_folder = Some(old_root.to_string_lossy().to_string());
        new_settings.migration_notice = None;
        new_settings.save(target)?;
        // 5. Point the bootstrap file at the new folder (last step, so a failure keeps the old one).
        if paths::same_path(target, default_root) {
            paths::remove_location_file()?;
        } else {
            paths::write_location_file(target)?;
        }
        Ok(())
    })();

    if let Err(error) = copy_result {
        let message = format!(
            "Moving the data folder failed: {error}. Your data is unchanged in '{}'.",
            old_root.display()
        );
        logger::error(&message);
        // Record the notice in the old folder, then relaunch from the old folder.
        let mut old_settings = Settings::load(old_root);
        old_settings.migration_notice = Some(message.clone());
        let _ = old_settings.save(old_root);
        remove_partial_target(target);
        crate::state::schedule_failure_relaunch(app.clone(), Duration::from_millis(400));
        return Err(AppError::other(message));
    }

    logger::info(format!(
        "Copied {files_copied} file(s) ({bytes_copied} bytes) with verified checksums; relaunching from '{}'",
        target.display()
    ));
    crate::state::schedule_migration_relaunch(app.clone(), Duration::from_millis(250));
    Ok(RelocateResult {
        new_root: target.to_string_lossy().to_string(),
        files_copied,
        bytes_copied,
        message: "Your data was copied and verified. The app will now restart in the new folder."
            .into(),
    })
}

/// Deletes the old data folder after a successful move. When the executable lives inside
/// the old folder (zero-footprint setup), only the app's own data entries are removed so
/// the running executable is never deleted.
pub fn delete_old_data_folder(app: &AppHandle) -> Result<DeleteOldResult, AppError> {
    let state = app.state::<AppState>();
    let active_root = paths::data_root()?;
    let exe_dir = paths::exe_dir()?;
    let old = {
        let inner = state.lock()?;
        inner
            .settings
            .pending_old_folder
            .clone()
            .filter(|p| !p.trim().is_empty())
    };
    let Some(old_raw) = old else {
        return Err(AppError::validation(
            "There is no old data folder to delete.",
        ));
    };
    let old = paths::absolutize(Path::new(&old_raw), Path::new(&old_raw));
    crate::legacy::protect(&old)?;
    if !old.is_absolute()
        || paths::is_drive_root(&old)
        || old.is_symlink()
        || (old.exists() && !old.join("app.db").is_file())
    {
        return Err(AppError::validation(
            "Cannot identify the previous tracker folder. Nothing was removed.",
        ));
    }
    if paths::same_path(&old, &active_root) || paths::is_inside(&active_root, &old) {
        return Err(AppError::validation(
            "The old folder contains the active data folder, so it cannot be deleted.",
        ));
    }
    if !old.exists() {
        clear_pending(app)?;
        return Ok(DeleteOldResult {
            removed: Vec::new(),
            message: "The old folder no longer exists. The reminder was cleared.".into(),
        });
    }
    if !old.is_dir() {
        return Err(AppError::validation(
            "The old data path is not a folder, so it was left untouched.",
        ));
    }

    let exe_inside = paths::is_inside(&exe_dir, &old);
    let mut removed = Vec::new();

    {
        // Partial cleanup: only entries that belong to this app's data folder.
        let mut names = vec![
            "app.db".to_string(),
            "app.db-wal".to_string(),
            "app.db-shm".to_string(),
            "app.db.restore.tmp".to_string(),
            "settings.json".to_string(),
            "webview".to_string(),
            "backups".to_string(),
            "exports".to_string(),
            "logs".to_string(),
            "tmp".to_string(),
        ];
        if let Ok(entries) = fs::read_dir(&old) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with("settings.invalid-") {
                    names.push(name);
                }
            }
        }
        for name in names {
            let path = old.join(&name);
            if !path.exists() {
                continue;
            }
            let result = if path.is_dir() {
                fs::remove_dir_all(&path)
            } else {
                fs::remove_file(&path)
            };
            match result {
                Ok(()) => removed.push(name),
                Err(error) => {
                    logger::warn(format!(
                        "Could not delete '{}' from the old folder: {error}",
                        path.display()
                    ));
                }
            }
        }
        // Keep data_location.json when it lives in the same folder as the executable: it is
        // the bootstrap file that points the app at the new data folder.
    }
    if !exe_inside {
        let _ = fs::remove_dir(&old);
    }

    clear_pending(app)?;
    let message = if exe_inside {
        "The app's old data files were deleted. The app executable and bootstrap file were kept because they live in that folder.".to_string()
    } else {
        format!(
            "Cleaned tracker files in '{}'. Unrelated files were kept.",
            old.display()
        )
    };
    logger::info(&message);
    Ok(DeleteOldResult { removed, message })
}

fn clear_pending(app: &AppHandle) -> Result<(), AppError> {
    let state = app.state::<AppState>();
    let settings = {
        let mut inner = state.lock()?;
        inner.settings.pending_old_folder = None;
        let snapshot = inner.settings.clone();
        inner.settings.save(&paths::data_root()?)?;
        snapshot
    };
    crate::state::emit_settings_changed(app, &settings);
    Ok(())
}
