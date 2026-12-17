# Daily Consistency Tracker 1.0.0 · Windows x64

Local release candidate. The full production gates remain open. The [command transcripts](evidence.txt) are grouped by the short names in the tables. See [screenshots](screenshots/), [repeatable checks and handoff](VERIFICATION.md) and [signing](SIGNING.md). The source inventory is available with `git diff --name-status 0fb0940 HEAD`.

## Widget update · 100% completion

[Before](screenshots/ring-before-complete.png) · [After](screenshots/ring-after-complete.png) · [Mini](screenshots/ring-after-mini.png)

The widget uses 14 px tabular digits inside a 52 px circle with a 4 px stroke. The previous 20 px text crossed the stroke. Other pages retain their font sizes. New Playwright checks measure the corners of the label against the inner circle at four browser scale factors. The release test completes a task, switches to mini and back, reopens the task and completes it again. See the ring sections at the end of [evidence.txt](evidence.txt) for the latest 27 UI tests, native checks, package sizes and hashes. The original measurements and package sizes below describe the earlier build at c82a45b.

## A · Functional work

| Item | Status | Changes and primary files | Local evidence |
| --- | --- | --- | --- |
| A1 Reminders | partially | Rust scheduler, SQLite state, offsets, missed summary, flash, tray and stacked in-app alerts. See src-tauri/src/{reminders,windows,tray,main,settings}.rs, src/Extras.tsx and TaskEditor.tsx. | test shows 13 reminder tests including both DST transitions, resume, repeats, restarts and snoozing. reminder shows Done synced. See [toast](screenshots/reminder-alert.png). Other actions lack full native end-to-end coverage. |
| A2 Widget | partially | Always transparent host, live CSS card, single integrated flame and progress ring, short count and separate expand button. See windows.rs, WidgetApp.tsx and widget.css. | [Empty](screenshots/after-mini-empty.png), [active](screenshots/after-mini.png), [opaque](screenshots/after-opaque-snapped.png), ui-final. Full native DPI matrix outstanding. |
| A3 Setup profile | done | Incognito bootstrap with disposable local profile and stale cleanup. See paths.rs, main.rs, windows.rs, scripts/screens.mjs and verify-portable.ps1. | portable includes forced exits, selected root after restart and exact directory listings. Custom leaves tracker.exe and data_location.json. Default leaves tracker.exe and DCT_Data. |
| A4 CI | partially | Both .github/workflows, dependabot.yml, scripts/audit.py and dependency locks. | actionlint exit 0, audit and ci-audit. No hosted run or tag. |
| A5 Signing | partially | Optional Azure or PFX jobs, unsigned fallback, checksums, docs/SIGNING.md. | artifacts and actionlint. Signing credentials unavailable. Outer installer and portable EXE are signing targets. The installer payload is built first. |
| A6 Offline | partially | Pinned CAB with hash check, scripts/build-offline-bundle.ps1, package.json and main.rs. | fixed shows runtime 159.0.4402.55 from staged folder via junction. artifacts verifies ZIP contents. Evergreen was present. |
| A7 UI | partially | AppShell, TaskListView, TaskRow, SettingsPage, tokens.css, tests/app.spec.mjs, playwright.config.mjs, scripts/{screens,webdriver,verify-release}.mjs. | before, after, reminder, polish, missing, corrupt, wd and ui-final. Real release views include editor variants, bulk, undo, analytics, sorting, settings scroll, help and two windows. Some states were seeded via IPC. |
| A8 Legacy | done | src-tauri/src/legacy.rs, commands/app.rs, src/Extras.tsx, SettingsPage and shell. Discovery, preview, transactional deduplication and report. | real, legacy-hash, polish, test. Three original files unchanged by hash. Empty source limits the real comparison. |

**Reminder decisions.** No native Windows registration or quiet hours. Reliable unregistered native delivery was unverified. Open brings up the main window. The worker rechecks at most a minute apart for clock changes and responds to app events. Spring gaps shift to a valid minute and folds use the earlier occurrence. A process kill between showing and recording an alert could repeat it. Missed alerts cover the previous 24 hours.

**Legacy decisions.** APPDATA is read from the environment solely for discovery. Close the old app before import. The database and WAL are copied into private staging because immutable SQLite can overlook live WAL records. Recovery occurs there, followed by a read-only immutable query. Active entries become daily habits. Archived entries become completed one-offs, retaining history without counting as active habits. Sync metadata is excluded. The actual snapshot contained 0 tasks, 0 habits and 0 completions. The implied current and longest streaks were both 0 and the imported values were both 0. The fixture with malformed rows verified a two-day streak and repeat import. No user data folder was migrated in place.

## B · Hardening

| Item | Status | Changes and primary files | Local evidence |
| --- | --- | --- | --- |
| B1 Portability | partially | scripts/{tracker.wsb,sandbox.ps1,profile.ps1}, db.rs, paths.rs, tauri.conf.json and protect-data.nsh. UNC selects DELETE automatically. | long passed 213 characters with spaces and Unicode. installer verifies currentUser and blocks the generated recursive data-deletion branch. Live uninstall and Sandbox outstanding. |
| B2 Recovery | partially | backup.rs, relocate.rs, transfer.rs, error.rs, main.rs, commands, src/main.tsx and Extras.tsx. Panic logging, logs prompt, restore guidance, error boundaries, validation and file caps. | write, backup, move, restore each retained a committed sentinel and returned integrity ok. test includes simulated full and read-only SQLite errors. [Corruption](screenshots/corrupt-screen.png) and [missing folder](screenshots/missing-screen.png). |
| B3 Performance | partially | analytics.rs, state.rs, task_logic.rs, commands/{analytics,tasks}.rs, AppProvider, useAnalytics and TaskListView. Batched queries, shared cache, reduced widget payload and groups initially limited to 100 rows. | stress, stress2, stress-before and idle. See timings below. |
| B4 Time | partially | AppProvider, reminders.rs and tests/app.spec.mjs. | ui-final fake-clock rollover and missed timer, Rust DST tests. Physical sleep and system timezone changes outstanding. |
| B5 Privacy | partially | capabilities/default.json, transfer.rs, scripts/check-forbidden-apis.ps1, docs/SECURITY.md. CSV protection, constrained permissions, static CSP and release checks. | guard, static and test. No packet capture or system-wide trace. |
| B6 Product | done | icons/icon.ico, tray.rs, BootstrapScreens, Extras, LICENSE, THIRD_PARTY_LICENSES.txt, CHANGELOG.md, about.toml, scripts/licenses.hbs and version.mjs. | static checks seven icon sizes and version dry run. [Setup](screenshots/setup-first.png), [Help](screenshots/after-Help.png), [About](screenshots/polish-about.png). Notices generated with cargo-about and license-checker. |
| B7 Documentation | done | README.md, QUICKSTART.md and docs/{TROUBLESHOOTING,SECURITY,SIGNING,VERIFICATION}.md. | Review alongside the screenshots and verification commands. |

## C · Gate results

| Gate | Status | Evidence |
| --- | --- | --- |
| C1 Local suite | done | lint exit 0, prod includes npm run build, 476 modules. Rust 97 passed plus one separately invoked real import. Clippy completed, guard 7/7, portable 63/63, Playwright 23/23, wd main → widget → main. |
| C2 GitHub Actions and release tag | not possible | host reports no gh CLI. Local workflow syntax passed. No hosted URL or test release exists. |
| C3 Clean Sandbox | not possible | CoreSingleLanguage build 26300 lacks WindowsSandbox.exe. No whole-profile zero-write claim. |
| C4 Packages | done | artifacts lists SHA-256 and byte counts verified against build files. ZIP includes the matching EXE, README and runtime. |
| C5 Read-only legacy | done | real and legacy-hash. Both streaks 0 → 0 on an empty database. |

The first final portability attempt lost the Setup WebView before the initialize call returned. The harness now tolerates only navigation or target closure at that step and requires a new ready process with the expected data root. The subsequent complete run passed. The OS check covers app-named AppData locations and HKCU keys. Existing app directories were present.

Unsigned portable EXE 5,417,984 bytes, current-user installer 2,225,653 bytes, offline ZIP 440,837,743 bytes (420.4 MiB), SHA256SUMS.txt 319 bytes. The offline variant is larger than estimated. The hosted release is configured to upload the portable and setup files and checksums. Keep personal data outside the installer directory.

## Measured performance and accessibility

Fresh disposable profiles with 20,000 tasks including 50 daily habits, 54,750 completions over 1,095 days and an 8,216,576-byte database. Timings include automation overhead. The OS file cache was not flushed. The first visible Today row is a proxy for readiness. Analytics navigation was timed after two IPC calls using the first visible milestone.

| Measurement | Run 1 | Run 2 | Target |
| --- | ---: | ---: | --- |
| Bootstrap response | 1,356 ms | 1,531 ms | Diagnostic |
| Launch to Today row | 1,757 ms | 1,931 ms | <1,500 ms missed |
| Analytics IPC / repeat | 97 / 54 ms | 144 / 53 ms | Backend only |
| Analytics view | 657 ms | 1,052 ms | <300 ms missed |
| All tasks to search field | 114 ms | 146 ms | <100 ms missed |
| Scroll frame average | 16.18 ms | 16.21 ms | <100 ms passed |
| Search to visible result | 36 ms | 29 ms | <100 ms passed |
| Backup | 156 ms | 175 ms | Diagnostic |

An earlier run under different load measured 2,056 ms to Today and 841 ms for analytics IPC. The two new runs still leave UI work over budget. The 600-second idle sample on an earlier build with both windows and eight processes measured 0.0692% system CPU against a 1% target. Aggregate working set rose from 434.8 to 479.1 MiB. This sample cannot exclude a leak or certify the final build.

Playwright with mocked IPC found zero serious or critical axe violations across 14 tested states. A 900 × 720 viewport and the mini widget were checked at browser scale factors 1, 1.25, 1.5 and 2. Light-theme ratios against #fafaf7 were 15.11 for text, 6.28 muted, 5.89 faint, 6.01 accent, 5.69 success, 6.02 warning and 6.19 danger. These figures cover the specified color pairs only.

## Remaining verification and release steps

1. Follow [GitHub handoff](VERIFICATION.md#github-handoff) from the local main branch. This workspace had no Git history, so a baseline was recorded first. Configure [signing secrets](SIGNING.md) before pushing a tag if signing is required. No secrets were used locally.
2. Follow [Sandbox](VERIFICATION.md#windows-sandbox) on a supported machine, verify the offline ZIP without Evergreen and run the installer/uninstaller round trip. The optional deletion checkbox may still appear. The hook clears its state before deletion. Mapped drive letters may hide a remote volume from UNC detection.
3. Follow [manual checks](VERIFICATION.md#manual-checks) for removable media, OneDrive, network share, system time, Windows 10/11 compositing, DPI and keyboard coverage. Every setting, subtask interaction and focus path has not been exercised. Mini is the collapsed presentation.
4. Repeat performance and durability checks before publishing. The crash, fixed-runtime, error-screen, long-path and idle samples include earlier builds. Forced termination can land between operations. Sentinel survival cannot establish that every edit committed. Restore is guided from the crash prompt without a direct restore button. Exhaustive command input, junction and traversal testing remains open.
5. Review the five Rust maintenance warnings in ci-audit. The SQLite dependency was upgraded following [RUSTSEC-2026-0459](https://rustsec.org/advisories/RUSTSEC-2026-0459.html). Recheck advisories at release time. The tests do not certify third-party runtime behavior.
