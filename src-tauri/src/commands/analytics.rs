use crate::analytics::{build_report, rules_from_settings, AnalyticsReport};
use crate::db;
use crate::error::AppError;
use crate::state::AppState;
use chrono::Local;
use tauri::{AppHandle, Manager};

use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};

#[derive(PartialEq)]
struct Key {
    revision: u64,
    today: chrono::NaiveDate,
    offset: i32,
    from: Option<String>,
    to: Option<String>,
    rules: crate::streak::StreakRules,
}

static REVISION: AtomicU64 = AtomicU64::new(0);
static CACHE: Mutex<Option<(Key, AnalyticsReport)>> = Mutex::new(None);

pub fn invalidate() {
    REVISION.fetch_add(1, Ordering::SeqCst);
}

/// Computes the full analytics report in Rust for the selected date range.
pub fn get_analytics_impl(
    app: &AppHandle,
    from: Option<String>,
    to: Option<String>,
) -> Result<AnalyticsReport, AppError> {
    let state = app.state::<AppState>();
    // Coalesce simultaneous requests from Today and the widget. Never hold
    // the database mutex during aggregation or take this cache lock in a write.
    let mut cache = CACHE
        .lock()
        .map_err(|_| AppError::other("Analytics unavailable"))?;
    let now = Local::now();
    let (tasks, key) = {
        let mut inner = state.lock()?;
        if state.migrating.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(AppError::DataUnavailable(
                "The data folder is being moved. Please wait a moment.".into(),
            ));
        }
        let key = Key {
            revision: REVISION.load(Ordering::SeqCst),
            today: now.date_naive(),
            offset: now.offset().local_minus_utc(),
            from,
            to,
            rules: rules_from_settings(&inner.settings),
        };
        if let Some((cached, report)) = cache.as_ref() {
            if *cached == key {
                return Ok(report.clone());
            }
        }
        let database = inner
            .db
            .as_mut()
            .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
        let tasks = db::list_tasks(&database.conn)?;
        (tasks, key)
    };
    let report = build_report(
        &tasks,
        key.today,
        &key.rules,
        key.from.as_deref(),
        key.to.as_deref(),
    )?;
    *cache = Some((key, report.clone()));
    Ok(report)
}

#[tauri::command]
pub async fn get_analytics(
    app: AppHandle,
    from: Option<String>,
    to: Option<String>,
) -> Result<AnalyticsReport, AppError> {
    tauri::async_runtime::spawn_blocking(move || get_analytics_impl(&app, from, to))
        .await
        .map_err(|e| AppError::other(e.to_string()))?
}
