use chrono::{Datelike, NaiveDate};
#[cfg(test)]
use chrono::{DateTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayRecord {
    pub date: NaiveDate,
    pub scheduled: u32,
    pub completed: u32,
}

impl DayRecord {
    pub fn new(date: NaiveDate, scheduled: u32, completed: u32) -> Self {
        Self {
            date,
            scheduled,
            completed: completed.min(scheduled),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreakRules {
    /// 0 = any one completed task; otherwise 50, 75 or 100 (percent).
    pub threshold_percent: u8,
    /// When true, a day with zero scheduled tasks breaks the streak. When false it is neutral.
    pub zero_day_breaks: bool,
    /// Free failed days per calendar month. Frozen days neither break nor extend a streak.
    pub freeze_days_per_month: u32,
}

impl Default for StreakRules {
    fn default() -> Self {
        Self {
            threshold_percent: 100,
            zero_day_breaks: false,
            freeze_days_per_month: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DayEvaluation {
    pub date: String,
    pub scheduled: u32,
    pub completed: u32,
    pub percent: f64,
    /// passed | failed | neutral | frozen | pending | break
    pub outcome: String,
    pub freeze_used: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StreakSummary {
    pub current_streak: u32,
    pub longest_streak: u32,
    pub current_start: Option<String>,
    pub longest_start: Option<String>,
    pub longest_end: Option<String>,
    pub freezes_used: u32,
    pub days: Vec<DayEvaluation>,
}

fn format(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

fn normalized_threshold(threshold_percent: u8) -> u8 {
    if [0, 50, 75, 100].contains(&threshold_percent) {
        threshold_percent
    } else {
        100
    }
}

pub fn percent(scheduled: u32, completed: u32) -> f64 {
    if scheduled == 0 {
        return 0.0;
    }
    let value = (completed.min(scheduled) as f64 / scheduled as f64) * 100.0;
    (value * 10.0).round() / 10.0
}

/// Integer-safe threshold check:
/// 0 means "any one task"; 50 / 75 / 100 require completed*100 >= scheduled*threshold.
pub fn day_passes(scheduled: u32, completed: u32, threshold_percent: u8) -> bool {
    if scheduled == 0 {
        return false;
    }
    let completed = completed.min(scheduled);
    match normalized_threshold(threshold_percent) {
        0 => completed >= 1,
        100 => completed >= scheduled,
        threshold => completed as u64 * 100 >= scheduled as u64 * threshold as u64,
    }
}

/// Converts a UTC instant into a local calendar date in any time zone.
/// Calendar dates are compared as NaiveDate values, never as "midnight + 24h" instants,
/// which avoids DST bugs. Tests use chrono-tz zones to cover DST boundaries.
#[cfg(test)]
pub fn local_date_in_tz<Tz: TimeZone>(utc: DateTime<Utc>, tz: &Tz) -> NaiveDate {
    utc.with_timezone(tz).date_naive()
}

/// Computes the current streak, longest streak and per-day outcomes.
///
/// Rules:
/// - A scheduled day passes when its completion percentage meets the threshold.
/// - A day with zero scheduled tasks is neutral by default (bridges a streak without extending it),
///   or breaks the streak when `zero_day_breaks` is set.
/// - A failed day before today consumes a monthly freeze when available (neutral, never extending).
/// - A failed "today" is pending: it does not break the current streak until the day is over.
/// - Future days are ignored.
pub fn evaluate_streak(records: &[DayRecord], rules: &StreakRules, today: NaiveDate) -> StreakSummary {
    let mut sorted: Vec<&DayRecord> = records.iter().filter(|r| r.date <= today).collect();
    sorted.sort_by_key(|r| r.date);

    let mut freezes_by_month: BTreeMap<(i32, u32), u32> = BTreeMap::new();
    let mut freezes_used = 0u32;

    let mut current: u32 = 0;
    let mut current_start: Option<NaiveDate> = None;
    let mut longest: u32 = 0;
    let mut longest_start: Option<NaiveDate> = None;
    let mut longest_end: Option<NaiveDate> = None;

    let mut days = Vec::with_capacity(sorted.len());

    for record in sorted {
        let scheduled = record.scheduled;
        let completed = record.completed.min(record.scheduled);
        let is_today = record.date == today;
        let qualifies = scheduled > 0 && day_passes(scheduled, completed, rules.threshold_percent);
        let mut freeze_used = false;

        let outcome = if scheduled == 0 {
            if rules.zero_day_breaks {
                "break"
            } else {
                "neutral"
            }
        } else if qualifies {
            "passed"
        } else if is_today {
            // Today is still in progress; do not break and do not spend a freeze yet.
            "pending"
        } else {
            let key = (record.date.year(), record.date.month());
            let used = freezes_by_month.entry(key).or_insert(0);
            if *used < rules.freeze_days_per_month {
                *used += 1;
                freezes_used += 1;
                freeze_used = true;
                "frozen"
            } else {
                "failed"
            }
        };

        match outcome {
            "passed" => {
                if current == 0 {
                    current_start = Some(record.date);
                }
                current += 1;
                if current > longest {
                    longest = current;
                    longest_start = current_start;
                    longest_end = Some(record.date);
                }
            }
            "failed" | "break" => {
                current = 0;
                current_start = None;
            }
            // neutral, frozen and pending neither break nor extend.
            _ => {}
        }

        days.push(DayEvaluation {
            date: format(record.date),
            scheduled,
            completed,
            percent: percent(scheduled, completed),
            outcome: outcome.to_string(),
            freeze_used,
        });
    }

    // A pending "today" leaves the current run intact. current_start is Some only when
    // at least one day in the current run passed, so neutral-only days cannot show a streak.
    StreakSummary {
        current_streak: current,
        longest_streak: longest,
        current_start: current_start.map(format),
        longest_start: longest_start.map(format),
        longest_end: longest_end.map(format),
        freezes_used,
        days,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;
    use chrono_tz::America::New_York;
    use chrono_tz::Europe::Berlin;

    fn d(day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 3, day).expect("valid March date")
    }

    fn rules(threshold: u8, zero_breaks: bool, freezes: u32) -> StreakRules {
        StreakRules {
            threshold_percent: threshold,
            zero_day_breaks: zero_breaks,
            freeze_days_per_month: freezes,
        }
    }

    fn recs(values: &[(u32, u32)]) -> Vec<DayRecord> {
        values
            .iter()
            .enumerate()
            .map(|(i, (s, c))| DayRecord::new(d(1 + i as u32), *s, *c))
            .collect()
    }

    #[test]
    fn all_complete_days_build_current_and_longest_streak() {
        let summary = evaluate_streak(&recs(&[(2, 2), (3, 3), (1, 1)]), &rules(100, false, 0), d(3));
        assert_eq!(summary.current_streak, 3);
        assert_eq!(summary.longest_streak, 3);
        assert_eq!(summary.current_start.as_deref(), Some("2026-03-01"));
        assert_eq!(summary.longest_start.as_deref(), Some("2026-03-01"));
        assert_eq!(summary.longest_end.as_deref(), Some("2026-03-03"));
    }

    #[test]
    fn partial_day_breaks_streak_at_full_threshold() {
        let summary = evaluate_streak(
            &recs(&[(2, 2), (2, 1), (2, 2), (2, 2)]),
            &rules(100, false, 0),
            d(4),
        );
        assert_eq!(summary.current_streak, 2);
        assert_eq!(summary.longest_streak, 2);
        assert_eq!(summary.current_start.as_deref(), Some("2026-03-03"));
        assert_eq!(summary.longest_start.as_deref(), Some("2026-03-03"));
    }

    #[test]
    fn today_pending_failure_does_not_break_current_streak() {
        let summary = evaluate_streak(&recs(&[(1, 1), (1, 1), (2, 0)]), &rules(100, false, 0), d(3));
        assert_eq!(summary.current_streak, 2);
        assert_eq!(summary.current_start.as_deref(), Some("2026-03-01"));
        assert_eq!(summary.days[2].outcome, "pending");
    }

    #[test]
    fn today_passed_extends_current_streak() {
        let summary = evaluate_streak(&recs(&[(1, 1), (1, 1), (2, 2)]), &rules(100, false, 0), d(3));
        assert_eq!(summary.current_streak, 3);
        assert_eq!(summary.days[2].outcome, "passed");
    }

    #[test]
    fn zero_task_days_are_neutral_and_bridge_the_streak() {
        let summary = evaluate_streak(
            &recs(&[(1, 1), (0, 0), (0, 0), (2, 2)]),
            &rules(100, false, 0),
            d(4),
        );
        assert_eq!(summary.current_streak, 2);
        assert_eq!(summary.longest_streak, 2);
        assert_eq!(summary.days[1].outcome, "neutral");
        assert_eq!(summary.current_start.as_deref(), Some("2026-03-01"));
        assert_eq!(summary.longest_end.as_deref(), Some("2026-03-04"));
    }

    #[test]
    fn zero_task_days_break_when_configured() {
        let summary = evaluate_streak(
            &recs(&[(1, 1), (0, 0), (2, 2)]),
            &rules(100, true, 0),
            d(3),
        );
        assert_eq!(summary.current_streak, 1);
        assert_eq!(summary.longest_streak, 1);
        assert_eq!(summary.days[1].outcome, "break");
        assert_eq!(summary.current_start.as_deref(), Some("2026-03-03"));
    }

    #[test]
    fn fifty_percent_threshold_passes_half_complete_day() {
        let summary = evaluate_streak(&recs(&[(2, 1), (4, 2), (3, 1)]), &rules(50, false, 0), d(3));
        assert_eq!(summary.current_streak, 2);
        assert_eq!(summary.longest_streak, 2);
        assert!(day_passes(2, 1, 50));
        assert!(!day_passes(3, 1, 50));
    }

    #[test]
    fn seventy_five_percent_threshold_boundary() {
        assert!(day_passes(4, 3, 75));
        assert!(!day_passes(4, 2, 75));
        assert!(day_passes(8, 6, 75));
        let summary = evaluate_streak(&recs(&[(4, 3), (4, 2), (4, 4)]), &rules(75, false, 0), d(3));
        assert_eq!(summary.current_streak, 1);
        assert_eq!(summary.longest_streak, 1);
    }

    #[test]
    fn any_one_task_threshold_only_needs_one_completion() {
        assert!(day_passes(10, 1, 0));
        assert!(!day_passes(10, 0, 0));
        let summary = evaluate_streak(&recs(&[(10, 1), (5, 5), (9, 1)]), &rules(0, false, 0), d(3));
        assert_eq!(summary.current_streak, 3);
    }

    #[test]
    fn freeze_day_bridges_failure_without_breaking() {
        let summary = evaluate_streak(
            &recs(&[(1, 1), (2, 0), (1, 1)]),
            &rules(100, false, 1),
            d(3),
        );
        assert_eq!(summary.current_streak, 2);
        assert_eq!(summary.days[1].outcome, "frozen");
        assert!(summary.days[1].freeze_used);
        assert_eq!(summary.freezes_used, 1);
    }

    #[test]
    fn freeze_exhaustion_breaks_streak() {
        let summary = evaluate_streak(
            &recs(&[(1, 1), (2, 0), (1, 1), (2, 0), (1, 1)]),
            &rules(100, false, 1),
            d(5),
        );
        assert_eq!(summary.days[1].outcome, "frozen");
        assert_eq!(summary.days[3].outcome, "failed");
        assert_eq!(summary.freezes_used, 1);
        assert_eq!(summary.current_streak, 1);
        assert_eq!(summary.longest_streak, 2);
    }

    #[test]
    fn freezes_reset_at_the_start_of_each_month() {
        let records = vec![
            DayRecord::new(NaiveDate::from_ymd_opt(2026, 3, 30).unwrap(), 1, 1),
            DayRecord::new(NaiveDate::from_ymd_opt(2026, 3, 31).unwrap(), 2, 0),
            DayRecord::new(NaiveDate::from_ymd_opt(2026, 4, 1).unwrap(), 1, 1),
            DayRecord::new(NaiveDate::from_ymd_opt(2026, 4, 2).unwrap(), 2, 0),
            DayRecord::new(NaiveDate::from_ymd_opt(2026, 4, 3).unwrap(), 1, 1),
        ];
        let summary = evaluate_streak(
            &records,
            &rules(100, false, 1),
            NaiveDate::from_ymd_opt(2026, 4, 3).unwrap(),
        );
        assert_eq!(summary.freezes_used, 2);
        assert_eq!(summary.current_streak, 3);
        assert_eq!(summary.days[1].outcome, "frozen");
        assert_eq!(summary.days[3].outcome, "frozen");
    }

    #[test]
    fn frozen_day_does_not_extend_the_streak_count() {
        let summary = evaluate_streak(
            &recs(&[(1, 1), (1, 1), (1, 0), (0, 0), (1, 1)]),
            &rules(100, false, 1),
            d(5),
        );
        assert_eq!(summary.current_streak, 3);
        assert_eq!(summary.days[2].outcome, "frozen");
        assert_eq!(summary.days[3].outcome, "neutral");
    }

    #[test]
    fn no_records_returns_zero_streaks_and_no_range() {
        let summary = evaluate_streak(&[], &rules(100, false, 0), d(10));
        assert_eq!(summary.current_streak, 0);
        assert_eq!(summary.longest_streak, 0);
        assert_eq!(summary.longest_start, None);
        assert_eq!(summary.longest_end, None);
        assert_eq!(summary.current_start, None);
        assert!(summary.days.is_empty());
    }

    #[test]
    fn future_records_are_ignored_for_streaks_and_evaluations() {
        let mut records = recs(&[(1, 1), (1, 1)]);
        records.push(DayRecord::new(d(20), 1, 1));
        let summary = evaluate_streak(&records, &rules(100, false, 0), d(5));
        assert_eq!(summary.current_streak, 2);
        assert_eq!(summary.days.len(), 2);
        assert!(summary.days.iter().all(|day| day.date.as_str() <= "2026-03-05"));
    }

    #[test]
    fn longest_range_spans_neutral_gap_but_ends_on_last_passed_day() {
        let summary = evaluate_streak(
            &recs(&[(1, 1), (0, 0), (1, 1), (1, 0), (1, 1)]),
            &rules(100, false, 0),
            d(5),
        );
        assert_eq!(summary.longest_streak, 2);
        assert_eq!(summary.longest_start.as_deref(), Some("2026-03-01"));
        assert_eq!(summary.longest_end.as_deref(), Some("2026-03-03"));
        assert_eq!(summary.current_streak, 1);
        assert_eq!(summary.current_start.as_deref(), Some("2026-03-05"));
    }

    #[test]
    fn failed_today_after_yesterday_break_keeps_current_zero() {
        let summary = evaluate_streak(
            &recs(&[(1, 1), (1, 0), (2, 0)]),
            &rules(100, false, 0),
            d(3),
        );
        assert_eq!(summary.current_streak, 0);
        assert_eq!(summary.current_start, None);
        assert_eq!(summary.longest_streak, 1);
        assert_eq!(summary.days[2].outcome, "pending");
    }

    #[test]
    fn frozen_or_neutral_days_alone_do_not_create_a_streak_start() {
        let summary = evaluate_streak(
            &recs(&[(0, 0), (2, 0), (1, 0)]),
            &rules(100, false, 1),
            d(3),
        );
        assert_eq!(summary.current_streak, 0);
        assert_eq!(summary.current_start, None);
        assert_eq!(summary.days[1].outcome, "frozen");
        assert_eq!(summary.days[2].outcome, "pending");
    }

    #[test]
    fn zero_task_day_never_consumes_a_freeze() {
        let summary = evaluate_streak(
            &recs(&[(0, 0), (0, 0), (0, 0)]),
            &rules(100, true, 2),
            d(3),
        );
        assert_eq!(summary.freezes_used, 0);
        assert!(summary.days.iter().all(|day| !day.freeze_used));
        assert!(summary.days.iter().all(|day| day.outcome == "break"));
    }

    #[test]
    fn today_pending_does_not_spend_a_monthly_freeze() {
        let summary = evaluate_streak(
            &recs(&[(1, 1), (1, 1), (2, 0)]),
            &rules(100, false, 1),
            d(3),
        );
        assert_eq!(summary.current_streak, 2);
        assert_eq!(summary.freezes_used, 0);
        assert_eq!(summary.days[2].outcome, "pending");
        assert!(!summary.days[2].freeze_used);
    }

    #[test]
    fn multiple_freezes_in_one_month_are_consumed_in_order() {
        let summary = evaluate_streak(
            &recs(&[(1, 1), (1, 0), (1, 1), (1, 0), (1, 1)]),
            &rules(100, false, 2),
            d(5),
        );
        assert_eq!(summary.freezes_used, 2);
        assert_eq!(summary.current_streak, 3);
        assert_eq!(summary.days[1].outcome, "frozen");
        assert_eq!(summary.days[3].outcome, "frozen");
    }

    #[test]
    fn invalid_threshold_falls_back_to_one_hundred() {
        assert!(day_passes(2, 2, 42));
        assert!(!day_passes(2, 1, 42));
    }

    #[test]
    fn dst_spring_forward_day_is_23_hours_and_maps_to_next_calendar_date() {
        // 2026-03-08 is the US spring-forward date. Local midnight EST is 05:00 UTC.
        let start_local = New_York
            .with_ymd_and_hms(2026, 3, 8, 0, 0, 0)
            .single()
            .expect("midnight exists");
        let start_utc = start_local.with_timezone(&Utc);
        assert_eq!(local_date_in_tz(start_utc, &New_York), d(8));
        let after_23h = start_utc + Duration::hours(23);
        assert_eq!(local_date_in_tz(after_23h, &New_York), d(9));
        assert_eq!(after_23h.with_timezone(&New_York).format("%H:%M").to_string(), "00:00");
    }

    #[test]
    fn dst_fall_back_day_is_25_hours_and_maps_to_next_calendar_date() {
        // 2026-11-01 is the US fall-back date. Local midnight EDT is 04:00 UTC.
        let start_local = New_York
            .with_ymd_and_hms(2026, 11, 1, 0, 0, 0)
            .single()
            .expect("midnight exists");
        let start_utc = start_local.with_timezone(&Utc);
        assert_eq!(local_date_in_tz(start_utc, &New_York), NaiveDate::from_ymd_opt(2026, 11, 1).unwrap());
        let after_24h = start_utc + Duration::hours(24);
        assert_eq!(local_date_in_tz(after_24h, &New_York), NaiveDate::from_ymd_opt(2026, 11, 1).unwrap());
        let after_25h = start_utc + Duration::hours(25);
        assert_eq!(local_date_in_tz(after_25h, &New_York), NaiveDate::from_ymd_opt(2026, 11, 2).unwrap());
    }

    #[test]
    fn repeated_fall_back_hour_stays_on_the_same_local_date() {
        let first = Utc.with_ymd_and_hms(2026, 11, 1, 5, 30, 0).single().unwrap();
        let second = Utc.with_ymd_and_hms(2026, 11, 1, 6, 30, 0).single().unwrap();
        assert_eq!(local_date_in_tz(first, &New_York), NaiveDate::from_ymd_opt(2026, 11, 1).unwrap());
        assert_eq!(local_date_in_tz(second, &New_York), NaiveDate::from_ymd_opt(2026, 11, 1).unwrap());
        assert_eq!(first.with_timezone(&New_York).format("%H:%M").to_string(), "01:30");
        assert_eq!(second.with_timezone(&New_York).format("%H:%M").to_string(), "01:30");
    }

    #[test]
    fn midnight_rollover_changes_the_local_date_and_streak_input() {
        let before = Utc.with_ymd_and_hms(2026, 3, 8, 4, 59, 59).single().unwrap();
        let after = Utc.with_ymd_and_hms(2026, 3, 8, 5, 0, 0).single().unwrap();
        assert_eq!(local_date_in_tz(before, &New_York), d(7));
        assert_eq!(local_date_in_tz(after, &New_York), d(8));
    }

    #[test]
    fn european_dst_transition_keeps_calendar_dates_contiguous() {
        let start = Berlin
            .with_ymd_and_hms(2026, 3, 29, 0, 0, 0)
            .single()
            .expect("midnight exists");
        let start_utc = start.with_timezone(&Utc);
        assert_eq!(local_date_in_tz(start_utc, &Berlin), d(29));
        let next = start_utc + Duration::hours(23);
        assert_eq!(local_date_in_tz(next, &Berlin), d(30));
        assert_eq!(next.with_timezone(&Berlin).format("%H:%M").to_string(), "00:00");
    }

    #[test]
    fn streak_evaluation_works_on_calendar_dates_across_dst_week() {
        // A streak spanning the US spring-forward weekend still has one record per day.
        let records: Vec<DayRecord> = (0..5)
            .map(|offset| {
                DayRecord::new(d(6 + offset), 2, 2)
            })
            .collect();
        let summary = evaluate_streak(&records, &rules(100, false, 0), d(10));
        assert_eq!(summary.current_streak, 5);
        assert_eq!(summary.longest_start.as_deref(), Some("2026-03-06"));
        assert_eq!(summary.longest_end.as_deref(), Some("2026-03-10"));
    }
}
