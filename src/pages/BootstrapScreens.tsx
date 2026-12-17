import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Icon, FlameIcon } from "../components/icons";
import { api, errorMessage } from "../lib/api";
import { formatBytes, formatTimestamp } from "../lib/dates";
import type { BackupInfo } from "../lib/types";
import { useApp } from "../state/context";

function RestartOverlay({ message }: { message: string }) {
  return (
    <div className="modal-backdrop" role="alertdialog" aria-live="assertive" aria-label="Restarting">
      <div className="modal modal-sm" style={{ padding: "28px 26px", alignItems: "center", textAlign: "center" }}>
        <span className="spinner spinner-lg" />
        <h2 style={{ fontSize: 17 }}>{message}</h2>
        <p style={{ color: "var(--text-muted)", fontSize: 13.5 }}>
          The app is reopening with your data folder. This window may close and reappear on its own.
        </p>
      </div>
    </div>
  );
}

/** Shared helper: pick a folder with the native dialog, return null when cancelled. */
async function pickFolder(title: string): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, title });
  if (Array.isArray(picked)) return picked[0] ?? null;
  return picked ?? null;
}

/* ================= First run ================= */
export function SetupScreen({ defaultRoot }: { defaultRoot: string }) {
  const { refreshBootstrap, askConfirm, showToast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState<string | null>(null);

  const applyDefault = async () => {
    setError(null);
    setBusy("default");
    try {
      const result = await api.initializeDataFolder(null, true);
      if (result.relaunchRequired) {
        setRestarting("Switching to the default data folder…");
        return;
      }
      await refreshBootstrap();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const chooseFolder = async () => {
    setError(null);
    let target: string | null = null;
    try {
      target = await pickFolder("Choose where to keep all app data");
    } catch (err) {
      setError(errorMessage(err));
      return;
    }
    if (!target) return;
    setBusy("choose");
    try {
      // Inspect the chosen folder: does it already hold a tracker database?
      const normalizedTarget = target.replace(/[\\/]+$/, "").toLowerCase();
      const normalizedDefault = defaultRoot.replace(/[\\/]+$/, "").toLowerCase();
      const isDefault = normalizedTarget === normalizedDefault;
      if (isDefault) {
        await applyDefault();
        return;
      }
      const confirmed = await askConfirm({
        title: "Keep all app data in this folder?",
        message: (target.startsWith("\\\\") ? "Network share. DELETE journaling will be used. Open on only one computer at a time. " : "") + `Daily Consistency Tracker will store its database, settings, backups, exports, logs and webview profile in:\n${target}\n\nIf this folder already contains tracker data (app.db), it will be opened as-is. Otherwise a new, empty tracker is created there. A tiny data_location.json file next to the app records this choice.`,
        confirmLabel: "Use this folder",
      });
      if (!confirmed) return;
      const result = await api.initializeDataFolder(target, false);
      if (result.relaunchRequired) {
        setRestarting("Opening your data folder…");
      } else {
        await refreshBootstrap();
      }
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      showToast({ kind: "error", message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="onboard">
      <div className="onboard-card">
        <div className="onboard-logo">
          <FlameIcon size={28} />
        </div>
        <h1>Choose where to keep all app data</h1>
        <p className="onboard-lead">
          Daily Consistency Tracker is fully portable. Your tasks, history, settings, backups and
          everything else live in one folder that you control — nothing is scattered across Windows.
        </p>

        <ul className="onboard-list">
          <li>
            <Icon name="hard-drive" size={16} />
            <span>
              <strong>One folder</strong> holds the database, backups, exports, logs and webview profile.
            </span>
          </li>
          <li>
            <Icon name="shield" size={16} />
            <span>
              <strong>Private by design</strong> — no account, no cloud, no network requests.
            </span>
          </li>
          <li>
            <Icon name="folder" size={16} />
            <span>
              <strong>Pick any drive</strong> — a USB stick, a synced folder, or next to the app itself.
            </span>
          </li>
          <li>
            <Icon name="refresh" size={16} />
            <span>
              <strong>Move any time</strong> from Settings, with checksum verification and a clean switch.
            </span>
          </li>
        </ul>

        <div className="onboard-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy !== null || restarting !== null}
            onClick={() => void chooseFolder()}
          >
            <Icon name="folder" size={17} />
            {busy === "choose" ? "Preparing folder…" : "Choose folder…"}
          </button>
          <div className="onboard-or">or</div>
          <button
            type="button"
            className="btn"
            disabled={busy !== null || restarting !== null}
            onClick={() => void applyDefault()}
          >
            <Icon name="hard-drive" size={17} />
            {busy === "default" ? "Preparing…" : "Use default (next to the app)"}
          </button>
        </div>

        <div className="onboard-path-box" style={{ marginTop: 16, marginBottom: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--text-muted)", marginBottom: 3 }}>
            Default location
          </div>
          {defaultRoot}
        </div>

        {error ? (
          <div className="onboard-error">
            <div className="banner banner-danger" role="alert">
              <span className="banner-icon">
                <Icon name="alert" size={18} />
              </span>
              <div className="banner-content">{error}</div>
            </div>
          </div>
        ) : null}

        <p className="onboard-note">
          Tip for a zero-footprint setup: place the executable inside a folder you own and choose that
          same folder — no pointer file is needed at all. If you choose a different folder, only a tiny{" "}
          <code>data_location.json</code> is kept next to the app so it can find your data next time.
        </p>
      </div>
      {restarting ? <RestartOverlay message={restarting} /> : null}
    </div>
  );
}

/* ================= Missing folder ================= */
export function MissingScreen({
  configuredRoot,
  source,
  reason,
  defaultRoot,
}: {
  configuredRoot: string;
  source: string;
  reason: string;
  defaultRoot: string;
}) {
  const { refreshBootstrap, askConfirm, showToast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [restarting, setRestarting] = useState<string | null>(null);

  const retry = async () => {
    setError(null);
    setInfo(null);
    setBusy("retry");
    try {
      const result = await api.retryDataRoot();
      if (result.found) {
        setRestarting("Data folder found — reopening…");
      } else {
        setInfo(result.message ?? "The data folder is still not available.");
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const chooseAnother = async () => {
    setError(null);
    setInfo(null);
    let target: string | null = null;
    try {
      target = await pickFolder("Choose where to keep all app data");
    } catch (err) {
      setError(errorMessage(err));
      return;
    }
    if (!target) return;
    const confirmed = await askConfirm({
      title: "Use this folder as your data folder?",
      message: `Daily Consistency Tracker will look for its data in:\n${target}\n\nIf this folder contains an existing tracker database (app.db), it will be opened as-is. Otherwise a brand-new, empty tracker is created there — your previous data folder is not modified.`,
      confirmLabel: "Use this folder",
    });
    if (!confirmed) return;
    setBusy("choose");
    try {
      const result = await api.initializeDataFolder(target, false);
      if (result.relaunchRequired) {
        setRestarting("Switching to the chosen folder…");
      } else {
        await refreshBootstrap();
      }
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      showToast({ kind: "error", message });
    } finally {
      setBusy(null);
    }
  };

  const applyDefault = async () => {
    setError(null);
    setInfo(null);
    setBusy("default");
    try {
      const result = await api.initializeDataFolder(null, true);
      if (result.relaunchRequired) {
        setRestarting("Switching to the default folder…");
      } else {
        await refreshBootstrap();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const sourceLabel: Record<string, string> = {
    cli: "the --data-dir argument",
    env: "the DCT_DATA_DIR environment variable",
    "location-file": "data_location.json next to the app",
    default: "the default location next to the app",
  };

  return (
    <div className="onboard">
      <div className="onboard-card">
        <div className="onboard-logo" style={{ background: "linear-gradient(135deg, #f59e0b, #d97706)", boxShadow: "0 8px 20px rgba(217, 119, 6, 0.3)" }}>
          <Icon name="folder" size={26} />
        </div>
        <h1>Your data folder can't be found</h1>
        <p className="onboard-lead">
          The folder configured via {sourceLabel[source] ?? source} is missing, so the app stopped here
          instead of quietly starting over with an empty database. Your data may simply be on a drive
          that isn't connected yet.
        </p>

        <div className="onboard-path-box">
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--text-muted)", marginBottom: 3 }}>
            Configured data folder
          </div>
          {configuredRoot}
        </div>

        <div className="banner banner-warning" style={{ marginBottom: 16 }}>
          <span className="banner-icon">
            <Icon name="warning" size={18} />
          </span>
          <div className="banner-content">
            <div>{reason}</div>
          </div>
        </div>

        {info ? (
          <div className="banner banner-info" style={{ marginBottom: 16 }} role="status">
            <span className="banner-icon">
              <Icon name="info" size={18} />
            </span>
            <div className="banner-content">{info}</div>
          </div>
        ) : null}
        {error ? (
          <div className="banner banner-danger" style={{ marginBottom: 16 }} role="alert">
            <span className="banner-icon">
              <Icon name="alert" size={18} />
            </span>
            <div className="banner-content">{error}</div>
          </div>
        ) : null}

        <div className="onboard-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy !== null || restarting !== null}
            onClick={() => void retry()}
          >
            <Icon name="refresh" size={16} />
            {busy === "retry" ? "Checking…" : "Retry"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy !== null || restarting !== null}
            onClick={() => void chooseAnother()}
          >
            <Icon name="folder" size={16} />
            {busy === "choose" ? "Preparing folder…" : "Choose another folder…"}
          </button>
        </div>

        <p className="onboard-note">
          Reconnect the drive or restore the folder, then press Retry. If you pick a different folder
          that already holds tracker data, it will be opened instead. Prefer to start fresh next to the
          app?{" "}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ height: "auto", padding: "2px 6px", display: "inline-flex" }}
            disabled={busy !== null || restarting !== null}
            onClick={() => void applyDefault()}
          >
            Use default ({defaultRoot})
          </button>
        </p>
      </div>
      {restarting ? <RestartOverlay message={restarting} /> : null}
    </div>
  );
}

/* ================= Corrupt database ================= */
export function CorruptScreen({
  dataRoot,
  detail,
  backups,
}: {
  dataRoot: string;
  detail: string;
  backups: BackupInfo[];
}) {
  const { refreshBootstrap, askConfirm, showToast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState<string | null>(null);

  const recover = async (info: BackupInfo) => {
    setError(null);
    const confirmed = await askConfirm({
      title: "Recover from this backup?",
      message: `Your damaged database will be moved aside into the backups folder (nothing is thrown away), and this verified backup will be restored in its place:\n\n${info.name}\n${formatTimestamp(info.modifiedAt)} · ${formatBytes(info.sizeBytes)}\n\nThe app will then reopen with the recovered data.`,
      confirmLabel: "Recover from backup",
    });
    if (!confirmed) return;
    setBusy(info.name);
    try {
      await api.recoverFromBackup(info.name);
      setRestarting("Backup verified — reopening your tracker…");
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      showToast({ kind: "error", message });
    } finally {
      setBusy(null);
    }
  };

  const startFresh = async () => {
    setError(null);
    const confirmed = await askConfirm({
      title: "Start with a fresh database?",
      message: `The damaged database file will be moved into the backups folder as a “corrupt-…” copy so it can be inspected later, and a new empty database will be created.\n\nThis does not delete your backups. If you want your old tasks back, recover from a backup instead.`,
      confirmLabel: "Start fresh",
      danger: true,
    });
    if (!confirmed) return;
    setBusy("fresh");
    try {
      await api.resetCorruptDatabase();
      setRestarting("Preparing a fresh database…");
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      showToast({ kind: "error", message });
    } finally {
      setBusy(null);
    }
  };

  const retry = async () => {
    // Re-read bootstrap in case the file was replaced externally.
    await refreshBootstrap();
  };

  return (
    <div className="onboard">
      <div className="onboard-card">
        <div className="onboard-logo" style={{ background: "linear-gradient(135deg, #ef4444, #b91c1c)", boxShadow: "0 8px 20px rgba(185, 28, 28, 0.3)" }}>
          <Icon name="alert" size={26} />
        </div>
        <h1>Your database needs attention</h1>
        <p className="onboard-lead">
          The tracker database in your data folder could not be opened or failed its integrity check.
          Nothing has been changed yet — choose how you would like to proceed.
        </p>

        <div className="onboard-path-box">
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--text-muted)", marginBottom: 3 }}>
            Data folder
          </div>
          {dataRoot}
        </div>

        <div className="banner banner-danger" style={{ marginBottom: 16 }} role="alert">
          <span className="banner-icon">
            <Icon name="alert" size={18} />
          </span>
          <div className="banner-content">
            <div className="banner-title">What the app reported</div>
            <div style={{ wordBreak: "break-word" }}>{detail}</div>
          </div>
        </div>

        {error ? (
          <div className="banner banner-danger" style={{ marginBottom: 16 }} role="alert">
            <span className="banner-icon">
              <Icon name="alert" size={18} />
            </span>
            <div className="banner-content">{error}</div>
          </div>
        ) : null}

        <div className="section-label">Recover from a backup</div>
        {backups.length === 0 ? (
          <p className="field-hint" style={{ marginBottom: 10 }}>
            No verified backups were found in <code>backups/</code> inside your data folder. You can copy a
            previous <code>app.db</code> there manually and press “Check again”, or start fresh below.
          </p>
        ) : (
          <div className="backup-pick-list" style={{ marginBottom: 14 }}>
            {backups.map((info) => (
              <button
                key={info.name}
                type="button"
                className="backup-pick-item"
                disabled={busy !== null || restarting !== null}
                onClick={() => void recover(info)}
              >
                <span style={{ minWidth: 0 }}>
                  <span className="backup-name" style={{ display: "block" }}>
                    {info.name}
                  </span>
                  <span className="backup-meta">
                    {formatTimestamp(info.modifiedAt)} · {formatBytes(info.sizeBytes)}
                  </span>
                </span>
                <span className="btn btn-sm btn-primary" style={{ pointerEvents: "none" }}>
                  {busy === info.name ? "Recovering…" : "Recover"}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="onboard-actions">
          <button
            type="button"
            className="btn"
            disabled={busy !== null || restarting !== null}
            onClick={() => void retry()}
          >
            <Icon name="refresh" size={16} />
            Check again
          </button>
          <button
            type="button"
            className="btn btn-danger-soft"
            disabled={busy !== null || restarting !== null}
            onClick={() => void startFresh()}
          >
            <Icon name="database" size={16} />
            {busy === "fresh" ? "Preparing…" : "Move damaged file aside and start fresh"}
          </button>
        </div>

        <p className="onboard-note">
          Recovering verifies the backup's SHA-256 checksum before restoring it. Starting fresh never
          deletes the damaged file — it is moved into <code>backups/</code> first, and your existing
          backups stay available in Settings.
        </p>
      </div>
      {restarting ? <RestartOverlay message={restarting} /> : null}
    </div>
  );
}
