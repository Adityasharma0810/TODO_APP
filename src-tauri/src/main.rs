#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod analytics;
mod backup;
mod commands;
mod db;
mod error;
mod jarvis;
mod legacy;
mod logger;
mod migrations;
mod models;
mod paths;
mod recurrence;
mod relocate;
mod reminders;
mod sample;
mod settings;
mod smoke;
mod state;
mod streak;
mod task_logic;
mod transfer;
mod tray;
mod windows;

use state::AppState;
use std::fs;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use tauri::Manager;

fn startup_error(message: &str) {
    eprintln!("{message}");
    #[cfg(windows)] {
        #[link(name="user32")]
        extern "system" { fn MessageBoxW(hwnd:usize,msg:*const u16,title:*const u16,flags:u32)->i32; }
        let title:Vec<_>="Daily Consistency Tracker\0".encode_utf16().collect();
        let msg:Vec<_>=message.encode_utf16().chain([0]).collect();
        // The two terminated slices outlive the modal call.
        unsafe {MessageBoxW(0,msg.as_ptr(),title.as_ptr(),0x10);}
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();

    // A relaunched process waits briefly before the single-instance plugin registers,
    // giving the previous process time to exit and release the instance lock.
    if std::env::var(state::RELAUNCH_DELAY_ENV).is_ok() {
        std::env::remove_var(state::RELAUNCH_DELAY_ENV);
        thread::sleep(Duration::from_millis(state::RELAUNCH_DELAY_MS));
    }

    let exe_dir = match paths::exe_dir() {
        Ok(dir) => dir,
        Err(error) => {
            startup_error(&format!("Could not start. Check folder access and free space. {error}"));
            std::process::exit(1);
        }
    };
    let fixed = exe_dir.join("WebView2Runtime");
    if fixed.join("msedgewebview2.exe").is_file() {
        std::env::set_var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", fixed);
    }
    std::panic::set_hook(Box::new(|info| {
        if let Ok(root) = paths::data_root() {
            let _ = fs::write(root.join("logs/crash.txt"), info.to_string());
            #[cfg(windows)]
            {
                #[link(name = "user32")]
                extern "system" {
                    fn MessageBoxW(
                        hwnd: usize,
                        msg: *const u16,
                        title: *const u16,
                        flags: u32,
                    ) -> i32;
                }
                let msg:Vec<_>="The tracker stopped unexpectedly. Reopen it and use Settings to restore from backup. Open logs folder now?\0".encode_utf16().collect();
                let title: Vec<_> = "Daily Consistency Tracker\0".encode_utf16().collect();
                // Both buffers remain NUL terminated and alive during this synchronous call.
                if unsafe { MessageBoxW(0, msg.as_ptr(), title.as_ptr(), 0x14) } == 6 {
                    let _ = std::process::Command::new("explorer.exe")
                        .arg(root.join("logs"))
                        .spawn();
                }
            }
        }
    }));
    let env_value = std::env::var("DCT_DATA_DIR").ok();
    let app_state = match state::startup(exe_dir, &args, env_value.as_deref()) {
        Ok(state) => state,
        Err(error) => {
            startup_error(&format!("Could not start. Check folder access and free space. {error}"));
            std::process::exit(1);
        }
    };

    // WebView2 user data always lives inside the active data folder (or the transient
    // bootstrap folder while the setup/recovery screens are shown).
    let Ok(base) = paths::exe_dir() else { return };
    let mut bootstrap_root = base.clone();
    if !paths::is_data_root_set() {
        let id = uuid::Uuid::new_v4().to_string();
        bootstrap_root = base.join(format!(".dct-setup-{id}"));
        if fs::create_dir(&bootstrap_root)
            .and_then(|_| fs::write(bootstrap_root.join(".owner"), id))
            .is_err()
        {
            return;
        }
        if let Ok(mut inner) = app_state.lock() {
            inner.bootstrap_root = bootstrap_root.clone();
        }
    }
    let webview_dir = paths::data_root()
        .map(|root| root.join("webview"))
        .unwrap_or_else(|_| bootstrap_root.join("webview"));
    let _ = fs::create_dir_all(&webview_dir);
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_dir);

    let smoke_enabled = paths::has_flag(&args, "--smoke-test");

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // A second launch focuses the existing window instead of starting a new instance.
            windows::show_main_window(app);
            if let Some(state) = app.try_state::<AppState>() {
                let visible = state
                    .lock()
                    .map(|inner| inner.db.is_some() && inner.settings.widget.visible)
                    .unwrap_or(false);
                if visible {
                    let _ = windows::set_widget_visible(app, true);
                }
            }
        }))
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            legacy::legacy,
            reminders::notices,
            reminders::answer,
            jarvis::jarvis_status,
            jarvis::jarvis_listen,
            commands::app::get_bootstrap_state,
            commands::app::initialize_data_folder,
            commands::app::retry_data_root,
            commands::app::recover_from_backup,
            commands::app::reset_corrupt_database,
            commands::app::change_data_folder,
            commands::app::delete_old_data_folder,
            commands::app::keep_old_folder,
            commands::app::clear_migration_notice,
            commands::app::reveal_folder,
            commands::tasks::list_tasks,
            commands::tasks::create_task,
            commands::tasks::update_task,
            commands::tasks::delete_tasks,
            commands::tasks::restore_tasks,
            commands::tasks::toggle_task_completion,
            commands::tasks::reorder_tasks,
            commands::tasks::bulk_move_tasks,
            commands::habits::toggle_subtask,
            commands::analytics::get_analytics,
            commands::settings::get_settings,
            commands::settings::update_settings,
            commands::settings::local_date,
            commands::backup::list_backups,
            commands::backup::backup_now,
            commands::backup::restore_backup,
            commands::backup::export_tasks,
            commands::backup::import_tasks,
            commands::backup::load_sample_data,
            commands::backup::remove_sample_data,
            commands::backup::sample_status,
            commands::widget::set_widget_visible,
            commands::widget::set_widget_mini,
            commands::widget::show_main_window,
        ])
        .setup(move |app| {
            state::cleanup_profiles(&base, Some(&bootstrap_root));
            let handle = app.handle().clone();
            windows::create_startup_windows(&handle)
                .map_err(|error| -> Box<dyn std::error::Error> { Box::new(error) })?;
            if let Err(error) = tray::setup_tray(&handle) {
                logger::warn(format!("Could not create the tray icon: {error}"));
            }
            reminders::start(handle.clone());
            if smoke_enabled {
                smoke::run_smoke_session(handle.clone());
            }
            Ok(())
        })
        .on_window_event(windows::handle_window_event);

    let context = tauri::generate_context!();

    match builder.build(context) {
        Ok(app) => {
            app.run(|app, event| match event {
                tauri::RunEvent::ExitRequested { api, code, .. } => {
                    // While a data-folder move has destroyed the windows, keep the process
                    // alive until the replacement instance has been spawned.
                    let state = app.state::<AppState>();
                    if state.migrating.load(Ordering::SeqCst) && code.is_none() {
                        api.prevent_exit();
                    }
                }
                tauri::RunEvent::Resumed => reminders::wake(),
                tauri::RunEvent::Exit => {
                    state::on_exit(app);
                    if let Ok(base) = paths::exe_dir() {
                        state::cleanup_profiles(&base, None);
                    }
                }
                _ => {}
            });
        }
        Err(error) => {
            startup_error(&format!("Could not open a window. Check that WebView2 is installed. {error}"));
            std::process::exit(1);
        }
    }
}
