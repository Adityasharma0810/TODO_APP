use crate::error::AppError;
use crate::logger;
use crate::state::AppState;
use crate::windows;
use std::sync::atomic::Ordering;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

pub const TRAY_ID: &str = "dct-tray";
pub const MENU_SHOW: &str = "tray-show";
pub const MENU_WIDGET: &str = "tray-widget";
pub const MENU_QUIT: &str = "tray-quit";

/// Creates the system tray icon with Show app / Show-Hide widget / Quit.
pub fn setup_tray(app: &AppHandle) -> Result<(), AppError> {
    let show = MenuItem::with_id(app, MENU_SHOW, "Show app", true, None::<&str>)?;
    let widget = MenuItem::with_id(app, MENU_WIDGET, "Show / hide widget", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &widget, &separator, &quit])?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Daily Consistency Tracker")
        .show_menu_on_left_click(false);

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder
        .on_menu_event(|app, event| {
            match event.id().0.as_str() {
                MENU_SHOW => windows::show_main_window(app),
                MENU_WIDGET => {
                    if let Err(error) = windows::toggle_widget(app) {
                        logger::warn(format!("Tray: could not toggle widget: {error}"));
                    }
                }
                MENU_QUIT => {
                    let state = app.state::<AppState>();
                    state.quitting.store(true, Ordering::SeqCst);
                    app.exit(0);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            let app = tray.app_handle();
            match event {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
                | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } => windows::toggle_main_window(app),
                _ => {}
            }
        })
        .build(app)?;

    Ok(())
}
