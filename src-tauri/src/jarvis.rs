//! Local companion. No task titles, recordings or transcripts leave the tracker.
use crate::{db, error::AppError, recurrence::occurs_on, settings::Settings, state::AppState};
use chrono::{Local, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension};
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
        Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const FOUR_HOURS: i64 = 4 * 60 * 60;
static TICKET: AtomicU64 = AtomicU64::new(0);
static VARIATION: AtomicU64 = AtomicU64::new(0);
static LISTENING: AtomicBool = AtomicBool::new(false);
static CANCEL_MIC: AtomicBool = AtomicBool::new(false);
static AUDIO: Mutex<()> = Mutex::new(());

#[cfg(windows)]
extern "C" {
    fn speak_pcm(
        pcm: *const u8,
        size: u32,
        ticket: u64,
        cancelled: extern "C" fn(u64) -> i32,
    ) -> i32;
    fn recognize_command(recording: *const u16, cancelled: extern "C" fn() -> i32) -> i32;
}

extern "C" fn stale(ticket: u64) -> i32 {
    i32::from(TICKET.load(SeqCst) != ticket)
}
extern "C" fn stop_listening() -> i32 {
    i32::from(CANCEL_MIC.load(SeqCst))
}

pub fn settings_changed(settings: &Settings) {
    let w = &settings.widget;
    if !w.visible || !w.jarvis || !w.voice {
        TICKET.fetch_add(1, SeqCst);
    }
    if !w.visible || !w.jarvis || w.mini {
        CANCEL_MIC.store(true, SeqCst);
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Cue {
    Complete,
    Report,
    First,
    Idle,
}

pub(crate) fn remaining(conn: &Connection, day: NaiveDate) -> Result<usize, AppError> {
    Ok(db::widget_tasks(conn, &day.to_string())?
        .iter()
        .filter(|t| {
            if t.recurrence.kind.is_recurring() {
                occurs_on(&t.recurrence, day) && t.completions.is_empty()
            } else {
                t.completed_at.is_none()
            }
        })
        .count())
}

// One timer per data folder. Disarm it when no work remains or the companion
// is disabled. Persist the fired bit before playback so a restart cannot repeat it.
fn timer(
    c: &Connection,
    day: &str,
    now: i64,
    armed: bool,
    completed: bool,
) -> rusqlite::Result<Option<Cue>> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS jarvis_idle (
        id INTEGER PRIMARY KEY CHECK(id=1), day TEXT NOT NULL, since INTEGER NOT NULL,
        completed INTEGER NOT NULL, fired INTEGER NOT NULL)",
    )?;
    let row: Option<(String, i64, bool, bool)> = c
        .query_row(
            "SELECT day,since,completed,fired FROM jarvis_idle WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    if !armed {
        if row.is_some() {
            c.execute("DELETE FROM jarvis_idle", [])?;
        }
        return Ok(None);
    }
    if let Some((date, since, after_task, fired)) = row {
        if !completed && date == day && since <= now {
            if !fired && now.saturating_sub(since) >= FOUR_HOURS {
                c.execute("UPDATE jarvis_idle SET fired=1 WHERE id=1", [])?;
                return Ok(Some(if after_task { Cue::Idle } else { Cue::First }));
            }
            return Ok(None);
        }
    }
    c.execute(
        "INSERT OR REPLACE INTO jarvis_idle VALUES(1,?1,?2,?3,0)",
        params![day, now, completed],
    )?;
    Ok(None)
}

fn number(n: usize, keys: &mut Vec<String>) {
    for (scale, word) in [
        (1_000_000, "million"),
        (1_000, "thousand"),
        (100, "hundred"),
    ] {
        if n >= scale {
            number(n / scale, keys);
            keys.push(word.into());
            number(n % scale, keys);
            return;
        }
    }
    if n >= 20 {
        keys.push(format!("n{}", n / 10 * 10));
        number(n % 10, keys);
    } else if n > 0 {
        keys.push(format!("n{n}"));
    }
}

fn phrases(cue: Cue, left: usize, variation: u64) -> Vec<String> {
    if cue == Cue::Complete && left == 0 {
        return vec![format!("all{}", variation % 3)];
    }
    let mut keys = vec![match cue {
        Cue::Complete => format!("done{}", variation % 4),
        Cue::Report => "status".into(),
        Cue::Idle => "inactive".into(),
        Cue::First => "first".into(),
    }];
    match left {
        0 => keys.push("clear".into()),
        1..=40 => keys.push(format!("left{left}")),
        _ => {
            keys.push("prefix".into());
            number(left, &mut keys);
            keys.push("suffix".into());
        }
    }
    keys
}

// Length-prefixed, mono 22.05 kHz signed 16-bit PCM. The common counts use
// whole sentences. Longer numbers combine short units with word-sized pauses.
fn clip(key: &str) -> Option<&'static [u8]> {
    let mut data = include_bytes!("../voice/assistant.pcm").as_slice();
    while let Some(header) = data.get(..16) {
        let size = u32::from_le_bytes(header.get(12..)?.try_into().ok()?) as usize;
        let end = 16 + size;
        if header[..12].split(|b| *b == 0).next()? == key.as_bytes() {
            return data.get(16..end);
        }
        data = data.get(end..)?;
    }
    None
}

fn render(keys: &[String]) -> Option<Vec<u8>> {
    let mut out = vec![];
    for (i, key) in keys.iter().enumerate() {
        if i > 0 {
            out.resize(out.len() + if i == 1 { 5600 } else { 520 }, 0);
        }
        out.extend_from_slice(clip(key)?);
    }
    Some(out)
}

#[derive(Clone, serde::Serialize)]
struct Message {
    caption: String,
    duration: u32,
    levels: Vec<u8>,
}

// 40 ms amplitude samples drive the light in the core. Only these levels
// reach the widget, and they are always derived from output speech.
fn levels(pcm: &[u8]) -> Vec<u8> {
    pcm.chunks(1764)
        .map(|window| {
            let total: u32 = window
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&x| i16::from_le_bytes(x).unsigned_abs() as u32)
                .sum();
            (total / 15_000).min(255) as u8
        })
        .collect()
}

fn announce(app: AppHandle, cue: Cue, left: usize, voice: bool, ticket: u64) {
    let variation = if cue == Cue::Complete {
        VARIATION.fetch_add(1, SeqCst)
    } else {
        0
    };
    thread::spawn(move || {
        // Coalesce fast clicks to announce the most recent count.
        thread::sleep(Duration::from_millis(225));
        let Ok(_guard) = AUDIO.lock() else { return };
        if stale(ticket) != 0 {
            return;
        }
        let caption = match cue {
            Cue::Idle | Cue::First => format!("4 hours since progress · {left} left"),
            Cue::Complete if left == 0 => "All done for today, sir.".to_owned(),
            Cue::Complete => format!("Task complete · {left} left"),
            _ if left == 0 => "You're clear for today, sir.".to_owned(),
            _ => format!(
                "{left} {} left today, sir.",
                if left == 1 { "task" } else { "tasks" }
            ),
        };
        let pcm = if voice {
            render(&phrases(cue, left, variation))
        } else {
            None
        };
        let duration = pcm.as_ref().map_or(2600, |p| p.len() as u32 * 10 / 441);
        let _ = app.emit_to(
            "widget",
            "jarvis-message",
            Message {
                caption,
                duration,
                levels: pcm.as_deref().map(levels).unwrap_or_default(),
            },
        );
        if let Some(pcm) = pcm {
            #[cfg(windows)]
            // SAFETY: speak_pcm is synchronous, borrows the bytes until return,
            // and only invokes the static callback with the supplied integer.
            let result = unsafe { speak_pcm(pcm.as_ptr(), pcm.len() as u32, ticket, stale) };
            #[cfg(not(windows))]
            let result = -1;
            if result != 0 && stale(ticket) == 0 {
                let _ = app.emit_to(
                    "widget",
                    "jarvis-message",
                    Message {
                        caption: "Audio output unavailable".into(),
                        duration: 3000,
                        levels: Vec::new(),
                    },
                );
            }
        }
    });
}

fn update(app: &AppHandle, requested: Option<Cue>) -> Result<(), AppError> {
    let state = app.state::<AppState>();
    let inner = state.lock()?;
    if state.migrating.load(SeqCst) {
        return Ok(());
    }
    let Some(database) = inner.db.as_ref() else {
        return Ok(());
    };
    let c = &database.conn;
    let w = &inner.settings.widget;
    let enabled = w.jarvis && w.visible;
    let track = enabled && w.inactivity && w.voice;
    if !track && requested.is_none() {
        if c.table_exists(None, "jarvis_idle")? {
            timer(c, "", 0, false, false)?;
        }
        return Ok(());
    }
    if !enabled {
        return Ok(());
    }
    let now = Local::now();
    let today = now.date_naive();
    let left = remaining(c, today)?;
    let idle = if track && requested != Some(Cue::Report) {
        timer(
            c,
            &today.to_string(),
            now.timestamp(),
            left > 0,
            requested == Some(Cue::Complete),
        )?
    } else {
        None
    };
    if let Some(cue) = requested.or(idle) {
        CANCEL_MIC.store(true, SeqCst);
        let ticket = TICKET.fetch_add(1, SeqCst) + 1;
        announce(app.clone(), cue, left, w.voice, ticket);
    }
    Ok(())
}

pub fn undo_completion() {
    TICKET.fetch_add(1, SeqCst);
}

pub fn completed(app: &AppHandle) {
    if let Err(e) = update(app, Some(Cue::Complete)) {
        crate::logger::warn(e.to_string())
    }
}
pub fn check_idle(app: &AppHandle) {
    if let Err(e) = update(app, None) {
        crate::logger::warn(e.to_string())
    }
}

#[tauri::command]
pub fn jarvis_status(window: WebviewWindow) -> Result<(), AppError> {
    if window.label() != "widget" {
        return Err(AppError::other("Open the widget first."));
    }
    update(window.app_handle(), Some(Cue::Report))
}

#[tauri::command]
pub async fn jarvis_listen(window: WebviewWindow) -> Result<i32, AppError> {
    {
        let state = window.state::<AppState>();
        let inner = state.lock()?;
        let w = &inner.settings.widget;
        if window.label() != "widget" || !w.jarvis || !w.visible || w.mini {
            return Err(AppError::other("Open the JARVIS widget first."));
        }
        if LISTENING.swap(true, SeqCst) {
            return Err(AppError::other("Already listening."));
        }
        TICKET.fetch_add(1, SeqCst);
        CANCEL_MIC.store(false, SeqCst);
    }
    let result = tauri::async_runtime::spawn_blocking(|| {
        let Ok(_guard) = AUDIO.lock() else { return -1 };
        if stop_listening() != 0 {
            return -3;
        }
        #[cfg(windows)]
        // SAFETY: null selects the microphone. Our callback has static lifetime.
        unsafe {
            recognize_command(std::ptr::null(), stop_listening)
        }
        #[cfg(not(windows))]
        {
            -1
        }
    })
    .await;
    LISTENING.store(false, SeqCst);
    result.map_err(|_| AppError::other("Speech recognition unavailable."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::SettingsPatch;

    #[test]
    fn previous_cat_preferences_survive_and_modes_are_exclusive() -> Result<(), AppError> {
        let mut settings: Settings = serde_json::from_str(r#"{"widget":{"cat":true}}"#)?;
        assert!(settings.widget.cat && !settings.widget.jarvis && settings.widget.voice);
        settings.apply_patch(SettingsPatch {
            widget_jarvis: Some(true),
            widget_voice: Some(false),
            ..Default::default()
        })?;
        assert!(settings.widget.jarvis && !settings.widget.cat);
        settings.apply_patch(SettingsPatch {
            widget_cat: Some(true),
            ..Default::default()
        })?;
        assert!(settings.widget.cat && !settings.widget.jarvis && !settings.widget.voice);
        Ok(())
    }

    #[test]
    fn inactivity_survives_restart_once_and_rearms_on_completion() -> Result<(), AppError> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("app.db");
        let c = Connection::open(&file)?;
        assert_eq!(timer(&c, "day", 0, true, false)?, None);
        assert_eq!(timer(&c, "day", 14399, true, false)?, None);
        drop(c);
        let c = Connection::open(&file)?;
        assert_eq!(timer(&c, "day", 14400, true, false)?, Some(Cue::First));
        drop(c);
        let c = Connection::open(&file)?;
        assert_eq!(timer(&c, "day", 30000, true, false)?, None);
        assert_eq!(timer(&c, "day", 31000, true, true)?, None);
        assert_eq!(timer(&c, "day", 40000, true, true)?, None);
        assert_eq!(timer(&c, "day", 54399, true, false)?, None);
        assert_eq!(timer(&c, "day", 54400, true, false)?, Some(Cue::Idle));
        Ok(())
    }

    #[test]
    fn disarm_day_rollover_and_clock_rollback_restart_interval() -> Result<(), AppError> {
        let c = Connection::open_in_memory()?;
        for (day, now, armed) in [
            ("a", 0, true),
            ("a", 14400, false),
            ("a", 20000, true),
            ("b", 40000, true),
            ("b", 20000, true),
            ("b", 34399, true),
        ] {
            assert_eq!(timer(&c, day, now, armed, false)?, None);
        }
        assert_eq!(timer(&c, "b", 34400, true, false)?, Some(Cue::First));
        Ok(())
    }

    #[test]
    fn voice_bank_covers_counts_and_all_announcements() {
        for n in (0..=100).chain([101, 329, 1_001, 10_259, 999_999, 1_000_000]) {
            for cue in [Cue::Complete, Cue::Report, Cue::Idle, Cue::First] {
                for key in phrases(cue, n, n as u64) {
                    assert!(
                        clip(&key).is_some_and(|p| p.len() > 1000 && p.len() % 2 == 0),
                        "{key}"
                    );
                }
            }
        }
        for i in 0..4 {
            let bytes = render(&phrases(Cue::Complete, 0, i)).unwrap();
            assert!(levels(&bytes).iter().any(|&v| v > 64));
            assert!(bytes.len() > 44100 && bytes.iter().any(|v| *v != 0));
        }
        assert_eq!(phrases(Cue::Complete, 1, 0), ["done0", "left1"]);
        assert_eq!(
            phrases(Cue::Report, 1245, 0),
            ["status", "prefix", "n1", "thousand", "n2", "hundred", "n40", "n5", "suffix"]
        );
    }
}
