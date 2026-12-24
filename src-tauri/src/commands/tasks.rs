use crate::db;
use crate::error::AppError;
use crate::logger;
use crate::models::{Completion, Task, TaskInput};
use crate::recurrence::{occurs_on, parse_date};
use crate::state::{emit_tasks_changed, AppState};
use crate::task_logic::{
    normalize_category, normalize_completions, now_utc, task_to_input, TaskDraft,
};
use chrono::Local;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

fn ensure_ready(state: &AppState) -> Result<(), AppError> {
    if state.migrating.load(Ordering::SeqCst) {
        return Err(AppError::DataUnavailable(
            "The data folder is being moved. Please wait a moment.".into(),
        ));
    }
    Ok(())
}

pub fn list_tasks_impl(app: &AppHandle) -> Result<Vec<Task>, AppError> {
    let state = app.state::<AppState>();
    state.with_db(|database| db::list_tasks(&database.conn))
}

#[tauri::command]
pub async fn list_tasks(
    app: AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Vec<Task>, AppError> {
    let widget = window.label() == "widget";
    tauri::async_runtime::spawn_blocking(move || {
        if widget {
            app.state::<AppState>().with_db(|database| {
                db::widget_tasks(&database.conn, &Local::now().date_naive().to_string())
            })
        } else {
            list_tasks_impl(&app)
        }
    })
    .await
    .map_err(|e| AppError::other(e.to_string()))?
}

pub fn create_task_impl(app: &AppHandle, input: TaskInput) -> Result<Task, AppError> {
    let state = app.state::<AppState>();
    let today = Local::now().date_naive();
    let draft = TaskDraft::from_input(input, None, today)?;
    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    let sort_order = db::max_sort_order(&database.conn)? + 1;
    let task = draft.into_task(
        Uuid::new_v4().to_string(),
        sort_order,
        now_utc(),
        None,
        false,
        Vec::new(),
    );
    let tx = database.conn.transaction()?;
    db::insert_task(&tx, &task)?;
    tx.commit()?;
    drop(inner);
    emit_tasks_changed(app);
    logger::info(format!("Task created: {}", task.title));
    Ok(task)
}

#[tauri::command]
pub fn create_task(app: AppHandle, input: TaskInput) -> Result<Task, AppError> {
    create_task_impl(&app, input)
}

pub fn update_task_impl(app: &AppHandle, id: String, input: TaskInput) -> Result<Task, AppError> {
    let state = app.state::<AppState>();
    let today = Local::now().date_naive();
    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    let existing = db::get_task(&database.conn, &id)?;
    let draft = TaskDraft::from_input(input, Some(&existing), today)?;
    let new_recurring = draft.recurrence.kind.is_recurring();
    let recurrence = draft.recurrence.clone();

    // Keep only completion rows that still match the (possibly edited) recurrence rule.
    let mut completions: Vec<Completion> = if new_recurring {
        existing
            .completions
            .iter()
            .filter(|completion| {
                parse_date(&completion.occurrence_date)
                    .map(|date| occurs_on(&recurrence, date))
                    .unwrap_or(false)
            })
            .cloned()
            .collect()
    } else {
        Vec::new()
    };
    let mut task = draft.into_task(
        existing.id.clone(),
        existing.sort_order,
        existing.created_at.clone(),
        existing.completed_at.clone(),
        existing.is_sample,
        Vec::new(),
    );
    if new_recurring {
        task.completed_at = None;
        completions.sort_by(|a, b| a.occurrence_date.cmp(&b.occurrence_date));
        task.completions = completions.clone();
        task.completions = normalize_completions(&task);
    }
    let final_completions = task.completions.clone();

    let tx = database.conn.transaction()?;
    db::update_task(&tx, &task)?;
    db::replace_completions(&tx, &task.id, &final_completions)?;
    tx.commit()?;
    drop(inner);
    emit_tasks_changed(app);
    logger::info(format!("Task updated: {}", task.title));
    Ok(task)
}

#[tauri::command]
pub fn update_task(app: AppHandle, id: String, input: TaskInput) -> Result<Task, AppError> {
    update_task_impl(&app, id, input)
}

pub fn delete_tasks_impl(app: &AppHandle, ids: Vec<String>) -> Result<Vec<Task>, AppError> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let state = app.state::<AppState>();
    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    let removed = db::delete_tasks(&mut database.conn, &ids)?;
    drop(inner);
    emit_tasks_changed(app);
    logger::info(format!("Deleted {} task(s)", removed.len()));
    Ok(removed)
}

#[tauri::command]
pub fn delete_tasks(app: AppHandle, ids: Vec<String>) -> Result<Vec<Task>, AppError> {
    delete_tasks_impl(&app, ids)
}

/// Restores task snapshots returned by delete_tasks (used by the 8-second Undo toast).
#[tauri::command]
pub fn restore_tasks(app: AppHandle, tasks: Vec<Task>) -> Result<(), AppError> {
    if tasks.is_empty() {
        return Ok(());
    }
    let state = app.state::<AppState>();
    let today = Local::now().date_naive();
    let normalized = tasks
        .into_iter()
        .map(|t| normalize_snapshot(t, today))
        .collect::<Result<Vec<_>, _>>()?;

    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    db::restore_tasks(&mut database.conn, &normalized)?;
    drop(inner);
    emit_tasks_changed(&app);
    logger::info(format!("Restored {} task(s)", normalized.len()));
    Ok(())
}

#[tauri::command]
pub fn toggle_task_completion(
    app: AppHandle,
    task_id: String,
    occurrence_date: Option<String>,
    completed: bool,
) -> Result<Task, AppError> {
    toggle_task_completion_impl(&app, &task_id, occurrence_date.as_deref(), completed)
}

pub fn toggle_task_completion_impl(
    app: &AppHandle,
    task_id: &str,
    occurrence_date: Option<&str>,
    completed: bool,
) -> Result<Task, AppError> {
    let state = app.state::<AppState>();
    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    let now = now_utc();
    let (task, newly_done) = db::set_task_completion(&database.conn, task_id, occurrence_date, completed, &now)?;
    let announce = newly_done && inner.settings.widget.jarvis;
    drop(inner);
    if announce {
        crate::jarvis::completed(app);
    } else if !completed {
        crate::jarvis::undo_completion();
    }
    emit_tasks_changed(app);
    Ok(task)
}

#[tauri::command]
pub fn reorder_tasks(app: AppHandle, ids: Vec<String>) -> Result<(), AppError> {
    if ids.is_empty() {
        return Ok(());
    }
    let state = app.state::<AppState>();
    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    db::reorder_tasks(&mut database.conn, &ids)?;
    drop(inner);
    emit_tasks_changed(&app);
    Ok(())
}

#[tauri::command]
pub fn bulk_move_tasks(app: AppHandle, ids: Vec<String>, category: String) -> Result<(), AppError> {
    if ids.is_empty() {
        return Ok(());
    }
    let category = normalize_category(&category)?;
    let state = app.state::<AppState>();
    let mut inner = state.lock()?;
    ensure_ready(&state)?;
    let database = inner
        .db
        .as_mut()
        .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
    db::bulk_move_tasks(&mut database.conn, &ids, &category)?;
    drop(inner);
    emit_tasks_changed(&app);
    logger::info(format!(
        "Moved {} task(s) to category '{}'",
        ids.len(),
        if category.is_empty() {
            "Uncategorized"
        } else {
            &category
        }
    ));
    Ok(())
}

fn normalize_snapshot(snapshot: Task, today: chrono::NaiveDate) -> Result<Task, AppError> {
    use crate::task_logic::validate_timestamp;
    if snapshot.id.is_empty() || snapshot.id.len() > 128 || snapshot.sort_order == i64::MAX {
        return Err(AppError::validation("Invalid task snapshot"));
    }
    let draft = TaskDraft::from_input(task_to_input(&snapshot), Some(&snapshot), today)?;
    let created = validate_timestamp(&snapshot.created_at, "Created time")?;
    let done = snapshot
        .completed_at
        .as_deref()
        .map(|v| validate_timestamp(v, "Completion time"))
        .transpose()?;
    let mut task = draft.into_task(
        snapshot.id,
        snapshot.sort_order,
        created,
        done,
        snapshot.is_sample,
        snapshot.completions,
    );
    if task.recurrence.kind.is_recurring() {
        task.completed_at = None;
        task.completions = normalize_completions(&task);
    } else {
        task.completions.clear()
    }
    Ok(task)
}
#[test]
fn undo_keeps_habit_history() -> Result<(), AppError> {
    let today = parse_date("2026-01-02")?;
    let mut input = TaskInput::default();
    input.title.push_str("Read");
    input.recurrence.kind = crate::models::RecurrenceKind::Daily;
    input.recurrence.start_date = Some(today.to_string());
    let task = TaskDraft::from_input(input, None, today)?.into_task(
        "a".into(),
        1,
        now_utc(),
        None,
        false,
        vec![Completion {
            occurrence_date: today.to_string(),
            completed_at: now_utc(),
        }],
    );
    assert_eq!(normalize_snapshot(task, today)?.completions.len(), 1);
    Ok(())
}
