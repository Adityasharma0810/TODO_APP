import { Legacy } from "../Extras";
import { useCallback, useEffect, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Icon } from "../components/icons";
import { Banner, Segmented, Toggle } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { formatBytes, formatTimestamp, todayISO } from "../lib/dates";
import type { BackupInfo, SettingsPatch } from "../lib/types";
import { useApp } from "../state/context";

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function isInside(child: string, parent: string): boolean {
  const c = normalizePath(child);
  const p = normalizePath(parent);
  return c === p || c.startsWith(`${p}/`);
}

function stamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

const SNAP_OPTIONS: { value: string; label: string }[] = [
  { value: "none", label: "Free positioning (snaps to edges)" },
  { value: "tl", label: "Always snap to top-left corner" },
  { value: "tr", label: "Always snap to top-right corner" },
  { value: "bl", label: "Always snap to bottom-left corner" },
  { value: "br", label: "Always snap to bottom-right corner" },
];

export function SettingsPage() {
  const {
    settings,
    bootstrap,
    tasks,
    applySettings,
    refreshTasks,
    refreshSettings,
    showToast,
    askConfirm,
  } = useApp();

  const root = bootstrap?.status === "ready" ? bootstrap.dataRoot : "";
  const defaultRoot = bootstrap?.status === "ready" ? bootstrap.defaultRoot : "";

  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [backupsLoading, setBackupsLoading] = useState(true);
  const [sampleCount, setSampleCount] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [migrating, setMigrating] = useState(false);
  const [freezeDraft, setFreezeDraft] = useState<string>("");
  const loadExtras = useCallback(async () => {
    setBackupsLoading(true);
    try {
      const [list, count] = await Promise.all([api.listBackups(), api.sampleStatus()]);
      setBackups(list);
      setSampleCount(count);
    } catch (error) {
      console.error("Could not load backups", error);
    } finally {
      setBackupsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadExtras();
  }, [loadExtras, tasks.length]);

  useEffect(() => {
    if (settings) setFreezeDraft(String(settings.freezeDaysPerMonth));
  }, [settings?.freezeDaysPerMonth, settings]);

  if (!settings) {
    return (
      <div className="page">
        <div className="card">
          <div className="loading-stack" style={{ padding: 48 }}>
            <span className="spinner spinner-lg" />
          </div>
        </div>
      </div>
    );
  }

  const patch = async (value: SettingsPatch, key = "settings") => {
    setBusy(key);
    await applySettings(value);
    setBusy(null);
  };

  /* ---------- Data folder ---------- */
  const changeDataFolder = async () => {
    if (!root) return;
    let picked: string | string[] | null = null;
    try {
      picked = await open({
        directory: true,
        multiple: false,
        title: "Choose a new folder for all app data",
      });
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
      return;
    }
    const target = Array.isArray(picked) ? picked[0] : picked;
    if (!target) return;
    if (normalizePath(target) === normalizePath(root)) {
      showToast({ kind: "info", message: "That is already your data folder." });
      return;
    }
    if (isInside(target, root) || isInside(root, target)) {
      showToast({
        kind: "error",
        message:
          "Choose a folder that is not inside your current data folder, and not a parent of it. Otherwise the copy would include itself.",
      });
      return;
    }
    const confirmed = await askConfirm({
      title: "Move all data to this folder?",
      message: (target.startsWith("\\\\") ? "Network share. DELETE journaling will be used. Open on only one computer at a time. " : "") + `Tracker data (excluding temporary files and browser cache) in\n${root}\nwill be copied to\n${target}\nand verified with SHA-256 checksums before the app switches over.\n\nThe app will restart in the new folder. The old folder is kept until you decide whether to delete it.`,
      confirmLabel: "Move and restart",
    });
    if (!confirmed) return;
    setBusy("change-folder");
    try {
      const result = await api.changeDataFolder(target);
      setMigrating(true);
      showToast({
        message: `${result.filesCopied} files verified. Restarting in the new folder…`,
        kind: "success",
      });
    } catch (error) {
      setBusy(null);
      showToast({ kind: "error", message: errorMessage(error) });
    }
  };

  const deleteOldFolder = async () => {
    const old = settings.pendingOldFolder ?? "";
    const confirmed = await askConfirm({
      title: "Delete the old data folder?",
      message: `This permanently deletes:\n${old}\n\nYour data is now safely stored in:\n${root}\n\nThis cannot be undone.`,
      confirmLabel: "Delete old folder",
      danger: true,
    });
    if (!confirmed) return;
    setBusy("delete-old");
    try {
      const result = await api.deleteOldDataFolder();
      showToast({ kind: "success", message: result.message });
      await refreshSettings();
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  const keepOldFolder = async () => {
    setBusy("keep-old");
    try {
      await api.keepOldFolder();
      showToast({ kind: "info", message: "Kept the old folder. You can delete it later yourself." });
      await refreshSettings();
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  const dismissMigrationNotice = async () => {
    try {
      await api.clearMigrationNotice();
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    }
  };

  /* ---------- Backups ---------- */
  const backupNow = async () => {
    setBusy("backup");
    try {
      const info = await api.backupNow();
      showToast({ kind: "success", message: `Backup created: ${info.name}` });
      await loadExtras();
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  const restoreBackup = async (info: BackupInfo) => {
    const confirmed = await askConfirm({
      title: "Restore this backup?",
      message: `Your current tasks and history will be replaced with the contents of:\n${info.name}\n\nA safety backup of your current data is created first, so you can switch back if needed.`,
      confirmLabel: "Restore backup",
    });
    if (!confirmed) return;
    setBusy(`restore-${info.name}`);
    try {
      const result = await api.restoreBackup(info.name);
      await Promise.all([refreshTasks(), refreshSettings(), loadExtras()]);
      showToast({ kind: "success", message: result.message, durationMs: 7000 });
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error), durationMs: 7000 });
    } finally {
      setBusy(null);
    }
  };

  /* ---------- Import / export ---------- */
  const exportTasks = async (format: "json" | "csv") => {
    const ext = format;
    const separator = root.includes("\\") ? "\\" : "/";
    const defaultPath = `${root}${separator}exports${separator}dct-tasks-${stamp()}.${ext}`;
    let picked: string | null = null;
    try {
      picked = await save({
        title: `Export tasks as ${format.toUpperCase()}`,
        defaultPath,
        filters: [{ name: format.toUpperCase(), extensions: [ext] }],
      });
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
      return;
    }
    if (!picked) return;
    let destination = picked;
    if (!/\.(json|csv)$/i.test(destination)) destination = `${destination}.${ext}`;
    const external = !isInside(destination, root);
    if (external) {
      const confirmed = await askConfirm({
        title: "Export outside your data folder?",
        message: `This export will be saved to:\n${destination}\n\nThat location is outside your data folder, so the file will not be included in automatic backups or when you move your data folder. Keep track of it yourself.`,
        confirmLabel: "Export anyway",
      });
      if (!confirmed) return;
    }
    setBusy(`export-${format}`);
    try {
      const result = await api.exportTasks(format, destination);
      showToast({
        kind: "success",
        message:
          result.count === 1
            ? `Exported 1 task to ${result.path}`
            : `Exported ${result.count} tasks to ${result.path}`,
        durationMs: 6000,
      });
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  const importTasks = async (format: "json" | "csv") => {
    let picked: string | string[] | null = null;
    try {
      picked = await open({
        multiple: false,
        title: `Import tasks from ${format.toUpperCase()}`,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
      return;
    }
    const file = Array.isArray(picked) ? picked[0] : picked;
    if (!file) return;
    const confirmed = await askConfirm({
      title: `Import tasks from ${format.toUpperCase()}?`,
      message: `Tasks from\n${file}\nwill be added to your existing list. Nothing is overwritten or deleted.`,
      confirmLabel: "Import",
    });
    if (!confirmed) return;
    setBusy(`import-${format}`);
    try {
      const result = await api.importTasks(file);
      await refreshTasks();
      showToast({
        kind: "success",
        message: `Imported ${result.imported} task${result.imported === 1 ? "" : "s"} from ${file}`,
        durationMs: 6000,
      });
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  /* ---------- Sample data ---------- */
  const loadSample = async () => {
    const confirmed = await askConfirm({
      title: "Load sample data?",
      message:
        "Seven example habits with about four weeks of realistic history, plus a few one-off tasks, will be added and labelled “Sample”. They count toward analytics so you can explore every feature. You can remove them at any time without touching your own tasks.",
      confirmLabel: "Load sample data",
    });
    if (!confirmed) return;
    setBusy("sample-load");
    try {
      const result = await api.loadSampleData();
      await refreshTasks();
      await loadExtras();
      showToast({ kind: "success", message: result.message, durationMs: 6000 });
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  const removeSample = async () => {
    const confirmed = await askConfirm({
      title: "Remove sample data?",
      message: `All ${sampleCount} sample tasks and their history will be deleted. Your own tasks are not affected.`,
      confirmLabel: "Remove sample data",
      danger: true,
    });
    if (!confirmed) return;
    setBusy("sample-remove");
    try {
      const result = await api.removeSampleData();
      await refreshTasks();
      await loadExtras();
      showToast({ kind: "success", message: result.message });
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  const saveFreezeDays = (raw: string) => {
    setFreezeDraft(raw);
    const parsed = Number.parseInt(raw, 10);
    if (Number.isNaN(parsed)) return;
    const clamped = Math.max(0, Math.min(10, parsed));
    if (clamped !== settings.freezeDaysPerMonth) {
      void applySettings({ freezeDaysPerMonth: clamped });
    }
  };

  const reveal = async (kind: "data" | "exports" | "backups" | "logs") => {
    try {
      await api.revealFolder(kind);
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    }
  };

  const hasData = tasks.length > 0;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Settings</h1>
          <p className="page-subtitle">Appearance, data folder, backups, import/export and streak rules.</p>
        </div>
      </div>

      {root.startsWith("\\\\") && <p role="alert">Network share detected. DELETE journaling is active. Use only one computer at a time.</p>}
      <Legacy/>
      <label className="setting-row">Reminder duration
        <select className="input" style={{width:150}} value={settings.toastSeconds} onChange={e=>void patch({toastSeconds:Number(e.target.value)},"duration")}>
          {[5,10,20,30,60,120].map(n=><option key={n} value={n}>{n} seconds</option>)}
        </select>
      </label>
      {migrating ? (
        <Banner kind="info" icon="refresh" title="Moving your data folder">
          Your files were copied and verified. The app is restarting in the new folder — this window will
          close by itself.
        </Banner>
      ) : null}

      {settings.migrationNotice ? (
        <Banner
          kind="danger"
          title="The last data folder move did not finish"
          actions={
            <button type="button" className="btn btn-sm" onClick={() => void dismissMigrationNotice()}>
              Dismiss
            </button>
          }
        >
          {settings.migrationNotice}
        </Banner>
      ) : null}

      {settings.pendingOldFolder ? (
        <Banner
          kind="warning"
          title="Your data was moved — what about the old folder?"
          actions={
            <>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={busy !== null}
                onClick={() => void deleteOldFolder()}
              >
                <Icon name="trash" size={14} />
                Delete old folder
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy !== null}
                onClick={() => void keepOldFolder()}
              >
                Keep it
              </button>
            </>
          }
        >
          <div>
            A copy of your old data still exists at:
            <div className="path-pill" style={{ marginTop: 6 }}>
              {settings.pendingOldFolder}
            </div>
          </div>
          <div>
            Your active data folder is <code>{root}</code>. Deleting the old folder keeps your data in one
            place; choosing “Keep it” just clears this reminder.
          </div>
        </Banner>
      ) : null}

      <div className="settings-layout">
        {/* ---------- Appearance & behaviour ---------- */}
        <section className="card">
          <div className="settings-card-header">
            <span className="header-icon">
              <Icon name="palette" size={16} />
            </span>
            <h2>Appearance &amp; behaviour</h2>
          </div>
          <div className="settings-rows">
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Theme</div>
                <div className="setting-desc">
                  Light is the default look. Dark is a comfortable low-light alternative; System follows
                  your Windows app theme.
                </div>
              </div>
              <div className="setting-control">
                <Segmented
                  ariaLabel="Theme"
                  value={settings.theme}
                  onChange={(value) => void patch({ theme: value }, "theme")}
                  options={[
                    { value: "light", label: "Light" },
                    { value: "dark", label: "Dark" },
                    { value: "system", label: "System" },
                  ]}
                />
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Collapse sidebar</div>
                <div className="setting-desc">Show only icons in the navigation sidebar to save space.</div>
              </div>
              <div className="setting-control">
                <Toggle
                  label="Collapse sidebar"
                  checked={settings.sidebarCollapsed}
                  onChange={(value) => void patch({ sidebarCollapsed: value }, "sidebar")}
                />
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Close to tray</div>
                <div className="setting-desc">
                  Closing the main window keeps the app (and widget) running in the system tray. Use the
                  tray menu to reopen or quit. When off, closing the main window exits the app.
                </div>
              </div>
              <div className="setting-control">
                <Toggle
                  label="Close to tray"
                  checked={settings.closeToTray}
                  onChange={(value) => void patch({ closeToTray: value }, "tray")}
                />
              </div>
            </div>
          </div>
        </section>

        {/* ---------- Data folder ---------- */}
        <section className="card" id="data-folder">
          <div className="settings-card-header">
            <span className="header-icon">
              <Icon name="hard-drive" size={16} />
            </span>
            <h2>Data folder</h2>
          </div>
          <div className="settings-rows">
            <div className="setting-row align-start">
              <div className="setting-text">
                <div className="setting-title">Everything lives in one folder</div>
                <div className="setting-desc">
                  Database, settings, webview profile, backups, exports and logs are all stored here.
                  Nothing is written to Windows user-profile or registry locations.
                </div>
                <div className="path-pill" style={{ marginTop: 8 }}>
                  {root}
                </div>
              </div>
              <div className="setting-control">
                <button type="button" className="btn btn-sm" onClick={() => void reveal("data")}>
                  <Icon name="folder" size={14} />
                  Open folder
                </button>
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Change data folder</div>
                <div className="setting-desc">
                  Copies every file to a new folder, verifies each copy with SHA-256 checksums, switches
                  the app over and restarts. Nothing is left behind silently — you choose whether to
                  delete the old folder afterwards.
                </div>
              </div>
              <div className="setting-control">
                <button
                  type="button"
                  className="btn"
                  disabled={busy !== null || migrating}
                  onClick={() => void changeDataFolder()}
                >
                  <Icon name="folder" size={15} />
                  Change data folder…
                </button>
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Default portable location</div>
                <div className="setting-desc">
                  Where data is kept when you choose “Use default (next to the app)”. Only a tiny{" "}
                  <code>data_location.json</code> file is written next to the executable when you pick a
                  custom folder instead.
                </div>
                <div className="path-pill" style={{ marginTop: 8 }}>
                  {defaultRoot}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ---------- Backups ---------- */}
        <section className="card" id="backups">
          <div className="settings-card-header">
            <span className="header-icon">
              <Icon name="shield" size={16} />
            </span>
            <h2>Backups</h2>
          </div>
          <div className="settings-rows">
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Automatic backups</div>
                <div className="setting-desc">
                  A verified backup is created at startup and once a day while the app is open. The newest
                  14 backups are kept. Backups are complete SQLite databases verified with SHA-256.
                </div>
              </div>
              <div className="setting-control">
                <button type="button" className="btn btn-sm" onClick={() => void reveal("backups")}>
                  <Icon name="folder" size={14} />
                  Open folder
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy !== null}
                  onClick={() => void backupNow()}
                >
                  <Icon name={busy === "backup" ? "refresh" : "shield"} size={14} />
                  {busy === "backup" ? "Backing up…" : "Backup now"}
                </button>
              </div>
            </div>
            <div className="setting-row align-start" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
              {backupsLoading ? (
                <div className="loading-stack" style={{ padding: 16 }}>
                  <span className="spinner" />
                </div>
              ) : backups.length === 0 ? (
                <div className="setting-desc">
                  No backups yet. One will be created automatically, or click “Backup now”.
                </div>
              ) : (
                <div className="backup-list" role="list" aria-label="Available backups">
                  {backups.map((info, index) => (
                    <div className="backup-row" role="listitem" key={info.name}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="backup-name">{info.name}</div>
                        <div className="backup-meta">
                          {formatTimestamp(info.modifiedAt)} · {formatBytes(info.sizeBytes)}
                          {index === 0 ? " · newest" : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy !== null}
                        onClick={() => void restoreBackup(info)}
                      >
                        <Icon name="rotate-ccw" size={13} />
                        {busy === `restore-${info.name}` ? "Restoring…" : "Restore"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="setting-desc">
                Restoring replaces current tasks and history with the backup. A safety backup of your
                current data is created first, and if anything fails the safety copy is restored
                automatically.
              </div>
            </div>
          </div>
        </section>

        {/* ---------- Import / export ---------- */}
        <section className="card" id="import-export">
          <div className="settings-card-header">
            <span className="header-icon">
              <Icon name="download" size={16} />
            </span>
            <h2>Import &amp; export</h2>
          </div>
          <div className="settings-rows">
            <div className="setting-row align-start">
              <div className="setting-text">
                <div className="setting-title">Export your tasks</div>
                <div className="setting-desc">
                  JSON keeps every detail (subtasks, schedules, completion history) and can be imported
                  back into this app. CSV is a flat spreadsheet-friendly copy of the tasks.
                </div>
                <div className="settings-actions-row" style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy !== null}
                    onClick={() => void exportTasks("json")}
                  >
                    <Icon name="download" size={14} />
                    Export JSON…
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy !== null}
                    onClick={() => void exportTasks("csv")}
                  >
                    <Icon name="download" size={14} />
                    Export CSV…
                  </button>
                </div>
                <div className="setting-desc" style={{ marginTop: 8 }}>
                  Exports default to the <code>exports</code> folder inside your data folder. If you
                  choose any other location, you will be warned first: external files are not covered by
                  backups or future folder moves.
                </div>
              </div>
            </div>
            <div className="setting-row align-start">
              <div className="setting-text">
                <div className="setting-title">Import tasks</div>
                <div className="setting-desc">
                  Add tasks from a JSON export or CSV file. Imported tasks are appended to your list;
                  nothing existing is changed. Files can be read from anywhere.
                </div>
                <div className="settings-actions-row" style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy !== null}
                    onClick={() => void importTasks("json")}
                  >
                    <Icon name="upload" size={14} />
                    Import JSON…
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy !== null}
                    onClick={() => void importTasks("csv")}
                  >
                    <Icon name="upload" size={14} />
                    Import CSV…
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ---------- Sample data ---------- */}
        <section className="card" id="sample-data">
          <div className="settings-card-header">
            <span className="header-icon">
              <Icon name="sparkles" size={16} />
            </span>
            <h2>Sample data</h2>
          </div>
          <div className="settings-rows">
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Explore with example habits</div>
                <div className="setting-desc">
                  Loads seven realistic habits (reading, exercise, water, meditation, journaling, language
                  practice and a weekly review) with roughly four weeks of history, plus a few one-off
                  tasks. Everything is marked “Sample” and removing it never touches your own tasks.
                </div>
              </div>
              <div className="setting-control">
                {sampleCount > 0 ? (
                  <>
                    <span className="chip chip-accent">{sampleCount} sample tasks loaded</span>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-soft"
                      disabled={busy !== null}
                      onClick={() => void removeSample()}
                    >
                      <Icon name="trash" size={14} />
                      Remove sample data
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy !== null}
                    onClick={() => void loadSample()}
                  >
                    <Icon name="sparkles" size={14} />
                    Load sample data
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* ---------- Streaks ---------- */}
        <section className="card" id="streaks">
          <div className="settings-card-header">
            <span className="header-icon">
              <Icon name="flame" size={16} />
            </span>
            <h2>Streak rules</h2>
          </div>
          <div className="settings-rows">
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Daily goal</div>
                <div className="setting-desc">
                  How much of a day's scheduled list must be completed for the day to count toward your
                  streak. “Any” counts a day as passed when at least one task is completed. Today never
                  breaks your streak while it is still in progress.
                </div>
              </div>
              <div className="setting-control">
                <Segmented
                  ariaLabel="Daily goal for streaks"
                  value={String(settings.streakThreshold)}
                  onChange={(value) => void patch({ streakThreshold: Number(value) }, "threshold")}
                  options={[
                    { value: "0", label: "Any", title: "At least one task completed" },
                    { value: "50", label: "50%", title: "Half of the day's tasks" },
                    { value: "75", label: "75%", title: "Three quarters of the day's tasks" },
                    { value: "100", label: "100%", title: "Every task scheduled for the day" },
                  ]}
                />
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Days with no tasks break the streak</div>
                <div className="setting-desc">
                  When on, a day with nothing scheduled is treated as a miss. When off (default), empty
                  days are neutral: they neither extend nor break your streak.
                </div>
              </div>
              <div className="setting-control">
                <Toggle
                  label="Days with no tasks break the streak"
                  checked={settings.zeroTaskDayBreaks}
                  onChange={(value) => void patch({ zeroTaskDayBreaks: value }, "zero-days")}
                />
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Freeze days per month</div>
                <div className="setting-desc">
                  Missed days you can protect each calendar month without breaking the streak. Freeze
                  days are used automatically for the earliest misses in a month, up to this limit. Set to
                  0 to disable.
                </div>
              </div>
              <div className="setting-control">
                <label className="sr-only" htmlFor="freeze-days">
                  Freeze days per month
                </label>
                <input
                  id="freeze-days"
                  type="number"
                  className="input input-sm"
                  style={{ width: 76 }}
                  min={0}
                  max={10}
                  value={freezeDraft}
                  onChange={(event) => saveFreezeDays(event.target.value)}
                  onBlur={() => setFreezeDraft(String(settings.freezeDaysPerMonth))}
                />
              </div>
            </div>
          </div>
        </section>

        {/* ---------- Widget ---------- */}
        <section className="card" id="widget">
          <div className="settings-card-header">
            <span className="header-icon">
              <Icon name="grid" size={16} />
            </span>
            <h2>Floating widget</h2>
          </div>
          <div className="settings-rows">
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Show widget</div>
                <div className="setting-desc">
                  A frameless always-on-top-friendly card with today's streak, ring and list. You can
                  check tasks, quick-add, drag it by its header and switch it to a compact 160×80 mini
                  strip. Closing the widget only hides it.
                </div>
              </div>
              <div className="setting-control">
                <Toggle
                  label="Show widget"
                  checked={settings.widget.visible}
                  onChange={(value) => void patch({ widgetVisible: value }, "widget-visible")}
                />
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-text">
                  <div className="setting-title">Black cat companion</div>
                  <div className="setting-desc">
                    Pet the cat with a click or finish a task to see it celebrate. Mini mode keeps
                    the cat and your progress on the desktop.
                  </div>
                </div>
                <div className="setting-control">
                  <Toggle
                    label="Black cat companion"
                    checked={settings.widget.cat}
                    onChange={(value) => void patch({ widgetCat: value }, "widget-cat")}
                  />
                </div>
              </div>
              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-title">JARVIS companion</div>
                  <div className="setting-desc">
                    Replace the cat or classic view with a rotating amber sphere. Click it for
                    today’s count. The mic listens once for up to 7 seconds using Windows
                    English (US) speech recognition. Try “status report”, “open tracker”,
                    “mini mode”, “mute voice” or “unmute voice”.
                  </div>
                </div>
                <div className="setting-control">
                  <Toggle label="JARVIS companion" checked={settings.widget.jarvis}
                    onChange={(value) => void patch({ widgetJarvis: value }, "widget-jarvis")} />
                </div>
              </div>
              {settings.widget.jarvis && <>
                <div className="setting-row">
                  <div className="setting-text">
                    <div className="setting-title">Spoken updates</div>
                    <div className="setting-desc">Hear a British assistant report today’s remaining tasks after each completion. Works offline while the widget is visible.</div>
                  </div>
                  <div className="setting-control">
                    <Toggle label="Spoken updates" checked={settings.widget.voice}
                      onChange={(value) => void patch({ widgetVoice: value }, "widget-voice")} />
                  </div>
                </div>
                <div className="setting-row">
                  <div className="setting-text">
                    <div className="setting-title">Four-hour reminder</div>
                    <div className="setting-desc">With spoken updates on, hear one reminder after four hours without a completion if tasks are still due today.</div>
                  </div>
                  <div className="setting-control">
                    <Toggle label="Four-hour reminder" checked={settings.widget.inactivity}
                      onChange={(value) => void patch({ widgetInactivity: value }, "widget-inactivity")} />
                  </div>
                </div>
              </>}
              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-title">Pin on top of other windows</div>
                <div className="setting-desc">Keeps the widget above normal windows. Applies instantly.</div>
              </div>
              <div className="setting-control">
                <Toggle
                  label="Pin widget on top"
                  checked={settings.widget.pinned}
                  onChange={(value) => void patch({ widgetPinned: value }, "widget-pinned")}
                />
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Hide from taskbar</div>
                <div className="setting-desc">
                  Keeps the widget out of the Windows taskbar and Alt+Tab. Applies instantly.
                </div>
              </div>
              <div className="setting-control">
                <Toggle
                  label="Hide widget from taskbar"
                  checked={settings.widget.skipTaskbar}
                  onChange={(value) => void patch({ widgetSkipTaskbar: value }, "widget-skip")}
                />
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Transparent rounded background</div>
                <div className="setting-desc">
                  Switch between a translucent and solid card immediately.
                </div>
              </div>
              <div className="setting-control">
                <Toggle
                  label="Transparent widget background"
                  checked={settings.widget.transparent}
                  onChange={(value) => void patch({ widgetTransparent: value }, "widget-transparent")}
                />

              </div>
            </div>
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Snap corner</div>
                <div className="setting-desc">
                  Free positioning snaps to the nearest screen edge or corner when dragged within 24
                  pixels. Choose a corner to keep the widget anchored there every time it moves or
                  resizes, across all monitors.
                </div>
              </div>
              <div className="setting-control">
                <select
                  className="select select-sm"
                  style={{ width: 250 }}
                  aria-label="Widget snap corner"
                  value={settings.widget.snapCorner ?? "none"}
                  onChange={(event) => void patch({ widgetSnapCorner: event.target.value }, "widget-snap")}
                >
                  {SNAP_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </section>

        {/* ---------- Shortcuts & syntax ---------- */}
        <section className="card" id="shortcuts">
          <div className="settings-card-header">
            <span className="header-icon">
              <Icon name="clock" size={16} />
            </span>
            <h2>Keyboard shortcuts &amp; quick add</h2>
          </div>
          <div className="settings-rows">
            <div className="kbd-grid">
              <div className="kbd-row">
                <span>New task</span>
                <span className="kbd-keys">
                  <kbd>N</kbd>
                </span>
              </div>
              <div className="kbd-row">
                <span>Focus quick add / search</span>
                <span className="kbd-keys">
                  <kbd>/</kbd>
                </span>
              </div>
              <div className="kbd-row">
                <span>Toggle selected task's checkbox</span>
                <span className="kbd-keys">
                  <kbd>Space</kbd>
                </span>
              </div>
              <div className="kbd-row">
                <span>Undo last delete (8 seconds)</span>
                <span className="kbd-keys">
                  <kbd>Ctrl</kbd>
                  <kbd>Z</kbd>
                </span>
              </div>
              <div className="kbd-row">
                <span>Open Settings</span>
                <span className="kbd-keys">
                  <kbd>Ctrl</kbd>
                  <kbd>,</kbd>
                </span>
              </div>
              <div className="kbd-row">
                <span>Show this shortcut list</span>
                <span className="kbd-keys">
                  <kbd>?</kbd>
                </span>
              </div>
              <div className="kbd-row">
                <span>Close dialog / cancel editing</span>
                <span className="kbd-keys">
                  <kbd>Esc</kbd>
                </span>
              </div>
              <div className="kbd-row">
                <span>Save task in editor</span>
                <span className="kbd-keys">
                  <kbd>Ctrl</kbd>
                  <kbd>Enter</kbd>
                </span>
              </div>
            </div>
            <div className="section-label" style={{ marginTop: 16 }}>
              Quick add syntax
            </div>
            <div className="template-grid">
              <div className="template-item">
                <code>Submit essay tomorrow !high #study</code>
                <span>Due tomorrow, high priority, category “study”.</span>
              </div>
              <div className="template-item">
                <code>Read 20 pages every day #reading</code>
                <span>A daily habit that starts today.</span>
              </div>
              <div className="template-item">
                <code>Gym every mon,wed,fri !medium</code>
                <span>Repeats on specific weekdays.</span>
              </div>
              <div className="template-item">
                <code>Water plants every 3 days</code>
                <span>Repeats on a custom interval.</span>
              </div>
              <div className="template-item">
                <code>Pay rent every month #finance</code>
                <span>Monthly on the same day of the month as today.</span>
              </div>
              <div className="template-item">
                <code>Stand-up every weekday at 9:30am</code>
                <span>Weekdays with a time. Also try “today”, “yesterday”, 2026-12-31 and !low.</span>
              </div>
            </div>
          </div>
        </section>

        {/* ---------- About ---------- */}
        <section className="card" id="about">
          <div className="settings-card-header">
            <span className="header-icon">
              <Icon name="info" size={16} />
            </span>
            <h2>About &amp; logs</h2>
          </div>
          <div className="settings-rows">
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Daily Consistency Tracker 1.0.0</div>
                <div className="setting-desc">
                  Portable, offline, single-folder tracker. No account, no telemetry, no network requests
                  at runtime. Today is {todayISO()}. Your task list currently holds {tasks.length} item
                  {tasks.length === 1 ? "" : "s"}
                  {hasData ? "" : " — add one from Today or load sample data above"}.
                </div>
              </div>
              <div className="setting-control">
                <button type="button" className="btn btn-sm" onClick={() => void reveal("exports")}>
                  <Icon name="folder" size={14} />
                  Exports
                </button>
                <button type="button" className="btn btn-sm" onClick={() => void reveal("logs")}>
                  <Icon name="folder" size={14} />
                  Logs
                </button>
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-text">
                <div className="setting-title">Data safety</div>
                <div className="setting-desc">
                  SQLite runs in WAL mode with foreign keys enforced and an integrity check at every
                  start. Schema changes are additive and versioned. Settings are written atomically via a
                  temp file and rename. The app never silently creates a new database where your old one
                  is missing — you get Retry, Choose another folder, or restore from backup.
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
