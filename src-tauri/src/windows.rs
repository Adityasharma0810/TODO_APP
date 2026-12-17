use crate::error::AppError;
use crate::logger;
use crate::paths;
use crate::settings::Settings;
use crate::state::{emit_settings_changed, AppState, Inner, RuntimeMode};
use std::fs;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, LogicalPosition, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

pub const MAIN_LABEL: &str = "main";
pub const WIDGET_LABEL: &str = "widget";
pub const WIDGET_MINI_WIDTH: f64 = 160.0;
pub const WIDGET_MINI_HEIGHT: f64 = 80.0;
pub const WIDGET_MIN_WIDTH: f64 = 220.0;
pub const WIDGET_MIN_HEIGHT: f64 = 120.0;
pub const WIDGET_MAX_WIDTH: f64 = 480.0;
pub const WIDGET_MAX_HEIGHT: f64 = 700.0;
pub const SNAP_DISTANCE: f64 = 24.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WorkArea {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl WorkArea {
    fn center(&self) -> (f64, f64) {
        (self.x + self.w / 2.0, self.y + self.h / 2.0)
    }
}

fn area_from_physical(x: f64, y: f64, w: f64, h: f64, scale: f64) -> WorkArea {
    WorkArea {
        x: x / scale,
        y: y / scale,
        w: w / scale,
        h: h / scale,
    }
}

/// Work areas of every available monitor, converted to logical pixels (matching the
/// coordinates used for window positions and the saved settings).
pub fn work_areas(app: &AppHandle) -> Vec<WorkArea> {
    let mut areas = Vec::new();
    if let Ok(monitors) = app.available_monitors() {
        for monitor in monitors {
            let scale = monitor.scale_factor();
            if scale <= 0.0 {
                continue;
            }
            let work = monitor.work_area();
            areas.push(area_from_physical(
                work.position.x as f64,
                work.position.y as f64,
                work.size.width as f64,
                work.size.height as f64,
                scale,
            ));
        }
    }
    if areas.is_empty() {
        areas.push(WorkArea {
            x: 0.0,
            y: 0.0,
            w: 1280.0,
            h: 720.0,
        });
    }
    areas
}

fn pick_area(x: f64, y: f64, w: f64, h: f64, areas: &[WorkArea]) -> usize {
    let cx = x + w / 2.0;
    let cy = y + h / 2.0;
    for (index, area) in areas.iter().enumerate() {
        if cx >= area.x && cx <= area.x + area.w && cy >= area.y && cy <= area.y + area.h {
            return index;
        }
    }
    let mut best = 0usize;
    let mut best_distance = f64::MAX;
    for (index, area) in areas.iter().enumerate() {
        let (ax, ay) = area.center();
        let distance = (ax - cx).powi(2) + (ay - cy).powi(2);
        if distance < best_distance {
            best_distance = distance;
            best = index;
        }
    }
    best
}

/// Public wrapper used by the widget commands to choose the monitor for a window.
pub fn pick_area_public(x: f64, y: f64, w: f64, h: f64, areas: &[WorkArea]) -> usize {
    pick_area(x, y, w, h, areas)
}

pub fn clamp_rect(x: f64, y: f64, w: f64, h: f64, areas: &[WorkArea]) -> (f64, f64, f64, f64) {
    let area = &areas[pick_area(x, y, w, h, areas)];
    let width = w.min(area.w).max(0.0);
    let height = h.min(area.h).max(0.0);
    let min_x = area.x;
    let max_x = (area.x + area.w - width).max(area.x);
    let min_y = area.y;
    let max_y = (area.y + area.h - height).max(area.y);
    (x.clamp(min_x, max_x), y.clamp(min_y, max_y), width, height)
}

/// Position for a window that should sit exactly in a work-area corner.
pub fn corner_position(corner: &str, w: f64, h: f64, area: &WorkArea, margin: f64) -> (f64, f64) {
    let left = area.x + margin;
    let right = area.x + area.w - w - margin;
    let top = area.y + margin;
    let bottom = area.y + area.h - h - margin;
    match corner {
        "tl" => (left, top),
        "tr" => (right, top),
        "bl" => (left, bottom),
        "br" => (right, bottom),
        _ => (left, top),
    }
}

/// Applies edge snapping (within 24 px of a work-area edge) and optional always-snap
/// corner behaviour. The result is always clamped inside a monitor work area.
pub fn snap_rect(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    areas: &[WorkArea],
    corner: Option<&str>,
) -> (f64, f64) {
    let area = areas[pick_area(x, y, w, h, areas)];
    if let Some(corner) = corner {
        if matches!(corner, "tl" | "tr" | "bl" | "br") {
            let (cx, cy) = corner_position(corner, w, h, &area, 0.0);
            let (cx, cy, _, _) = clamp_rect(cx, cy, w, h, areas);
            return (cx, cy);
        }
    }
    let mut nx = x;
    let mut ny = y;
    let right_edge = area.x + area.w - w;
    let bottom_edge = area.y + area.h - h;
    if (x - area.x).abs() <= SNAP_DISTANCE {
        nx = area.x;
    } else if (x - right_edge).abs() <= SNAP_DISTANCE {
        nx = right_edge;
    }
    if (y - area.y).abs() <= SNAP_DISTANCE {
        ny = area.y;
    } else if (y - bottom_edge).abs() <= SNAP_DISTANCE {
        ny = bottom_edge;
    }
    let (cx, cy, _, _) = clamp_rect(nx, ny, w, h, areas);
    (cx, cy)
}

/// Computes where the widget should appear, clamped to the available work areas.
pub fn widget_initial_position(settings: &Settings, areas: &[WorkArea]) -> (f64, f64, f64, f64) {
    let widget = &settings.widget;
    let (w, h) = if widget.mini {
        (WIDGET_MINI_WIDTH, WIDGET_MINI_HEIGHT)
    } else {
        (widget.width, widget.height)
    };
    match (widget.x, widget.y) {
        (Some(x), Some(y)) => {
            if let Some(corner) = widget.snap_corner.as_deref() {
                let index = pick_area(x, y, w, h, areas);
                let (cx, cy) = corner_position(corner, w, h, &areas[index], 0.0);
                let (cx, cy, cw, ch) = clamp_rect(cx, cy, w, h, areas);
                (cx, cy, cw, ch)
            } else {
                clamp_rect(x, y, w, h, areas)
            }
        }
        _ => {
            // First run: default to the bottom-right corner of the primary work area.
            let area = &areas[0];
            let (x, y) = corner_position("br", w, h, area, 16.0);
            let (cx, cy, cw, ch) = clamp_rect(x, y, w, h, areas);
            (cx, cy, cw, ch)
        }
    }
}

fn webview_dir_for_boot(app: &AppHandle) -> Result<std::path::PathBuf, AppError> {
    let dir = match paths::data_root() {
        Ok(root) => root.join("webview"),
        Err(_) => app.state::<AppState>().lock()?.bootstrap_root.join("webview"),
    };
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn clamp_main_to_work_area(settings: &Settings, areas: &[WorkArea]) -> (f64, f64, f64, f64) {
    let w = settings.window.width.clamp(900.0, 4000.0);
    let h = settings.window.height.clamp(620.0, 3000.0);
    match (settings.window.x, settings.window.y) {
        (Some(x), Some(y)) => clamp_rect(x, y, w, h, areas),
        _ => {
            let area = &areas[0];
            let x = area.x + (area.w - w).max(0.0) / 2.0;
            let y = area.y + (area.h - h).max(0.0) / 2.0;
            (x.max(area.x), y.max(area.y), w, h)
        }
    }
}

fn build_main_window(app: &AppHandle, settings: &Settings) -> Result<WebviewWindow, AppError> {
    let webview_dir = webview_dir_for_boot(app)?;
    let (x, y, w, h) = clamp_main_to_work_area(settings, &work_areas(app));
    let mut builder = WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::App("index.html".into()))
        .title("Daily Consistency Tracker")
        .inner_size(w, h)
        .min_inner_size(900.0, 600.0)
        .data_directory(webview_dir)
        .background_color(tauri::window::Color(250, 250, 247, 255))
        .visible(true)
        .resizable(true)
        .center();
    if settings.window.x.is_some() && settings.window.y.is_some() {
        builder = builder.position(x, y);
    }
    let window = builder.build()?;
    Ok(window)
}

fn build_widget_window(app: &AppHandle, settings: &Settings) -> Result<WebviewWindow, AppError> {
    let webview_dir = webview_dir_for_boot(app)?;
    let areas = work_areas(app);
    let (x, y, w, h) = widget_initial_position(settings, &areas);
    let widget = &settings.widget;
    let mut builder = WebviewWindowBuilder::new(app, WIDGET_LABEL, WebviewUrl::App("index.html".into()))
        .title("Daily Consistency Tracker Widget")
        .inner_size(w, h)
        .min_inner_size(WIDGET_MIN_WIDTH, WIDGET_MIN_HEIGHT)
        .max_inner_size(WIDGET_MAX_WIDTH, WIDGET_MAX_HEIGHT)
        .position(x, y)
        .data_directory(webview_dir)
        .decorations(false)
        .transparent(widget.transparent)
        .shadow(false)
        .resizable(true)
        .skip_taskbar(widget.skip_taskbar)
        .always_on_top(widget.pinned)
        .visible(widget.visible)
        .background_color(if widget.transparent {
            tauri::window::Color(0, 0, 0, 0)
        } else {
            tauri::window::Color(250, 250, 247, 255)
        });
    if widget.transparent {
        builder = builder
            .min_inner_size(WIDGET_MINI_WIDTH, WIDGET_MINI_HEIGHT)
            .max_inner_size(WIDGET_MAX_WIDTH, WIDGET_MAX_HEIGHT);
    }
    let window = builder.build()?;
    Ok(window)
}

/// Creates the windows appropriate for the current startup mode.
pub fn create_startup_windows(app: &AppHandle) -> Result<(), AppError> {
    let (mode, settings) = {
        let state = app.state::<AppState>();
        let inner = state.lock()?;
        (inner.mode.clone(), inner.settings.clone())
    };

    let main = build_main_window(app, &settings)?;
    // Setup, Missing and Corrupt modes only show the main window; the bootstrap
    // webview folder is cleaned up later if the user picks a different data folder.
    if let RuntimeMode::Ready { .. } = mode {
        let widget = build_widget_window(app, &settings)?;
        if settings.widget.visible {
            let _ = widget.show();
            let _ = widget.set_always_on_top(settings.widget.pinned);
        } else {
            let _ = widget.hide();
        }
    }
    let _ = main.set_focus();
    Ok(())
}

fn save_settings_locked(inner: &Inner) -> Result<(), AppError> {
    let root = paths::data_root()?;
    inner.settings.save(&root)
}

fn persist_settings_throttled(
    app: &AppHandle,
    label: &str,
    update: impl FnOnce(&mut Settings),
    min_interval: Duration,
    force: bool,
) {
    let state = app.state::<AppState>();
    let mut inner = match state.lock() {
        Ok(inner) => inner,
        Err(_) => return,
    };
    update(&mut inner.settings);
    let last = if label == WIDGET_LABEL {
        inner.last_widget_bounds_save
    } else {
        inner.last_main_bounds_save
    };
    let now = Instant::now();
    if !force {
        if let Some(last) = last {
            if now.duration_since(last) < min_interval {
                return;
            }
        }
    }
    if let Err(error) = save_settings_locked(&inner) {
        logger::warn(format!("Could not persist window bounds: {error}"));
        return;
    }
    if label == WIDGET_LABEL {
        inner.last_widget_bounds_save = Some(now);
    } else {
        inner.last_main_bounds_save = Some(now);
    }
}

fn logical_window_rect(window: &tauri::Window) -> Option<(f64, f64, f64, f64)> {
    let scale = window.scale_factor().ok()?;
    if scale <= 0.0 {
        return None;
    }
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some((
        pos.x as f64 / scale,
        pos.y as f64 / scale,
        size.width as f64 / scale,
        size.height as f64 / scale,
    ))
}

fn handle_widget_moved(window: &tauri::Window) {
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    let Some((x, y, w, h)) = logical_window_rect(window) else {
        return;
    };
    let (snap_corner, mini, guard_active) = {
        let Ok(inner) = state.lock() else {
            return;
        };
        (
            inner.settings.widget.snap_corner.clone(),
            inner.settings.widget.mini,
            state.snap_guard.load(Ordering::SeqCst),
        )
    };
    if guard_active {
        return;
    }
    let areas = work_areas(&app);
    let (tx, ty) = if mini && snap_corner.is_none() {
        let (cx, cy, _, _) = clamp_rect(x, y, w, h, &areas);
        (cx, cy)
    } else {
        snap_rect(x, y, w, h, &areas, snap_corner.as_deref())
    };
    let moved = (tx - x).abs() > 0.5 || (ty - y).abs() > 0.5;

    if moved {
        state.snap_guard.store(true, Ordering::SeqCst);
        if let Err(error) = window.set_position(LogicalPosition::new(tx, ty)) {
            logger::warn(format!("Could not snap the widget window: {error}"));
        }
        state.snap_guard.store(false, Ordering::SeqCst);
    }

    let final_x = if moved { tx } else { x };
    let final_y = if moved { ty } else { y };
    persist_settings_throttled(
        &app,
        WIDGET_LABEL,
        |settings| {
            settings.widget.x = Some((final_x * 100.0).round() / 100.0);
            settings.widget.y = Some((final_y * 100.0).round() / 100.0);
        },
        Duration::from_millis(120),
        false,
    );
}

fn handle_main_moved_or_resized(window: &tauri::Window, resized: bool) {
    let app = window.app_handle().clone();
    let Some((x, y, w, h)) = logical_window_rect(window) else {
        return;
    };
    if resized && (window.is_minimized().unwrap_or(false) || window.is_maximized().unwrap_or(false)) {
        return;
    }
    persist_settings_throttled(
        &app,
        MAIN_LABEL,
        |settings| {
            settings.window.x = Some(x.round());
            settings.window.y = Some(y.round());
            if resized && !window.is_maximized().unwrap_or(false) {
                settings.window.width = w.max(900.0).round();
                settings.window.height = h.max(620.0).round();
            }
        },
        Duration::from_millis(150),
        false,
    );
}

fn allow_exit(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.quitting.store(true, Ordering::SeqCst);
    app.exit(0);
}

fn hide_widget(app: &AppHandle) -> Result<(), AppError> {
    if let Some(widget) = app.get_webview_window(WIDGET_LABEL) {
        let _ = widget.hide();
    }
    let state = app.state::<AppState>();
    let settings = {
        let mut inner = state.lock()?;
        inner.settings.widget.visible = false;
        let snapshot = inner.settings.clone();
        if paths::is_data_root_set() {
            if let Err(error) = save_settings_locked(&inner) {
                logger::warn(format!("Could not persist widget visibility: {error}"));
            }
        }
        snapshot
    };
    emit_settings_changed(app, &settings);
    Ok(())
}

/// Window event handler registered on the Tauri builder.
pub fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    let app = window.app_handle();
    let label = window.label().to_string();
    let state = app.state::<AppState>();

    match event {
        WindowEvent::CloseRequested { api, .. } => {
            if state.quitting.load(Ordering::SeqCst) || state.migrating.load(Ordering::SeqCst) {
                return;
            }
            if label == WIDGET_LABEL {
                // Closing the widget only hides it; the tray icon and settings keep it alive.
                api.prevent_close();
                let _ = hide_widget(app);
                return;
            }
            if label == MAIN_LABEL {
                let close_to_tray = state
                    .lock()
                    .map(|inner| inner.settings.close_to_tray)
                    .unwrap_or(true);
                if close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                    if let Some(widget) = app.get_webview_window(WIDGET_LABEL) {
                        if state
                            .lock()
                            .map(|inner| inner.settings.widget.visible)
                            .unwrap_or(false)
                        {
                            let _ = widget.show();
                        }
                    }
                } else {
                    api.prevent_close();
                    allow_exit(app);
                }
            }
        }
        WindowEvent::Moved(_) => {
            if label == WIDGET_LABEL {
                handle_widget_moved(window);
            } else if label == MAIN_LABEL {
                handle_main_moved_or_resized(window, false);
            }
        }
        WindowEvent::Resized(_) => {
            if label == MAIN_LABEL {
                handle_main_moved_or_resized(window, true);
            } else if label == WIDGET_LABEL && !state.widget_programmatic_resize.load(Ordering::SeqCst) {
                // User-driven resize of the expanded widget (not mini mode).
                let Some((_, _, w, h)) = logical_window_rect(window) else {
                    return;
                };
                let mini = state
                    .lock()
                    .map(|inner| inner.settings.widget.mini)
                    .unwrap_or(false);
                if mini {
                    return;
                }
                let w = w.clamp(WIDGET_MIN_WIDTH, WIDGET_MAX_WIDTH);
                let h = h.clamp(WIDGET_MIN_HEIGHT, WIDGET_MAX_HEIGHT);
                persist_settings_throttled(
                    app,
                    WIDGET_LABEL,
                    |settings| {
                        settings.widget.width = w.round();
                        settings.widget.height = h.round();
                    },
                    Duration::from_millis(150),
                    false,
                );
            }
        }
        WindowEvent::ScaleFactorChanged { .. } if label == WIDGET_LABEL => {
            handle_widget_moved(window);
        }
        _ => {}
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let visible = window.is_visible().unwrap_or(false);
        let focused = window.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = window.hide();
        } else {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

/// Shows or hides the widget and persists the visibility flag.
pub fn set_widget_visible(app: &AppHandle, visible: bool) -> Result<Settings, AppError> {
    let state = app.state::<AppState>();
    let (settings_snapshot, widget_was_built) = {
        let mut inner = state.lock()?;
        inner.settings.widget.visible = visible;
        if paths::is_data_root_set() {
            save_settings_locked(&inner)?;
        }
        let built = inner.db.is_some()
            && app.get_webview_window(WIDGET_LABEL).is_some();
        (inner.settings.clone(), built)
    };

    if !widget_was_built {
        // No widget window in bootstrap/corrupt mode; the choice is saved for the next launch.
        emit_settings_changed(app, &settings_snapshot);
        return Ok(settings_snapshot);
    }

    if let Some(widget) = app.get_webview_window(WIDGET_LABEL) {
        if visible {
            position_widget_for_show(app, &widget, &settings_snapshot)?;
            let _ = widget.show();
            let _ = widget.set_always_on_top(settings_snapshot.widget.pinned);
            let _ = widget.set_focus();
        } else {
            let _ = widget.hide();
        }
    }
    emit_settings_changed(app, &settings_snapshot);
    Ok(settings_snapshot)
}

fn position_widget_for_show(
    app: &AppHandle,
    widget: &WebviewWindow,
    settings: &Settings,
) -> Result<(), AppError> {
    let areas = work_areas(app);
    let current_scale = widget.scale_factor().unwrap_or(1.0);
    let current_size = widget.outer_size().ok();
    let (w, h) = if settings.widget.mini {
        (WIDGET_MINI_WIDTH, WIDGET_MINI_HEIGHT)
    } else {
        (settings.widget.width, settings.widget.height)
    };
    let (current_x, current_y) = settings
        .widget
        .x
        .zip(settings.widget.y)
        .or_else(|| {
            current_size.and_then(|size| {
                if size.width == 0 {
                    return None;
                }
                let pos = widget.outer_position().ok()?;
                Some((pos.x as f64 / current_scale, pos.y as f64 / current_scale))
            })
        })
        .unwrap_or((areas[0].x + areas[0].w - w, areas[0].y + areas[0].h - h));
    let (tx, ty) = match settings.widget.snap_corner.as_deref() {
        Some(corner) if matches!(corner, "tl" | "tr" | "bl" | "br") => {
            let index = pick_area(current_x, current_y, w, h, &areas);
            corner_position(corner, w, h, &areas[index], 0.0)
        }
        _ => snap_rect(current_x, current_y, w, h, &areas, None),
    };
    let _ = widget.set_position(LogicalPosition::new(tx, ty));
    Ok(())
}

pub fn toggle_widget(app: &AppHandle) -> Result<Settings, AppError> {
    let visible = app
        .state::<AppState>()
        .lock()?
        .settings
        .widget
        .visible;
    set_widget_visible(app, !visible)
}

/// Applies widget-related settings that can be changed live (pin, skip taskbar, snap corner).
pub fn apply_widget_settings_live(app: &AppHandle, before: &Settings, after: &Settings) -> Result<(), AppError> {
    if let Some(widget) = app.get_webview_window(WIDGET_LABEL) {
        if before.widget.pinned != after.widget.pinned {
            widget.set_always_on_top(after.widget.pinned)?;
        }
        if before.widget.skip_taskbar != after.widget.skip_taskbar {
            widget.set_skip_taskbar(after.widget.skip_taskbar)?;
        }
        if before.widget.snap_corner != after.widget.snap_corner {
            if let Some(corner) = after.widget.snap_corner.as_deref() {
                let state = app.state::<AppState>();
                state.snap_guard.store(true, Ordering::SeqCst);
                let areas = work_areas(app);
                let rect = logical_window_rect_for(&widget, &areas, after);
                let area = &areas[pick_area(rect.0, rect.1, rect.2, rect.3, &areas)];
                let (x, y) = corner_position(corner, rect.2, rect.3, area, 0.0);
                let _ = widget.set_position(LogicalPosition::new(x, y));
                state.snap_guard.store(false, Ordering::SeqCst);
                let state = app.state::<AppState>();
                if let Ok(mut inner) = state.lock() {
                    inner.settings.widget.x = Some(x);
                    inner.settings.widget.y = Some(y);
                    let _ = save_settings_locked(&inner);
                };
            }
        }
    }
    Ok(())
}

fn logical_window_rect_for(
    widget: &WebviewWindow,
    areas: &[WorkArea],
    settings: &Settings,
) -> (f64, f64, f64, f64) {
    let (w, h) = if settings.widget.mini {
        (WIDGET_MINI_WIDTH, WIDGET_MINI_HEIGHT)
    } else {
        (settings.widget.width, settings.widget.height)
    };
    let scale = widget.scale_factor().unwrap_or(1.0);
    let (x, y) = widget
        .outer_position()
        .map(|p| (p.x as f64 / scale, p.y as f64 / scale))
        .unwrap_or((areas[0].x, areas[0].y));
    (x, y, w, h)
}

/// Shows/hides the widget window after a data folder is activated in place.
pub fn refresh_widget_for_state(app: &AppHandle) {
    let state = app.state::<AppState>();
    let (ready, settings) = state
        .lock()
        .map(|inner| (inner.db.is_some(), inner.settings.clone()))
        .unwrap_or((false, Settings::default()));
    if !ready {
        return;
    }
    if app.get_webview_window(WIDGET_LABEL).is_some() {
        let _ = set_widget_visible(app, settings.widget.visible);
    } else if let Err(error) = build_widget_window(app, &settings) {
        logger::warn(format!("Could not create widget window: {error}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn single(x: f64, y: f64, w: f64, h: f64) -> Vec<WorkArea> {
        vec![WorkArea { x, y, w, h }]
    }

    #[test]
    fn snapping_pulls_edges_within_24px_only() {
        let areas = single(0.0, 0.0, 1920.0, 1040.0);
        assert_eq!(snap_rect(10.0, 300.0, 320.0, 420.0, &areas, None), (0.0, 300.0));
        assert_eq!(snap_rect(30.0, 300.0, 320.0, 420.0, &areas, None), (30.0, 300.0));
        let right = 1920.0 - 320.0;
        assert_eq!(
            snap_rect(right - 23.0, 500.0, 320.0, 420.0, &areas, None),
            (right, 500.0)
        );
        let bottom = 1040.0 - 420.0;
        assert_eq!(
            snap_rect(400.0, bottom - 24.0, 320.0, 420.0, &areas, None),
            (400.0, bottom)
        );
    }

    #[test]
    fn snap_corner_places_window_in_every_work_area_corner() {
        let areas = single(0.0, 0.0, 1920.0, 1040.0);
        assert_eq!(snap_rect(700.0, 300.0, 320.0, 420.0, &areas, Some("tl")), (0.0, 0.0));
        assert_eq!(
            snap_rect(700.0, 300.0, 320.0, 420.0, &areas, Some("tr")),
            (1600.0, 0.0)
        );
        assert_eq!(
            snap_rect(700.0, 300.0, 320.0, 420.0, &areas, Some("bl")),
            (0.0, 620.0)
        );
        assert_eq!(
            snap_rect(700.0, 300.0, 320.0, 420.0, &areas, Some("br")),
            (1600.0, 620.0)
        );
    }

    #[test]
    fn secondary_monitor_with_negative_origin_is_respected() {
        let areas = vec![
            WorkArea { x: 0.0, y: 0.0, w: 1920.0, h: 1040.0 },
            WorkArea { x: -1280.0, y: 0.0, w: 1280.0, h: 984.0 },
        ];
        // A window on the left monitor snaps to that monitor's left edge, not to x = 0.
        assert_eq!(snap_rect(-1270.0, 200.0, 320.0, 420.0, &areas, None), (-1280.0, 200.0));
        // Corner snap uses the monitor that contains the window.
        assert_eq!(
            snap_rect(-500.0, 100.0, 320.0, 420.0, &areas, Some("br")),
            (-320.0, 564.0)
        );
    }

    #[test]
    fn clamp_keeps_windows_on_screen_when_monitors_change() {
        let areas = single(0.0, 0.0, 1280.0, 720.0);
        let (x, y, w, h) = clamp_rect(3000.0, 2000.0, 320.0, 420.0, &areas);
        assert_eq!((x, y, w, h), (960.0, 300.0, 320.0, 420.0));
        let (x, y, _, _) = clamp_rect(-500.0, -400.0, 320.0, 420.0, &areas);
        assert_eq!((x, y), (0.0, 0.0));
        // Oversized windows are clamped to the work area size.
        let (_, _, w, h) = clamp_rect(0.0, 0.0, 2000.0, 1000.0, &areas);
        assert_eq!((w, h), (1280.0, 720.0));
    }

    #[test]
    fn widget_default_and_restore_positions_are_clamped() {
        let areas = single(0.0, 0.0, 1920.0, 1040.0);
        let mut settings = Settings::default();
        let (x, y, w, h) = widget_initial_position(&settings, &areas);
        assert_eq!((w, h), (320.0, 420.0));
        assert_eq!((x, y), (1920.0 - 320.0 - 16.0, 1040.0 - 420.0 - 16.0));

        settings.widget.x = Some(5000.0);
        settings.widget.y = Some(-300.0);
        let (x, y, w, h) = widget_initial_position(&settings, &areas);
        assert_eq!((x, y, w, h), (1600.0, 0.0, 320.0, 420.0));

        settings.widget.mini = true;
        settings.widget.x = Some(1920.0 - 160.0 - 5.0);
        settings.widget.y = Some(1040.0 - 80.0 - 5.0);
        let (x, y, w, h) = widget_initial_position(&settings, &areas);
        assert_eq!((x, y, w, h), (1755.0, 955.0, 160.0, 80.0));
    }

    #[test]
    fn saved_snap_corner_wins_on_restore() {
        let areas = single(0.0, 0.0, 1920.0, 1040.0);
        let mut settings = Settings::default();
        settings.widget.snap_corner = Some("tl".into());
        settings.widget.x = Some(900.0);
        settings.widget.y = Some(500.0);
        let (x, y, _, _) = widget_initial_position(&settings, &areas);
        assert_eq!((x, y), (0.0, 0.0));
    }

    #[test]
    fn round_numbers_stay_finite_for_odd_scale_factors() {
        let area = area_from_physical(0.0, 0.0, 2880.0, 1740.0, 1.5);
        assert_eq!((area.w, area.h), (1920.0, 1160.0));
    }
}
