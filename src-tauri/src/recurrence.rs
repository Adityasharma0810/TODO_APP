use crate::error::AppError;
use crate::models::{Recurrence, RecurrenceKind};
use chrono::{Datelike, NaiveDate};

pub const JS_WEEKDAY_NAMES: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

/// Weekday using JavaScript's convention: 0 = Sunday .. 6 = Saturday.
pub fn js_weekday(date: NaiveDate) -> u8 {
    date.weekday().num_days_from_sunday() as u8
}

pub fn parse_date(value: &str) -> Result<NaiveDate, AppError> {
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| AppError::validation(format!("'{value}' is not a valid date (YYYY-MM-DD).")))
}

pub fn format_date(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

pub fn days_in_month(year: i32, month: u32) -> u32 {
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let first_next = NaiveDate::from_ymd_opt(next_year, next_month, 1);
    match first_next {
        Some(d) => d.pred_opt().map(|p| p.day()).unwrap_or(30),
        None => 30,
    }
}

/// Returns every date in `from..=to` using calendar arithmetic (never duration math),
/// so DST transitions can never skip or duplicate a day.
pub fn dates_inclusive(from: NaiveDate, to: NaiveDate) -> Vec<NaiveDate> {
    let mut dates = Vec::new();
    let mut cursor = from;
    while cursor <= to {
        dates.push(cursor);
        match cursor.succ_opt() {
            Some(next) => cursor = next,
            None => break,
        }
    }
    dates
}

/// Whether a recurring task has an occurrence on the given local calendar date.
/// Non-recurring tasks always return false.
pub fn occurs_on(rec: &Recurrence, date: NaiveDate) -> bool {
    if rec.kind == RecurrenceKind::None {
        return false;
    }
    let Some(start_text) = rec.start_date.as_deref() else {
        return false;
    };
    let Ok(start) = NaiveDate::parse_from_str(start_text, "%Y-%m-%d") else {
        return false;
    };
    if date < start {
        return false;
    }
    match rec.kind {
        RecurrenceKind::None => false,
        RecurrenceKind::Daily => true,
        RecurrenceKind::Weekdays => date.weekday().num_days_from_monday() < 5,
        RecurrenceKind::DaysOfWeek => rec.days.contains(&js_weekday(date)),
        RecurrenceKind::EveryNDays => {
            let interval = rec.interval.max(1) as i64;
            (date - start).num_days().rem_euclid(interval) == 0
        }
        RecurrenceKind::Monthly => {
            let target = start.day().min(days_in_month(date.year(), date.month()));
            date.day() == target
        }
    }
}

pub fn validate_recurrence(rec: &mut Recurrence, today: NaiveDate) -> Result<(), AppError> {
    rec.days.sort_unstable();
    rec.days.dedup();
    match rec.kind {
        RecurrenceKind::None => {
            rec.days.clear();
            rec.interval = 1;
            rec.start_date = None;
        }
        RecurrenceKind::Daily | RecurrenceKind::Weekdays | RecurrenceKind::Monthly => {
            rec.days.clear();
            rec.interval = 1;
        }
        RecurrenceKind::DaysOfWeek => {
            rec.interval = 1;
            if rec.days.is_empty() {
                return Err(AppError::validation(
                    "Choose at least one weekday for the repeating task.",
                ));
            }
            if rec.days.iter().any(|d| *d > 6) {
                return Err(AppError::validation("Weekday values must be between 0 and 6."));
            }
        }
        RecurrenceKind::EveryNDays => {
            rec.days.clear();
            if rec.interval == 0 || rec.interval > 365 {
                return Err(AppError::validation(
                    "The repeat interval must be between 1 and 365 days.",
                ));
            }
        }
    }
    if rec.kind.is_recurring() {
        let start = match rec.start_date.as_deref() {
            Some(value) => parse_date(value)?,
            None => today,
        };
        if start.year() < 2000 || start.year() > 2100 {
            return Err(AppError::validation(
                "The start date must be between the years 2000 and 2100.",
            ));
        }
        rec.start_date = Some(format_date(start));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn date(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).expect("valid test date")
    }

    fn rec(kind: RecurrenceKind, days: Vec<u8>, interval: u32, start: &str) -> Recurrence {
        Recurrence {
            kind,
            days,
            interval,
            start_date: Some(start.to_string()),
        }
    }

    #[test]
    fn daily_starts_on_start_date() {
        let r = rec(RecurrenceKind::Daily, vec![], 1, "2026-03-10");
        assert!(!occurs_on(&r, date(2026, 3, 9)));
        assert!(occurs_on(&r, date(2026, 3, 10)));
        assert!(occurs_on(&r, date(2026, 3, 11)));
    }

    #[test]
    fn weekdays_skip_weekends() {
        let r = rec(RecurrenceKind::Weekdays, vec![], 1, "2026-03-01");
        assert!(occurs_on(&r, date(2026, 3, 6))); // Friday
        assert!(!occurs_on(&r, date(2026, 3, 7))); // Saturday
        assert!(!occurs_on(&r, date(2026, 3, 8))); // Sunday
        assert!(occurs_on(&r, date(2026, 3, 9))); // Monday
    }

    #[test]
    fn specific_days_use_sunday_zero() {
        let r = rec(RecurrenceKind::DaysOfWeek, vec![0, 3], 1, "2026-01-01");
        assert!(occurs_on(&r, date(2026, 3, 1))); // Sunday
        assert!(occurs_on(&r, date(2026, 3, 4))); // Wednesday
        assert!(!occurs_on(&r, date(2026, 3, 5))); // Thursday
    }

    #[test]
    fn every_n_days_counts_from_start() {
        let r = rec(RecurrenceKind::EveryNDays, vec![], 3, "2026-03-01");
        assert!(occurs_on(&r, date(2026, 3, 1)));
        assert!(!occurs_on(&r, date(2026, 3, 2)));
        assert!(!occurs_on(&r, date(2026, 3, 3)));
        assert!(occurs_on(&r, date(2026, 3, 4)));
        assert!(occurs_on(&r, date(2026, 3, 7)));
    }

    #[test]
    fn monthly_clamps_to_last_day_of_short_months() {
        let r = rec(RecurrenceKind::Monthly, vec![], 1, "2026-01-31");
        assert!(occurs_on(&r, date(2026, 1, 31)));
        assert!(occurs_on(&r, date(2026, 2, 28)));
        assert!(!occurs_on(&r, date(2026, 2, 27)));
        assert!(occurs_on(&r, date(2026, 3, 31)));
        assert!(occurs_on(&r, date(2026, 4, 30)));
    }

    #[test]
    fn monthly_handles_leap_year() {
        let r = rec(RecurrenceKind::Monthly, vec![], 1, "2024-01-31");
        assert!(occurs_on(&r, date(2024, 2, 29)));
        assert!(!occurs_on(&r, date(2024, 2, 28)));
    }

    #[test]
    fn dates_inclusive_is_calendar_based() {
        let dates = dates_inclusive(date(2026, 3, 28), date(2026, 4, 2));
        assert_eq!(dates.len(), 6);
        assert_eq!(dates[0], date(2026, 3, 28));
        assert_eq!(dates[3], date(2026, 3, 31));
        assert_eq!(dates[5], date(2026, 4, 2));
    }

    #[test]
    fn validation_requires_days_for_specific_weekdays() {
        let mut r = Recurrence {
            kind: RecurrenceKind::DaysOfWeek,
            days: vec![],
            interval: 1,
            start_date: Some("2026-03-01".into()),
        };
        assert!(validate_recurrence(&mut r, date(2026, 3, 1)).is_err());
    }

    #[test]
    fn validation_defaults_start_to_today() {
        let mut r = Recurrence {
            kind: RecurrenceKind::Daily,
            days: vec![2, 1, 2],
            interval: 99,
            start_date: None,
        };
        validate_recurrence(&mut r, date(2026, 3, 1)).expect("valid");
        assert_eq!(r.start_date.as_deref(), Some("2026-03-01"));
        assert!(r.days.is_empty());
        assert_eq!(r.interval, 1);
    }

    #[test]
    fn validation_rejects_zero_interval() {
        let mut r = Recurrence {
            kind: RecurrenceKind::EveryNDays,
            days: vec![],
            interval: 0,
            start_date: Some("2026-03-01".into()),
        };
        assert!(validate_recurrence(&mut r, date(2026, 3, 1)).is_err());
    }
}
