use crate::error::AppError;
use crate::models::{
    Completion, ExportResult, ImportResult, Priority, Recurrence, RecurrenceKind, Subtask, SubtaskInput, Task,
    TaskInput,
};
use crate::task_logic::{
    normalize_completions, sanitize_completion, task_to_input, validate_timestamp, TaskDraft,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use uuid::Uuid;

pub const EXPORT_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBundle {
    pub version: u32,
    pub exported_at: String,
    pub app: String,
    pub tasks: Vec<Task>,
}

pub fn export_json_to_path(
    tasks: &[Task],
    path: &Path,
    external: bool,
) -> Result<ExportResult, AppError> {
    let bundle = ExportBundle {
        version: EXPORT_VERSION,
        exported_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        app: "Daily Consistency Tracker".into(),
        tasks: tasks.to_vec(),
    };
    let mut bytes = serde_json::to_vec_pretty(&bundle)?;
    bytes.push(b'\n');
    crate::paths::atomic_write(path, &bytes)?;
    Ok(ExportResult {
        path: path.to_string_lossy().to_string(),
        external,
        format: "json".into(),
        count: tasks.len(),
    })
}

pub fn export_csv_to_path(
    tasks: &[Task],
    path: &Path,
    external: bool,
) -> Result<ExportResult, AppError> {
    let text = tasks_to_csv(tasks);
    crate::paths::atomic_write(path, text.as_bytes())?;
    Ok(ExportResult {
        path: path.to_string_lossy().to_string(),
        external,
        format: "csv".into(),
        count: tasks.len(),
    })
}

fn csv_escape(value: &str) -> String {
    let protected;
    let value = if value.trim_start().starts_with(['=', '+', '-', '@']) {
        protected = format!("'{value}");
        &protected
    } else { value };
    let needs_quotes = value.contains(',')
        || value.contains('"')
        || value.contains('\n')
        || value.contains('\r')
        || value.starts_with(' ')
        || value.ends_with(' ');
    if needs_quotes {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

pub const CSV_HEADERS: [&str; 15] = [
    "title",
    "notes",
    "category",
    "priority",
    "due_date",
    "due_time",
    "reminder_at",
    "recurrence_type",
    "recurrence_days",
    "recurrence_interval",
    "recurrence_start",
    "completed_at",
    "subtasks",
    "completions",
    "is_sample",
];

fn subtasks_for_csv(subtasks: &[Subtask]) -> String {
    let rows: Vec<SubtaskInput> = subtasks
        .iter()
        .map(|s| SubtaskInput {
            id: None,
            title: s.title.clone(),
            completed: s.completed,
        })
        .collect();
    serde_json::to_string(&rows).unwrap_or_else(|_| "[]".into())
}

pub fn tasks_to_csv(tasks: &[Task]) -> String {
    let mut out = String::new();
    out.push_str(&CSV_HEADERS.join(","));
    out.push('\n');
    for task in tasks {
        let is_recurring = task.recurrence.kind.is_recurring();
        let days = task
            .recurrence
            .days
            .iter()
            .map(|d| d.to_string())
            .collect::<Vec<_>>()
            .join("|");
        let sub = subtasks_for_csv(&task.subtasks);
        let comp = serde_json::to_string(&task.completions).unwrap_or_else(|_| "[]".into());
        let fields = [
            task.title.clone(),
            task.notes.clone(),
            task.category.clone(),
            task.priority.as_str().to_string(),
            if is_recurring {
                String::new()
            } else {
                task.due_date.clone().unwrap_or_default()
            },
            task.due_time.clone().unwrap_or_default(),
            task.reminder_at.clone().unwrap_or_default(),
            task.recurrence.kind.as_str().to_string(),
            days,
            task.recurrence.interval.max(1).to_string(),
            task.recurrence.start_date.clone().unwrap_or_default(),
            if is_recurring {
                String::new()
            } else {
                task.completed_at.clone().unwrap_or_default()
            },
            sub,
            if is_recurring {
                comp
            } else {
                "[]".into()
            },
            if task.is_sample { "1".into() } else { "0".into() },
        ];
        out.push_str(
            &fields
                .iter()
                .map(|f| csv_escape(f))
                .collect::<Vec<_>>()
                .join(","),
        );
        out.push('\n');
    }
    out
}

pub fn import_json_from_path(path: &Path) -> Result<ExportBundle, AppError> {
    let text = fs::read_to_string(path)
        .map_err(|e| AppError::validation(format!("Could not read the import file: {e}")))?;
    let bundle: ExportBundle = serde_json::from_str(&text)
        .map_err(|e| AppError::validation(format!("The JSON file is not a valid export: {e}")))?;
    if bundle.version > EXPORT_VERSION {
        return Err(AppError::validation(format!(
            "This export was created by a newer version (format {}); this app supports format {}.",
            bundle.version, EXPORT_VERSION
        )));
    }
    if bundle.tasks.len() > 20_000 {
        return Err(AppError::validation("The import file contains too many tasks."));
    }
    Ok(bundle)
}

/// Splits CSV text into rows. Handles quoted commas, escaped quotes and embedded newlines.
pub fn parse_csv(text: &str) -> Result<Vec<Vec<String>>, AppError> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut field_started = false;
    let mut chars = text.chars().peekable();

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(ch);
            }
            continue;
        }
        match ch {
            '"' if !field_started && field.is_empty() => {
                in_quotes = true;
                field_started = true;
            }
            ',' => {
                row.push(std::mem::take(&mut field));
                field_started = false;
            }
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
                field_started = false;
            }
            '\n' => {
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
                field_started = false;
            }
            other => {
                field.push(other);
                field_started = true;
            }
        }
    }
    if in_quotes {
        return Err(AppError::validation("The CSV file has an unterminated quoted field."));
    }
    if field_started || !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    // Drop completely empty trailing rows.
    while rows
        .last()
        .map(|r| r.len() == 1 && r[0].trim().is_empty() || r.is_empty())
        .unwrap_or(false)
    {
        rows.pop();
    }
    Ok(rows)
}

fn split_days(raw: &str) -> Result<Vec<u8>, AppError> {
    let mut days = Vec::new();
    for part in raw.split(['|', ',', ' ']).filter(|p| !p.trim().is_empty()) {
        let day = part
            .trim()
            .parse::<u8>()
            .map_err(|_| AppError::validation(format!("'{part}' is not a valid weekday number.")))?;
        days.push(day);
    }
    Ok(days)
}

fn parse_subtasks_cell(raw: &str) -> Vec<SubtaskInput> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Vec::new();
    }
    if let Ok(items) = serde_json::from_str::<Vec<SubtaskInput>>(raw) {
        return items
            .into_iter()
            .map(|mut item| {
                item.id = None;
                item
            })
            .collect();
    }
    // Friendly fallback: "[x] first; [ ] second"
    raw.split(';')
        .filter_map(|part| {
            let part = part.trim();
            if part.is_empty() {
                return None;
            }
            let (completed, title) = if part.len() >= 3 && part[..3].eq_ignore_ascii_case("[x]") {
                (true, part[3..].trim().to_string())
            } else if part.len() >= 3 && part[..3] == *"[ ]" {
                (false, part[3..].trim().to_string())
            } else {
                (false, part.to_string())
            };
            Some(SubtaskInput {
                id: None,
                title,
                completed,
            })
        })
        .collect()
}

fn parse_completions_cell(raw: &str) -> Result<Vec<Completion>, AppError> {
    let raw = raw.trim();
    if raw.is_empty() || raw == "[]" {
        return Ok(Vec::new());
    }
    serde_json::from_str::<Vec<Completion>>(raw)
        .map_err(|e| AppError::validation(format!("The completions column is invalid: {e}")))
}

fn task_from_row(
    headers: &HashMap<String, usize>,
    row: &[String],
    today: chrono::NaiveDate,
    sort_order: i64,
) -> Result<Task, AppError> {
    let get = |name: &str| -> String {
        headers
            .get(name)
            .and_then(|index| row.get(*index))
            .cloned()
            .unwrap_or_default()
    };
    let title = get("title").trim().to_string();
    if title.is_empty() {
        return Err(AppError::validation("A CSV row is missing its title."));
    }
    let priority = match get("priority").trim().to_lowercase().as_str() {
        "low" => Priority::Low,
        "high" => Priority::High,
        "" | "medium" | "med" => Priority::Medium,
        other => return Err(AppError::validation(format!("Unknown priority '{other}'."))),
    };
    let kind = match get("recurrence_type").trim().to_lowercase().as_str() {
        "" | "none" => RecurrenceKind::None,
        "daily" => RecurrenceKind::Daily,
        "weekdays" => RecurrenceKind::Weekdays,
        "days_of_week" => RecurrenceKind::DaysOfWeek,
        "every_n_days" => RecurrenceKind::EveryNDays,
        "monthly" => RecurrenceKind::Monthly,
        other => {
            return Err(AppError::validation(format!(
                "Unknown recurrence type '{other}'."
            )))
        }
    };
    let interval = get("recurrence_interval").trim().parse::<u32>().unwrap_or(1);
    let days = split_days(&get("recurrence_days"))?;
    let opt = |name: &str| -> Option<String> {
        let value = get(name).trim().to_string();
        if value.is_empty() {
            None
        } else {
            Some(value)
        }
    };
    let due_date = opt("due_date");
    let due_time = opt("due_time");
    let reminder_at = opt("reminder_at");
    let recurrence_start = opt("recurrence_start");

    let input = TaskInput {
        title,
        notes: get("notes"),
        category: get("category"),
        priority,
        due_date: if kind.is_recurring() {
            recurrence_start.clone().or(due_date.clone())
        } else {
            due_date
        },
        due_time,
        reminder_at,
        recurrence: Recurrence {
            kind,
            days,
            interval,
            start_date: if kind.is_recurring() {
                recurrence_start
            } else {
                None
            },
        },
        subtasks: parse_subtasks_cell(&get("subtasks")),
    };

    let draft = TaskDraft::from_input(input, None, today)
        .map_err(|e| AppError::validation(format!("Row '{}': {e}", get("title"))))?;
    let id = Uuid::new_v4().to_string();
    let created_at = crate::task_logic::now_utc();
    let mut task = draft.into_task(id, sort_order, created_at, None, false, Vec::new());
    if task.recurrence.kind.is_recurring() {
        let raw_completions = parse_completions_cell(&get("completions"))?;
        let mut cleaned = Vec::new();
        for completion in raw_completions {
            if let Some(valid) = sanitize_completion(
                &task,
                &completion.occurrence_date,
                &completion.completed_at,
            )? {
                cleaned.push(valid);
            }
        }
        task.completions = cleaned;
        task.completions = normalize_completions(&task);
    } else if let Some(raw) = opt("completed_at") {
        let timestamp = validate_timestamp(&raw, "completed_at")
            .map_err(|e| AppError::validation(format!("Row '{}': {e}", task.title)))?;
        task.completed_at = Some(timestamp);
    }
    Ok(task)
}

pub fn tasks_from_csv(text: &str, today: chrono::NaiveDate, start_sort: i64) -> Result<Vec<Task>, AppError> {
    let rows = parse_csv(text)?;
    if rows.is_empty() {
        return Err(AppError::validation("The CSV file is empty."));
    }
    let headers: HashMap<String, usize> = rows[0]
        .iter()
        .enumerate()
        .map(|(index, name)| (name.trim().to_lowercase(), index))
        .collect();
    if !headers.contains_key("title") {
        return Err(AppError::validation(
            "The CSV file needs a 'title' column. Use an exported CSV as a template.",
        ));
    }
    if rows.len() > 20_001 {
        return Err(AppError::validation("The import file contains too many rows."));
    }
    let mut tasks = Vec::new();
    for (index, row) in rows.iter().enumerate().skip(1) {
        if row.iter().all(|cell| cell.trim().is_empty()) {
            continue;
        }
        let task = task_from_row(&headers, row, today, start_sort + tasks.len() as i64)
            .map_err(|e| AppError::validation(format!("CSV row {}: {e}", index + 1)))?;
        tasks.push(task);
    }
    Ok(tasks)
}

pub fn tasks_from_bundle(
    bundle: &ExportBundle,
    today: chrono::NaiveDate,
    start_sort: i64,
) -> Result<Vec<Task>, AppError> {
    let mut tasks = Vec::new();
    for (index, source) in bundle.tasks.iter().enumerate() {
        let input = task_to_input(source);
        let draft = TaskDraft::from_input(input, None, today).map_err(|e| {
            AppError::validation(format!(
                "Task '{}' in the JSON file is invalid: {e}",
                source.title
            ))
        })?;
        let created_at = validate_timestamp(&source.created_at, "created_at")
            .unwrap_or_else(|_| crate::task_logic::now_utc());
        let completed_at = if source.recurrence.kind.is_recurring() {
            None
        } else {
            match source.completed_at.as_deref() {
                Some(value) => Some(validate_timestamp(value, "completed_at").map_err(|e| {
                    AppError::validation(format!("Task '{}': {e}", source.title))
                })?),
                None => None,
            }
        };
        let mut task = draft.into_task(
            Uuid::new_v4().to_string(),
            start_sort + index as i64,
            created_at,
            completed_at,
            false,
            Vec::new(),
        );
        if task.recurrence.kind.is_recurring() {
            let mut cleaned = Vec::new();
            for completion in &source.completions {
                if let Some(valid) = sanitize_completion(
                    &task,
                    &completion.occurrence_date,
                    &completion.completed_at,
                )? {
                    cleaned.push(valid);
                }
            }
            task.completions = cleaned;
            task.completions = normalize_completions(&task);
        }
        tasks.push(task);
    }
    Ok(tasks)
}

pub fn insert_imported(conn: &mut rusqlite::Connection, tasks: &[Task]) -> Result<usize, AppError> {
    let tx = conn.transaction()?;
    for task in tasks {
        crate::db::insert_task(&tx, task)?;
    }
    tx.commit()?;
    Ok(tasks.len())
}

pub fn import_json_file(
    conn: &mut rusqlite::Connection,
    path: &Path,
    today: chrono::NaiveDate,
) -> Result<ImportResult, AppError> {
    let bundle = import_json_from_path(path)?;
    let start_sort = crate::db::max_sort_order(conn)? + 1;
    let tasks = tasks_from_bundle(&bundle, today, start_sort)?;
    let imported = insert_imported(conn, &tasks)?;
    Ok(ImportResult {
        imported,
        format: "json".into(),
    })
}

pub fn import_csv_file(
    conn: &mut rusqlite::Connection,
    path: &Path,
    today: chrono::NaiveDate,
) -> Result<ImportResult, AppError> {
    let text = fs::read_to_string(path)
        .map_err(|e| AppError::validation(format!("Could not read the import file: {e}")))?;
    let start_sort = crate::db::max_sort_order(conn)? + 1;
    let tasks = tasks_from_csv(&text, today, start_sort)?;
    let imported = insert_imported(conn, &tasks)?;
    Ok(ImportResult {
        imported,
        format: "csv".into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Subtask;
    use chrono::NaiveDate;

    fn task_with_commas() -> Task {
        Task {
            id: "id1".into(),
            title: "Plan: write, review & \"ship\"".into(),
            notes: "Line one\nLine two with, comma".into(),
            category: "work".into(),
            priority: Priority::High,
            due_date: Some("2026-03-10".into()),
            due_time: Some("09:30".into()),
            reminder_at: None,
            recurrence: Recurrence::default(),
            subtasks: vec![Subtask {
                id: "s1".into(),
                title: "First, step".into(),
                completed: true,
                sort_order: 0,
            }],
            sort_order: 0,
            created_at: "2026-03-01T08:00:00Z".into(),
            completed_at: Some("2026-03-10T09:00:00Z".into()),
            is_sample: false,
            completions: Vec::new(),
        }
    }

    #[test]
    fn formulas_are_text() {
        for prefix in ["=", "+", "-", "@", "  ="] { assert!(csv_escape(&format!("{prefix}1")).starts_with('\'')); }
    }

    #[test]
    fn csv_roundtrip_handles_quotes_commas_and_newlines() {
        let task = task_with_commas();
        let csv = tasks_to_csv(std::slice::from_ref(&task));
        let rows = parse_csv(&csv).expect("parse");
        assert_eq!(rows.len(), 2);
        let today = NaiveDate::from_ymd_opt(2026, 3, 1).unwrap();
        let imported = tasks_from_csv(&csv, today, 0).expect("import");
        assert_eq!(imported.len(), 1);
        assert_eq!(imported[0].title, task.title);
        assert_eq!(imported[0].notes, task.notes);
        assert_eq!(imported[0].priority, Priority::High);
        assert_eq!(imported[0].due_date.as_deref(), Some("2026-03-10"));
        assert_eq!(imported[0].subtasks.len(), 1);
        assert!(imported[0].subtasks[0].completed);
        assert!(imported[0].completed_at.is_some());
        assert!(imported[0].id != task.id);
    }

    #[test]
    fn csv_roundtrip_preserves_recurring_completions() {
        let mut task = task_with_commas();
        task.due_date = None;
        task.completed_at = None;
        task.recurrence = Recurrence {
            kind: RecurrenceKind::Daily,
            days: vec![],
            interval: 1,
            start_date: Some("2026-03-01".into()),
        };
        task.completions = vec![
            Completion {
                occurrence_date: "2026-03-01".into(),
                completed_at: "2026-03-01T08:00:00Z".into(),
            },
            Completion {
                occurrence_date: "2026-03-02".into(),
                completed_at: "2026-03-02T08:00:00Z".into(),
            },
        ];
        let csv = tasks_to_csv(&[task]);
        let imported = tasks_from_csv(&csv, NaiveDate::from_ymd_opt(2026, 3, 1).unwrap(), 0)
            .expect("import");
        assert_eq!(imported[0].recurrence.kind, RecurrenceKind::Daily);
        assert_eq!(imported[0].recurrence.start_date.as_deref(), Some("2026-03-01"));
        assert_eq!(imported[0].completions.len(), 2);
        assert!(imported[0].completed_at.is_none());
    }

    #[test]
    fn json_bundle_roundtrip_creates_new_ids_and_completions() {
        let mut task = task_with_commas();
        task.recurrence = Recurrence {
            kind: RecurrenceKind::Weekdays,
            days: vec![],
            interval: 1,
            start_date: Some("2026-03-02".into()),
        };
        task.due_date = None;
        task.completed_at = None;
        task.completions = vec![Completion {
            occurrence_date: "2026-03-02".into(),
            completed_at: "2026-03-02T08:00:00Z".into(),
        }];
        let bundle = ExportBundle {
            version: EXPORT_VERSION,
            exported_at: "2026-03-03T00:00:00Z".into(),
            app: "Daily Consistency Tracker".into(),
            tasks: vec![task],
        };
        let imported = tasks_from_bundle(&bundle, NaiveDate::from_ymd_opt(2026, 3, 3).unwrap(), 5)
            .expect("import");
        assert_eq!(imported.len(), 1);
        assert_ne!(imported[0].id, "id1");
        assert_eq!(imported[0].sort_order, 5);
        assert_eq!(imported[0].completions.len(), 1);
        assert_eq!(imported[0].recurrence.kind, RecurrenceKind::Weekdays);
    }

    #[test]
    fn csv_without_title_column_is_rejected() {
        let result = tasks_from_csv("notes,category\nhello,work\n", NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(), 0);
        assert!(result.is_err());
    }

    #[test]
    fn unterminated_quote_is_rejected() {
        assert!(parse_csv("title,notes\n\"oops,never closed\n").is_err());
    }
}
