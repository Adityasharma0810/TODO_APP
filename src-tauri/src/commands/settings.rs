use crate::error::AppError;
use crate::logger;
use crate::paths;
use crate::settings::{Settings, SettingsPatch};
use crate::state::{emit_settings_changed, AppState};
use crate::windows;
use tauri::{AppHandle, Manager};

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Result<Settings, AppError> {
    let state = app.state::<AppState>();
    let inner = state.lock()?;
    Ok(inner.settings.clone())
}

/// Applies a partial settings update and persists it atomically.
#[tauri::command]
pub fn update_settings(app: AppHandle, patch: SettingsPatch) -> Result<Settings, AppError> {
    let state = app.state::<AppState>();
    let (before, after) = {
        let mut inner = state.lock()?;
        let before = inner.settings.clone();
        let mut after = before.clone();
        after.apply_patch(patch)?;
        if paths::is_data_root_set() {
            let root = paths::data_root()?;
            after.save(&root)?;
        }
        inner.settings = after.clone();
        (before, after)
    };
    if let Err(error) = windows::apply_widget_settings_live(&app, &before, &after) {
        logger::warn(format!("Could not apply widget settings live: {error}"));
    }
    emit_settings_changed(&app, &after);
    Ok(after)
}

/// Returns the current local date (YYYY-MM-DD) so views can roll over at midnight.
#[tauri::command]
pub fn local_date() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}
