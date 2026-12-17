use crate::error::AppError;
use crate::models::Task;
use crate::recurrence::{
    dates_inclusive, format_date, js_weekday, occurs_on, parse_date, JS_WEEKDAY_NAMES,
};
use crate::streak::{evaluate_streak, percent, DayRecord, StreakRules, StreakSummary};
#[cfg(test)]
use chrono::Utc;
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, Timelike};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

pub const MAX_RANGE_DAYS: i64 = 3700;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionRates {
    pub last7: Option<f64>,
    pub last30: Option<f64>,
    pub last90: Option<f64>,
    pub all_time: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeatCell {
    pub date: String,
    pub scheduled: u32,
    pub completed: u32,
    pub percent: f64,
    /// -1 = no scheduled tasks, 0 = none done, 1..4 = partial intensity, 5 = perfect day.
    pub level: i8,
    pub outcome: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodBucket {
    pub key: String,
    pub label: String,
    pub start: String,
    pub end: String,
    pub scheduled: u32,
    pub completed: u32,
    pub completion_rate: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrendPoint {
    pub date: String,
    pub label: String,
    pub rate: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeekdayStat {
    pub weekday: u8,
    pub label: String,
    pub scheduled: u32,
    pub completed: u32,
    pub rate: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeBucket {
    pub label: String,
    pub count: u32,
    pub percent: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HabitStat {
    pub id: String,
    pub title: String,
    pub category: String,
    pub current_streak: u32,
    pub longest_streak: u32,
    pub rate: Option<f64>,
    pub scheduled: u32,
    pub completed: u32,
    pub total_completed: u32,
    pub start_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryStat {
    pub category: String,
    pub scheduled: u32,
    pub completed: u32,
    pub rate: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Milestone {
    pub days: u32,
    pub earned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsReport {
    pub from: String,
    pub to: String,
    pub today: String,
    pub earliest_date: String,
    pub days_in_range: u32,
    pub streak: StreakSummary,
    pub today_scheduled: u32,
    pub today_completed: u32,
    pub today_rate: Option<f64>,
    pub completion_rates: CompletionRates,
    pub heatmap: Vec<HeatCell>,
    pub weekly: Vec<PeriodBucket>,
    pub monthly: Vec<PeriodBucket>,
    pub trend: Vec<TrendPoint>,
    pub weekday_stats: Vec<WeekdayStat>,
    pub best_weekday: Option<String>,
    pub worst_weekday: Option<String>,
    pub time_of_day: Vec<TimeBucket>,
    pub best_time_of_day: Option<String>,
    pub habits: Vec<HabitStat>,
    pub categories: Vec<CategoryStat>,
    pub perfect_days: u32,
    pub total_completed: u32,
    pub average_tasks_per_day: f64,
    pub milestones: Vec<Milestone>,
}

#[derive(Default, Clone)]
struct DayAgg {
    scheduled: u32,
    completed: u32,
    categories: HashMap<String, (u32, u32)>,
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn rate(completed: u32, scheduled: u32) -> Option<f64> {
    if scheduled == 0 {
        None
    } else {
        Some(round1(completed as f64 / scheduled as f64 * 100.0))
    }
}

fn short_date(date: NaiveDate) -> String {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let month = MONTHS.get(date.month0() as usize).copied().unwrap_or("Jan");
    format!("{month} {}", date.day())
}

fn local_date_of_timestamp(timestamp: &str) -> Option<NaiveDate> {
    DateTime::parse_from_rfc3339(timestamp)
        .ok()
        .map(|dt| dt.with_timezone(&Local).date_naive())
}

fn local_hour_of_timestamp(timestamp: &str) -> Option<u32> {
    DateTime::parse_from_rfc3339(timestamp)
        .ok()
        .map(|dt| dt.with_timezone(&Local).hour())
}

fn completion_set(task: &Task) -> HashSet<NaiveDate> {
    task.completions
        .iter()
        .filter_map(|c| NaiveDate::parse_from_str(&c.occurrence_date, "%Y-%m-%d").ok())
        .collect()
}

fn earliest_relevant_date(tasks: &[Task], today: NaiveDate) -> NaiveDate {
    let mut earliest: Option<NaiveDate> = None;
    let mut consider = |date: NaiveDate| {
        earliest = Some(match earliest {
            Some(current) if current <= date => current,
            _ => date,
        });
    };
    for task in tasks {
        if task.recurrence.kind.is_recurring() {
            if let Some(start) = task.recurrence.start_date.as_deref() {
                if let Ok(date) = parse_date(start) {
                    consider(date);
                }
            }
        } else if let Some(due) = task.due_date.as_deref() {
            if let Ok(date) = parse_date(due) {
                consider(date);
            }
        } else if let Some(completed) = task.completed_at.as_deref() {
            if let Some(date) = local_date_of_timestamp(completed) {
                consider(date);
            }
        }
    }
    match earliest {
        Some(date) if date <= today => date,
        _ => today,
    }
}

fn add_agg(target: &mut DayAgg, task: &Task, completed: bool) {
    target.scheduled += 1;
    if completed {
        target.completed += 1;
    }
    let entry = target
        .categories
        .entry(task.category.clone())
        .or_insert((0, 0));
    entry.0 += 1;
    if completed {
        entry.1 += 1;
    }
}

fn summarize_agg(days: &HashMap<NaiveDate, DayAgg>, dates: &[NaiveDate]) -> (u32, u32) {
    let mut scheduled = 0;
    let mut completed = 0;
    for date in dates {
        if let Some(agg) = days.get(date) {
            scheduled += agg.scheduled;
            completed += agg.completed;
        }
    }
    (scheduled, completed)
}

fn bucket_for_hour(hour: u32) -> usize {
    match hour {
        5..=11 => 0,
        12..=16 => 1,
        17..=21 => 2,
        _ => 3,
    }
}

/// Builds the complete analytics report from the tasks loaded from SQLite.
/// All dates are local calendar dates; timestamps are converted with chrono::Local.
pub fn build_report(
    tasks: &[Task],
    today: NaiveDate,
    rules: &StreakRules,
    from: Option<&str>,
    to: Option<&str>,
) -> Result<AnalyticsReport, AppError> {
    let all_start = earliest_relevant_date(tasks, today);
    let all_dates = dates_inclusive(all_start, today);

    // Completion lookup per task.
    let completions_by_task: HashMap<&str, HashSet<NaiveDate>> = tasks
        .iter()
        .map(|task| (task.id.as_str(), completion_set(task)))
        .collect();

    // Aggregate every day from the first relevant date through today.
    let mut day_aggs: HashMap<NaiveDate, DayAgg> = HashMap::with_capacity(all_dates.len());
    for task in tasks {
        if task.recurrence.kind.is_recurring() {
            let history = completions_by_task.get(task.id.as_str());
            for date in &all_dates {
                if occurs_on(&task.recurrence, *date) {
                    add_agg(
                        day_aggs.entry(*date).or_default(),
                        task,
                        history.is_some_and(|s| s.contains(date)),
                    );
                }
            }
        } else if let Some(date) = task.due_date.as_deref().and_then(|s| parse_date(s).ok()) {
            if date >= all_start && date <= today {
                add_agg(
                    day_aggs.entry(date).or_default(),
                    task,
                    task.completed_at.is_some(),
                );
            }
        }
    }

    // Streak summary over the full history.
    let day_records: Vec<DayRecord> = all_dates
        .iter()
        .map(|date| {
            let agg = day_aggs.get(date).cloned().unwrap_or_default();
            DayRecord::new(*date, agg.scheduled, agg.completed)
        })
        .collect();
    let streak = evaluate_streak(&day_records, rules, today);
    let outcome_by_date: HashMap<&str, &str> = streak
        .days
        .iter()
        .map(|d| (d.date.as_str(), d.outcome.as_str()))
        .collect();

    // Selected chart range.
    let default_from = today - Duration::days(364);
    let from_date = match from {
        Some(value) if !value.trim().is_empty() => parse_date(value.trim())?,
        _ => default_from,
    };
    let raw_to = match to {
        Some(value) if !value.trim().is_empty() => parse_date(value.trim())?,
        _ => today,
    };
    let to_date = raw_to.min(today);
    let from_date = from_date.min(to_date);
    if from_date > today {
        return Err(AppError::validation(
            "The start date cannot be in the future.",
        ));
    }
    let span_days = (to_date - from_date).num_days() + 1;
    if span_days > MAX_RANGE_DAYS {
        return Err(AppError::validation(
            "The date range can cover at most 10 years at a time.",
        ));
    }
    let range_dates = dates_inclusive(from_date, to_date);
    let range_set: HashSet<NaiveDate> = range_dates.iter().copied().collect();

    let empty_agg = DayAgg::default();
    let range_agg = |date: &NaiveDate| day_aggs.get(date).unwrap_or(&empty_agg);

    // Today.
    let today_agg = range_agg(&today);
    let today_scheduled = today_agg.scheduled;
    let today_completed = today_agg.completed;

    // Completion rates for fixed windows and all time.
    let window_rate = |days: i64| -> Option<f64> {
        let start = today - Duration::days(days - 1);
        let dates: Vec<NaiveDate> = all_dates.iter().copied().filter(|d| *d >= start).collect();
        let (s, c) = summarize_agg(&day_aggs, &dates);
        rate(c, s)
    };
    let (all_scheduled, all_completed) = summarize_agg(&day_aggs, &all_dates);
    let completion_rates = CompletionRates {
        last7: window_rate(7),
        last30: window_rate(30),
        last90: window_rate(90),
        all_time: rate(all_completed, all_scheduled),
    };

    // Heatmap.
    let mut heatmap = Vec::with_capacity(range_dates.len());
    for date in &range_dates {
        let agg = range_agg(date);
        let pct = percent(agg.scheduled, agg.completed);
        let level = if agg.scheduled == 0 {
            -1
        } else if agg.completed == 0 {
            0
        } else if agg.completed >= agg.scheduled {
            5
        } else if pct < 25.0 {
            1
        } else if pct < 50.0 {
            2
        } else if pct < 75.0 {
            3
        } else {
            4
        };
        let key = format_date(*date);
        heatmap.push(HeatCell {
            outcome: outcome_by_date
                .get(key.as_str())
                .copied()
                .unwrap_or("neutral")
                .to_string(),
            date: key,
            scheduled: agg.scheduled,
            completed: agg.completed,
            percent: pct,
            level,
        });
    }

    // Weekly and monthly buckets.
    let mut week_map: BTreeMap<NaiveDate, (NaiveDate, NaiveDate, u32, u32)> = BTreeMap::new();
    let mut month_map: BTreeMap<String, (NaiveDate, NaiveDate, u32, u32)> = BTreeMap::new();
    for date in &range_dates {
        let agg = range_agg(date);
        let monday = *date - Duration::days(date.weekday().num_days_from_monday() as i64);
        let sunday = monday + Duration::days(6);
        let week = week_map.entry(monday).or_insert((monday, sunday, 0, 0));
        week.2 += agg.scheduled;
        week.3 += agg.completed;

        let month_key = date.format("%Y-%m").to_string();
        let month_start = NaiveDate::from_ymd_opt(date.year(), date.month(), 1).unwrap_or(*date);
        let next_month = if date.month() == 12 {
            NaiveDate::from_ymd_opt(date.year() + 1, 1, 1)
        } else {
            NaiveDate::from_ymd_opt(date.year(), date.month() + 1, 1)
        };
        let month_end = next_month.and_then(|d| d.pred_opt()).unwrap_or(month_start);
        let month = month_map
            .entry(month_key)
            .or_insert((month_start, month_end, 0, 0));
        month.2 += agg.scheduled;
        month.3 += agg.completed;
    }
    let weekly: Vec<PeriodBucket> = week_map
        .into_values()
        .map(|(start, end, s, c)| PeriodBucket {
            key: format_date(start),
            label: short_date(start),
            start: format_date(start),
            end: format_date(end),
            scheduled: s,
            completed: c,
            completion_rate: rate(c, s),
        })
        .collect();
    let monthly: Vec<PeriodBucket> = month_map
        .into_iter()
        .map(|(key, (start, end, s, c))| {
            let label = format!(
                "{} {}",
                short_date(start).split(' ').next().unwrap_or(""),
                start.year()
            );
            PeriodBucket {
                key,
                label,
                start: format_date(start),
                end: format_date(end),
                scheduled: s,
                completed: c,
                completion_rate: rate(c, s),
            }
        })
        .collect();

    // 7-day rolling completion trend.
    let mut trend = Vec::with_capacity(range_dates.len());
    for date in &range_dates {
        let mut scheduled = 0u32;
        let mut completed = 0u32;
        for offset in 0..7 {
            let day = *date - Duration::days(offset);
            if let Some(agg) = day_aggs.get(&day) {
                scheduled += agg.scheduled;
                completed += agg.completed;
            }
        }
        trend.push(TrendPoint {
            date: format_date(*date),
            label: short_date(*date),
            rate: rate(completed, scheduled),
        });
    }

    // Weekday breakdown.
    let mut weekday_totals = [(0u32, 0u32); 7];
    for date in &range_dates {
        let agg = range_agg(date);
        let index = js_weekday(*date) as usize;
        weekday_totals[index].0 += agg.scheduled;
        weekday_totals[index].1 += agg.completed;
    }
    let weekday_stats: Vec<WeekdayStat> = (0..7)
        .map(|index| WeekdayStat {
            weekday: index as u8,
            label: JS_WEEKDAY_NAMES[index].to_string(),
            scheduled: weekday_totals[index].0,
            completed: weekday_totals[index].1,
            rate: rate(weekday_totals[index].1, weekday_totals[index].0),
        })
        .collect();
    let active_weekdays: Vec<&WeekdayStat> =
        weekday_stats.iter().filter(|w| w.rate.is_some()).collect();
    let best_weekday = active_weekdays
        .iter()
        .max_by(|a, b| {
            a.rate
                .unwrap_or(0.0)
                .partial_cmp(&b.rate.unwrap_or(0.0))
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.scheduled.cmp(&a.scheduled))
        })
        .map(|w| w.label.clone());
    let worst_weekday = if active_weekdays.len() >= 2 {
        active_weekdays
            .iter()
            .min_by(|a, b| {
                a.rate
                    .unwrap_or(0.0)
                    .partial_cmp(&b.rate.unwrap_or(0.0))
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.scheduled.cmp(&b.scheduled))
            })
            .map(|w| w.label.clone())
    } else {
        None
    };

    // Time-of-day from actual completion timestamps whose local date falls in the range.
    let mut bucket_counts = [0u32; 4];
    for task in tasks {
        if task.recurrence.kind.is_recurring() {
            for completion in &task.completions {
                let in_range = local_date_of_timestamp(&completion.completed_at)
                    .map(|d| range_set.contains(&d))
                    .unwrap_or(false);
                if in_range {
                    if let Some(hour) = local_hour_of_timestamp(&completion.completed_at) {
                        bucket_counts[bucket_for_hour(hour)] += 1;
                    }
                }
            }
        } else if let Some(completed_at) = task.completed_at.as_deref() {
            let in_range = local_date_of_timestamp(completed_at)
                .map(|d| range_set.contains(&d))
                .unwrap_or(false);
            if in_range {
                if let Some(hour) = local_hour_of_timestamp(completed_at) {
                    bucket_counts[bucket_for_hour(hour)] += 1;
                }
            }
        }
    }
    let time_total: u32 = bucket_counts.iter().sum();
    let bucket_labels = [
        "Morning (5-11)",
        "Afternoon (12-16)",
        "Evening (17-21)",
        "Night (22-4)",
    ];
    let time_of_day: Vec<TimeBucket> = bucket_labels
        .iter()
        .enumerate()
        .map(|(index, label)| TimeBucket {
            label: (*label).to_string(),
            count: bucket_counts[index],
            percent: if time_total == 0 {
                0.0
            } else {
                round1(bucket_counts[index] as f64 / time_total as f64 * 100.0)
            },
        })
        .collect();
    let best_time_of_day = time_of_day
        .iter()
        .max_by_key(|bucket| bucket.count)
        .filter(|bucket| bucket.count > 0)
        .map(|bucket| bucket.label.clone());

    // Per-habit streaks and range completion rates.
    let mut habits = Vec::new();
    for task in tasks {
        if !task.recurrence.kind.is_recurring() {
            continue;
        }
        let Some(start_text) = task.recurrence.start_date.as_deref() else {
            continue;
        };
        let Ok(start) = parse_date(start_text) else {
            continue;
        };
        let done_set = completions_by_task
            .get(task.id.as_str())
            .cloned()
            .unwrap_or_default();
        let habit_dates = dates_inclusive(start.min(today), today);
        let records: Vec<DayRecord> = habit_dates
            .iter()
            .map(|date| {
                let scheduled = if occurs_on(&task.recurrence, *date) {
                    1
                } else {
                    0
                };
                let completed = if scheduled == 1 && done_set.contains(date) {
                    1
                } else {
                    0
                };
                DayRecord::new(*date, scheduled, completed)
            })
            .collect();
        let habit_streak = evaluate_streak(&records, rules, today);
        let mut scheduled = 0u32;
        let mut completed = 0u32;
        for date in &range_dates {
            if occurs_on(&task.recurrence, *date) {
                scheduled += 1;
                if done_set.contains(date) {
                    completed += 1;
                }
            }
        }
        let total_completed = done_set.iter().filter(|d| **d <= today).count() as u32;
        habits.push(HabitStat {
            id: task.id.clone(),
            title: task.title.clone(),
            category: task.category.clone(),
            current_streak: habit_streak.current_streak,
            longest_streak: habit_streak.longest_streak,
            rate: rate(completed, scheduled),
            scheduled,
            completed,
            total_completed,
            start_date: Some(format_date(start)),
        });
    }
    habits.sort_by(|a, b| {
        b.current_streak
            .cmp(&a.current_streak)
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });

    // Category breakdown for scheduled occurrences in range.
    let mut category_map: HashMap<String, (u32, u32)> = HashMap::new();
    for date in &range_dates {
        for (category, (s, c)) in &range_agg(date).categories {
            let entry = category_map.entry(category.clone()).or_insert((0, 0));
            entry.0 += s;
            entry.1 += c;
        }
    }
    let mut categories: Vec<CategoryStat> = category_map
        .into_iter()
        .map(|(category, (s, c))| CategoryStat {
            category: if category.is_empty() {
                "Uncategorized".into()
            } else {
                category
            },
            scheduled: s,
            completed: c,
            rate: rate(c, s),
        })
        .collect();
    categories.sort_by(|a, b| {
        b.completed
            .cmp(&a.completed)
            .then_with(|| a.category.to_lowercase().cmp(&b.category.to_lowercase()))
    });

    // Totals including completed undated tasks (counted on their local completion date).
    let mut undated_completed = 0u32;
    for task in tasks {
        if task.recurrence.kind.is_recurring() || task.due_date.is_some() {
            continue;
        }
        if let Some(completed_at) = task.completed_at.as_deref() {
            if local_date_of_timestamp(completed_at)
                .map(|d| range_set.contains(&d))
                .unwrap_or(false)
            {
                undated_completed += 1;
            }
        }
    }
    let mut perfect_days = 0u32;
    let mut scheduled_completed_in_range = 0u32;
    for date in &range_dates {
        let agg = range_agg(date);
        scheduled_completed_in_range += agg.completed;
        if agg.scheduled > 0 && agg.completed >= agg.scheduled {
            perfect_days += 1;
        }
    }
    let total_completed = scheduled_completed_in_range + undated_completed;
    let days_in_range = range_dates.len() as u32;
    let average_tasks_per_day = if days_in_range == 0 {
        0.0
    } else {
        ((total_completed as f64 / days_in_range as f64) * 100.0).round() / 100.0
    };

    let milestones = [7u32, 30, 100, 365]
        .into_iter()
        .map(|days| Milestone {
            days,
            earned: streak.longest_streak >= days,
        })
        .collect();

    Ok(AnalyticsReport {
        from: format_date(from_date),
        to: format_date(to_date),
        today: format_date(today),
        earliest_date: format_date(all_start),
        days_in_range,
        streak,
        today_scheduled,
        today_completed,
        today_rate: rate(today_completed, today_scheduled),
        completion_rates,
        heatmap,
        weekly,
        monthly,
        trend,
        weekday_stats,
        best_weekday,
        worst_weekday,
        time_of_day,
        best_time_of_day,
        habits,
        categories,
        perfect_days,
        total_completed,
        average_tasks_per_day,
        milestones,
    })
}

/// Convenience wrapper that uses the system local date and converts a settings threshold into rules.
pub fn rules_from_settings(settings: &crate::settings::Settings) -> StreakRules {
    StreakRules {
        threshold_percent: settings.streak_threshold,
        zero_day_breaks: settings.zero_task_day_breaks,
        freeze_days_per_month: settings.freeze_days_per_month,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Completion, Priority, Recurrence, RecurrenceKind, Subtask};
    use chrono::TimeZone;

    fn date(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    fn base_task(id: &str, title: &str) -> Task {
        Task {
            id: id.into(),
            title: title.into(),
            notes: String::new(),
            category: "Study".into(),
            priority: Priority::Medium,
            due_date: None,
            due_time: None,
            reminder_at: None,
            recurrence: Recurrence::default(),
            subtasks: Vec::<Subtask>::new(),
            sort_order: 0,
            created_at: "2026-01-01T00:00:00Z".into(),
            completed_at: None,
            is_sample: false,
            completions: Vec::new(),
        }
    }

    fn local_ts(date: NaiveDate, hour: u32) -> String {
        let local = Local
            .with_ymd_and_hms(date.year(), date.month(), date.day(), hour, 0, 0)
            .single()
            .expect("local time");
        local.with_timezone(&Utc).to_rfc3339()
    }

    #[test]
    fn report_counts_recurring_and_one_off_schedules() {
        let today = date(2026, 3, 10);
        let mut habit = base_task("h1", "Read");
        habit.recurrence = Recurrence {
            kind: RecurrenceKind::Daily,
            days: vec![],
            interval: 1,
            start_date: Some("2026-03-08".into()),
        };
        habit.completions = vec![
            Completion {
                occurrence_date: "2026-03-08".into(),
                completed_at: local_ts(date(2026, 3, 8), 9),
            },
            Completion {
                occurrence_date: "2026-03-09".into(),
                completed_at: local_ts(date(2026, 3, 9), 9),
            },
        ];
        let mut one_off = base_task("t1", "Essay");
        one_off.due_date = Some("2026-03-10".into());
        one_off.completed_at = Some(local_ts(date(2026, 3, 10), 10));

        let report = build_report(
            &[habit, one_off],
            today,
            &StreakRules::default(),
            Some("2026-03-08"),
            Some("2026-03-10"),
        )
        .expect("report");
        assert_eq!(report.today_scheduled, 2);
        assert_eq!(report.today_completed, 1);
        assert_eq!(report.heatmap.len(), 3);
        assert_eq!(report.heatmap[0].completed, 1);
        assert_eq!(report.heatmap[1].completed, 1);
        assert_eq!(report.heatmap[2].completed, 1);
        assert_eq!(report.perfect_days, 2);
        assert_eq!(report.habits.len(), 1);
        assert_eq!(report.habits[0].completed, 2);
        assert_eq!(report.habits[0].scheduled, 3);
        assert_eq!(report.total_completed, 3);
        // Weeks start on Monday: Sunday Mar 8 belongs to the week of Mar 2,
        // while Mar 9-10 belong to the week of Mar 9.
        assert_eq!(report.weekly.len(), 2);
        assert_eq!(report.monthly.len(), 1);
        // Current streak: Mar 8 & 9 passed; today is pending (1/2).
        assert_eq!(report.streak.current_streak, 2);
        assert!(!report.milestones[0].earned);
    }

    #[test]
    fn report_respects_selected_range_for_charts() {
        let today = date(2026, 3, 10);
        let mut habit = base_task("h1", "Read");
        habit.recurrence = Recurrence {
            kind: RecurrenceKind::Daily,
            days: vec![],
            interval: 1,
            start_date: Some("2026-03-01".into()),
        };
        habit.completions = (1..=10)
            .map(|day| Completion {
                occurrence_date: format!("2026-03-{day:02}"),
                completed_at: local_ts(date(2026, 3, day), 8),
            })
            .collect();
        let report = build_report(
            &[habit],
            today,
            &StreakRules::default(),
            Some("2026-03-06"),
            Some("2026-03-10"),
        )
        .expect("report");
        assert_eq!(report.days_in_range, 5);
        assert_eq!(report.heatmap.len(), 5);
        assert_eq!(report.total_completed, 5);
        assert_eq!(report.average_tasks_per_day, 1.0);
        assert_eq!(report.streak.longest_streak, 10);
        assert_eq!(report.earliest_date, "2026-03-01");
    }
}
