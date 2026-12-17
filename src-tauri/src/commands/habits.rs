use crate::error::AppError;
use crate::models::Task;
use crate::state::{emit_tasks_changed, AppState};
use crate::task_logic::now_utc;
use rusqlite::params;
use tauri::{AppHandle, Manager};

/// Toggles one subtask of a task. Subtasks belong to the task definition (they are shared
/// by every occurrence of a repeating task).
#[tauri::command]
pub fn toggle_subtask(
    app: AppHandle,
    task_id: String,
    subtask_id: String,
    completed: bool,
) -> Result<Task, AppError> {
    let state = app.state::<AppState>();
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
    let changed = database.conn.execute(
        "UPDATE subtasks SET completed = ?3 WHERE id = ?1 AND task_id = ?2",
        params![subtask_id, task_id, if completed { 1 } else { 0 }],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!(
            "Subtask '{subtask_id}' was not found on task '{task_id}'."
        )));
    }
    database.conn.execute(
        "UPDATE tasks SET updated_at = ?2 WHERE id = ?1",
        params![task_id, now_utc()],
    )?;
    let task = crate::db::get_task(&database.conn, &task_id)?;
    drop(inner);
    emit_tasks_changed(&app);
    Ok(task)
}
