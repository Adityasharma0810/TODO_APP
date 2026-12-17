use crate::{
    db,
    error::AppError,
    paths,
    recurrence::occurs_on,
    state::{emit_tasks_changed, AppState},
    windows,
};
use chrono::{DateTime, Local, NaiveDateTime, TimeDelta, TimeZone};
use rusqlite::{params, OptionalExtension};
use std::{
    sync::{Mutex, OnceLock},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

static WORKER: OnceLock<thread::Thread> = OnceLock::new();
#[derive(Clone, serde::Serialize)]
pub struct Notice {
    key: String,
    id: String,
    date: String,
    title: String,
    seconds: u32,
    missed: bool,
}
static QUEUE: Mutex<Vec<Notice>> = Mutex::new(Vec::new());
pub fn wake() {
    if let Some(w) = WORKER.get() {
        w.unpark()
    }
}
fn resolve<T: TimeZone>(zone: &T, t: NaiveDateTime) -> Option<i64> {
    (0..=180).find_map(|m| {
        zone.from_local_datetime(&t.checked_add_signed(TimeDelta::minutes(m))?)
            .earliest()
            .map(|x| x.timestamp())
    })
}
#[derive(Debug, PartialEq)]
enum Plan {
    Skip,
    Wait(i64),
    Fire,
    Missed,
}
fn plan(now: i64, due: i64, saved: Option<i64>, done: bool, boot: bool) -> Plan {
    let at = saved.unwrap_or(due);
    if done || saved == Some(0) || at < now - 86400 {
        Plan::Skip
    } else if at > now {
        Plan::Wait(at - now)
    } else if boot && at < now {
        Plan::Missed
    } else {
        Plan::Fire
    }
}
fn scan(app: &AppHandle, boot: bool) -> Result<(Vec<Notice>, u64), AppError> {
    let state = app.state::<AppState>();
    let seconds = state.lock()?.settings.toast_seconds;
    let now = Local::now();
    let mut delay = 60;
    let mut notices = vec![];
    fn collect(
        database: &mut db::Database,
        seconds: u32,
        now: DateTime<Local>,
        boot: bool,
        notices: &mut Vec<Notice>,
        delay: &mut u64,
    ) -> Result<(), AppError> {
        let c = &database.conn;
        c.execute_batch("CREATE TABLE IF NOT EXISTS reminders(key TEXT PRIMARY KEY,until INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS reminder_tasks ON tasks(reminder_at) WHERE reminder_at IS NOT NULL;")?;
        let mut stmt = c.prepare(
            "SELECT id FROM tasks WHERE reminder_at IS NOT NULL AND completed_at IS NULL",
        )?;
        for row in stmt.query_map([], |r| r.get::<_, String>(0))? {
            let t = db::get_task(c, &row?)?;
            let Some(raw) = t.reminder_at.as_deref() else {
                continue;
            };
            let recurring = t.recurrence.kind.is_recurring();
            for d in if recurring { -2..=2 } else { 0..=0 } {
                let date = now.date_naive() + TimeDelta::days(d);
                if recurring && !occurs_on(&t.recurrence, date) {
                    continue;
                }
                let day = if recurring {
                    date.to_string()
                } else {
                    t.due_date.clone().unwrap_or_default()
                };
                let at = if let Some(offset) = raw
                    .strip_prefix("offset:")
                    .and_then(|x| x.parse::<i64>().ok())
                    .filter(|x| (0..=1440).contains(x))
                {
                    let stamp = format!("{} {}", day, t.due_time.as_deref().unwrap_or_default());
                    NaiveDateTime::parse_from_str(&stamp, "%Y-%m-%d %H:%M")
                        .ok()
                        .and_then(|x| resolve(&Local, x))
                        .map(|x| x - offset * 60)
                } else {
                    DateTime::parse_from_rfc3339(raw)
                        .ok()
                        .map(|x| x.timestamp())
                };
                let Some(at) = at else { continue };
                let key = serde_json::to_string(&(&t.id, &day, &t.due_time, raw))?;
                let saved = c
                    .query_row("SELECT until FROM reminders WHERE key=?1", [&key], |r| {
                        r.get(0)
                    })
                    .optional()?;
                let done = t.completions.iter().any(|x| x.occurrence_date == day);
                match plan(now.timestamp(), at, saved, done, boot) {
                    Plan::Skip => {}
                    Plan::Wait(s) => *delay = (*delay).min(s as u64),
                    p => notices.push(Notice {
                        key,
                        id: t.id.clone(),
                        date: day,
                        title: t.title.clone(),
                        seconds,
                        missed: p == Plan::Missed,
                    }),
                }
            }
        }
        Ok(())
    }
    state.with_db(|database| collect(database, seconds, now, boot, &mut notices, &mut delay))?;
    Ok((notices, delay))
}
fn present(app: &AppHandle, items: Vec<Notice>) -> Result<(), AppError> {
    let Some(m) = app.primary_monitor()? else {
        return Err(AppError::other("No primary monitor"));
    };
    let a = m.work_area();
    let scale = m.scale_factor();
    let win = match app.get_webview_window("reminders") {
        Some(w) => w,
        None => WebviewWindowBuilder::new(app, "reminders", WebviewUrl::App("index.html".into()))
            .data_directory(paths::data_root()?.join("webview"))
            .decorations(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .visible(false)
            .resizable(false)
            .build()?,
    };
    let count = {
        let mut q = QUEUE
            .lock()
            .map_err(|_| AppError::other("Reminder queue unavailable"))?;
        for n in &items {
            if !q.iter().any(|x| x.key == n.key) {
                q.push(n.clone())
            }
        }
        q.len()
    };
    let h = 128. * count.clamp(1, 4) as f64;
    win.set_size(tauri::LogicalSize::new(380., h))?;
    win.set_position(tauri::LogicalPosition::new(
        (a.position.x as f64 + a.size.width as f64) / scale - 396.,
        (a.position.y as f64 + a.size.height as f64) / scale - h - 16.,
    ))?;
    win.show()?;
    win.emit("notice", ())?;
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.request_user_attention(Some(tauri::UserAttentionType::Informational));
    }
    if let Some(tray) = app.tray_by_id(crate::tray::TRAY_ID) {
        let _ = tray.set_tooltip(Some(format!(
            "{count} reminders • Daily Consistency Tracker"
        )));
    }
    app.state::<AppState>().with_db(|db| {
        let tx = db.conn.transaction()?;
        for n in items {
            tx.execute("INSERT INTO reminders VALUES(?1,0) ON CONFLICT(key) DO UPDATE SET until=0 WHERE until<=?2",params![n.key,Local::now().timestamp()])?;
        }
        tx.commit()?;
        Ok(())
    })
}
pub fn start(app: AppHandle) {
    thread::spawn(move || {
        let _ = WORKER.set(thread::current());
        let mut boot = true;
        loop {
            let mut wait = 60;
            if let Ok((items, delay)) = scan(&app, boot) {
                wait = delay;
                if !items.is_empty() {
                    if let Err(e) = present(&app, items) {
                        crate::logger::warn(e.to_string())
                    }
                }
                boot = false;
            }
            thread::park_timeout(Duration::from_secs(wait));
        }
    });
}
#[tauri::command]
pub fn notices() -> Result<Vec<Notice>, AppError> {
    QUEUE
        .lock()
        .map(|q| q.clone())
        .map_err(|_| AppError::other("Reminder queue unavailable"))
}
#[tauri::command]
pub fn answer(app: AppHandle, key: String, action: String) -> Result<(), AppError> {
    let Some(n) = notices()?.into_iter().find(|n| n.key == key) else {
        return Ok(());
    };
    match action.as_str() {
        "open" => windows::show_main_window(&app),
        "dismiss" => {}
        "done" => {
            app.state::<AppState>().with_db(|db| {
                db::set_task_completion(
                    &db.conn,
                    &n.id,
                    Some(&n.date),
                    true,
                    &crate::task_logic::now_utc(),
                )?;
                Ok(())
            })?;
            emit_tasks_changed(&app);
        }
        "5" | "15" | "60" => {
            let mins = action
                .parse::<i64>()
                .map_err(|_| AppError::validation("Invalid snooze"))?;
            app.state::<AppState>().with_db(|db| {
                db.conn.execute(
                    "INSERT OR REPLACE INTO reminders VALUES(?1,?2)",
                    params![key, Local::now().timestamp() + mins * 60],
                )?;
                Ok(())
            })?;
            wake()
        }
        _ => return Err(AppError::validation("Invalid action")),
    }
    if let Ok(mut q) = QUEUE.lock() {
        q.retain(|x| x.key != key)
    }
    if notices()?.is_empty() {
        if let Some(w) = app.get_webview_window("reminders") {
            w.hide()?;
        }
        if let Some(t) = app.tray_by_id(crate::tray::TRAY_ID) {
            let _ = t.set_tooltip(Some("Daily Consistency Tracker"));
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use Plan::*;
    #[test]
    fn normal() {
        assert_eq!(plan(100, 100, None, false, false), Fire)
    }
    #[test]
    fn snooze() {
        assert_eq!(plan(100, 50, Some(400), false, false), Wait(300))
    }
    #[test]
    fn snooze_due() {
        assert_eq!(plan(400, 50, Some(400), false, false), Fire)
    }
    #[test]
    fn backwards() {
        assert_eq!(plan(90, 100, None, false, false), Wait(10))
    }
    #[test]
    fn resume() {
        assert_eq!(plan(200, 100, None, false, false), Fire)
    }
    #[test]
    fn completed() {
        assert_eq!(plan(100, 100, None, true, false), Skip)
    }
    #[test]
    fn missed() {
        assert_eq!(plan(101, 100, None, false, true), Missed)
    }
    #[test]
    fn stale() {
        assert_eq!(plan(90000, 100, None, false, true), Skip)
    }
    #[test]
    fn restart() {
        assert_eq!(plan(101, 100, Some(0), false, true), Skip)
    }
    #[test]
    fn boundary() {
        assert_eq!(plan(86500, 100, None, false, true), Missed)
    }
    #[test]
    fn spring() {
        assert_eq!(
            resolve(
                &chrono_tz::America::New_York,
                "2026-03-08T02:30:00".parse().unwrap()
            ),
            Some(
                "2026-03-08T07:00:00Z"
                    .parse::<DateTime<Local>>()
                    .unwrap()
                    .timestamp()
            )
        )
    }
    #[test]
    fn autumn() {
        assert_eq!(
            resolve(
                &chrono_tz::America::New_York,
                "2026-11-01T01:30:00".parse().unwrap()
            ),
            Some(
                "2026-11-01T05:30:00Z"
                    .parse::<DateTime<Local>>()
                    .unwrap()
                    .timestamp()
            )
        )
    }
    #[test]
    fn recurring() {
        let r = crate::models::Recurrence {
            kind: crate::models::RecurrenceKind::Weekdays,
            start_date: Some("2026-03-01".into()),
            ..Default::default()
        };
        assert!(!occurs_on(&r, "2026-03-08".parse().unwrap()));
        assert!(occurs_on(&r, "2026-03-09".parse().unwrap()))
    }
}
