use crate::analytics::{build_report, rules_from_settings, AnalyticsReport};
use crate::db;
use crate::error::AppError;
use crate::state::AppState;
use chrono::Local;
use tauri::{AppHandle, Manager};

/// Computes the full analytics report in Rust for the selected date range.
pub fn get_analytics_impl(
    app: &AppHandle,
    from: Option<String>,
    to: Option<String>,
) -> Result<AnalyticsReport, AppError> {
    let state = app.state::<AppState>();
    let (tasks, settings) = {
        let mut inner = state.lock()?;
        if state.migrating.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(AppError::DataUnavailable(
                "The data folder is being moved. Please wait a moment.".into(),
            ));
        }
        let database = inner
            .db
            .as_mut()
            .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
        let tasks = db::list_tasks(&database.conn)?;
        (tasks, inner.settings.clone())
    };
    let today = Local::now().date_naive();
    let rules = rules_from_settings(&settings);
    build_report(&tasks, today, &rules, from.as_deref(), to.as_deref())
}

#[tauri::command]
pub fn get_analytics(
    app: AppHandle,
    from: Option<String>,
    to: Option<String>,
) -> Result<AnalyticsReport, AppError> {
    get_analytics_impl(&app, from, to)
}
