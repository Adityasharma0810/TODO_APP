use crate::error::AppError;
use crate::models::BackupInfo;
use crate::paths::sha256_file;
use chrono::{DateTime, Local, SecondsFormat, Utc};
use rusqlite::backup::Backup;
use rusqlite::Connection;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const BACKUP_PREFIX: &str = "dct-backup-";
pub const KEEP_BACKUPS: usize = 14;

pub fn backups_dir(root: &Path) -> PathBuf {
    root.join("backups")
}

pub fn is_valid_backup_name(name: &str) -> bool {
    !name.is_empty()
        && name.starts_with(BACKUP_PREFIX)
        && name.ends_with(".db")
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && Path::new(name).file_name().and_then(|n| n.to_str()) == Some(name)
}

fn format_modified(path: &Path) -> String {
    let modified = fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .map(DateTime::<Utc>::from)
        .unwrap_or_else(Utc::now);
    modified.to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub fn list_backups(root: &Path) -> Vec<BackupInfo> {
    let dir = backups_dir(root);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut backups: Vec<BackupInfo> = entries
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            if !is_valid_backup_name(&name) {
                return None;
            }
            let path = entry.path();
            let meta = entry.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            Some(BackupInfo {
                name,
                size_bytes: meta.len(),
                modified_at: format_modified(&path),
            })
        })
        .collect();
    backups.sort_by(|a, b| b.name.cmp(&a.name));
    backups
}

fn unique_backup_path(root: &Path) -> Result<PathBuf, AppError> {
    let dir = backups_dir(root);
    fs::create_dir_all(&dir)?;
    let stamp = Local::now().format("%Y%m%d-%H%M%S");
    let mut candidate = dir.join(format!("{BACKUP_PREFIX}{stamp}.db"));
    let mut suffix = 1;
    while candidate.exists() {
        candidate = dir.join(format!("{BACKUP_PREFIX}{stamp}-{suffix}.db"));
        suffix += 1;
    }
    Ok(candidate)
}

/// Validates that a file is a readable SQLite database containing the tracker tables.
pub fn verify_backup(path: &Path) -> Result<(), AppError> {
    if path.is_symlink() || !path.is_file() || path.metadata()?.len() > 1024 * 1024 * 1024 {
        return Err(AppError::validation("That backup file does not exist."));
    }
    let conn = crate::db::open_read_only(path)
        .map_err(|e| AppError::validation(format!("The backup could not be opened: {e}")))?;
    let check: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|e| AppError::validation(format!("The backup is not a valid database: {e}")))?;
    if check.to_lowercase() != "ok" {
        return Err(AppError::validation(format!(
            "The backup failed its integrity check: {check}"
        )));
    }
    let tables: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('tasks', 'schema_version', 'subtasks', 'task_completions')",
            [],
            |row| row.get(0),
        )
        .map_err(|e| AppError::validation(format!("The backup could not be inspected: {e}")))?;
    if tables < 4 {
        return Err(AppError::validation(
            "That file is not a Daily Consistency Tracker backup.",
        ));
    }
    conn.prepare("SELECT id,title,due_date,due_time,reminder_at,recurrence_type,recurrence_start,completed_at FROM tasks")?;
    conn.prepare("SELECT task_id,occurrence_date,completed_at FROM task_completions")?;
    conn.prepare("SELECT task_id,title,completed FROM subtasks")?;
    Ok(())
}

/// Deletes the oldest backups, keeping the newest KEEP_BACKUPS files.
pub fn prune_backups(root: &Path) -> Result<usize, AppError> {
    let mut backups = list_backups(root);
    let mut removed = 0;
    if backups.len() > KEEP_BACKUPS {
        backups.sort_by(|a, b| b.name.cmp(&a.name));
        for old in backups.into_iter().skip(KEEP_BACKUPS) {
            let path = backups_dir(root).join(&old.name);
            if fs::remove_file(&path).is_ok() {
                removed += 1;
            }
        }
    }
    Ok(removed)
}

/// Creates a timestamped, consistent SQLite backup using the online backup API.
pub fn create_backup(conn: &Connection, root: &Path) -> Result<BackupInfo, AppError> {
    let path = unique_backup_path(root)?;
    let pending = path.with_extension(format!("{}.pending", uuid::Uuid::new_v4()));
    let result = (|| -> Result<(), AppError> {
        let mut destination = Connection::open(&pending)?;
        {
            let backup = Backup::new(conn, &mut destination)?;
            backup.run_to_completion(512, Duration::from_millis(1), None)?;
        }
        drop(destination);
        verify_backup(&pending)?;
        fs::rename(&pending, &path)?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&pending);
        return Err(error);
    }
    let _ = prune_backups(root);
    let meta = fs::metadata(&path)?;
    Ok(BackupInfo {
        name: path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string(),
        size_bytes: meta.len(),
        modified_at: format_modified(&path),
    })
}

/// Copies a file inside the data folder, verifying the checksum afterwards.
pub fn copy_verified(source: &Path, destination: &Path) -> Result<String, AppError> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)?;
    }
    let source_hash = sha256_file(source)?;
    fs::copy(source, destination)?;
    let destination_hash = sha256_file(destination)?;
    if source_hash != destination_hash {
        return Err(AppError::other(format!(
            "Checksum mismatch while copying '{}'.",
            source.display()
        )));
    }
    Ok(destination_hash)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::models::{RecurrenceKind, TaskInput};
    use crate::task_logic::{now_utc, TaskDraft};
    use chrono::NaiveDate;

    fn temp_db() -> (tempfile::TempDir, db::Database) {
        let temp = tempfile::tempdir().expect("tempdir");
        let database = db::open_checked(&temp.path().join("app.db")).expect("open");
        (temp, database)
    }

    #[test]
    fn backup_is_verified_and_restorable_as_sqlite_file() {
        let (temp, database) = temp_db();
        let today = NaiveDate::from_ymd_opt(2026, 3, 1).unwrap();
        let task = TaskDraft::from_input(
            TaskInput {
                title: "Backup me".into(),
                ..Default::default()
            },
            None,
            today,
        )
        .unwrap()
        .into_task("t1".into(), 0, now_utc(), None, false, Vec::new());
        db::insert_task(&database.conn, &task).expect("insert");
        let info = create_backup(&database.conn, temp.path()).expect("backup");
        let path = backups_dir(temp.path()).join(&info.name);
        verify_backup(&path).expect("valid backup");
        let backup_conn = Connection::open(&path).expect("open backup");
        let count: i64 = backup_conn
            .query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn only_fourteen_backups_are_kept() {
        let (temp, database) = temp_db();
        let dir = backups_dir(temp.path());
        fs::create_dir_all(&dir).expect("dir");
        for index in 0..17 {
            let name = format!("{BACKUP_PREFIX}20260101-0000{index:02}.db");
            fs::write(dir.join(name), b"placeholder").expect("write");
        }
        assert_eq!(list_backups(temp.path()).len(), 17);
        let removed = prune_backups(temp.path()).expect("prune");
        assert_eq!(removed, 3);
        let remaining = list_backups(temp.path());
        assert_eq!(remaining.len(), 14);
        assert!(remaining[0].name.contains("000016"));
        let _ = database;
    }

    #[test]
    fn rejects_path_traversal_backup_names() {
        assert!(!is_valid_backup_name("../dct-backup-evil.db"));
        assert!(!is_valid_backup_name("dct-backup-x/../../evil.db"));
        assert!(!is_valid_backup_name("other.db"));
        assert!(is_valid_backup_name("dct-backup-20260101-120000.db"));
    }

    #[test]
    fn corrupt_file_is_not_a_valid_backup() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("dct-backup-bad.db");
        fs::write(&path, b"this is not sqlite").expect("write");
        assert!(verify_backup(&path).is_err());
    }

    #[test]
    fn recurring_sample_task_is_untouched_by_backup() {
        let (temp, database) = temp_db();
        let task = TaskDraft::from_input(
            TaskInput {
                title: "Habit".into(),
                recurrence: crate::models::Recurrence {
                    kind: RecurrenceKind::Daily,
                    days: vec![],
                    interval: 1,
                    start_date: Some("2026-03-01".into()),
                },
                ..Default::default()
            },
            None,
            NaiveDate::from_ymd_opt(2026, 3, 1).unwrap(),
        )
        .unwrap()
        .into_task("h1".into(), 0, now_utc(), None, false, Vec::new());
        db::insert_task(&database.conn, &task).expect("insert");
        let info = create_backup(&database.conn, temp.path()).expect("backup");
        verify_backup(&backups_dir(temp.path()).join(info.name)).expect("valid");
    }
}
