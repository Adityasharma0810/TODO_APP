use crate::commands::{analytics, backup, tasks};
use crate::error::AppError;
use crate::logger;
use crate::models::TaskInput;
use crate::paths;
use crate::state::AppState;
use serde::Serialize;
use std::fs;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SmokeReport {
    ok: bool,
    data_root: String,
    steps: Vec<String>,
    error: Option<String>,
}

fn run_session(app: &AppHandle) -> Result<Vec<String>, AppError> {
    let mut steps = Vec::new();
    let root = paths::data_root()?;
    steps.push(format!("data-root: {}", root.display()));

    let state = app.state::<AppState>();
    let ready = state.lock()?.db.is_some();
    if !ready {
        return Err(AppError::other(
            "The app did not reach the Ready state during the smoke test.",
        ));
    }
    if app.get_webview_window(crate::windows::MAIN_LABEL).is_none() {
        return Err(AppError::other("The main window was not created."));
    }
    steps.push("main-window-created".into());

    // Create a one-off task due today.
    let today = chrono::Local::now().date_naive();
    let task = tasks::create_task_impl(
        app,
        TaskInput {
            title: "Smoke test task".into(),
            notes: "Created by --smoke-test".into(),
            category: "smoke".into(),
            due_date: Some(today.format("%Y-%m-%d").to_string()),
            ..Default::default()
        },
    )?;
    steps.push(format!("task-created: {}", task.id));

    let toggled = tasks::toggle_task_completion_impl(app, &task.id, None, true)?;
    if toggled.completed_at.is_none() {
        return Err(AppError::other("Completing the smoke task did not set completedAt."));
    }
    steps.push("task-completed".into());

    let all = tasks::list_tasks_impl(app)?;
    if all.len() != 1 {
        return Err(AppError::other(format!(
            "Expected 1 task after creation, found {}.",
            all.len()
        )));
    }
    steps.push("tasks-listed".into());

    // Restore / undo path.
    let removed = tasks::delete_tasks_impl(app, vec![task.id.clone()])?;
    tasks::restore_tasks(app.clone(), removed)?;
    if tasks::list_tasks_impl(app)?.len() != 1 {
        return Err(AppError::other("Undo (restore_tasks) did not restore the task."));
    }
    steps.push("delete-and-restore".into());

    // Sample data load → analytics → remove.
    let sample = backup::load_sample_data(app.clone())?;
    if sample.count < 15 {
        return Err(AppError::other("Sample data contained too few tasks."));
    }
    let report = analytics::get_analytics_impl(app, None, None)?;
    if report.heatmap.is_empty() || report.habits.len() < 5 {
        return Err(AppError::other("Analytics report was incomplete."));
    }
    steps.push(format!(
        "analytics: heatmap={} habits={} currentStreak={}",
        report.heatmap.len(),
        report.habits.len(),
        report.streak.current_streak
    ));
    let removed_sample = backup::remove_sample_data(app.clone())?;
    if removed_sample.removed != sample.count {
        return Err(AppError::other("Sample data removal count mismatch."));
    }
    steps.push("sample-data-roundtrip".into());

    // Backup.
    let info = backup::backup_now(app.clone())?;
    if !root.join("backups").join(&info.name).is_file() {
        return Err(AppError::other("Backup file was not written."));
    }
    let backups = backup::list_backups(app.clone())?;
    if backups.is_empty() {
        return Err(AppError::other("Backup list is empty after backup."));
    }
    steps.push(format!("backup-created: {} ({} total)", info.name, backups.len()));

    // Export JSON + CSV inside exports/.
    let json = backup::export_tasks(app.clone(), "json".into(), None)?;
    let csv = backup::export_tasks(app.clone(), "csv".into(), None)?;
    if !std::path::Path::new(&json.path).is_file() || !std::path::Path::new(&csv.path).is_file() {
        return Err(AppError::other("Export files were not written."));
    }
    steps.push(format!("exports: {} / {}", json.count, csv.count));

    // Import the JSON export again; expects one extra copy of the task.
    let imported = backup::import_tasks(app.clone(), json.path.clone())?;
    if imported.imported != 1 {
        return Err(AppError::other(format!(
            "Expected to import 1 task, imported {}.",
            imported.imported
        )));
    }
    if tasks::list_tasks_impl(app)?.len() != 2 {
        return Err(AppError::other("Import did not add the task."));
    }
    steps.push("import-json".into());

    // Export to an external folder (flagged external).
    let external_dir = root.parent().ok_or_else(|| AppError::validation("Smoke root needs a parent"))?.join("smoke-external");
    let external = backup::export_tasks(
        app.clone(),
        "csv".into(),
        Some(external_dir.to_string_lossy().to_string()),
    )?;
    if !external.external {
        return Err(AppError::other("An export outside the data folder was not flagged external."));
    }
    steps.push("external-export-flagged".into());

    // Settings round-trip.
    let settings = crate::commands::settings::update_settings(
        app.clone(),
        crate::settings::SettingsPatch {
            theme: Some("dark".into()),
            ..Default::default()
        },
    )?;
    if settings.theme != "dark" {
        return Err(AppError::other("Settings update did not persist."));
    }
    crate::commands::settings::update_settings(
        app.clone(),
        crate::settings::SettingsPatch {
            theme: Some("light".into()),
            ..Default::default()
        },
    )?;
    steps.push("settings-updated".into());

    // Layout check.
    for dir in ["webview", "backups", "exports", "logs", "tmp"] {
        if !root.join(dir).is_dir() {
            return Err(AppError::other(format!("Data folder is missing '{dir}'.")));
        }
    }
    if !root.join("app.db").is_file() || !root.join("settings.json").is_file() {
        return Err(AppError::other("app.db or settings.json is missing."));
    }
    steps.push("layout-ok".into());
    Ok(steps)
}

/// Runs a scripted backend session in the real app, writes the result as JSON and exits.
pub fn run_smoke_session(app: AppHandle) {
    thread::spawn(move || {
        // Give the webviews and the startup backup time to finish.
        thread::sleep(Duration::from_millis(2500));
        let data_root = paths::data_root()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let (report, exit_code) = match run_session(&app) {
            Ok(steps) => (
                SmokeReport {
                    ok: true,
                    data_root: data_root.clone(),
                    steps,
                    error: None,
                },
                0,
            ),
            Err(error) => {
                logger::error(format!("Smoke test failed: {error}"));
                (
                    SmokeReport {
                        ok: false,
                        data_root: data_root.clone(),
                        steps: Vec::new(),
                        error: Some(error.to_string()),
                    },
                    1,
                )
            }
        };
        let output_path = std::env::var("DCT_SMOKE_OUTPUT")
            .ok()
            .filter(|p| !p.trim().is_empty())
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| std::path::Path::new(&data_root).join("smoke-result.json"));
        match serde_json::to_string_pretty(&report) {
            Ok(text) => {
                if let Err(error) = fs::write(&output_path, text) {
                    logger::error(format!("Could not write smoke result: {error}"));
                }
            }
            Err(error) => logger::error(format!("Could not serialize smoke result: {error}")),
        }
        thread::sleep(Duration::from_millis(150));
        let state = app.state::<AppState>();
        state.quitting.store(true, Ordering::SeqCst);
        app.exit(exit_code);
    });
}
