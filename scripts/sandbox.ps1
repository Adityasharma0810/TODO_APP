$ErrorActionPreference='Stop'
Set-Location "$PSScriptRoot\.."
$dir=New-Item -ItemType Directory -Path .verify\sandbox
Copy-Item src-tauri\target\release\daily-consistency-tracker.exe,scripts\profile.ps1 $dir
Copy-Item .verify\fixed-159.0.4402.55\package\WebView2Runtime $dir -Recurse
(Get-Content scripts\tracker.wsb -Raw).Replace('D:\todo_app\.verify\sandbox',[Security.SecurityElement]::Escape($dir.FullName)) | Set-Content .verify\tracker.wsb
Start-Process .verify\tracker.wsb
