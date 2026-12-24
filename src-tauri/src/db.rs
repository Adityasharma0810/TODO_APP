use crate::error::AppError;
use crate::migrations;
use crate::models::{Completion, Priority, Recurrence, RecurrenceKind, Subtask, Task};
use crate::recurrence::{occurs_on, parse_date};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::io;
use std::path::Path;
use std::time::Duration;

pub struct Database {
    pub conn: Connection,
}

const TASK_COLUMNS: &str =
    "id, title, notes, category, priority, due_date, due_time, reminder_at, \
recurrence_type, recurrence_days, recurrence_interval, recurrence_start, sort_order, created_at, \
completed_at, is_sample";

fn conversion_error(index: usize, message: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        index,
        rusqlite::types::Type::Text,
        Box::new(io::Error::new(io::ErrorKind::InvalidData, message)),
    )
}

fn map_task(row: &Row<'_>) -> rusqlite::Result<Task> {
    let priority_text: String = row.get("priority")?;
    let priority = Priority::from_db(&priority_text).ok_or_else(|| {
        conversion_error(4, format!("Unknown priority '{priority_text}' in database"))
    })?;
    let kind_text: String = row.get("recurrence_type")?;
    let kind = RecurrenceKind::from_db(&kind_text).ok_or_else(|| {
        conversion_error(
            8,
            format!("Unknown recurrence type '{kind_text}' in database"),
        )
    })?;
    let days_text: String = row.get("recurrence_days")?;
    let mut days = Vec::new();
    for part in days_text.split(',').filter(|p| !p.trim().is_empty()) {
        let day = part
            .trim()
            .parse::<u8>()
            .map_err(|_| conversion_error(9, format!("Invalid recurrence day '{part}'")))?;
        days.push(day);
    }
    let is_sample_int: i64 = row.get("is_sample")?;
    Ok(Task {
        id: row.get("id")?,
        title: row.get("title")?,
        notes: row.get("notes")?,
        category: row.get("category")?,
        priority,
        due_date: row.get("due_date")?,
        due_time: row.get("due_time")?,
        reminder_at: row.get("reminder_at")?,
        recurrence: Recurrence {
            kind,
            days,
            interval: row.get::<_, i64>("recurrence_interval")?.max(1) as u32,
            start_date: row.get("recurrence_start")?,
        },
        subtasks: Vec::new(),
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        completed_at: row.get("completed_at")?,
        is_sample: is_sample_int != 0,
        completions: Vec::new(),
    })
}

fn load_subtasks(conn: &Connection, task_id: &str) -> Result<Vec<Subtask>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, title, completed, sort_order FROM subtasks WHERE task_id = ?1 ORDER BY sort_order, rowid",
    )?;
    let rows = stmt.query_map(params![task_id], |row| {
        let completed: i64 = row.get(2)?;
        Ok(Subtask {
            id: row.get(0)?,
            title: row.get(1)?,
            completed: completed != 0,
            sort_order: row.get(3)?,
        })
    })?;
    let mut subtasks = Vec::new();
    for row in rows {
        subtasks.push(row?);
    }
    Ok(subtasks)
}

fn load_completions(conn: &Connection, task_id: &str) -> Result<Vec<Completion>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT occurrence_date, completed_at FROM task_completions WHERE task_id = ?1 ORDER BY occurrence_date",
    )?;
    let rows = stmt.query_map(params![task_id], |row| {
        Ok(Completion {
            occurrence_date: row.get(0)?,
            completed_at: row.get(1)?,
        })
    })?;
    let mut completions = Vec::new();
    for row in rows {
        completions.push(row?);
    }
    Ok(completions)
}

fn hydrate_task(conn: &Connection, mut task: Task) -> Result<Task, AppError> {
    task.subtasks = load_subtasks(conn, &task.id)?;
    task.completions = load_completions(conn, &task.id)?;
    Ok(task)
}

/// Only today is visible in the widget. Avoid transferring unrelated rows,
/// notes and years of unrelated completion history into the second webview.
pub fn widget_tasks(conn: &Connection, today: &str) -> Result<Vec<Task>, AppError> {
    let sql=format!("SELECT {TASK_COLUMNS} FROM tasks WHERE due_date=?1 OR recurrence_type!='none' ORDER BY sort_order,created_at");
    let mut stmt = conn.prepare(&sql)?;
    let mut completed = conn.prepare(
        "SELECT completed_at FROM task_completions WHERE task_id=?1 AND occurrence_date=?2",
    )?;
    let mut out = vec![];
    for task in stmt.query_map([today], map_task)? {
        let mut t = task?;
        t.notes.clear();
        if t.recurrence.kind.is_recurring() {
            if let Some(at) = completed
                .query_row(params![t.id, today], |r| r.get(0))
                .optional()?
            {
                t.completions.push(Completion {
                    occurrence_date: today.to_string(),
                    completed_at: at,
                });
            }
        }
        out.push(t);
    }
    Ok(out)
}

#[test]
fn widget_filters_large_history() -> Result<(), AppError> {
    let tmp = tempfile::tempdir()?;
    let db = open_checked(&tmp.path().join("app.db"))?;
    db.conn.execute_batch("INSERT INTO tasks(id,title,due_date,created_at) VALUES ('a','past','2026-01-01','now'),('b','today','2026-01-02','now');
     INSERT INTO tasks(id,title,created_at,recurrence_type,recurrence_start) VALUES('c','habit','now','daily','2026-01-01');
     INSERT INTO task_completions VALUES('c','2026-01-01','now'),('c','2026-01-02','now');")?;
    let rows = widget_tasks(&db.conn, "2026-01-02")?;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows.iter().map(|t| t.completions.len()).sum::<usize>(), 1);
    Ok(())
}

pub fn list_tasks(conn: &Connection) -> Result<Vec<Task>, AppError> {
    let sql = format!("SELECT {TASK_COLUMNS} FROM tasks ORDER BY sort_order, created_at");
    let mut stmt = conn.prepare(&sql)?;
    let base = stmt.query_map([], map_task)?;
    let mut tasks = Vec::new();
    for row in base {
        tasks.push(row?);
    }
    drop(stmt);
    let index: std::collections::HashMap<_, _> = tasks
        .iter()
        .enumerate()
        .map(|(i, t)| (t.id.clone(), i))
        .collect();
    let mut children = conn.prepare("SELECT task_id,id,title,completed,sort_order FROM subtasks ORDER BY task_id,sort_order,rowid")?;
    let mut rows = children.query([])?;
    while let Some(row) = rows.next()? {
        if let Some(i) = index.get(&row.get::<_, String>(0)?) {
            tasks[*i].subtasks.push(Subtask {
                id: row.get(1)?,
                title: row.get(2)?,
                completed: row.get(3)?,
                sort_order: row.get(4)?,
            });
        }
    }
    let mut history = conn.prepare("SELECT task_id,occurrence_date,completed_at FROM task_completions ORDER BY task_id,occurrence_date")?;
    let mut rows = history.query([])?;
    while let Some(row) = rows.next()? {
        if let Some(i) = index.get(&row.get::<_, String>(0)?) {
            tasks[*i].completions.push(Completion {
                occurrence_date: row.get(1)?,
                completed_at: row.get(2)?,
            });
        }
    }
    Ok(tasks)
}

pub fn get_task(conn: &Connection, id: &str) -> Result<Task, AppError> {
    let sql = format!("SELECT {TASK_COLUMNS} FROM tasks WHERE id = ?1");
    let task = conn
        .query_row(&sql, params![id], map_task)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Task '{id}' was not found.")))?;
    hydrate_task(conn, task)
}

pub fn max_sort_order(conn: &Connection) -> Result<i64, AppError> {
    let value: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) FROM tasks",
        [],
        |row| row.get(0),
    )?;
    Ok(value)
}

fn insert_subtasks(conn: &Connection, task_id: &str, subtasks: &[Subtask]) -> Result<(), AppError> {
    let mut stmt = conn.prepare(
        "INSERT INTO subtasks (id, task_id, title, completed, sort_order) VALUES (?1, ?2, ?3, ?4, ?5)",
    )?;
    for (index, subtask) in subtasks.iter().enumerate() {
        stmt.execute(params![
            subtask.id,
            task_id,
            subtask.title,
            if subtask.completed { 1 } else { 0 },
            index as i64
        ])?;
    }
    Ok(())
}

fn insert_completions(
    conn: &Connection,
    task_id: &str,
    completions: &[Completion],
) -> Result<(), AppError> {
    let mut stmt = conn.prepare(
        "INSERT OR REPLACE INTO task_completions (task_id, occurrence_date, completed_at) VALUES (?1, ?2, ?3)",
    )?;
    for completion in completions {
        stmt.execute(params![
            task_id,
            completion.occurrence_date,
            completion.completed_at
        ])?;
    }
    Ok(())
}

fn task_params(task: &Task) -> Vec<rusqlite::types::Value> {
    use rusqlite::types::Value;
    let days = task
        .recurrence
        .days
        .iter()
        .map(|d| d.to_string())
        .collect::<Vec<_>>()
        .join(",");
    vec![
        Value::Text(task.id.clone()),
        Value::Text(task.title.clone()),
        Value::Text(task.notes.clone()),
        Value::Text(task.category.clone()),
        Value::Text(task.priority.as_str().to_string()),
        task.due_date
            .clone()
            .map(Value::Text)
            .unwrap_or(Value::Null),
        task.due_time
            .clone()
            .map(Value::Text)
            .unwrap_or(Value::Null),
        task.reminder_at
            .clone()
            .map(Value::Text)
            .unwrap_or(Value::Null),
        Value::Text(task.recurrence.kind.as_str().to_string()),
        Value::Text(days),
        Value::Integer(task.recurrence.interval.max(1) as i64),
        task.recurrence
            .start_date
            .clone()
            .map(Value::Text)
            .unwrap_or(Value::Null),
        Value::Integer(task.sort_order),
        Value::Text(task.created_at.clone()),
        Value::Text(task.updated_at_or_now()),
        task.completed_at
            .clone()
            .map(Value::Text)
            .unwrap_or(Value::Null),
        Value::Integer(if task.is_sample { 1 } else { 0 }),
    ]
}

trait UpdatedAt {
    fn updated_at_or_now(&self) -> String;
}
impl UpdatedAt for Task {
    fn updated_at_or_now(&self) -> String {
        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
    }
}

/// Inserts a new task with its subtasks and completions.
pub fn insert_task(conn: &Connection, task: &Task) -> Result<(), AppError> {
    let values = task_params(task);
    conn.execute(
        "INSERT INTO tasks (id, title, notes, category, priority, due_date, due_time, reminder_at, \
         recurrence_type, recurrence_days, recurrence_interval, recurrence_start, sort_order, \
         created_at, updated_at, completed_at, is_sample) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        rusqlite::params_from_iter(values),
    )?;
    insert_subtasks(conn, &task.id, &task.subtasks)?;
    insert_completions(conn, &task.id, &task.completions)?;
    Ok(())
}

/// Inserts or replaces a full task snapshot. Used by undo-delete and sample data restore.
pub fn upsert_task_snapshot(conn: &Connection, task: &Task) -> Result<(), AppError> {
    let values = task_params(task);
    conn.execute(
        "INSERT OR REPLACE INTO tasks (id, title, notes, category, priority, due_date, due_time, reminder_at, \
         recurrence_type, recurrence_days, recurrence_interval, recurrence_start, sort_order, \
         created_at, updated_at, completed_at, is_sample) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        rusqlite::params_from_iter(values),
    )?;
    conn.execute("DELETE FROM subtasks WHERE task_id = ?1", params![task.id])?;
    insert_subtasks(conn, &task.id, &task.subtasks)?;
    conn.execute(
        "DELETE FROM task_completions WHERE task_id = ?1",
        params![task.id],
    )?;
    insert_completions(conn, &task.id, &task.completions)?;
    Ok(())
}

/// Updates editable fields and replaces subtasks. Completion history is left intact.
pub fn update_task(conn: &Connection, task: &Task) -> Result<(), AppError> {
    let days = task
        .recurrence
        .days
        .iter()
        .map(|d| d.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let changed = conn.execute(
        "UPDATE tasks SET title = ?2, notes = ?3, category = ?4, priority = ?5, due_date = ?6, \
         due_time = ?7, reminder_at = ?8, recurrence_type = ?9, recurrence_days = ?10, \
         recurrence_interval = ?11, recurrence_start = ?12, sort_order = ?13, updated_at = ?14, \
         completed_at = ?15, is_sample = ?16 WHERE id = ?1",
        params![
            task.id,
            task.title,
            task.notes,
            task.category,
            task.priority.as_str(),
            task.due_date,
            task.due_time,
            task.reminder_at,
            task.recurrence.kind.as_str(),
            days,
            task.recurrence.interval.max(1) as i64,
            task.recurrence.start_date,
            task.sort_order,
            task.updated_at_or_now(),
            task.completed_at,
            if task.is_sample { 1 } else { 0 },
        ],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!(
            "Task '{}' was not found.",
            task.id
        )));
    }
    conn.execute("DELETE FROM subtasks WHERE task_id = ?1", params![task.id])?;
    insert_subtasks(conn, &task.id, &task.subtasks)?;
    Ok(())
}

pub fn set_task_completion(
    conn: &Connection,
    task_id: &str,
    occurrence_date: Option<&str>,
    completed: bool,
    now_utc: &str,
) -> Result<(Task, bool), AppError> {
    let task = get_task(conn, task_id)?;
    let was_done = if task.recurrence.kind.is_recurring() {
        task.completions.iter().any(|c| Some(c.occurrence_date.as_str()) == occurrence_date)
    } else {
        task.completed_at.is_some()
    };
    if task.recurrence.kind.is_recurring() {
        let Some(raw_date) = occurrence_date else {
            return Err(AppError::validation(
                "A recurring task needs an occurrence date to track completion.",
            ));
        };
        let date = parse_date(raw_date)?;
        if !occurs_on(&task.recurrence, date) {
            return Err(AppError::validation(
                "That date is not scheduled for this repeating task.",
            ));
        }
        let key = date.format("%Y-%m-%d").to_string();
        if completed {
            conn.execute(
                "INSERT INTO task_completions (task_id, occurrence_date, completed_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(task_id, occurrence_date) DO UPDATE SET completed_at = excluded.completed_at",
                params![task_id, key, now_utc],
            )?;
        } else {
            conn.execute(
                "DELETE FROM task_completions WHERE task_id = ?1 AND occurrence_date = ?2",
                params![task_id, key],
            )?;
        }
    } else if completed {
        conn.execute(
            "UPDATE tasks SET completed_at = ?2, updated_at = ?2 WHERE id = ?1",
            params![task_id, now_utc],
        )?;
    } else {
        conn.execute(
            "UPDATE tasks SET completed_at = NULL, updated_at = ?2 WHERE id = ?1",
            params![task_id, now_utc],
        )?;
    }
    Ok((get_task(conn, task_id)?, completed && !was_done))
}

/// Replaces all occurrence completions for a task (used after editing a recurrence rule).
pub fn replace_completions(
    conn: &Connection,
    task_id: &str,
    completions: &[Completion],
) -> Result<(), AppError> {
    conn.execute(
        "DELETE FROM task_completions WHERE task_id = ?1",
        params![task_id],
    )?;
    insert_completions(conn, task_id, completions)?;
    Ok(())
}

pub fn delete_task(conn: &Connection, id: &str) -> Result<(), AppError> {
    let changed = conn.execute("DELETE FROM tasks WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("Task '{id}' was not found.")));
    }
    Ok(())
}

pub fn delete_tasks(conn: &mut Connection, ids: &[String]) -> Result<Vec<Task>, AppError> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let tx = conn.transaction()?;
    let mut removed = Vec::new();
    for id in ids {
        let task = get_task(&tx, id)?;
        delete_task(&tx, id)?;
        removed.push(task);
    }
    tx.commit()?;
    Ok(removed)
}

pub fn restore_tasks(conn: &mut Connection, tasks: &[Task]) -> Result<(), AppError> {
    if tasks.is_empty() {
        return Ok(());
    }
    let tx = conn.transaction()?;
    for task in tasks {
        upsert_task_snapshot(&tx, task)?;
    }
    tx.commit()?;
    Ok(())
}

pub fn reorder_tasks(conn: &mut Connection, ids: &[String]) -> Result<(), AppError> {
    let tx = conn.transaction()?;
    for (index, id) in ids.iter().enumerate() {
        let changed = tx.execute(
            "UPDATE tasks SET sort_order = ?2 WHERE id = ?1",
            params![id, index as i64],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound(format!("Task '{id}' was not found.")));
        }
    }
    tx.commit()?;
    Ok(())
}

pub fn bulk_move_tasks(
    conn: &mut Connection,
    ids: &[String],
    category: &str,
) -> Result<(), AppError> {
    let tx = conn.transaction()?;
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    for id in ids {
        let changed = tx.execute(
            "UPDATE tasks SET category = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, category, now],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound(format!("Task '{id}' was not found.")));
        }
    }
    tx.commit()?;
    Ok(())
}

pub fn delete_sample_tasks(conn: &Connection) -> Result<usize, AppError> {
    let deleted = conn.execute("DELETE FROM tasks WHERE is_sample = 1", [])?;
    Ok(deleted)
}

pub fn sample_count(conn: &Connection) -> Result<i64, AppError> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM tasks WHERE is_sample = 1",
        [],
        |row| row.get(0),
    )?;
    Ok(count)
}

pub fn checkpoint(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
    Ok(())
}

fn is_share(path: &str) -> bool {
    let path = path.replace('/', "\\");
    path.starts_with(r"\\?\UNC\") || (path.starts_with(r"\\") && !path.starts_with(r"\\?\"))
}
#[test]
fn network_paths() {
    assert!(is_share(r"\\server\share\db"));
    assert!(is_share(r"\\?\UNC\server\share\db"));
    assert!(!is_share(r"\\?\D:\local\db"));
}
fn configure_connection(conn: &Connection) -> Result<(), AppError> {
    conn.busy_timeout(Duration::from_secs(5))?;
    // temp_store=MEMORY keeps SQLite sort/temp files out of the system TEMP folder.
    let remote = conn.path().is_some_and(is_share);
    conn.pragma_update(None, "journal_mode", if remote { "DELETE" } else { "WAL" })?;
    conn.execute_batch(
        "PRAGMA trusted_schema = OFF;
         PRAGMA synchronous = FULL;
         PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA wal_autocheckpoint = 1000;",
    )?;
    Ok(())
}

pub fn integrity_check(conn: &Connection) -> Result<String, AppError> {
    let result: String = conn.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
    Ok(result)
}

/// Opens app.db, verifies its integrity, then applies additive migrations.
pub fn open_checked(path: &Path) -> Result<Database, AppError> {
    let mut conn = Connection::open(path)?;
    let check_error = |e: AppError| match e {
        AppError::Database(rusqlite::Error::SqliteFailure(ref code, _))
            if matches!(
                code.code,
                rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt
            ) =>
        {
            AppError::Corrupt(e.to_string())
        }
        other => other,
    };
    configure_connection(&conn).map_err(check_error)?;
    let check = integrity_check(&conn).map_err(check_error)?;
    if check.to_lowercase() != "ok" {
        return Err(AppError::Corrupt(format!(
            "PRAGMA integrity_check reported: {check}"
        )));
    }
    migrations::apply(&mut conn)?;
    Ok(Database { conn })
}

/// Opens the database read-only for backup verification.
pub fn open_read_only(path: &Path) -> Result<Connection, AppError> {
    let conn = Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;")?;
    Ok(conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{RecurrenceKind, Subtask, TaskInput};
    use crate::task_logic::{now_utc, TaskDraft};
    use chrono::NaiveDate;

    fn sample_task(id: &str, title: &str, recurring: RecurrenceKind) -> Task {
        let mut input = TaskInput {
            title: title.into(),
            ..Default::default()
        };
        input.recurrence.kind = recurring;
        input.recurrence.start_date = Some("2026-03-01".into());
        let today = NaiveDate::from_ymd_opt(2026, 3, 1).unwrap();
        TaskDraft::from_input(input, None, today)
            .expect("draft")
            .into_task(id.into(), 0, now_utc(), None, false, Vec::new())
    }

    #[test]
    fn companion_counts_today_once_and_ignores_duplicate_ticks() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db = open_checked(&temp.path().join("app.db")).expect("open");
        let c = &db.conn;
        let day = NaiveDate::from_ymd_opt(2026, 3, 1).unwrap();
        let mut one = sample_task("a", "Read", RecurrenceKind::None);
        one.due_date = Some(day.to_string());
        insert_task(c, &one).unwrap();
        one.id = "b".into();
        one.due_date = Some("2026-03-02".into());
        insert_task(c, &one).unwrap();
        insert_task(c, &sample_task("h", "Walk", RecurrenceKind::Daily)).unwrap();
        let left = || crate::jarvis::remaining(c, day).unwrap();
        let mark = |id, date: Option<&str>, done| {
            set_task_completion(c, id, date, done, &now_utc()).unwrap().1
        };
        assert_eq!(left(), 2);
        assert!(mark("h", Some("2026-03-02"), true));
        assert_eq!(left(), 2);
        assert!(mark("h", Some("2026-03-01"), true));
        assert!(!mark("h", Some("2026-03-01"), true));
        assert_eq!(left(), 1);
        assert!(mark("a", None, true));
        assert!(!mark("a", None, true));
        assert_eq!(left(), 0);
        assert!(!mark("a", None, false));
        assert_eq!(left(), 1);
    }

    #[test]
    fn migrations_are_idempotent_and_keep_data() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("app.db");
        let mut db = open_checked(&path).expect("open");
        let task = sample_task("t1", "Persistent task", RecurrenceKind::None);
        insert_task(&db.conn, &task).expect("insert");
        let version = migrations::apply(&mut db.conn).expect("reapply");
        assert_eq!(version, 1);
        drop(db);
        let db = open_checked(&path).expect("reopen");
        let tasks = list_tasks(&db.conn).expect("list");
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].title, "Persistent task");
    }

    #[test]
    fn recurring_completions_are_stored_per_occurrence_date() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db = open_checked(&temp.path().join("app.db")).expect("open");
        let task = sample_task("h1", "Daily walk", RecurrenceKind::Daily);
        insert_task(&db.conn, &task).expect("insert");
        set_task_completion(
            &db.conn,
            "h1",
            Some("2026-03-01"),
            true,
            "2026-03-01T08:00:00Z",
        )
        .expect("complete day 1");
        set_task_completion(
            &db.conn,
            "h1",
            Some("2026-03-02"),
            true,
            "2026-03-02T08:00:00Z",
        )
        .expect("complete day 2");
        set_task_completion(
            &db.conn,
            "h1",
            Some("2026-03-01"),
            false,
            "2026-03-02T09:00:00Z",
        )
        .expect("uncomplete day 1");
        let updated = get_task(&db.conn, "h1").expect("get");
        assert_eq!(updated.completions.len(), 1);
        assert_eq!(updated.completions[0].occurrence_date, "2026-03-02");
        assert!(updated.completed_at.is_none());
    }

    #[test]
    fn deleting_and_restoring_a_task_preserves_history_and_subtasks() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut db = open_checked(&temp.path().join("app.db")).expect("open");
        let mut task = sample_task("h2", "Read", RecurrenceKind::Daily);
        task.subtasks = vec![Subtask {
            id: "s1".into(),
            title: "Chapter 1".into(),
            completed: true,
            sort_order: 0,
        }];
        insert_task(&db.conn, &task).expect("insert");
        set_task_completion(
            &db.conn,
            "h2",
            Some("2026-03-01"),
            true,
            "2026-03-01T08:00:00Z",
        )
        .expect("complete");
        let removed = delete_tasks(&mut db.conn, &["h2".into()]).expect("delete");
        assert_eq!(removed.len(), 1);
        assert!(list_tasks(&db.conn).expect("list").is_empty());
        restore_tasks(&mut db.conn, &removed).expect("restore");
        let restored = get_task(&db.conn, "h2").expect("get");
        assert_eq!(restored.subtasks.len(), 1);
        assert_eq!(restored.completions.len(), 1);
    }

    #[test]
    fn deleting_parent_cascades_to_children() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut db = open_checked(&temp.path().join("app.db")).expect("open");
        let task = sample_task("t2", "Cascade", RecurrenceKind::Daily);
        insert_task(&db.conn, &task).expect("insert");
        set_task_completion(
            &db.conn,
            "t2",
            Some("2026-03-01"),
            true,
            "2026-03-01T08:00:00Z",
        )
        .expect("complete");
        delete_tasks(&mut db.conn, &["t2".into()]).expect("delete");
        let subtasks: i64 = db
            .conn
            .query_row("SELECT COUNT(*) FROM subtasks", [], |r| r.get(0))
            .unwrap();
        let completions: i64 = db
            .conn
            .query_row("SELECT COUNT(*) FROM task_completions", [], |r| r.get(0))
            .unwrap();
        assert_eq!(subtasks, 0);
        assert_eq!(completions, 0);
    }
}

#[test]
fn disk_full_and_read_only_preserve_integrity() -> Result<(), AppError> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("app.db");
    let db = open_checked(&path)?;
    db.conn.execute_batch("PRAGMA max_page_count=1;")?;
    let e = db
        .conn
        .execute(
            "INSERT INTO tasks(id,title,created_at) VALUES('x',zeroblob(500000),'now')",
            [],
        )
        .unwrap_err();
    assert_eq!(e.sqlite_error_code(), Some(rusqlite::ErrorCode::DiskFull));
    drop(db);
    let ro = open_read_only(&path)?;
    assert!(ro.execute("DELETE FROM tasks", []).is_err());
    assert_eq!(integrity_check(&ro)?, "ok");
    Ok(())
}
