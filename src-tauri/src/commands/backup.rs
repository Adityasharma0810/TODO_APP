use crate::backup;
use crate::db::{self, Database};
use crate::error::AppError;
use crate::logger;
use crate::migrations;
use crate::models::{BackupInfo, ExportResult, ImportResult};
use crate::paths;
use crate::state::{emit_tasks_changed, AppState};
use crate::transfer;
use chrono::Local;
use rusqlite::backup::Backup;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub restored_from: String,
    pub safety_backup: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleResult {
    pub count: usize,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveSampleResult {
    pub removed: usize,
    pub message: String,
}

#[tauri::command]
pub fn list_backups(app: AppHandle) -> Result<Vec<BackupInfo>, AppError> {
    let root = paths::data_root()?;
    let _ = &app;
    Ok(backup::list_backups(&root))
}

#[tauri::command]
pub fn backup_now(app: AppHandle) -> Result<BackupInfo, AppError> {
    let root = paths::data_root()?;
    let state = app.state::<AppState>();
    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    let info = backup::create_backup(&database.conn, &root)?;
    let _ = db::checkpoint(&database.conn);
    drop(inner);
    logger::info(format!("Manual backup created: {}", info.name));
    Ok(info)
}

fn restore_into(database: &mut Database, path: &Path) -> Result<(), AppError> {
    let source = db::open_read_only(path)?;
    {
        let backup = Backup::new(&source, &mut database.conn)?;
        backup.run_to_completion(64, Duration::from_millis(5), None)?;
    }
    migrations::apply(&mut database.conn)?;
    let check = db::integrity_check(&database.conn)?;
    if check.to_lowercase() != "ok" {
        return Err(AppError::Corrupt(format!(
            "The restored database failed its integrity check: {check}"
        )));
    }
    Ok(())
}

/// Restores a verified backup into the live database. A safety backup of the current
/// data is always written first, and is used to roll back automatically on failure.
#[tauri::command]
pub fn restore_backup(app: AppHandle, name: String) -> Result<RestoreResult, AppError> {
    if !backup::is_valid_backup_name(&name) {
        return Err(AppError::validation("That backup name is not valid."));
    }
    let root = paths::data_root()?;
    let backup_path = backup::backups_dir(&root).join(&name);
    backup::verify_backup(&backup_path)?;

    let state = app.state::<AppState>();
    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;

    // Creating a safety backup can rotate the selected oldest backup out of the list.
    let staged = root
        .join("tmp")
        .join(format!("restore-{}.db", uuid::Uuid::new_v4()));
    backup::copy_verified(&backup_path, &staged)?;
    backup::verify_backup(&staged)?;
    let backup_path = staged;
    let safety = backup::create_backup(&database.conn, &root)?;
    logger::info(format!(
        "Restoring backup '{name}' (safety backup: {})",
        safety.name
    ));
    if let Err(error) = restore_into(database, &backup_path) {
        logger::error(format!(
            "Restore failed: {error}; rolling back to safety backup"
        ));
        let safety_path = backup::backups_dir(&root).join(&safety.name);
        if let Err(rollback_error) = restore_into(database, &safety_path) {
            logger::error(format!("Rollback failed: {rollback_error}"));
            return Err(AppError::other(format!(
                "Restore failed ({error}) and the automatic rollback also failed ({rollback_error}). Your original data is preserved in backups/{}. Close and reopen the app from that backup.",
                safety.name
            )));
        }
        return Err(AppError::other(format!(
            "Restore failed and the previous data was kept: {error}"
        )));
    }
    let _ = std::fs::remove_file(&backup_path);
    let _ = db::checkpoint(&database.conn);
    drop(inner);
    emit_tasks_changed(&app);
    logger::info(format!("Backup '{name}' restored"));
    Ok(RestoreResult {
        restored_from: name.clone(),
        safety_backup: safety.name.clone(),
        message: format!(
            "Restored from {name}. A safety copy of your previous data was saved as {}.",
            safety.name
        ),
    })
}

fn app_extension(format: &str) -> Result<&'static str, AppError> {
    match format.trim().to_lowercase().as_str() {
        "json" => Ok("json"),
        "csv" => Ok("csv"),
        other => Err(AppError::validation(format!(
            "Unsupported export format '{other}'. Use JSON or CSV."
        ))),
    }
}

fn stamp() -> String {
    Local::now().format("%Y%m%d-%H%M%S").to_string()
}

/// Exports all tasks as JSON or CSV. Without a destination the file goes to `<data>/exports`;
/// with a destination it is written to that exact file (or folder) and flagged as external.
#[tauri::command]
pub fn export_tasks(
    app: AppHandle,
    format: String,
    destination: Option<String>,
) -> Result<ExportResult, AppError> {
    let extension = app_extension(&format)?;
    let root = paths::data_root()?;
    let tasks = {
        let state = app.state::<AppState>();
        let mut inner = state.lock()?;
        ensure_ready(&state)?;
        let database = inner
            .db
            .as_mut()
            .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
        db::list_tasks(&database.conn)?
    };
    let (path, external): (PathBuf, bool) = match destination
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
    {
        None => (
            root.join("exports")
                .join(format!("dct-tasks-{}.{extension}", stamp())),
            false,
        ),
        Some(raw) => {
            let candidate = PathBuf::from(raw);
            let is_dir = candidate.is_dir()
                || (!candidate.exists()
                    && candidate
                        .file_name()
                        .map(|n| !n.to_string_lossy().contains('.'))
                        .unwrap_or(false));
            let path = if is_dir {
                candidate.join(format!("dct-tasks-{}.{extension}", stamp()))
            } else if candidate.extension().is_none() {
                candidate.with_extension(extension)
            } else {
                candidate
            };
            let external = !paths::is_inside(&path, &root);
            (path, external)
        }
    };
    crate::legacy::protect(&path)?;
    validate_file(&path, extension)?;
    let result = match extension {
        "json" => transfer::export_json_to_path(&tasks, &path, external)?,
        _ => transfer::export_csv_to_path(&tasks, &path, external)?,
    };
    logger::info(format!(
        "Exported {} task(s) to '{}' ({})",
        result.count, result.path, result.format
    ));
    Ok(result)
}

#[tauri::command]
pub fn import_tasks(app: AppHandle, path: String) -> Result<ImportResult, AppError> {
    let raw = path.trim();
    if raw.is_empty() {
        return Err(AppError::validation("Choose a file to import."));
    }
    let file = PathBuf::from(raw);
    validate_file(
        &file,
        file.extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default(),
    )?;
    if !file.is_file() {
        return Err(AppError::validation(format!(
            "The import file '{}' does not exist.",
            file.display()
        )));
    }
    let extension = file
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    if !matches!(extension.as_str(), "json" | "csv") {
        return Err(AppError::validation(
            "Only .json and .csv files can be imported.",
        ));
    }
    let today = Local::now().date_naive();
    let state = app.state::<AppState>();
    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    let result = if extension == "json" {
        transfer::import_json_file(&mut database.conn, &file, today)?
    } else {
        transfer::import_csv_file(&mut database.conn, &file, today)?
    };
    drop(inner);
    emit_tasks_changed(&app);
    logger::info(format!(
        "Imported {} task(s) from '{}'",
        result.imported,
        file.display()
    ));
    Ok(result)
}

/// Loads the built-in twelve-week sample history so charts can be previewed.
#[tauri::command]
pub fn load_sample_data(app: AppHandle) -> Result<SampleResult, AppError> {
    let state = app.state::<AppState>();
    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    let count = crate::sample::seed_sample_data(&mut database.conn)?;
    drop(inner);
    emit_tasks_changed(&app);
    logger::info(format!("Loaded {count} sample tasks"));
    Ok(SampleResult {
        count,
        message: format!(
            "Loaded {count} sample tasks, including twelve weeks of habit history. Remove them anytime from Settings."
        ),
    })
}

/// Removes every task that was created by the sample data loader.
#[tauri::command]
pub fn remove_sample_data(app: AppHandle) -> Result<RemoveSampleResult, AppError> {
    let state = app.state::<AppState>();
    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    let removed = db::delete_sample_tasks(&database.conn)?;
    drop(inner);
    emit_tasks_changed(&app);
    logger::info(format!("Removed {removed} sample tasks"));
    let message = if removed == 0 {
        "There was no sample data to remove.".to_string()
    } else {
        format!("Removed {removed} sample task(s). Your own tasks were not touched.")
    };
    Ok(RemoveSampleResult { removed, message })
}

/// Counts sample tasks so Settings can enable/disable its buttons.
#[tauri::command]
pub fn sample_status(app: AppHandle) -> Result<u64, AppError> {
    let state = app.state::<AppState>();
    let mut inner = state.lock()?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    let count = db::sample_count(&database.conn)?;
    Ok(count.max(0) as u64)
}

fn ensure_ready(state: &AppState) -> Result<(), AppError> {
    if state.migrating.load(Ordering::SeqCst) {
        return Err(AppError::DataUnavailable(
            "The data folder is being moved. Please wait a moment.".into(),
        ));
    }
    Ok(())
}

fn validate_file(path: &Path, ext: &str) -> Result<(), AppError> {
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
        || path.components().any(
            |c| matches!(c,std::path::Component::Normal(v) if v.to_string_lossy().contains(':')),
        )
        || !path
            .extension()
            .is_some_and(|v| v.eq_ignore_ascii_case(ext))
        || path.is_symlink()
        || (path.is_file() && path.metadata()?.len() > 64 * 1024 * 1024)
    {
        return Err(AppError::validation("Choose an absolute path of the selected type, up to 64 MiB, without links or parent traversal."));
    }
    Ok(())
}
#[test]
fn rejects_unsafe_paths() {
    assert!(validate_file(Path::new("..\\file.csv"), "csv").is_err());
    assert!(validate_file(Path::new("D:\\file.exe"), "csv").is_err());
}
