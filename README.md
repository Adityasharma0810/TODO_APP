# Daily Consistency Tracker

Plan today’s tasks, build recurring habits, and track your streaks on Windows. Keep a checklist on your desktop, switch to an animated black kitten, or let JARVIS read out what’s left. The app runs offline and saves your data in a folder you choose.

## Download for Windows

**Windows 10 or 11, x64** · [WebView2 required](#webview2-runtime) · [Release history](https://github.com/Adityasharma0810/TODO_APP/releases)

The [Windows preview](https://github.com/Adityasharma0810/TODO_APP/releases/tag/windows-preview) includes all three widgets. GitHub Actions updates these downloads after a successful build of `main`.

| Download | Best for |
| --- | --- |
| [Portable EXE](https://github.com/Adityasharma0810/TODO_APP/releases/download/windows-preview/daily-consistency-tracker.exe) | Run directly from a writable folder. Choose **Use default (next to the app)** to keep your data in `DCT_Data` beside the EXE. |
| [Windows installer](https://github.com/Adityasharma0810/TODO_APP/releases/download/windows-preview/Daily.Consistency.Tracker_1.0.0_x64-setup.exe) | Install for your Windows account with a Start Menu shortcut and uninstaller. Choose a separate folder for your data. |

To verify a download, compare the output of `Get-FileHash .\daily-consistency-tracker.exe -Algorithm SHA256` with the matching entry in [SHA256SUMS.txt](https://github.com/Adityasharma0810/TODO_APP/releases/download/windows-preview/SHA256SUMS.txt). For the installer, substitute its filename.

[Quickstart](QUICKSTART.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [Security and privacy](docs/SECURITY.md) · [Code signing](docs/SIGNING.md)

## Choose your widget

| Classic | Black cat | JARVIS |
| :---: | :---: | :---: |
| ![Classic checklist with one of four tasks complete](docs/screenshots/widget-classic.png) | ![Black kitten perched above the same checklist](docs/screenshots/widget-kitten.png) | ![Amber JARVIS sphere reporting three tasks left](docs/screenshots/jarvis-speaking.png) |
| See your streak and daily progress. | Click the kitten or check off a task to see it react. | Click the sphere for a spoken status report. |

Use the **paw** or **orbit** in the widget header, or go to **Settings → Floating widget**. Select the active companion again to return to Classic.

[Watch the JARVIS demo with sound (8 seconds, MP4)](docs/jarvis-demo.mp4) · [Voice commands and four-hour reminders](#jarvis-voice-controls)

---

## Table of contents

1. [Highlights](#highlights)
2. [Your data folder (portability contract)](#your-data-folder-portability-contract)
3. [First run, missing folder and corruption recovery](#first-run-missing-folder-and-corruption-recovery)
4. [Moving the data folder safely](#moving-the-data-folder-safely)
5. [Backups, restore and logs](#backups-restore-and-logs)
6. [Using the app](#using-the-app)
7. [Streaks and analytics rules](#streaks-and-analytics-rules)
8. [Widget](#widget) · [JARVIS voice controls](#jarvis-voice-controls) · [Tray and single instance](#tray-and-single-instance)
9. [Import / export formats](#import--export-formats)
10. [Keyboard shortcuts](#keyboard-shortcuts)
11. [Building from source](#building-from-source) · [Offline companion development](#offline-companion-development)
12. [WebView2 runtime](#webview2-runtime) · [Reminders and importing history](#reminders-and-importing-history)
13. [Tests and verification scripts](#tests-and-verification-scripts)
14. [CI workflow](#ci-workflow)
15. [Project structure](#project-structure)
16. [Security and privacy design](#security-and-privacy-design)
17. [Known limitations and decisions](#known-limitations-and-decisions)

---

## Highlights

- **Tasks with everything you expect**: title, notes, category, priority, due date + time, reminder time,
  subtasks, timestamps and a recurrence rule (daily, weekdays, specific weekdays, every N days, monthly)
  with per-occurrence completion history.
- **Views**: Today, Upcoming, Overdue, All, Completed, per-category, with search, priority/category filters,
  sortable-and-draggable ordering, multi-select bulk complete/move/delete, and an 8-second Undo (toast or
  `Ctrl+Z`).
- **Quick add** that understands natural phrases like `tomorrow`, `!high`, `#study`, `every day`,
  `at 17:00`, `every mon,wed,fri`, `every 3 days`.
- **Analytics computed in Rust**: current/longest streak with date range, today ring, completion rates
  (7/30/90/all), yearly heatmap with hover details, weekly/monthly charts, 7-day rolling trend, best/worst
  weekday, best time of day, sortable per-habit table, category donut, perfect days, total completions,
  average per day and milestone badges (7/30/100/365 days) with a celebration animation. A date-range
  picker (7/30/90/365 days, All, Custom) applies to every chart.
- **Habit-friendly streak engine**: configurable daily threshold (100 % / 75 % / 50 % / any = 1 task),
  configurable zero-task day handling, and N freeze days per month, with a documented, unit-tested
  definition (see [Streaks and analytics rules](#streaks-and-analytics-rules)).
- **Desktop widget** in a second frameless transparent window: date, streak flame, today ring, today's
  checklist with working checkboxes, quick add, pin toggle, mini mode (160×80), drag by header,
  multi-monitor aware corner snapping and persisted position/size/mode.
- **Polished light theme by default** (`#FAFAF7` background, white cards, indigo accent), a dark theme and
  a "System" option, collapsible sidebar, responsive layout down to 900 px, 150 ms transitions and
  `prefers-reduced-motion` support.
- **Data safety**: versioned additive migrations, startup + daily automatic backups (newest 14 kept),
  manual Backup now / Restore from backup, atomic settings writes, WAL journal, foreign keys and an
  integrity check on every open, plus missing-folder protection.
- **Zero-friction demo**: load or remove realistic sample data from Settings.

---

## Your data folder (portability contract)

The **data root** is chosen in this order of priority:

1. `--data-dir <path>` (or `--data-dir=<path>`) on the command line
2. `DCT_DATA_DIR` environment variable
3. `data_location.json` next to the executable (only when the folder exists and contains `app.db`)
4. `DCT_Data` next to the executable

Everything the app creates lives inside the data root:

```
<data root>/
  app.db                  SQLite database (WAL mode; may have -wal / -shm companion files while running)
  webview/                WebView2 user-data folder for every window (main + widget)
  backups/                dct-backup-<timestamp>.db (automatic startup + daily, and "Backup now")
  exports/                default destination for JSON / CSV exports
  logs/                   custom rotating logger: dct.log, 5 files x 1 MB
  settings.json           all settings (written atomically via temp file + rename)
  tmp/                    scratch space, cleaned on exit
```

Beside the executable, the only file the app will ever write is the tiny bootstrap pointer
`data_location.json`:

```json
{ "data_root": "D:\\My Drive\\DCT_Data" }
```

### Strictly portable / zero-footprint usage

- **True portable default**: put `daily-consistency-tracker.exe` in a writable folder (USB stick, synced
  folder, etc.). On first run click **Use default (next to the app)** – the data root becomes
  `DCT_Data/` beside the exe. Nothing is written anywhere else.
- **Reopen the portable app** by running the same EXE. Keep `data_location.json` beside it if you
  chose a custom data folder, even when that folder contains the EXE itself. If the EXE is missing,
  [restore the launcher and shortcuts](docs/TROUBLESHOOTING.md#restore-the-portable-launcher).
- **Explicit folder**: pass `--data-dir D:\\SomeFolder` or set `DCT_DATA_DIR`; the app remembers nothing
  beside the exe and uses the folder directly. Shortcuts can embed this argument.

The app never imports Tauri's or the OS's AppData/config/log directory helpers, never uses `localStorage`,
`sessionStorage`, IndexedDB or cookies, and never makes network requests. These rules are enforced by
`scripts/check-forbidden-apis.ps1` in CI and by `scripts/verify-portable.ps1`, which runs the real release
exe and asserts that nothing appears in `%APPDATA%`, `%LOCALAPPDATA%` or `HKCU\\Software` under the app's
names.

---

## First run, missing folder and corruption recovery

- **First run (setup screen)** – "Choose where to keep all app data" with a folder picker
  (**Choose folder…**), a **Use default (next to the app)** button, and an explanation of what will be
  stored. Picking a new folder creates the layout, writes `data_location.json`, and relaunches the app.
- **Missing data folder** – if `data_location.json`, `--data-dir` or `DCT_DATA_DIR` points at a folder
  that does not exist (or no longer contains `app.db`), the app shows a **Data folder not found** screen
  with the configured path, where it came from and why it failed. It offers **Retry**, **Choose another
  folder…** and **Use default (next to the app)**. It **never silently creates a fresh database** in
  that situation. (A root supplied through `--data-dir` or `DCT_DATA_DIR` is treated as an explicit
  request and may be created if it does not exist yet.)
- **Corrupt database** – if the SQLite integrity check fails, a **recovery screen** lists the available
  backups and lets you **Restore from backup**, **Start with an empty database** (the corrupt file is
  kept aside as a `.corrupt-*` copy for inspection), or **Choose another folder…**. Nothing is deleted.
- Setup and missing-folder screens use an incognito WebView with a temporary `.dct-setup-<uuid>` directory beside the executable. Cleanup runs at exit and on the next launch. A corrupt database uses its existing profile.

---

## Moving the data folder safely

**Settings → Data folder → Change data folder…**

1. Pick the new folder (it must be outside the current data root; it must be new or empty).
2. The app checkpoints the WAL, closes its windows, copies everything except `webview/`, the transient `tmp/` folder
   and live database side files, and verifies **SHA-256 checksums of every copied file**.
3. Only after verification succeeds is `data_location.json` rewritten (the last step) and the app
   relaunched on the new folder.
4. If anything fails, the partial target copy is removed, a notice is stored in the old folder's
   settings, and the app relaunches on the old folder untouched.
5. After a successful move, Settings shows a banner to **delete the old folder** or **keep it**. Deleting
   refuses to touch a folder that contains the active data root; when the exe itself lives inside the old
   folder, only the known app data entries are removed and the exe plus `data_location.json` stay.

Nothing is silently left behind: either the old folder is kept with an explicit banner until you decide,
or it is deleted on request.

---

## Backups, restore and logs

- **Automatic backups**: taken on the first launch of each day into `backups/` using SQLite's online
  backup API, so they are consistent even with WAL enabled. The newest **14** backups are kept.
- **Backup now** in Settings creates an immediate backup.
- **Restore from backup** first takes a safety backup of the current database, then restores using the
  SQLite backup API into the live connection, re-applies migrations, runs an integrity check and rolls
  back to the safety backup if anything fails. No restart is required.
- **Logs**: `logs/dct.log` plus up to four rotated files (`dct.log.1` … `dct.log.4`), each capped at 1 MB.
  The log folder can be opened from Settings → About.
- **Settings**: `settings.json` is written atomically (write temp file, fsync, rename) so a crash never
  leaves a half-written file. Unknown fields are ignored and invalid values are normalised on load.

---

## Using the app

### Tasks

- **Create / edit** with the New task button, the `N` shortcut, or the quick-add bar. The editor supports
  title (required), notes, category, priority (low/medium/high), due date, due time, reminder date-time,
  subtasks and recurrence.
- **Recurrence kinds**: none, every day, weekdays (Mon–Fri), specific days of the week, every N days
  (starting from a start date) and monthly (same day of month, clamped to the last day of shorter
  months). Recurring habits keep a per-occurrence completion list, so history is never overwritten.
- **Views** (sidebar): Today, Upcoming (next 7 days), Overdue, All tasks, Completed and one entry per
  category. Categories are created simply by typing them in the editor or with `#category` in quick add.
  The category page lets you rename or remove a category across all tasks.
- **Search and filters**: every list view has text search plus priority and category filters.
- **Drag to reorder**: grab the drag handle on a task row and drop it where you want it. The new global
  order is saved through `reorder_tasks`.
- **Multi-select**: click **Select** to enter selection mode, tick tasks, then complete, move to a
  category/date, or delete them in bulk.
- **Undo**: deleting tasks shows a toast with **Undo** for 8 seconds; `Ctrl+Z` performs the same undo as
  long as the toast window is open.
- **Validation and confirmation**: empty titles are rejected inline, and destructive actions (bulk delete,
  deleting a category, removing sample data, restoring a backup) ask for confirmation.
- **Empty states**: every view explains what belongs there and offers the relevant next step.

### Quick add

Type into the bar at the top of Today (or the widget, or press `/` anywhere) and press Enter:

| Phrase | Effect |
| --- | --- |
| `tomorrow`, `today`, `yesterday` | Due date (for one-off tasks; defaults to today) |
| `2026-12-20` | Explicit due date |
| `at 17:00`, `at 9:30am` | Due time |
| `!high`, `!h`, `!urgent`, `!1` / `!medium`, `!med`, `!2` / `!low`, `!3` | Priority |
| `#study`, `#deep-work` | Category (letters, numbers, `-`, `_`, `/`) |
| `every day`, `every weekday`, `every mon,wed,fri`, `every 3 days`, `every week`, `every month` | Recurrence starting today |

Example: `Read 20 pages every day #study !low at 20:30`. Recognised tokens are shown as live hints under
the input; remaining text becomes the title.

### Widget

Open **Settings → Floating widget → Show widget**. All three modes share today’s checklist and quick-add field. Checking a task here updates the main window, and changes in the main window appear here.

- **Classic** shows today’s date, streak and completion ring.
- **Black cat** adds an animated kitten above your list. Click it for a blink and nuzzle. Finish a task in the widget to see it reach out with a paw.
- **JARVIS** shows a rotating amber sphere and the remaining count for today’s one-time tasks and scheduled habits. The light pulses with the voice. Windows reduced motion pauses the rotation and shows the cat’s reactions as still poses.

Drag the header to move the widget. **Pin** keeps it above other windows. **Mini mode** shrinks it to 160 × 80 pixels. Drag the kitten’s badge or the JARVIS count to move a mini companion. Use the arrow to return to the checklist. Closing the widget hides it. The tray menu can bring it back.

The widget snaps near screen edges and corners. Choose a fixed corner under **Settings → Floating widget → Snap corner**. Its position, full size and selected mode are saved in `settings.json`. If you disconnect a monitor, the widget moves back into the available work area.

### JARVIS voice controls

Select the **orbit** and click the sphere to hear today’s count. With **Spoken updates** on and the widget visible, a completion in the widget, main window or reminder window triggers a short report. If you tick several tasks in quick succession, JARVIS reads the latest count. The speaker button mutes the voice while keeping captions available.

**Four-hour reminder** gives one spoken reminder when work is still due today and four hours have passed without a completion. Completing a task starts a new interval. The timer survives a same-day restart and resets when the day changes, the list clears, or you mute, hide or switch away from JARVIS. Keep the tracker open or running in the tray.

Press the **microphone** for one command. Listening stops after a match or about 6.5 seconds. This requires Windows English (US) speech recognition and desktop microphone access. Spoken reports work without a microphone.

| Say | Result |
| --- | --- |
| “Status report”, “How many tasks are left” or “Tasks remaining” | Get today’s remaining count. |
| “Open tracker” | Bring the main window forward. |
| “Show tasks” | Scroll to the widget checklist. |
| “Mini mode” | Switch to the compact widget. |
| “Mute voice” or “Unmute voice” | Turn spoken feedback off or on. |

Speech runs locally on the CPU. The tracker reads counts, keeps task titles private, and saves no microphone audio or transcripts. See [how offline speech works](#offline-companion-development).

### Tray and single instance

- The tray icon menu offers **Show app**, **Show / Hide widget** and **Quit**.
- With **Close to tray** enabled (default), closing the main window hides it; quit from the tray or turn
  the option off to make the close button exit. The widget's close button always just hides it.
- Launching the exe a second time focuses the existing main window instead of starting another instance
  (`tauri-plugin-single-instance`).

### Appearance

- **Theme**: Light (default), Dark, or System. Light uses `#FAFAF7` background, white cards and an indigo
  accent; dark is a tuned companion palette. All colours are CSS custom properties in `src/styles/tokens.css`.
- **Sidebar** collapses to icons; the choice is remembered.
- The layout adapts to narrow windows down to 900 px (charts reflow, grids collapse).
- System font stack only, 12 px card radius, 150 ms transitions, and all animation is disabled under
  `prefers-reduced-motion`.

### Settings

- Appearance: theme, collapsed sidebar, close-to-tray.
- Data folder: current path, open in Explorer, Change data folder…, pending old-folder banner, migration
  notice.
- Backups: list with size/date, Backup now, Restore.
- Import / export: export JSON or CSV (defaults to `exports/`, warns before writing outside the data
  folder), import JSON or CSV.
- Sample data: load or remove.
- Streaks: daily threshold (100 % / 75 % / 50 % / any 1 task), zero-task days break the streak or stay
  neutral, freeze days per month.
- In **Floating widget**, choose a companion, set speech and reminder preferences, and adjust pinning, taskbar visibility, transparency and corner snapping.
- Keyboard shortcuts reference and an About section (version, data folder, open logs).

---

## Streaks and analytics rules

All analytics are computed in Rust (`src-tauri/src/analytics.rs` and `streak.rs`) and returned as one
camelCase JSON report (so the frontend does no number crunching).

- **Scheduled tasks on a day** = one-off tasks due that day + recurring tasks whose rule occurs on that day
  (started on or before that day). Undated one-off tasks are never scheduled.
- **Day passes** when `scheduled > 0` and `completed / scheduled >= threshold`; with threshold "any",
  a day passes when `completed >= 1`. Days with nothing scheduled are **neutral**.
- **Zero-task days**: configurable – either they do not affect the streak (neutral, default) or they break
  it.
- **Freeze days**: up to N per calendar month. A failed day (scheduled but below threshold) can be covered
  by a freeze day, which preserves the streak as long as the monthly allowance is not exceeded.
- **Current streak**: consecutive passing days ending today. If today has not passed yet, the streak
  counts up to yesterday (a still-open today never shows as broken); if a past day failed and could not
  be frozen, the current streak counts passing days since that failure.
- **Longest streak** comes with its start/end date range.
- **Time zones / DST**: streak math works on local calendar dates (`NaiveDate`) derived from local time,
  never on "midnight + 24 h" instants, so DST transitions and timezone offsets cannot shift a day. The unit
  tests use `chrono-tz` zones (e.g. Europe/Berlin, America/New_York) across spring-forward and
  fall-back days, midnight rollover, freeze days, zero-task days, thresholds and monthly clamping.
- **Rates**: 7-day, 30-day, 90-day and all-time completion rates, plus a 7-day rolling trend line.
- **Heatmap**: every day in the selected range with scheduled/completed counts, percentage, intensity
  level and outcome (`perfect`, `passed`, `partial`, `missed`, `neutral`, `future`); hover shows details.
- **Charts**: weekly and monthly bars (Monday-start weeks), weekday averages, completion counts by time of
  day (morning/afternoon/evening/night), per-habit sortable stats, category donut, perfect days, total
  completions and average per day.
- **Milestones**: badges at **7, 30, 100 and 365** days based on your longest streak. When a milestone
  becomes earned while the Analytics page is open, its badge plays a one-off confetti celebration and a
  toast announces it (detected in memory; no extra state is stored).
- **Date range**: 7 / 30 / 90 / 365 days, All time, or a custom `from`–`to` range; the choice applies to
  every chart, the heatmap and the habit table.

The Rust test suite covers streak thresholds, freeze days, daylight saving time, midnight rollover, recurrence and analytics.

---

## Import / export formats

- **JSON** – `{ "version": 1, "exportedAt": "...", "app": "Daily Consistency Tracker", "tasks": [ ... ] }`.
  Each task includes its subtasks, recurrence, priority, category, notes, reminder and full completion
  history. Importing JSON accepts both the bundle and a bare array of tasks.
- **CSV** – UTF-8 with the header
  `title,notes,category,priority,due_date,due_time,reminder_at,recurrence_type,recurrence_days,recurrence_interval,recurrence_start,completed_at,subtasks,completions,is_sample`.
  `subtasks` and `completions` are JSON-encoded inside the cell; `recurrence_days` is a comma-separated
  list of `0=Sunday … 6=Saturday`. Only `title` is required when importing.
- Exports default to `<data root>/exports/dct-tasks-<timestamp>.<ext>`. If you pick a file outside the
  data folder, the UI warns that the copy lives outside the portable data root and asks you to confirm.
  The backend marks such exports `external: true`.
- Imports are limited to `.json` and `.csv` and validate every row; errors name the offending row.

---

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `N` | New task |
| `/` | Focus quick add (navigates to Today if needed) |
| `Space` | Toggle completion of the focused task |
| `Ctrl+Z` | Undo the last delete (within 8 seconds) |
| `Ctrl+,` | Open Settings |
| `?` | Show the shortcut list |
| `Esc` | Close dialog / cancel editing |
| `Ctrl+Enter` | Save task in the editor |
| `Enter` | Edit the focused task (or toggle selection in selection mode) |

Single-key shortcuts are ignored while typing in an input or when a dialog is open.

---

## Building from source

### Prerequisites (Windows x64)

- Windows 10/11 with the **WebView2 Runtime** (preinstalled on current Windows 11 and most Windows 10
  machines; see [WebView2 runtime](#webview2-runtime))
- **Node.js 22+** and npm
- **Rust stable** (MSVC toolchain, `x86_64-pc-windows-msvc`)
- **Visual Studio 2022 Build Tools** (or Community) with the "Desktop development with C++" workload,
  including the Windows SDK
- NSIS is downloaded automatically by the Tauri CLI when building the installer

### Local development

```powershell
npm install
npm run tauri dev
```

`npm run dev` alone starts only the Vite dev server for UI work in a browser (Tauri APIs are absent there).

### Production build

```powershell
npm ci
npm run lint
npm run build
npm run tauri build
```

Outputs:

| Artifact | Path |
| --- | --- |
| Portable executable | `src-tauri/target/release/daily-consistency-tracker.exe` |
| NSIS installer | `src-tauri/target/release/bundle/nsis/Daily Consistency Tracker_1.0.0_x64-setup.exe` |

The portable exe is a single self-contained file (WebView2 runtime aside) with the frontend embedded; copy
it anywhere and run it. The NSIS installer installs per-user (`installMode: currentUser`) with English UI.

Release profile: `lto = true`, `codegen-units = 1`, `opt-level = "s"`, `panic = "abort"`, `strip = true`.

### Offline companion development

The sphere is projected from rotating three-dimensional geometry. Its light follows the
amplitude of the assistant’s output in 40 ms intervals. Windows reduced motion freezes the
rotation. The original British voice uses speech generated with [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M)
on CPU. Common totals use full sentences and larger counts use short number clips assembled
locally. The Windows build embeds the speech bank and uses the in-process Windows recognizer
for the listed commands. No Python, GPU, model downloads, LLM or cloud services are needed
to run the tracker.

Normal builds use the committed bank. To regenerate it, see [the renderer](scripts/render-jarvis.py).
With the development dependencies installed, run `python scripts/render-jarvis.py`.
Test recorded commands with `powershell -NoProfile -File scripts/verify-jarvis-speech.ps1`
in an x64 Visual Studio developer shell. After a release build, close the tracker and run
`node scripts/screens.mjs jarvis` to exercise a disposable profile. The test plays audio,
simulates elapsed time in that profile and saves screenshots in `docs/screenshots/`.

### Keeping npm / Cargo caches inside the project (optional)

If you want every download and cache to stay in a folder (for example on a restricted machine), set:

```bat
set CARGO_HOME=D:\todo_app\.cache\cargo
set NPM_CONFIG_CACHE=D:\todo_app\.cache\npm
set TEMP=D:\todo_app\.cache\temp
set TMP=D:\todo_app\.cache\temp
set LOCALAPPDATA=D:\todo_app\.cache\localappdata
```

before running `npm ci` / `npm run tauri build`. `src-tauri/target` is already inside the project.

---

## WebView2 runtime

Daily Consistency Tracker uses the WebView2 runtime that ships with Windows. If it is missing (rare on
Windows 11, possible on older or stripped-down Windows 10), the exe will not start. Install the
**Evergreen WebView2 Runtime** from Microsoft ("WebView2 Runtime – Evergreen Bootstrapper" or the
Evergreen Standalone Installer), either manually or in your deployment script:

```powershell
winget install --id Microsoft.EdgeWebView2Runtime
```

Choose the standalone portable executable on PCs with Evergreen WebView2. For a disconnected PC, build the release first and run **npm run build:offline** in PowerShell 7. The script downloads and hash-checks fixed x64 WebView2 159.0.4402.55, extracts it and packages a ZIP under src-tauri/target/release. Keep WebView2Runtime alongside the executable. It takes precedence over Evergreen. Update this copy manually. Allow substantially more than the original 150–200 MB estimate. The CAB alone is 417 MiB.

## Reminders and importing history

Choose a time and an offset up to 24 hours before the due time. Repeating tasks use local calendar time. A one-off task can instead have an absolute alert. Keep the tracker open or in the tray. Done completes the occurrence. Choose 5, 15 or 60 minutes to snooze, or Open to bring forward the main window. Settings controls alert duration. A single startup summary covers missed alerts from the last 24 hours. No native notification registration or quiet hours are provided.

Close the previous version first. On the first Today visit or in Settings, preview the previous database, then choose Import. Active tasks become daily habits, archived tasks become completed entries, and dated completion rows keep their original dates. Sync secrets and notes are excluded. Archived rows do not contribute to active habit streaks. The JSON report in logs records counts, dates, skipped rows and the source path. Importing again skips existing identifiers. Keep the original until you check the result.

---

## Tests and verification scripts

```powershell
# Frontend
npm run lint          # ESLint (flat config, TypeScript + React Hooks rules)
npm run build         # tsc --noEmit (strict) + vite build

# Rust
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

npm run test:ui
node scripts/verify-release.mjs
# With tauri-driver installed and the matching x64 msedgedriver
npm run test:e2e -- C:\Tools\msedgedriver.exe
pwsh scripts/verify-portable.ps1 -CheckSetup
# Guard rails: forbidden AppData APIs, browser storage, network calls, Rust-built windows
pwsh -File scripts/check-forbidden-apis.ps1

# Portability: runs the real release exe with --smoke-test three ways
#   (--data-dir, DCT_DATA_DIR, exe inside its data folder) and checks the layout,
#   temp cleanup, backups/exports, and that nothing lands in AppData or the registry.
pwsh -File scripts/verify-portable.ps1
```

`--smoke-test` makes the real app run a scripted backend session and write `smoke-result.json` to
`DCT_SMOKE_OUTPUT` (or the data root), then exit with code 0/1. It covers task create/complete/undo,
sample data round trip, analytics, backup, JSON/CSV export, JSON import, external-export flagging,
settings round trip and folder layout.

Rust tests cover streaks, recurrence, migrations, backup, window positioning, JARVIS counts and inactivity timing. The legacy snapshot test requires the previous tracker’s database. Playwright checks the desktop layouts, accessibility, companion switching and reduced motion. For the native speech probe and widget demo, see [offline companion development](#offline-companion-development).

---

## CI workflow

A push to `main` starts [Release Windows](https://github.com/Adityasharma0810/TODO_APP/actions/workflows/release.yml). The [Windows build](.github/workflows/build-windows.yml) runs dependency audits, lint, portability checks, frontend and Rust tests, and Playwright on Edge. It builds and checks both x64 executables on a Windows runner.

After a successful build, [the release workflow](.github/workflows/release.yml) publishes the portable EXE, NSIS installer and SHA-256 checksums to [Windows preview](https://github.com/Adityasharma0810/TODO_APP/releases/tag/windows-preview). The release notes identify the source commit. A `v*` version tag publishes a separate versioned release. Pull requests run the build checks and upload artifacts without publishing a release.

To rebuild manually, open **Actions → Release Windows → Run workflow** and select `main` or a version tag.

---

## Project structure

```
todo_app/
  .github/workflows/                     Windows build and release workflows
  scripts/
    check-forbidden-apis.ps1             guard-rail grep checks
    verify-portable.ps1                  runs the release exe in smoke mode and audits footprint
  src/                                   React 18 + TypeScript frontend (strict)
    App.tsx, main.tsx                    entry: routes main window vs widget window
    lib/                                 types, typed invoke wrappers (api.ts), dates, task logic, quick add, routes
    state/                               AppProvider, context, task mutations (undo)
    components/                          AppShell, TaskRow, TaskEditor, QuickAddBar, Feedback, ShortcutsModal, ui, icons
    pages/                               TaskListView + Today/Upcoming/Overdue/All/Completed/Category,
                                         AnalyticsPage (+ Heatmap), SettingsPage, BootstrapScreens
    widget/                              Classic, black kitten and JARVIS views, 3D projection and animation
    styles/                              tokens.css, base.css, app.css, pages.css, widget.css
  src-tauri/                             Rust backend (Tauri v2)
    Cargo.toml, tauri.conf.json, capabilities/default.json, icons/
    speech.cpp                           offline Windows speech recognition and audio playback
    voice/assistant.pcm                  bundled voice clips
    src/
      jarvis.rs                          spoken counts, voice commands and inactivity timer
      main.rs                            plugin + command registration, startup, tray, events
      paths.rs                           data-root resolution, layout, atomic writes, checksums
      state.rs                           startup modes (Setup/Missing/Corrupt/Ready), relaunch, data-folder init
      settings.rs                        Settings model, patches, atomic load/save, normalisation
      logger.rs                          custom rotating file logger (5 x 1 MB)
      error.rs                           thiserror AppError serialised to the frontend
      models.rs                          Task, Subtask, Recurrence, Completion, Priority, task input
      recurrence.rs                      occurrence rules (daily, weekdays, days_of_week, every N, monthly)
      task_logic.rs                      validation + normalisation of task input
      db.rs                              schema access, CRUD, ordering, bulk move, reorder
      migrations/mod.rs                  versioned additive migrations (user_version)
      streak.rs                          streak engine + 28 unit tests
      analytics.rs                       analytics report (rates, heatmap, buckets, trend, habits, milestones)
      backup.rs                          auto/manual backups, restore, retention
      transfer.rs                        JSON / CSV export + import
      sample.rs                          realistic sample data builder
      relocate.rs                        verified data-folder move + old-folder deletion
      windows.rs                         Rust-built main + widget windows, snapping, bounds, close behaviour
      tray.rs                            tray icon + menu
      smoke.rs                           --smoke-test session
      commands/                          thin #[tauri::command] wrappers (app, tasks, habits, analytics,
                                         settings, backup, widget)
  index.html, vite.config.ts, tsconfig.json, eslint.config.js, package.json
```

---

## Security and privacy design

- **Strict production CSP**: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ipc: http://ipc.localhost; object-src
  'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` (inline styles are needed for
  dynamic chart/widget sizing; no remote origins are allowed).
- **No runtime network**: no `fetch`, `XMLHttpRequest`, WebSocket, EventSource, remote fonts or images.
  Charts are drawn locally with Recharts; icons are inline SVG.
- **Capabilities**: only the default window capability is granted (core window/event APIs plus
  `dialog:default` for the native folder/file pickers).
- **All windows are created in Rust** (`tauri.conf.json` has `"windows": []`), each with its own
  `data_directory(<data root>/webview)` and the `WEBVIEW2_USER_DATA_FOLDER` environment variable.
- **No unwrap/expect on command paths**: errors are `thiserror` variants serialised as friendly messages;
  `unwrap`/`expect` appear only in unit tests.
- **No telemetry, no analytics upload, no update pings.**

---

## Known limitations and decisions

- Reminders run only while this process is active. Temporary setup profiles can remain after a forced shutdown until relaunch.
- The widget has a transparent host window. A live setting controls the opacity of the rounded card.
- **Mini-mode size** (160×80) is never persisted into the stored full-mode width/height, so expanding
  restores your previous size. Full-mode size is clamped to 220×120 – 480×700.
- **Change data folder** requires the target to be outside the current data root and destroys/recreates
  the windows as part of the move. The app relaunches automatically on success or failure.
- **Snapshot-based portability verification** filters `%APPDATA%`, `%LOCALAPPDATA%` and
  `HKCU\\Software` entries by names containing the app's identifiers, so unrelated Windows/WebView2
  maintenance noise cannot produce false failures. The per-run data-folder checks are exact.
- The exe is unsigned (no code-signing certificate is configured), so SmartScreen may show the usual
  warning for newly downloaded unsigned binaries.
- Windows x64 only; no macOS/Linux targets are configured.
