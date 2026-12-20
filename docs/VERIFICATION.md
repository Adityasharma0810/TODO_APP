# Release verification

Use a disposable folder. Quit any existing tracker via the tray before starting. Use Node 22.13 or later, PowerShell 7, Rust stable (1.89+), the MSVC C++ toolchain and Edge. The GitHub jobs are in .github/workflows.

```powershell
npm ci
npm run lint
npm run build
npm run test:ui
npm run verify:guardrails
node scripts/verify-release.mjs
cargo test --manifest-path src-tauri/Cargo.toml --locked
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked -- -D warnings
npm run tauri build
pwsh scripts/verify-portable.ps1 -CheckSetup
cargo install tauri-driver --locked
npm run test:e2e -- C:\Tools\msedgedriver.exe
node scripts/screens.mjs after
node scripts/screens.mjs reminder
node scripts/screens.mjs stress
pwsh scripts/idle.ps1
npm run build:offline
node scripts/screens.mjs fixed
```

Match msedgedriver to the WebView2 build. The driver forwards a session attached to a local debugging port because the app sets its own WebView2 profile. The screenshot harness uses isolated folders under .verify and deliberately terminates its test processes. Run write, backup, restore, move, long, corrupt and missing as additional modes individually. The write test checks for a committed sentinel during repeated inserts. The restore test looks for WAL growth. A kill can land between operations. Keep the logs and review what was actually observed.

For legacy testing close the previous app and run `cargo test --manifest-path src-tauri/Cargo.toml real_snapshot -- --ignored --nocapture`. Compare Get-FileHash for tasks.db, tasks.db-wal and tasks.db-shm before and after. This test uses a disposable destination.

## Black cat widget

After building, quit the tracker from the tray. Run **node scripts/screens.mjs cat** on a desktop with normal motion enabled. This uses a disposable data folder. It exercises the paw button, petting, completing and reopening tasks, mini mode, the Settings switch and the saved preference. The test samples the canvas for distinct frames during a paw reach. The browser tests exercise reduced motion and a failed save.

The three WebP sheets in src/widget are bundled for offline playback. They contain 300 idle frames and 72 frames per interaction at 224 × 224 pixels. The renderer projects a jointed surface using the kitten artwork in scripts/art/kitten.png. To change the animation, use Node and FFmpeg with libwebp support on the development machine.

~~~powershell
node scripts/render-cat.mjs --proof
node scripts/render-cat.mjs
node scripts/verify-cat.cjs
npm run build
npm run test:ui
~~~

The proof command writes sample poses to .verify. The full renderer replaces the three local sheets. Verification checks that each clip varies, stays inside the canvas and retains the subject. Playback targets 30 frames per second and may skip frames when Windows throttles a window.

## Windows Sandbox

Enable Windows Sandbox on a supported host and reboot. Build the offline ZIP first. Run `pwsh scripts/sandbox.ps1` from a clean workspace with no existing .verify/sandbox. The script generates a host-specific copy of tracker.wsb and exposes only the disposable test directory. Networking and clipboard redirection are disabled. In Setup select C:\Tracker\Data. Follow the console instructions, quit from the tray and inspect diff.csv and the mapped directory. Record every change and identify Windows background activity separately. Verify the actual WebView2 executable path in Task Manager. Repeat in a clean VM without Evergreen to prove independence.

For installer testing use a separate VM. Install as a standard user. Create and close a task in an external data folder. Save a hash of app.db. Uninstall, compare the hash, inspect Start Menu and HKCU uninstall entries, then launch the portable app against the same folder. Repeat for the default beside-app data directory.

## Manual checks

- On Windows 10 and 11 repeat at 100%, 125%, 150% and 200% display scaling. Toggle transparency over light and dark wallpapers, monitor the corners, switch to mini, snap, move across displays and expand. Use only Tab, Shift+Tab, Space, Enter and Escape to repeat the flows. Record focus, clipping and contrast problems.
- In an isolated VM set the clock to 23:58 and create tasks on both dates. Cross midnight awake, then asleep. Check Today, widget, streak and the reminder summary after resume. Repeat after changing timezone, crossing both DST boundaries and moving the clock backward. A completed occurrence must stay complete and receive no duplicate alert.
- Repeat with a spare removable drive, OneDrive after sync completes and a disposable UNC share. Disconnect during edits only on a throwaway copy. Check for a friendly error, reconnect, reopen and run PRAGMA integrity_check. Verify DELETE journal mode on UNC. Never use a production share for these tests.

## GitHub handoff

```powershell
winget install --id GitHub.cli --exact
gh auth login
gh repo create daily-consistency-tracker --private --source . --remote origin --push
gh run list --workflow build-windows.yml
gh run watch (gh run list --workflow build-windows.yml --limit 1 --json databaseId --jq '.[0].databaseId') --exit-status
git tag v1.0.0-rc.1
git push origin v1.0.0-rc.1
gh run list --workflow release.yml
gh run watch (gh run list --workflow release.yml --limit 1 --json databaseId --jq '.[0].databaseId') --exit-status
gh release view v1.0.0-rc.1
```

Wait for each new run to appear before watching it. The test tag creates a real GitHub Release. Use the private repository for that test.
