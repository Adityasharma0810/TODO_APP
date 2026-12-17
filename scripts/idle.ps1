param([int]$Seconds=600)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Force ".verify\idle-$([guid]::NewGuid())").FullName
Copy-Item src-tauri/target/release/daily-consistency-tracker.exe "$dir\idle.exe"
Get-FileHash "$dir\idle.exe"
$proc=Start-Process "$dir\idle.exe" -ArgumentList "--data-dir ""$dir\data""" -PassThru -WindowStyle Hidden
function Get-TrackerStats {
 $tree=Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' OR Name='idle.exe'"
 $ids=@($proc.Id)
 do {
  $more=@($tree | Where-Object {($_.ParentProcessId -in $ids) -and ($_.ProcessId -notin $ids)} | Select-Object -ExpandProperty ProcessId)
  $ids+=$more
 }while($more.Count)
 $running=Get-Process -Id $ids -ErrorAction SilentlyContinue
 [pscustomobject]@{Processes=$running.Count;CPU=($running|Measure-Object CPU -Sum).Sum;WorkingSetMiB=[Math]::Round(($running|Measure-Object WorkingSet64 -Sum).Sum/1MB,1)}
}
try {
 Start-Sleep 6
 if($proc.HasExited){throw "Tracker exited early"}
 $start=Get-TrackerStats
 $start | Format-List
 Start-Sleep -Seconds $Seconds
 if($proc.HasExited){throw "Tracker exited during measurement"}
 $end=Get-TrackerStats
 $end | Format-List
 "Duration $Seconds seconds. Average system CPU percent "+[math]::Round(100*($end.CPU-$start.CPU)/$Seconds/[Environment]::ProcessorCount,4)
}finally{if(!$proc.HasExited){Stop-Process -Id $proc.Id}}
