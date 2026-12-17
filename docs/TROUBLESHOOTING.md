# Troubleshooting

- **No window** — install [Evergreen WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) or extract the entire offline ZIP to a local writable folder. Check free space and access. A stale fixed runtime beside the executable takes precedence over Evergreen.
- **SmartScreen** — check [the signing guide](SIGNING.md) before running any unsigned download.
- **Missing folder** — reconnect the original drive and choose Retry. If the drive letter changed, select the original folder containing app.db. Avoid choosing a new empty location if you want your old tasks.
- **Damaged database** — quit, copy the whole data folder somewhere safe, then reopen and choose a verified backup on the recovery screen. In a working app use Settings → Backups → Restore. Keep the safety copy until you check your tasks and streaks.
- **Move to another PC** — quit from the tray first. Copy the entire data folder and executable. Include WebView2Runtime when using the offline build. On the new PC choose the copied data folder. A stale data_location.json can point to the old drive. Keep the original until verified.
- **No reminders** — set both a time and an offset, keep the app in the tray and confirm the local clock. A missed alert more than 24 hours old will not appear.
- **Disconnected drive** — stop editing and reconnect before retrying. Avoid simultaneous access to a shared folder. Use local storage and copy a closed backup for cloud sync.
