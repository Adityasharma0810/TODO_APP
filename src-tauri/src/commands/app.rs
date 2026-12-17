use crate::error::AppError;
use crate::logger;
use crate::paths;
use crate::relocate::{self, DeleteOldResult, RelocateResult};
use crate::state::{
    emit_settings_changed, AppState, BootstrapState, InitResult, RetryResult,
};
use crate::windows;
use std::process::Command;
use tauri::{AppHandle, Manager};

#[tauri::command]
pub fn get_bootstrap_state(app: AppHandle) -> Result<BootstrapState, AppError> {
    app.state::<AppState>().bootstrap_state()
}

/// First-run setup and "Choose another folder" on the missing-folder screen.
#[tauri::command]
pub fn initialize_data_folder(
    app: AppHandle,
    path: Option<String>,
    use_default: bool,
) -> Result<InitResult, AppError> {
    let result = crate::state::initialize_root(&app, path, use_default)?;
    if !result.relaunch_required {
        // The default folder is activated in place: create the widget window now.
        windows::refresh_widget_for_state(&app);
    }
    Ok(result)
}

#[tauri::command]
pub fn retry_data_root(app: AppHandle) -> Result<RetryResult, AppError> {
    crate::state::retry_data_root(&app)
}

#[tauri::command]
pub fn recover_from_backup(app: AppHandle, name: String) -> Result<(), AppError> {
    crate::state::recover_from_backup(&app, &name)
}

#[tauri::command]
pub fn reset_corrupt_database(app: AppHandle) -> Result<(), AppError> {
    crate::state::reset_corrupt_database(&app)
}

#[tauri::command]
pub fn change_data_folder(app: AppHandle, new_path: String) -> Result<RelocateResult, AppError> {
    relocate::change_data_folder(&app, &new_path)
}

#[tauri::command]
pub fn delete_old_data_folder(app: AppHandle) -> Result<DeleteOldResult, AppError> {
    relocate::delete_old_data_folder(&app)
}

/// Keeps the old folder after a move and just clears the reminder.
#[tauri::command]
pub fn keep_old_folder(app: AppHandle) -> Result<crate::settings::Settings, AppError> {
    let state = app.state::<AppState>();
    let (settings, cleared) = {
        let mut inner = state.lock()?;
        let had = inner.settings.pending_old_folder.take().is_some();
        if had {
            inner.settings.save(&paths::data_root()?)?;
        }
        (inner.settings.clone(), had)
    };
    let _ = cleared;
    emit_settings_changed(&app, &settings);
    Ok(settings)
}

#[tauri::command]
pub fn clear_migration_notice(app: AppHandle) -> Result<crate::settings::Settings, AppError> {
    let state = app.state::<AppState>();
    let settings = {
        let mut inner = state.lock()?;
        if inner.settings.migration_notice.take().is_some() {
            inner.settings.save(&paths::data_root()?)?;
        }
        inner.settings.clone()
    };
    emit_settings_changed(&app, &settings);
    Ok(settings)
}

/// Opens one of the app's own folders in the system file manager (never used for data storage).
#[tauri::command]
pub fn reveal_folder(app: AppHandle, kind: String) -> Result<(), AppError> {
    let _ = &app;
    let root = paths::data_root()?;
    let dir = match kind.as_str() {
        "data" => root.clone(),
        "exports" => root.join("exports"),
        "backups" => root.join("backups"),
        "logs" => root.join("logs"),
        other => {
            return Err(AppError::validation(format!(
                "Unknown folder '{other}'."
            )))
        }
    };
    std::fs::create_dir_all(&dir)?;
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| AppError::other(format!("Could not open the folder: {e}")))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = &dir;
    }
    logger::info(format!("Opened '{}' in the file manager", dir.display()));
    Ok(())
}
