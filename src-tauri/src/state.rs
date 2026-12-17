use crate::backup;
use crate::db::{self, Database};
use crate::error::AppError;
use crate::logger;
use crate::models::BackupInfo;
use crate::paths::{self, RootSource};
use crate::settings::Settings;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub const TASKS_CHANGED_EVENT: &str = "tasks-changed";
pub const SETTINGS_CHANGED_EVENT: &str = "settings-changed";
pub const RELAUNCH_DELAY_ENV: &str = "DCT_RELAUNCH_DELAY";
/// Delay (ms) a freshly spawned replacement process waits before registering the
/// single-instance plugin, giving the old process time to exit cleanly.
pub const RELAUNCH_DELAY_MS: u64 = 1900;

#[derive(Debug, Clone)]
pub enum RuntimeMode {
    Setup {
        default_root: String,
        exe_dir: String,
    },
    Missing {
        configured_root: String,
        source: String,
        reason: String,
        default_root: String,
        exe_dir: String,
    },
    Corrupt {
        data_root: String,
        detail: String,
    },
    Ready {
        data_root: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BootstrapState {
    Setup {
        default_root: String,
        exe_dir: String,
    },
    Missing {
        configured_root: String,
        source: String,
        reason: String,
        default_root: String,
        exe_dir: String,
    },
    Corrupt {
        data_root: String,
        detail: String,
        backups: Vec<BackupInfo>,
    },
    Ready {
        data_root: String,
        default_root: String,
        exe_dir: String,
        pending_old_folder: Option<String>,
        migration_notice: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitResult {
    pub relaunch_required: bool,
    pub state: BootstrapState,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryResult {
    pub found: bool,
    pub state: BootstrapState,
    pub message: Option<String>,
}

pub struct Inner {
    pub mode: RuntimeMode,
    pub bootstrap_root: PathBuf,
    pub configured_root: Option<PathBuf>,
    pub settings: Settings,
    pub db: Option<Database>,
    pub last_main_bounds_save: Option<Instant>,
    pub last_widget_bounds_save: Option<Instant>,
}

pub struct AppState {
    pub inner: Mutex<Inner>,
    pub migrating: AtomicBool,
    pub quitting: AtomicBool,
    pub snap_guard: AtomicBool,
    pub widget_programmatic_resize: AtomicBool,
}

impl AppState {
    fn new(inner: Inner) -> Self {
        Self {
            inner: Mutex::new(inner),
            migrating: AtomicBool::new(false),
            quitting: AtomicBool::new(false),
            snap_guard: AtomicBool::new(false),
            widget_programmatic_resize: AtomicBool::new(false),
        }
    }

    pub fn lock(&self) -> Result<std::sync::MutexGuard<'_, Inner>, AppError> {
        self.inner
            .lock()
            .map_err(|_| AppError::other("The application state lock was poisoned. Please restart the app."))
    }

    pub fn with_db<T>(
        &self,
        f: impl FnOnce(&mut Database) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let mut inner = self.lock()?;
        if self.migrating.load(Ordering::SeqCst) {
            return Err(AppError::DataUnavailable(
                "The data folder is being moved. Please wait a moment.".into(),
            ));
        }
        let db = inner
            .db
            .as_mut()
            .ok_or_else(|| AppError::DataUnavailable("The task database is not open.".into()))?;
        f(db)
    }

    /// A serialisable snapshot for the bootstrap / recovery screens.
    pub fn bootstrap_state(&self) -> Result<BootstrapState, AppError> {
        let inner = self.lock()?;
        let exe_dir = paths::exe_dir()?;
        let default_root = paths::default_root()?;
        let state = match &inner.mode {
            RuntimeMode::Setup {
                default_root,
                exe_dir,
            } => BootstrapState::Setup {
                default_root: default_root.clone(),
                exe_dir: exe_dir.clone(),
            },
            RuntimeMode::Missing {
                configured_root,
                source,
                reason,
                default_root,
                exe_dir,
            } => BootstrapState::Missing {
                configured_root: configured_root.clone(),
                source: source.clone(),
                reason: reason.clone(),
                default_root: default_root.clone(),
                exe_dir: exe_dir.clone(),
            },
            RuntimeMode::Corrupt { data_root, detail } => BootstrapState::Corrupt {
                data_root: data_root.clone(),
                detail: detail.clone(),
                backups: backup::list_backups(&paths::data_root()?),
            },
            RuntimeMode::Ready { data_root } => BootstrapState::Ready {
                data_root: data_root.clone(),
                default_root: default_root.to_string_lossy().to_string(),
                exe_dir: exe_dir.to_string_lossy().to_string(),
                pending_old_folder: inner.settings.pending_old_folder.clone(),
                migration_notice: inner.settings.migration_notice.clone(),
            },
        };
        Ok(state)
    }
}

pub fn emit_tasks_changed(app: &AppHandle) {
    if let Err(error) = app.emit(TASKS_CHANGED_EVENT, ()) {
        logger::warn(format!("Could not emit tasks-changed: {error}"));
    }
}

pub fn emit_settings_changed(app: &AppHandle, settings: &Settings) {
    if let Err(error) = app.emit(SETTINGS_CHANGED_EVENT, settings) {
        logger::warn(format!("Could not emit settings-changed: {error}"));
    }
}

fn local_today_string() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// Removes a first-run bootstrap-only DCT_Data folder after the user has chosen another root.
fn cleanup_bootstrap_leftover(default_root: &Path, active_root: &Path) {
    if paths::same_path(default_root, active_root) || !default_root.is_dir() {
        return;
    }
    if default_root.join(paths::DB_FILE_NAME).exists()
        || paths::settings_path(default_root).exists()
        || default_root.join("backups").exists()
        || default_root.join("exports").exists()
    {
        return;
    }
    let Ok(entries) = fs::read_dir(default_root) else {
        return;
    };
    let mut safe = true;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !matches!(name.as_str(), "webview" | "logs" | "tmp") {
            safe = false;
            break;
        }
    }
    if safe {
        if let Err(error) = fs::remove_dir_all(default_root) {
            logger::warn(format!(
                "Could not remove the first-run fallback folder '{}': {error}",
                default_root.display()
            ));
        } else {
            logger::info(format!(
                "Removed first-run fallback folder '{}'",
                default_root.display()
            ));
        }
    }
}

fn reset_tmp(root: &Path) -> Result<(), AppError> {
    let tmp = root.join("tmp");
    if tmp.exists() {
        let _ = fs::remove_dir_all(&tmp);
    }
    fs::create_dir_all(&tmp)?;
    Ok(())
}

struct ReadyParts {
    db: Database,
    settings: Settings,
}

/// Opens an existing or brand-new database under a prepared data root.
/// The global data root must already be set; the logger should already be initialised.
fn open_and_prepare(root: &Path) -> Result<ReadyParts, AppError> {
    reset_tmp(root)?;
    let db_path = root.join(paths::DB_FILE_NAME);
    let db = db::open_checked(&db_path)?;

    let settings_existed = paths::settings_path(root).exists();
    let mut settings = Settings::load(root);
    settings.normalize();
    if !settings_existed {
        settings.save(root)?;
    }

    // Automatic backup on startup. Today's daily backup is therefore already covered.
    match backup::create_backup(&db.conn, root) {
        Ok(info) => {
            logger::info(format!("Startup backup created: {}", info.name));
            settings.last_auto_backup_date = Some(local_today_string());
            if let Err(error) = settings.save(root) {
                logger::warn(format!("Could not record backup date in settings: {error}"));
            }
        }
        Err(error) => {
            logger::error(format!("Startup backup failed: {error}"));
        }
    }
    let _ = db::checkpoint(&db.conn);
    Ok(ReadyParts { db, settings })
}

fn corrupt_inner(root: &Path, detail: String) -> (Inner, PathBuf) {
    let _ = paths::ensure_layout(root);
    let _ = paths::set_data_root(root);
    logger::init(&root.join("logs"));
    logger::error(format!("Database integrity/open failure at startup: {detail}"));
    (
        Inner {
            mode: RuntimeMode::Corrupt {
                data_root: root.to_string_lossy().to_string(),
                detail,
            },
            bootstrap_root: root.to_path_buf(),
            configured_root: Some(root.to_path_buf()),
            settings: Settings::default(),
            db: None,
            last_main_bounds_save: None,
            last_widget_bounds_save: None,
        },
        root.to_path_buf(),
    )
}

/// Resolves the data folder and prepares state before any window is created.
pub fn startup(exe_dir: PathBuf, args: &[String], env_value: Option<&str>) -> Result<AppState, AppError> {
    let default_root = paths::absolutize(&exe_dir.join(paths::DEFAULT_DATA_DIR_NAME), &exe_dir);

    let candidate = match paths::resolve_candidate(args, env_value, &exe_dir) {
        paths::ResolveOutcome::Candidate(candidate) => candidate,
        paths::ResolveOutcome::InvalidLocation(reason) => {
            let inner = Inner {
                mode: RuntimeMode::Missing {
                    configured_root: exe_dir
                        .join(paths::LOCATION_FILE_NAME)
                        .to_string_lossy()
                        .to_string(),
                    source: RootSource::LocationFile.as_str().to_string(),
                    reason,
                    default_root: default_root.to_string_lossy().to_string(),
                    exe_dir: exe_dir.to_string_lossy().to_string(),
                },
                bootstrap_root: default_root.clone(),
                configured_root: None,
                settings: Settings::default(),
                db: None,
                last_main_bounds_save: None,
                last_widget_bounds_save: None,
            };
            return Ok(AppState::new(inner));
        }
    };

    let root = candidate.root;
    let source = candidate.source;

    // Explicit overrides (CLI / environment) are allowed to create a fresh data root.
    if matches!(source, RootSource::Cli | RootSource::Env) {
        if root.exists() && !root.is_dir() {
            return Err(AppError::validation(format!(
                "The data folder path '{}' is a file, not a folder.",
                root.display()
            )));
        }
        paths::ensure_layout(&root)?;
        let _ = paths::set_data_root(&root);
        logger::init(&root.join("logs"));
        return match open_and_prepare(&root) {
            Ok(parts) => Ok(AppState::new(Inner {
                mode: RuntimeMode::Ready {
                    data_root: root.to_string_lossy().to_string(),
                },
                bootstrap_root: root.clone(),
                configured_root: Some(root),
                settings: parts.settings,
                db: Some(parts.db),
                last_main_bounds_save: None,
                last_widget_bounds_save: None,
            })),
            Err(error @ AppError::Corrupt(_)) => {
                let (inner, _) = corrupt_inner(&root, error.to_string());
                Ok(AppState::new(inner))
            }
            Err(error) => Err(error),
        };
    }

    if source == RootSource::Default {
        let has_db = root.join(paths::DB_FILE_NAME).is_file();
        if !has_db {
            let inner = Inner {
                mode: RuntimeMode::Setup {
                    default_root: default_root.to_string_lossy().to_string(),
                    exe_dir: exe_dir.to_string_lossy().to_string(),
                },
                bootstrap_root: default_root.clone(),
                configured_root: None,
                settings: Settings::default(),
                db: None,
                last_main_bounds_save: None,
                last_widget_bounds_save: None,
            };
            return Ok(AppState::new(inner));
        }
    }

    // data_location.json (or the default folder with an existing database): never create
    // a fresh database elsewhere when the configured folder is missing.
    if source == RootSource::LocationFile {
        if !root.is_dir() {
            let inner = Inner {
                mode: RuntimeMode::Missing {
                    configured_root: root.to_string_lossy().to_string(),
                    source: source.as_str().to_string(),
                    reason: format!(
                        "The data folder '{}' could not be found. If it is on a removable or network drive, reconnect the drive and choose Retry. Your data has not been changed.",
                        root.display()
                    ),
                    default_root: default_root.to_string_lossy().to_string(),
                    exe_dir: exe_dir.to_string_lossy().to_string(),
                },
                bootstrap_root: default_root.clone(),
                configured_root: Some(root),
                settings: Settings::default(),
                db: None,
                last_main_bounds_save: None,
                last_widget_bounds_save: None,
            };
            return Ok(AppState::new(inner));
        }
        if !root.join(paths::DB_FILE_NAME).is_file() {
            let inner = Inner {
                mode: RuntimeMode::Missing {
                    configured_root: root.to_string_lossy().to_string(),
                    source: source.as_str().to_string(),
                    reason: format!(
                        "The folder '{}' exists, but it does not contain app.db. Choose Retry if the drive was reconnected or the files were restored, or choose another folder. Nothing was created or deleted.",
                        root.display()
                    ),
                    default_root: default_root.to_string_lossy().to_string(),
                    exe_dir: exe_dir.to_string_lossy().to_string(),
                },
                bootstrap_root: default_root.clone(),
                configured_root: Some(root),
                settings: Settings::default(),
                db: None,
                last_main_bounds_save: None,
                last_widget_bounds_save: None,
            };
            return Ok(AppState::new(inner));
        }
    }

    // Existing data root: default with app.db, or data_location.json pointing at app.db.
    paths::ensure_layout(&root)?;
    let _ = paths::set_data_root(&root);
    logger::init(&root.join("logs"));
    match open_and_prepare(&root) {
        Ok(parts) => {
            if source == RootSource::LocationFile {
                cleanup_bootstrap_leftover(&default_root, &root);
            }
            Ok(AppState::new(Inner {
                mode: RuntimeMode::Ready {
                    data_root: root.to_string_lossy().to_string(),
                },
                bootstrap_root: root.clone(),
                configured_root: Some(root),
                settings: parts.settings,
                db: Some(parts.db),
                last_main_bounds_save: None,
                last_widget_bounds_save: None,
            }))
        }
        Err(error @ AppError::Corrupt(_)) => {
            let (inner, _) = corrupt_inner(&root, error.to_string());
            Ok(AppState::new(inner))
        }
        Err(error) => Err(error),
    }
}

/// Spawns a fresh copy of the app after this process has released the single-instance lock.
/// The new process waits briefly before registering its single-instance plugin.
pub fn schedule_success_relaunch(app: AppHandle, delay_before_spawn: Duration) {
    thread::spawn(move || {
        thread::sleep(delay_before_spawn);
        let exe = match std::env::current_exe() {
            Ok(exe) => exe,
            Err(error) => {
                logger::error(format!("Relaunch failed: {error}"));
                return;
            }
        };
        let original: Vec<String> = std::env::args().collect();
        let args = paths::args_without_data_dir(&original);
        let mut command = Command::new(&exe);
        command
            .args(args.iter().skip(1))
            .env_remove("DCT_DATA_DIR")
            .env(RELAUNCH_DELAY_ENV, "1");
        match command.spawn() {
            Ok(_) => {
                logger::info("Relaunched Daily Consistency Tracker");
                thread::sleep(Duration::from_millis(150));
                app.exit(0);
            }
            Err(error) => {
                logger::error(format!("Could not relaunch the app: {error}"));
            }
        }
    });
}

/// Relaunches after a successful data-folder move (the new folder is recorded in the
/// bootstrap file, so the data-dir overrides are stripped).
pub fn schedule_migration_relaunch(app: AppHandle, delay_before_spawn: Duration) {
    schedule_success_relaunch(app, delay_before_spawn);
}

/// Relaunch keeping the original arguments/environment (used when a migration fails).
pub fn schedule_failure_relaunch(app: AppHandle, delay_before_spawn: Duration) {
    thread::spawn(move || {
        thread::sleep(delay_before_spawn);
        let exe = match std::env::current_exe() {
            Ok(exe) => exe,
            Err(_) => {
                app.exit(1);
                return;
            }
        };
        let args: Vec<String> = std::env::args().skip(1).collect();
        match Command::new(&exe)
            .args(args)
            .env(RELAUNCH_DELAY_ENV, "1")
            .spawn()
        {
            Ok(_) => {
                thread::sleep(Duration::from_millis(150));
                app.exit(0);
            }
            Err(_) => app.exit(1),
        }
    });
}

/// Sets up the active database in place when the default next-to-exe folder is chosen.
fn activate_default_root_in_place(app: &AppHandle, default_root: &Path) -> Result<(), AppError> {
    if default_root.exists() && !default_root.is_dir() {
        return Err(AppError::validation(
            "The default data path exists but is not a folder.",
        ));
    }
    paths::ensure_layout(default_root)?;
    paths::remove_location_file()?;
    let _ = paths::set_data_root(default_root);
    logger::init(&default_root.join("logs"));

    let had_notice = {
        let state = app.state::<AppState>();
        let mut inner = state.lock()?;
        // Drop any corrupt/old handle before reopening.
        inner.db = None;
        inner.settings.migration_notice.clone()
    };
    let _ = had_notice;

    let parts = open_and_prepare(default_root)?;
    {
        let state = app.state::<AppState>();
        let mut inner = state.lock()?;
        inner.mode = RuntimeMode::Ready {
            data_root: default_root.to_string_lossy().to_string(),
        };
        inner.bootstrap_root = default_root.to_path_buf();
        inner.configured_root = Some(default_root.to_path_buf());
        inner.settings = parts.settings;
        inner.db = Some(parts.db);
    }
    logger::info(format!(
        "Activated data folder '{}'",
        default_root.display()
    ));
    emit_tasks_changed(app);
    let settings = app.state::<AppState>().lock()?.settings.clone();
    emit_settings_changed(app, &settings);
    Ok(())
}

/// First-run setup and "choose another folder" both call this.
/// A custom folder is initialised, recorded in data_location.json, and the app relaunches.
pub fn initialize_root(
    app: &AppHandle,
    path: Option<String>,
    use_default: bool,
) -> Result<InitResult, AppError> {
    let exe_dir = paths::exe_dir()?;
    let default_root = paths::absolutize(&exe_dir.join(paths::DEFAULT_DATA_DIR_NAME), &exe_dir);

    let target = if use_default || path.is_none() {
        default_root.clone()
    } else {
        let raw = path.unwrap_or_default();
        let raw = raw.trim();
        if raw.is_empty() {
            return Err(AppError::validation("Choose a folder for your data."));
        }
        let cwd = std::env::current_dir().unwrap_or_else(|_| exe_dir.clone());
        paths::absolutize(Path::new(raw), &cwd)
    };

    if target.exists() && !target.is_dir() {
        return Err(AppError::validation(
            "The selected path is a file, not a folder.",
        ));
    }

    let is_default = paths::same_path(&target, &default_root);
    if is_default {
        activate_default_root_in_place(app, &default_root)?;
        let state = app.state::<AppState>().bootstrap_state()?;
        return Ok(InitResult {
            relaunch_required: false,
            state,
        });
    }

    if paths::is_drive_root(&target) {
        return Err(AppError::validation(
            "Choose a folder (for example D:\\DCT_Data), not the root of a drive.",
        ));
    }

    // Initialise the chosen folder. If it is a previous DCT data folder its app.db and
    // settings are attached; if it is empty a new database and default settings are created.
    paths::ensure_layout(&target)?;
    let db_existing = target.join(paths::DB_FILE_NAME).is_file();
    if db_existing {
        let probe = db::open_checked(&target.join(paths::DB_FILE_NAME))
            .map_err(|e| AppError::validation(format!(
                "The folder already contains an app.db that cannot be opened safely: {e}"
            )))?;
        drop(probe);
    }
    let settings_path = paths::settings_path(&target);
    if !settings_path.exists() {
        Settings::default().save(&target)?;
    }

    // Write the single allowed bootstrap file last; until this succeeds the app keeps its
    // previous configuration.
    paths::write_location_file(&target)?;

    let state = app.state::<AppState>().bootstrap_state()?;
    schedule_success_relaunch(app.clone(), Duration::from_millis(350));
    Ok(InitResult {
        relaunch_required: true,
        state,
    })
}

/// Retry a missing data folder. On success the app relaunches against the found folder.
pub fn retry_data_root(app: &AppHandle) -> Result<RetryResult, AppError> {
    let state = app.state::<AppState>();
    let configured_root = {
        let mut inner = state.lock()?;
        match &inner.mode {
            RuntimeMode::Missing { configured_root, .. } => {
                let root = PathBuf::from(configured_root);
                let has_db = root.is_dir() && root.join(paths::DB_FILE_NAME).is_file();
                if !has_db {
                    let new_reason = format!(
                        "The data folder '{}' is still not available. Reconnect the drive or restore the folder, then choose Retry.",
                        root.display()
                    );
                    if let RuntimeMode::Missing { reason, .. } = &mut inner.mode {
                        *reason = new_reason;
                    }
                    None
                } else {
                    Some(root)
                }
            }
            _ => {
                return Err(AppError::validation(
                    "Retry is only available when the data folder is missing.",
                ))
            }
        }
    };
    let snapshot = state.bootstrap_state()?;
    match configured_root {
        Some(_) => {
            logger::info("Data folder found on retry; relaunching");
            schedule_success_relaunch(app.clone(), Duration::from_millis(250));
            Ok(RetryResult {
                found: true,
                state: snapshot,
                message: None,
            })
        }
        None => Ok(RetryResult {
            found: false,
            state: snapshot,
            message: Some("The data folder is still not available.".into()),
        }),
    }
}

fn timestamp_for_corrupt_name() -> String {
    chrono::Local::now().format("%Y%m%d-%H%M%S").to_string()
}

fn move_corrupt_files_aside(root: &Path) -> Result<(), AppError> {
    let backups = root.join("backups");
    fs::create_dir_all(&backups)?;
    let base = format!("corrupt-{}", timestamp_for_corrupt_name());
    let db_file = root.join(paths::DB_FILE_NAME);
    if db_file.exists() {
        fs::rename(&db_file, backups.join(format!("{base}.db")))?;
    }
    for suffix in ["-wal", "-shm"] {
        let sidecar = root.join(format!("{}{suffix}", paths::DB_FILE_NAME));
        if sidecar.exists() {
            let _ = fs::rename(&sidecar, backups.join(format!("{base}.db{suffix}")));
        }
    }
    Ok(())
}

fn require_corrupt_state(app: &AppHandle) -> Result<(), AppError> {
    let state = app.state::<AppState>();
    let inner = state.lock()?;
    match inner.mode {
        RuntimeMode::Corrupt { .. } if inner.db.is_none() => Ok(()),
        RuntimeMode::Ready { .. } => Err(AppError::validation(
            "Use Settings > Backups > Restore from backup while the app is running.",
        )),
        _ => Err(AppError::validation(
            "Recovery is only available when the database is damaged.",
        )),
    }
}

/// Copies a verified backup over the corrupt app.db. The corrupt files are preserved in backups/.
pub fn recover_from_backup(app: &AppHandle, name: &str) -> Result<(), AppError> {
    require_corrupt_state(app)?;
    if !backup::is_valid_backup_name(name) {
        return Err(AppError::validation("That backup name is not valid."));
    }
    let root = paths::data_root()?;
    let backup_path = root.join("backups").join(name);
    backup::verify_backup(&backup_path)?;

    let temp = root.join("app.db.restore.tmp");
    fs::copy(&backup_path, &temp)?;
    backup::verify_backup(&temp)?;

    move_corrupt_files_aside(&root)?;
    if let Err(error) = fs::rename(&temp, root.join(paths::DB_FILE_NAME)) {
        let _ = fs::remove_file(&temp);
        return Err(AppError::Io(error));
    }
    logger::info(format!(
        "Recovered database from backup '{name}'; relaunching"
    ));
    schedule_success_relaunch(app.clone(), Duration::from_millis(300));
    Ok(())
}

/// Moves a corrupt app.db (and WAL sidecars) into backups/ and starts a fresh database.
pub fn reset_corrupt_database(app: &AppHandle) -> Result<(), AppError> {
    require_corrupt_state(app)?;
    let root = paths::data_root()?;
    move_corrupt_files_aside(&root)?;
    logger::warn("Corrupt database moved to backups/; creating a fresh database on relaunch");
    schedule_success_relaunch(app.clone(), Duration::from_millis(300));
    Ok(())
}

pub fn on_exit(app: &AppHandle) {
    let state = app.state::<AppState>();
    let migrating = state.migrating.load(Ordering::SeqCst);
    logger::info(if migrating {
        "Application exiting for data folder migration"
    } else {
        "Application exiting"
    });
    if !migrating {
        paths::cleanup_tmp();
    }
}
