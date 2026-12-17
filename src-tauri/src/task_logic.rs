use crate::error::AppError;
use crate::models::{Completion, Priority, Recurrence, Subtask, SubtaskInput, Task, TaskInput};
use crate::recurrence::{format_date, parse_date, validate_recurrence};
use chrono::{DateTime, NaiveDate, NaiveTime, SecondsFormat, Utc};
use std::collections::HashSet;
use uuid::Uuid;

pub const MAX_TITLE_CHARS: usize = 200;
pub const MAX_NOTES_CHARS: usize = 10_000;
pub const MAX_CATEGORY_CHARS: usize = 60;
pub const MAX_SUBTASKS: usize = 100;

pub fn now_utc() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub fn validate_timestamp(value: &str, field: &str) -> Result<String, AppError> {
    let parsed = DateTime::parse_from_rfc3339(value)
        .map_err(|_| AppError::validation(format!("{field} must be a valid date and time.")))?;
    Ok(parsed
        .with_timezone(&Utc)
        .to_rfc3339_opts(SecondsFormat::Secs, true))
}

/// Validated, normalised fields ready to become a Task row.
#[derive(Debug, Clone)]
pub struct TaskDraft {
    pub title: String,
    pub notes: String,
    pub category: String,
    pub priority: Priority,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
    pub reminder_at: Option<String>,
    pub recurrence: Recurrence,
    pub subtasks: Vec<Subtask>,
}

impl TaskDraft {
    pub fn from_input(
        input: TaskInput,
        existing: Option<&Task>,
        today: NaiveDate,
    ) -> Result<Self, AppError> {
        let title = input.title.trim().to_string();
        if title.is_empty() {
            return Err(AppError::validation("A task needs a title."));
        }
        if title.chars().count() > MAX_TITLE_CHARS {
            return Err(AppError::validation(format!(
                "The title must be {MAX_TITLE_CHARS} characters or fewer."
            )));
        }
        let notes = input.notes.trim_end().to_string();
        if notes.chars().count() > MAX_NOTES_CHARS {
            return Err(AppError::validation(format!(
                "Notes must be {MAX_NOTES_CHARS} characters or fewer."
            )));
        }
        let category = input.category.trim().to_string();
        if category.chars().count() > MAX_CATEGORY_CHARS {
            return Err(AppError::validation(format!(
                "The category must be {MAX_CATEGORY_CHARS} characters or fewer."
            )));
        }

        let due_date = match input.due_date.as_deref().map(str::trim) {
            Some("") | None => None,
            Some(value) => {
                let parsed = parse_date(value)?;
                if !(2000..=2100).contains(&parsed.year_number()) {
                    return Err(AppError::validation(
                        "Due dates must be between the years 2000 and 2100.",
                    ));
                }
                Some(format_date(parsed))
            }
        };

        let due_time = match input.due_time.as_deref().map(str::trim) {
            Some("") | None => None,
            Some(value) => {
                let parsed = NaiveTime::parse_from_str(value, "%H:%M")
                    .or_else(|_| NaiveTime::parse_from_str(value, "%H:%M:%S"))
                    .map_err(|_| AppError::validation("Due time must use the HH:MM format."))?;
                Some(parsed.format("%H:%M").to_string())
            }
        };

        let reminder_at = match input.reminder_at.as_deref().map(str::trim) {
            Some("") | None => None,
            Some(value) if value.starts_with("offset:") => {
                if due_time.is_none()
                    || (due_date.is_none() && !input.recurrence.kind.is_recurring())
                    || !value[7..].parse::<u16>().is_ok_and(|v| v <= 1440)
                {
                    return Err(AppError::validation(
                        "Set a due date and time and choose a reminder within 24 hours.",
                    ));
                }
                Some(value.to_string())
            }
            Some(value) => Some(validate_timestamp(value, "Reminder time")?),
        };

        let mut recurrence = input.recurrence;
        recurrence.days.sort_unstable();
        recurrence.days.dedup();
        if recurrence.kind.is_recurring() {
            // For repeating tasks the "due date" field in the editor is the start date.
            if recurrence.start_date.is_none() {
                recurrence.start_date = due_date.clone();
            }
            if recurrence.start_date.is_none() {
                recurrence.start_date = existing
                    .and_then(|t| t.recurrence.start_date.clone())
                    .or_else(|| Some(format_date(today)));
            }
        }
        validate_recurrence(&mut recurrence, today)?;

        let effective_due_date = if recurrence.kind.is_recurring() {
            None
        } else {
            due_date
        };

        let existing_ids: HashSet<&str> = existing
            .map(|t| t.subtasks.iter().map(|s| s.id.as_str()).collect())
            .unwrap_or_default();
        let mut subtasks = Vec::new();
        for item in input.subtasks.into_iter().take(MAX_SUBTASKS + 1) {
            let text = item.title.trim().to_string();
            if text.is_empty() {
                continue;
            }
            if text.chars().count() > MAX_TITLE_CHARS {
                return Err(AppError::validation(format!(
                    "A subtask must be {MAX_TITLE_CHARS} characters or fewer."
                )));
            }
            if subtasks.len() >= MAX_SUBTASKS {
                return Err(AppError::validation(format!(
                    "A task can have at most {MAX_SUBTASKS} subtasks."
                )));
            }
            let id = match item.id.as_deref() {
                Some(candidate) if existing_ids.contains(candidate) => candidate.to_string(),
                _ => Uuid::new_v4().to_string(),
            };
            subtasks.push(Subtask {
                id,
                title: text,
                completed: item.completed,
                sort_order: subtasks.len() as i64,
            });
        }

        Ok(Self {
            title,
            notes,
            category,
            priority: input.priority,
            due_date: effective_due_date,
            due_time,
            reminder_at,
            recurrence,
            subtasks,
        })
    }

    pub fn into_task(
        self,
        id: String,
        sort_order: i64,
        created_at: String,
        completed_at: Option<String>,
        is_sample: bool,
        completions: Vec<Completion>,
    ) -> Task {
        let completed_at = if self.recurrence.kind.is_recurring() {
            None
        } else {
            completed_at
        };
        Task {
            id,
            title: self.title,
            notes: self.notes,
            category: self.category,
            priority: self.priority,
            due_date: self.due_date,
            due_time: self.due_time,
            reminder_at: self.reminder_at,
            recurrence: self.recurrence,
            subtasks: self.subtasks,
            sort_order,
            created_at,
            completed_at,
            is_sample,
            completions,
        }
    }
}

/// Small helper trait to avoid importing Datelike in every caller.
trait YearNumber {
    fn year_number(&self) -> i32;
}
impl YearNumber for NaiveDate {
    fn year_number(&self) -> i32 {
        use chrono::Datelike;
        self.year()
    }
}

pub fn subtasks_to_input(subtasks: &[Subtask]) -> Vec<SubtaskInput> {
    subtasks
        .iter()
        .map(|s| SubtaskInput {
            id: Some(s.id.clone()),
            title: s.title.clone(),
            completed: s.completed,
        })
        .collect()
}

/// Converts a stored task back into a TaskInput, used by import/export helpers.
pub fn task_to_input(task: &Task) -> TaskInput {
    let start = task.recurrence.start_date.clone();
    TaskInput {
        title: task.title.clone(),
        notes: task.notes.clone(),
        category: task.category.clone(),
        priority: task.priority,
        due_date: if task.recurrence.kind.is_recurring() {
            start
        } else {
            task.due_date.clone()
        },
        due_time: task.due_time.clone(),
        reminder_at: task.reminder_at.clone(),
        recurrence: task.recurrence.clone(),
        subtasks: subtasks_to_input(&task.subtasks),
    }
}

pub fn normalize_category(value: &str) -> Result<String, AppError> {
    let category = value.trim().to_string();
    if category.chars().count() > MAX_CATEGORY_CHARS {
        return Err(AppError::validation(format!(
            "The category must be {MAX_CATEGORY_CHARS} characters or fewer."
        )));
    }
    Ok(category)
}

/// Validates a completion row imported from a file.
pub fn sanitize_completion(
    task: &Task,
    occurrence_date: &str,
    completed_at: &str,
) -> Result<Option<Completion>, AppError> {
    if !task.recurrence.kind.is_recurring() {
        return Ok(None);
    }
    let date = parse_date(occurrence_date)?;
    if !crate::recurrence::occurs_on(&task.recurrence, date) {
        return Ok(None);
    }
    let timestamp = validate_timestamp(completed_at, "Completion time")?;
    Ok(Some(Completion {
        occurrence_date: format_date(date),
        completed_at: timestamp,
    }))
}

/// Ensures that only recurring tasks have completion rows and that each date is unique.
pub fn normalize_completions(task: &Task) -> Vec<Completion> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for completion in &task.completions {
        if let Ok(Some(clean)) =
            sanitize_completion(task, &completion.occurrence_date, &completion.completed_at)
        {
            if seen.insert(clean.occurrence_date.clone()) {
                result.push(clean);
            }
        }
    }
    result.sort_by(|a, b| a.occurrence_date.cmp(&b.occurrence_date));
    result
}
