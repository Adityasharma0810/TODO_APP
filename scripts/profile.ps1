$ErrorActionPreference='Stop'
function Get-ProfileInventory {
 Get-ChildItem -LiteralPath $env:USERPROFILE -Recurse -Force -File -ErrorAction SilentlyContinue |
   ForEach-Object { "$($_.FullName) $($_.Length) $($_.LastWriteTimeUtc.Ticks)" } | Sort-Object
}
$before=@(Get-ProfileInventory)
$before | Set-Content C:\Tracker\before.txt
Write-Host "Select C:\Tracker\Data during Setup. Add a task, check the widget, then Quit from the tray."
Start-Process C:\Tracker\daily-consistency-tracker.exe
Read-Host 'Press Enter after quitting'
Start-Sleep 5
$after=@(Get-ProfileInventory)
$after | Set-Content C:\Tracker\after.txt
Compare-Object $before $after | Export-Csv -NoTypeInformation C:\Tracker\diff.csv
Read-Host 'Inspect C:\Tracker\diff.csv. Press Enter to finish'
