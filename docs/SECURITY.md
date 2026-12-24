# Security and privacy

The tracker assumes the Windows account, executable directory, local WebView2 installation and dedicated data folder are trusted. A person able to replace the runtime or alter the database or settings has the same access to these data as the user. Do not run from a shared writable program folder.

SQLite stores tasks, notes, due dates, priorities, completion history and reminder state in plaintext. Settings include window geometry and migration paths. Backups and exports may include all task content. Logs can contain paths, errors and import summaries. The WebView2 profile contains browser cache. Protect the drive and your backups. The app has no account, telemetry or update service.

The production CSP limits scripts and fonts to the app, allows inline styles, local IPC and embedded images, and denies frames as ancestors, objects and form submission. Release features omit devtools. The debugging port used by local UI tests is set only for disposable test processes. Do not run those tests on private data.

The optional import discovers the previous tracker using the APPDATA environment variable. It reads the database and WAL as files, applies WAL recovery only to a private copy under the chosen folder and reads the resulting snapshot with SQLite read-only and immutable flags. Close the old app first. Device pairing secrets and sync records are never mapped. Temporary copies may contain sensitive data until cleanup.

The portable executable writes a location pointer when needed. Setup may leave an owned temporary profile until next launch. The installer, WebView2, Windows security services, shell history and network or sync providers have their own behaviour. A filtered path snapshot cannot prove system-wide absence of writes or traffic.

Use trusted JSON, CSV and database backups. Spreadsheet-sensitive CSV values are prefixed with an apostrophe. Use JSON to preserve exact text. Imports are capped at 64 MiB and backup verification at 1 GiB. Keep a separate backup. UNC roots use rollback journaling. Never open one database concurrently from multiple PCs or sync an open database.


## JARVIS speech and microphone

The optional widget plays speech from a bundled voice bank. It reports counts without
reading task titles, notes or categories aloud. The four-hour check stores the local
date, timer start, completion flag and delivered flag in the selected SQLite database.
The widget receives a short caption and output volume samples to animate the sphere.

Only the visible, expanded JARVIS widget can request recognition. Each microphone press
starts a local, one-command Windows SAPI session with a fixed English grammar. The tracker
does not send audio over the network or save microphone audio or transcripts. Recognition
can read the count, show the tracker or list, switch to mini mode and change voice playback.
It cannot edit tasks. Windows controls access to the device and manages its own speech
components. Switching companions or hiding the widget cancels recognition.
