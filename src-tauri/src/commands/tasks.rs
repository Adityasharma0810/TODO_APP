use crate::db;
use crate::error::AppError;
use crate::logger;
use crate::models::{Completion, Task, TaskInput};
use crate::recurrence::{occurs_on, parse_date};
use crate::state::{emit_tasks_changed, AppState};
use crate::task_logic::{normalize_category, normalize_completions, now_utc, task_to_input, TaskDraft};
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
pub fn list_tasks(app: AppHandle) -> Result<Vec<Task>, AppError> {
    list_tasks_impl(&app)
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
    let mut normalized = Vec::with_capacity(tasks.len());
    for snapshot in tasks {
        if snapshot.title.trim().is_empty() {
            return Err(AppError::validation("Cannot restore a task without a title."));
        }
        let draft = TaskDraft::from_input(task_to_input(&snapshot), None, today)?;
        let mut task = draft.into_task(
            snapshot.id.clone(),
            snapshot.sort_order,
            if snapshot.created_at.trim().is_empty() {
                now_utc()
            } else {
                snapshot.created_at.clone()
            },
            snapshot.completed_at.clone(),
            snapshot.is_sample,
            Vec::new(),
        );
        if task.recurrence.kind.is_recurring() {
            task.completed_at = None;
            let mut completions = Vec::new();
            for completion in &snapshot.completions {
                if let Ok(date) = parse_date(&completion.occurrence_date) {
                    if occurs_on(&task.recurrence, date) {
                        completions.push(Completion {
                            occurrence_date: completion.occurrence_date.clone(),
                            completed_at: completion.completed_at.clone(),
                        });
                    }
                }
            }
            task.completions = normalize_completions(&task);
            let _ = completions;
        }
        normalized.push(task);
    }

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
    let task = db::set_task_completion(&database.conn, task_id, occurrence_date, completed, &now)?;
    drop(inner);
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
        if category.is_empty() { "Uncategorized" } else { &category }
    ));
    Ok(())
}
