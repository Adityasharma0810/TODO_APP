use crate::db;
use crate::error::AppError;
use crate::models::{Completion, Priority, Recurrence, RecurrenceKind, Subtask, Task};
use crate::recurrence::{format_date, occurs_on};
use chrono::{Duration, Local, NaiveDate, TimeZone, Utc};
use std::collections::HashSet;
use uuid::Uuid;

fn local_timestamp(date: NaiveDate, hour: u32, minute: u32) -> String {
    let Some(naive) = date.and_hms_opt(hour % 24, minute % 60, 0) else {
        return Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    };
    let local = Local
        .from_local_datetime(&naive)
        .earliest()
        .unwrap_or_else(|| Local.from_utc_datetime(&naive));
    local
        .with_timezone(&Utc)
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn completion_for(date: NaiveDate, is_today: bool, seed: usize) -> String {
    if is_today {
        Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
    } else {
        let slots = [
            (7, 15),
            (9, 5),
            (12, 20),
            (15, 10),
            (18, 40),
            (20, 25),
            (6, 50),
            (13, 35),
        ];
        let (hour, minute) = slots[seed % slots.len()];
        local_timestamp(date, hour, minute)
    }
}

fn subtask(title: &str, completed: bool, order: i64) -> Subtask {
    Subtask {
        id: Uuid::new_v4().to_string(),
        title: title.to_string(),
        completed,
        sort_order: order,
    }
}

struct HabitBlueprint {
    title: &'static str,
    notes: &'static str,
    category: &'static str,
    priority: Priority,
    kind: RecurrenceKind,
    days: Vec<u8>,
    interval: u32,
    start_offset: i64,
    due_time: Option<&'static str>,
    complete: fn(i64, u8, usize) -> bool,
    subtasks: &'static [&'static str],
}

fn complete_stretch(days_ago: i64, _weekday: u8, _index: usize) -> bool {
    days_ago % 7 != 0 && days_ago % 17 != 0
}

fn complete_reading(days_ago: i64, _weekday: u8, index: usize) -> bool {
    // Leave today's reading unfinished so the dashboard shows a partial ring.
    days_ago > 0 && index % 3 != 1 && index % 11 != 2
}

fn complete_water(_days_ago: i64, _weekday: u8, index: usize) -> bool {
    index % 9 != 4
}

fn complete_study(days_ago: i64, _weekday: u8, index: usize) -> bool {
    days_ago > 0 && index % 4 != 2
}

fn complete_weekly_review(_days_ago: i64, _weekday: u8, index: usize) -> bool {
    index % 3 != 1
}

fn complete_deep_clean(_days_ago: i64, _weekday: u8, index: usize) -> bool {
    index % 4 != 3
}

fn build_habit(blueprint: &HabitBlueprint, today: NaiveDate, sort_order: i64) -> Task {
    let start = today - Duration::days(blueprint.start_offset);
    let mut completions = Vec::new();
    let mut index = 0usize;
    let mut cursor = start;
    while cursor <= today {
        if occurs_on(
            &Recurrence {
                kind: blueprint.kind,
                days: blueprint.days.clone(),
                interval: blueprint.interval,
                start_date: Some(format_date(start)),
            },
            cursor,
        ) {
            let days_ago = (today - cursor).num_days();
            let weekday = chrono::Datelike::weekday(&cursor).num_days_from_monday() as u8;
            if (blueprint.complete)(days_ago, weekday, index) {
                completions.push(Completion {
                    occurrence_date: format_date(cursor),
                    completed_at: completion_for(cursor, cursor == today, index + sort_order as usize),
                });
            }
            index += 1;
        }
        cursor += Duration::days(1);
    }
    let subtasks: Vec<Subtask> = blueprint
        .subtasks
        .iter()
        .enumerate()
        .map(|(i, title)| subtask(title, false, i as i64))
        .collect();
    Task {
        id: Uuid::new_v4().to_string(),
        title: blueprint.title.to_string(),
        notes: blueprint.notes.to_string(),
        category: blueprint.category.to_string(),
        priority: blueprint.priority,
        due_date: None,
        due_time: blueprint.due_time.map(str::to_string),
        reminder_at: None,
        recurrence: Recurrence {
            kind: blueprint.kind,
            days: blueprint.days.clone(),
            interval: blueprint.interval,
            start_date: Some(format_date(start)),
        },
        subtasks,
        sort_order,
        created_at: local_timestamp(start, 8, 0),
        completed_at: None,
        is_sample: true,
        completions,
    }
}

#[allow(clippy::too_many_arguments)]
fn one_off(
    title: &str,
    notes: &str,
    category: &str,
    priority: Priority,
    due: NaiveDate,
    due_time: Option<&str>,
    completed_at: Option<String>,
    subtasks: Vec<Subtask>,
    sort_order: i64,
    today: NaiveDate,
) -> Task {
    let created = (due - Duration::days(4)).min(today);
    Task {
        id: Uuid::new_v4().to_string(),
        title: title.to_string(),
        notes: notes.to_string(),
        category: category.to_string(),
        priority,
        due_date: Some(format_date(due)),
        due_time: due_time.map(str::to_string),
        reminder_at: None,
        recurrence: Recurrence::default(),
        subtasks,
        sort_order,
        created_at: local_timestamp(created, 9, 0),
        completed_at,
        is_sample: true,
        completions: Vec::new(),
    }
}

/// Generates a coherent twelve-week demo history for previewing charts and streaks.
pub fn build_sample_tasks(today: NaiveDate) -> Vec<Task> {
    let blueprints = [
        HabitBlueprint {
            title: "Morning stretch",
            notes: "Ten minutes of mobility work before breakfast.",
            category: "health",
            priority: Priority::Medium,
            kind: RecurrenceKind::Daily,
            days: vec![],
            interval: 1,
            start_offset: 69,
            due_time: Some("07:30"),
            complete: complete_stretch,
            subtasks: &["Neck and shoulders", "Hips and hamstrings"],
        },
        HabitBlueprint {
            title: "Read 20 pages",
            notes: "Any book counts. Keep the current read on the bedside table.",
            category: "study",
            priority: Priority::Low,
            kind: RecurrenceKind::Daily,
            days: vec![],
            interval: 1,
            start_offset: 69,
            due_time: Some("21:00"),
            complete: complete_reading,
            subtasks: &[],
        },
        HabitBlueprint {
            title: "Drink 8 glasses of water",
            notes: "",
            category: "health",
            priority: Priority::Low,
            kind: RecurrenceKind::Daily,
            days: vec![],
            interval: 1,
            start_offset: 69,
            due_time: None,
            complete: complete_water,
            subtasks: &[],
        },
        HabitBlueprint {
            title: "Deep study session",
            notes: "One focused 45-minute block with notifications off.",
            category: "study",
            priority: Priority::High,
            kind: RecurrenceKind::Weekdays,
            days: vec![],
            interval: 1,
            start_offset: 69,
            due_time: Some("17:00"),
            complete: complete_study,
            subtasks: &["Pick one topic", "Phone in another room"],
        },
        HabitBlueprint {
            title: "Weekly review",
            notes: "Plan the week, clear the inbox and choose three priorities.",
            category: "work",
            priority: Priority::Medium,
            kind: RecurrenceKind::DaysOfWeek,
            days: vec![0],
            interval: 1,
            start_offset: 69,
            due_time: Some("18:00"),
            complete: complete_weekly_review,
            subtasks: &["Review last week", "Plan next week"],
        },
        HabitBlueprint {
            title: "Deep clean one room",
            notes: "Rotate through kitchen, bathroom, bedroom and living room.",
            category: "home",
            priority: Priority::Low,
            kind: RecurrenceKind::EveryNDays,
            days: vec![],
            interval: 3,
            start_offset: 54,
            due_time: None,
            complete: complete_deep_clean,
            subtasks: &[],
        },
        HabitBlueprint {
            title: "Monthly budget check",
            notes: "Update the spending tracker and move savings.",
            category: "personal",
            priority: Priority::Medium,
            kind: RecurrenceKind::Monthly,
            days: vec![],
            interval: 1,
            start_offset: 70,
            due_time: Some("10:00"),
            complete: |_, _, _| true,
            subtasks: &[],
        },
    ];

    let mut tasks = Vec::new();
    let mut order = 0i64;
    for blueprint in &blueprints {
        tasks.push(build_habit(blueprint, today, order));
        order += 1;
    }

    // Completed one-off tasks spread across the previous weeks.
    let completed_history: [(&str, &str, Priority, i64, u32, u32); 6] = [
        ("Submit history essay", "study", Priority::High, 24, 16, 30),
        ("Renew library books", "personal", Priority::Low, 19, 11, 10),
        ("Finish physics lab report", "study", Priority::High, 12, 19, 20),
        ("Send project update", "work", Priority::Medium, 8, 10, 0),
        ("Refill prescriptions", "health", Priority::Medium, 5, 17, 45),
        ("Call family", "personal", Priority::Low, 2, 20, 15),
    ];
    for (title, category, priority, offset, hour, minute) in completed_history {
        let due = today - Duration::days(offset);
        let mut task = one_off(
            title,
            "",
            category,
            priority,
            due,
            None,
            Some(local_timestamp(due, hour, minute)),
            Vec::new(),
            0,
            today,
        );
        task.sort_order = order;
        order += 1;
        tasks.push(task);
    }

    // Today's one-off tasks.
    let mut groceries = one_off(
        "Buy groceries",
        "Weekly shop: fruit, oats, eggs and vegetables.",
        "personal",
        Priority::Low,
        today,
        Some("18:00"),
        Some(Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)),
        vec![
            subtask("Fruit and vegetables", true, 0),
            subtask("Oats and eggs", true, 1),
            subtask("Coffee", false, 2),
        ],
        0,
        today,
    );
    groceries.sort_order = order;
    order += 1;
    tasks.push(groceries);

    let mut problem_set = one_off(
        "Finish calculus problem set",
        "Questions 4 to 9. Ask about question 7 if stuck.",
        "study",
        Priority::High,
        today - Duration::days(2),
        Some("17:00"),
        None,
        vec![
            subtask("Questions 4-5", true, 0),
            subtask("Questions 6-7", false, 1),
            subtask("Questions 8-9", false, 2),
        ],
        0,
        today,
    );
    problem_set.sort_order = order;
    order += 1;
    tasks.push(problem_set);

    // Upcoming tasks.
    type UpcomingSample = (
        &'static str,
        &'static str,
        &'static str,
        Priority,
        i64,
        Option<&'static str>,
        i64,
    );
    let upcoming: [UpcomingSample; 4] = [
        (
            "Book dentist appointment",
            "health",
            "Call before noon; ask about the six-month check-up.",
            Priority::Medium,
            1,
            Some("09:00"),
            0,
        ),
        (
            "Prepare slides for team meeting",
            "work",
            "Five slides: progress, risks, next steps.",
            Priority::High,
            3,
            Some("14:00"),
            2,
        ),
        (
            "Plan weekend trip",
            "personal",
            "",
            Priority::Low,
            5,
            None,
            0,
        ),
        (
            "Review monthly subscriptions",
            "personal",
            "Cancel anything unused.",
            Priority::Low,
            9,
            None,
            0,
        ),
    ];
    for (title, category, notes, priority, offset, time, subtask_count) in upcoming {
        let due = today + Duration::days(offset);
        let subtasks: Vec<Subtask> = (0..subtask_count)
            .map(|i| subtask(if i == 0 { "Outline" } else { "Draft" }, false, i))
            .collect();
        let mut task = one_off(title, notes, category, priority, due, time, None, subtasks, 0, today);
        task.sort_order = order;
        order += 1;
        tasks.push(task);
    }

    // Remove any duplicate completion dates defensively.
    for task in &mut tasks {
        let mut seen = HashSet::new();
        task.completions
            .retain(|completion| seen.insert(completion.occurrence_date.clone()));
    }
    tasks
}

/// Builds sample data and inserts it atomically. Returns the number of inserted tasks.
pub fn seed_sample_data(conn: &mut rusqlite::Connection) -> Result<usize, AppError> {
    let existing = db::sample_count(conn)?;
    if existing > 0 {
        return Err(AppError::validation(
            "Sample data is already loaded. Remove it before loading it again.",
        ));
    }
    let today = Local::now().date_naive();
    let tasks = build_sample_tasks(today);
    let count = tasks.len();
    let tx = conn.transaction()?;
    for task in &tasks {
        db::insert_task(&tx, task)?;
    }
    tx.commit()?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recurrence::parse_date;

    #[test]
    fn sample_data_has_habits_history_and_future_tasks() {
        let today = Local::now().date_naive();
        let tasks = build_sample_tasks(today);
        assert!(tasks.len() >= 15);
        assert!(tasks.iter().all(|t| t.is_sample));
        assert!(tasks
            .iter()
            .any(|t| t.recurrence.kind == RecurrenceKind::Monthly));
        assert!(tasks
            .iter()
            .any(|t| t.due_date.as_deref().map(|d| d > format_date(today).as_str()).unwrap_or(false)));
        let total_completions: usize = tasks.iter().map(|t| t.completions.len()).sum();
        assert!(total_completions > 150);
        // A partial day today keeps the dashboard interesting.
        let today_scheduled: usize = tasks
            .iter()
            .filter(|t| {
                t.recurrence.kind.is_recurring()
                    && occurs_on(&t.recurrence, today)
            })
            .count();
        let today_done: usize = tasks
            .iter()
            .filter(|t| {
                t.recurrence.kind.is_recurring()
                    && t.completions
                        .iter()
                        .any(|c| c.occurrence_date == format_date(today))
            })
            .count();
        assert!(today_scheduled > 0);
        assert!(today_done < today_scheduled || today_scheduled == 0);
    }

    #[test]
    fn sample_completions_are_valid_occurrences() {
        let today = Local::now().date_naive();
        for task in build_sample_tasks(today) {
            if !task.recurrence.kind.is_recurring() {
                continue;
            }
            for completion in &task.completions {
                let date = parse_date(&completion.occurrence_date).expect("valid date");
                assert!(occurs_on(&task.recurrence, date), "{} on {}", task.title, completion.occurrence_date);
                assert!(date <= today);
            }
        }
    }
}
