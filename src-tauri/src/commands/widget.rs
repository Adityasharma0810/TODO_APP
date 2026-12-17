use crate::error::AppError;
use crate::logger;
use crate::paths;
use crate::settings::Settings;
use crate::state::{emit_settings_changed, AppState};
use crate::windows::{
    self, clamp_rect, corner_position, pick_area_public, work_areas, WIDGET_LABEL,
    WIDGET_MAX_HEIGHT, WIDGET_MAX_WIDTH, WIDGET_MIN_HEIGHT, WIDGET_MIN_WIDTH,
    WIDGET_MINI_HEIGHT, WIDGET_MINI_WIDTH,
};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager};

#[tauri::command]
pub fn set_widget_visible(app: AppHandle, visible: bool) -> Result<Settings, AppError> {
    windows::set_widget_visible(&app, visible)
}

/// Brings the main window to the front (used by the widget's expand button).
#[tauri::command]
pub fn show_main_window(app: AppHandle) -> Result<(), AppError> {
    windows::show_main_window(&app);
    Ok(())
}

/// Switches the widget between the mini strip (160x80) and the expanded card.
#[tauri::command]
pub fn set_widget_mini(app: AppHandle, mini: bool) -> Result<Settings, AppError> {
    let state = app.state::<AppState>();
    let (settings, has_window) = {
        let mut inner = state.lock()?;
        inner.settings.widget.mini = mini;
        if paths::is_data_root_set() {
            let root = paths::data_root()?;
            inner.settings.save(&root)?;
        }
        (
            inner.settings.clone(),
            app.get_webview_window(WIDGET_LABEL).is_some(),
        )
    };
    if has_window {
        apply_widget_size(&app, &settings, true)?;
    }
    emit_settings_changed(&app, &settings);
    Ok(settings)
}

/// Resizes the widget window to match `settings.widget.mini` and clamps it on screen.
pub fn apply_widget_size(app: &AppHandle, settings: &Settings, emit_events: bool) -> Result<(), AppError> {
    let Some(widget) = app.get_webview_window(WIDGET_LABEL) else {
        return Ok(());
    };
    let state = app.state::<AppState>();
    let mini = settings.widget.mini;
    let (w, h) = if mini {
        (WIDGET_MINI_WIDTH, WIDGET_MINI_HEIGHT)
    } else {
        (settings.widget.width, settings.widget.height)
    };

    state.widget_programmatic_resize.store(true, Ordering::SeqCst);
    let result = (|| -> Result<(f64, f64), AppError> {
        if mini {
            // Mini mode is a fixed 160x80 strip.
            let _ = widget.set_min_size(Some(tauri::LogicalSize::new(WIDGET_MINI_WIDTH, WIDGET_MINI_HEIGHT)));
            let _ = widget.set_max_size(Some(tauri::LogicalSize::new(WIDGET_MINI_WIDTH, WIDGET_MINI_HEIGHT)));
        } else {
            let _ = widget.set_min_size(Some(tauri::LogicalSize::new(WIDGET_MIN_WIDTH, WIDGET_MIN_HEIGHT)));
            let _ = widget.set_max_size(Some(tauri::LogicalSize::new(WIDGET_MAX_WIDTH, WIDGET_MAX_HEIGHT)));
        }
        widget.set_size(tauri::LogicalSize::new(w, h))?;

        let areas = work_areas(app);
        let scale = widget.scale_factor().unwrap_or(1.0);
        let (cur_x, cur_y) = widget
            .outer_position()
            .map(|p| (p.x as f64 / scale, p.y as f64 / scale))
            .unwrap_or((areas[0].x, areas[0].y));
        let index = pick_area_public(cur_x, cur_y, w, h, &areas);
        let (tx, ty) = match settings.widget.snap_corner.as_deref() {
            Some(corner) if matches!(corner, "tl" | "tr" | "bl" | "br") => {
                corner_position(corner, w, h, &areas[index], 0.0)
            }
            _ => {
                let (x, y, _, _) = clamp_rect(cur_x, cur_y, w, h, &areas);
                (x, y)
            }
        };
        state.snap_guard.store(true, Ordering::SeqCst);
        let _ = widget.set_position(tauri::LogicalPosition::new(tx, ty));
        state.snap_guard.store(false, Ordering::SeqCst);
        Ok((tx, ty))
    })();
    state.widget_programmatic_resize.store(false, Ordering::SeqCst);

    match result {
        Ok((tx, ty)) => {
            {
                let mut inner = state.lock()?;
                inner.settings.widget.x = Some(tx.round());
                inner.settings.widget.y = Some(ty.round());
                if paths::is_data_root_set() {
                    let root = paths::data_root()?;
                    let _ = inner.settings.save(&root);
                }
            }
            if emit_events {
                let state = app.state::<AppState>();
                let snapshot = state.lock()?.settings.clone();
                emit_settings_changed(app, &snapshot);
            }
            Ok(())
        }
        Err(error) => {
            logger::warn(format!("Could not resize the widget: {error}"));
            Err(error)
        }
    }
}
