use crate::{
    error::AppError,
    paths,
    state::{emit_tasks_changed, AppState},
};
use chrono::{DateTime, Local, Utc};
use rusqlite::{params, Connection, OpenFlags};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

pub fn protect(path: &Path) -> Result<(), AppError> {
    if let Some(dir) = source().and_then(|p| p.parent().map(Path::to_owned)) {
        if paths::is_inside(path, &dir) {
            return Err(AppError::validation(
                "The previous tracker folder is read-only. Choose a different location.",
            ));
        }
    }
    Ok(())
}
fn source() -> Option<PathBuf> {
    let root = PathBuf::from(std::env::var_os("APPDATA")?);
    root.is_absolute()
        .then(|| root.join("com.dailyconsistency.tracker").join("tasks.db"))
}

#[derive(Default, Debug, serde::Serialize)]
pub struct Report {
    path: String,
    tasks: usize,
    habits: usize,
    completions: usize,
    skipped: usize,
    added: usize,
    first: Option<String>,
    last: Option<String>,
}

// Immutable SQLite ignores WAL. Only replay it on a private copy, never on the original.
fn snapshot(path: &Path, tmp: &Path) -> Result<Connection, AppError> {
    let dir = tmp.join(Uuid::new_v4().to_string());
    fs::create_dir(&dir)?;
    for file in ["tasks.db", "tasks.db-wal"] {
        let src = path.with_file_name(file);
        if file.ends_with("-wal") && !src.try_exists()? {
            continue;
        }
        if src.is_symlink() || src.metadata()?.len() > 64 * 1024 * 1024 {
            return Err(AppError::validation(
                "Legacy file is linked or larger than 64 MiB.",
            ));
        }
        let mut input = fs::File::open(src)?;
        let mut output = fs::File::create_new(dir.join(file))?;
        std::io::copy(&mut input, &mut output)?;
    }
    let copy = dir.join("tasks.db");
    if dir.join("tasks.db-wal").exists() {
        let db = Connection::open_with_flags(&copy, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.execute_batch(
            "PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA wal_checkpoint(TRUNCATE);",
        )?;
    }
    let mut url = tauri::Url::from_file_path(&copy)
        .map_err(|_| AppError::validation("Invalid snapshot path"))?;
    url.set_query(Some("immutable=1"));
    let db = Connection::open_with_flags(
        url.as_str(),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;")?;
    if crate::db::integrity_check(&db)? != "ok" {
        return Err(AppError::validation(
            "Legacy snapshot failed integrity check",
        ));
    }
    Ok(db)
}
fn transfer(src: &Connection, dest: &mut Connection, apply: bool) -> Result<Report, AppError> {
    let mut report = Report::default();
    let tx = dest.transaction()?;
    let mut valid = std::collections::HashSet::new();
    let mut stmt = src.prepare("SELECT id,title,created_at,sort_order,archived_at FROM tasks")?;
    for row in stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, i64>(3)?,
            r.get::<_, Option<i64>>(4)?,
        ))
    })? {
        report.skipped += 1;
        let Ok((id, title, created, order, archive)) = row else {
            continue;
        };
        let Some(ts) = DateTime::<Utc>::from_timestamp_millis(created) else {
            continue;
        };
        if title.trim().is_empty()
            || title.chars().count() > 200
            || id.is_empty()
            || id.len() > 100
            || !(946684800000..4133980800000).contains(&created)
        {
            continue;
        }
        let key = format!("legacy-{id}");
        let archived = archive
            .and_then(DateTime::<Utc>::from_timestamp_millis)
            .map(|t| t.to_rfc3339());
        let kind = if archived.is_some() {
            "none"
        } else {
            report.habits += 1;
            "daily"
        };
        report.added+=tx.execute("INSERT INTO tasks(id,title,category,sort_order,created_at,updated_at,recurrence_type,recurrence_start,completed_at) VALUES(?1,?2,'Imported',?3,?4,?4,?5,?6,?7) ON CONFLICT(id) DO NOTHING",params![key,title,order,ts.to_rfc3339(),kind,ts.with_timezone(&Local).date_naive().to_string(),archived])?;
        valid.insert(key);
        report.tasks += 1;
        report.skipped -= 1;
    }
    let mut stmt = src.prepare("SELECT task_id,date,completed_at FROM task_completions")?;
    for row in stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
        ))
    })? {
        report.skipped += 1;
        let Ok((id, date, time)) = row else { continue };
        let key = format!("legacy-{id}");
        let Some(ts) = DateTime::<Utc>::from_timestamp_millis(time) else {
            continue;
        };
        if !valid.contains(&key)
            || date.len() != 10
            || crate::recurrence::parse_date(&date).is_err()
            || !("2000-01-01"..="2100-12-31").contains(&date.as_str())
        {
            continue;
        }
        tx.execute(
            "INSERT INTO task_completions VALUES(?1,?2,?3) ON CONFLICT DO NOTHING",
            params![key, date, ts.to_rfc3339()],
        )?;
        if report.first.as_ref().is_none_or(|s| s > &date) {
            report.first = Some(date.clone())
        }
        if report.last.as_ref().is_none_or(|s| s < &date) {
            report.last = Some(date)
        }
        report.completions += 1;
        report.skipped -= 1;
    }
    if apply {
        tx.commit()?
    } else {
        tx.rollback()?
    }
    Ok(report)
}
#[tauri::command]
pub fn legacy(app: AppHandle, action: String) -> Result<Option<Report>, AppError> {
    let Some(path) = source().filter(|p| p.is_file()) else {
        return Ok(None);
    };
    let root = paths::data_root()?;
    let marker = root.join("legacy-offered");
    if action == "offer" && marker.exists() {
        return Ok(None);
    }
    if !matches!(action.as_str(), "offer" | "preview" | "import") {
        return Err(AppError::validation("Invalid import action"));
    }
    let tmp = root.join("tmp").join(Uuid::new_v4().to_string());
    fs::create_dir(&tmp)?;
    let apply = action == "import";
    let result = (|| {
        let src = snapshot(&path, &tmp)?;
        app.state::<AppState>()
            .with_db(|db| transfer(&src, &mut db.conn, apply))
    })();
    let _ = fs::remove_dir_all(&tmp);
    let mut report = result?;
    report.path = path.display().to_string();
    if apply {
        emit_tasks_changed(&app);
        fs::write(
            root.join("logs")
                .join(format!("import-{}.json", Uuid::new_v4())),
            serde_json::to_vec_pretty(&report)?,
        )?;
    }
    if action != "preview" {
        fs::write(marker, b"1")?
    }
    Ok(Some(report))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malformed_and_repeat() -> Result<(), AppError> {
        let dir = tempfile::tempdir()?;
        let src = Connection::open_in_memory()?;
        src.execute_batch("CREATE TABLE tasks(id,title,created_at,sort_order,archived_at);INSERT INTO tasks VALUES('a','Walk',1767225600000,0,NULL),('b','',0,0,NULL);CREATE TABLE task_completions(task_id,date,completed_at);INSERT INTO task_completions VALUES('a','2026-01-02',1767312000000),('a','bad',0),('a','2026-01-03',1767398400000);")?;
        let mut db = crate::db::open_checked(&dir.path().join("app.db"))?;
        assert_eq!(transfer(&src, &mut db.conn, false)?.skipped, 2);
        assert_eq!(transfer(&src, &mut db.conn, true)?.added, 1);
        assert_eq!(transfer(&src, &mut db.conn, true)?.added, 0);
        let tasks = crate::db::list_tasks(&db.conn)?;
        assert_eq!(tasks[0].completions.len(), 2);
        let report = crate::analytics::build_report(
            &tasks,
            crate::recurrence::parse_date("2026-01-03")?,
            &Default::default(),
            None,
            None,
        )?;
        assert_eq!(report.streak.current_streak, 2);
        Ok(())
    }
    #[test]
    #[ignore = "requires the previous version"]
    fn real_snapshot() -> Result<(), AppError> {
        let dir = tempfile::tempdir()?;
        let src = snapshot(
            &source().ok_or_else(|| AppError::other("Missing source"))?,
            dir.path(),
        )?;
        let mut db = crate::db::open_checked(&dir.path().join("app.db"))?;
        let report = transfer(&src, &mut db.conn, true)?;
        let tasks = crate::db::list_tasks(&db.conn)?;
        let stats = crate::analytics::build_report(
            &tasks,
            Local::now().date_naive(),
            &Default::default(),
            None,
            None,
        )?;
        println!(
            "{report:?} after streak={} longest={}",
            stats.streak.current_streak, stats.streak.longest_streak
        );
        Ok(())
    }
}
