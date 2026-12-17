<#
.SYNOPSIS
    Verifies that the built Daily Consistency Tracker executable is truly portable.

.DESCRIPTION
    Runs the real release executable in scripted smoke-test mode (--smoke-test) and checks:
      1. --data-dir wins: every file the app creates lives under the given folder, nothing is
         written next to the executable and nothing appears in %APPDATA% / %LOCALAPPDATA% /
         HKCU\Software under the app's names.
      2. DCT_DATA_DIR is used when --data-dir is absent.
      3. Zero-footprint mode: the executable lives inside the data folder and treats that
         folder as the data root.
    The smoke session itself creates/completes a task, checks undo, loads/removes sample data,
    runs analytics, makes a backup, exports JSON+CSV, imports JSON, flags external exports,
    round-trips settings and validates the folder layout.

    Exit code 0 = all checks passed, 1 = a check failed.

.EXAMPLE
    pwsh -File scripts/verify-portable.ps1
    pwsh -File scripts/verify-portable.ps1 -ExePath .\src-tauri\target\release\daily-consistency-tracker.exe -KeepArtifacts
#>
[CmdletBinding()]
param(
    [string]$ExePath = '',
    [int]$TimeoutSeconds = 120,
    [switch]$CheckSetup,
    [switch]$KeepArtifacts
)

$ErrorActionPreference = 'Stop'
if (-not $ExePath) {
    $scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
    $ExePath = Join-Path $scriptDir '..\src-tauri\target\release\daily-consistency-tracker.exe'
}
$failures = New-Object System.Collections.Generic.List[string]
$checks = 0

function Add-Failure([string]$message) {
    $script:failures.Add($message)
}

function Assert-Check([string]$label, [bool]$condition, [string]$details = '') {
    $script:checks++
    if ($condition) {
        Write-Host ("  [PASS] {0}" -f $label)
    } else {
        $line = if ($details) { "$label - $details" } else { $label }
        Add-Failure $line
        Write-Host ("  [FAIL] {0}" -f $line) -ForegroundColor Red
    }
}

$exe = [System.IO.Path]::GetFullPath($ExePath)
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    Write-Host "Executable not found: $exe" -ForegroundColor Red
    Write-Host "Build it first with: npm run tauri build"
    exit 1
}
Write-Host "Verifying portable build: $exe"

$stamp = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$workspace = Join-Path ([System.IO.Path]::GetTempPath()) "dct-verify-$stamp"
New-Item -ItemType Directory -Path $workspace -Force | Out-Null
Write-Host "Workspace: $workspace"

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
function Get-AppNamedEntries([string]$path) {
    if (-not (Test-Path -LiteralPath $path)) { return @() }
    return @(Get-ChildItem -LiteralPath $path -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match 'daily.?consistency|dailyconsistency|DCT_Data|\bDCT\b' } |
        ForEach-Object { $_.Name })
}

function Get-FootprintSnapshot {
    $regKeys = @()
    try {
        $regKeys = @(Get-ChildItem -Path 'HKCU:\Software' -ErrorAction SilentlyContinue |
            Where-Object { $_.PSChildName -match 'daily.?consistency|dailyconsistency' } |
            ForEach-Object { $_.PSChildName })
    } catch { }
    $candidates = @(Get-AppDataCandidatePaths | Where-Object { Test-Path -LiteralPath $_ })
    return [pscustomobject]@{
        Roaming    = @(Get-AppNamedEntries $env:APPDATA)
        Local      = @(Get-AppNamedEntries $env:LOCALAPPDATA)
        Registry   = $regKeys
        Candidates = $candidates
    }
}

function Get-AppDataCandidatePaths {
    return @(
        (Join-Path $env:APPDATA 'com.dailyconsistency.tracker'),
        (Join-Path $env:APPDATA 'Daily Consistency Tracker'),
        (Join-Path $env:APPDATA 'daily-consistency-tracker'),
        (Join-Path $env:LOCALAPPDATA 'com.dailyconsistency.tracker'),
        (Join-Path $env:LOCALAPPDATA 'Daily Consistency Tracker'),
        (Join-Path $env:LOCALAPPDATA 'daily-consistency-tracker'),
        (Join-Path $env:LOCALAPPDATA 'com.dailyconsistency.tracker\EBWebView')
    )
}

function Compare-Snapshot($before, $after) {
    $problems = @()
    foreach ($pair in @(
            @('Roaming', $before.Roaming, $after.Roaming),
            @('Local', $before.Local, $after.Local),
            @('Registry', $before.Registry, $after.Registry),
            @('AppData path', $before.Candidates, $after.Candidates))) {
        $new = @($pair[2] | Where-Object { $pair[1] -notcontains $_ })
        if ($new.Count -gt 0) { $problems += "$($pair[0]): $($new -join ', ')" }
    }
    return $problems
}

function Invoke-Smoke {
    param(
        [string]$Label,
        [string]$RunExe,
        [string[]]$Arguments,
        [hashtable]$Environment = @{},
        [string]$ReportPath,
        [string]$WorkingDirectory
    )

    if (Test-Path -LiteralPath $ReportPath) { Remove-Item -LiteralPath $ReportPath -Force }

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $RunExe
    $psi.Arguments = ($Arguments -join ' ')
    $psi.UseShellExecute = $false
    if ($WorkingDirectory) { $psi.WorkingDirectory = $WorkingDirectory }
    # Start from a clean slate so an inherited variable cannot mask a bug.
    if ($psi.EnvironmentVariables.ContainsKey('DCT_DATA_DIR')) { $psi.EnvironmentVariables.Remove('DCT_DATA_DIR') }
    if ($psi.EnvironmentVariables.ContainsKey('DCT_SMOKE_OUTPUT')) { $psi.EnvironmentVariables.Remove('DCT_SMOKE_OUTPUT') }
    if ($psi.EnvironmentVariables.ContainsKey('DCT_RELAUNCH_DELAY')) { $psi.EnvironmentVariables.Remove('DCT_RELAUNCH_DELAY') }
    foreach ($key in $Environment.Keys) {
        if ($null -eq $Environment[$key]) { $psi.EnvironmentVariables.Remove($key) }
        else { $psi.EnvironmentVariables[$key] = [string]$Environment[$key] }
    }
    $psi.EnvironmentVariables['DCT_SMOKE_OUTPUT'] = $ReportPath

    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $psi
    Write-Host "-> $Label"
    [void]$process.Start()
    $exited = $process.WaitForExit($TimeoutSeconds * 1000)
    if (-not $exited) {
        try { $process.Kill() } catch { }
        Add-Failure "$Label - timed out after $TimeoutSeconds seconds."
        Write-Host "  [FAIL] $Label - timeout" -ForegroundColor Red
        return $null
    }
    $exitCode = $process.ExitCode
    $process.Dispose()

    if ($exitCode -ne 0) {
        Add-Failure "$Label - process exited with code $exitCode."
    }
    if (-not (Test-Path -LiteralPath $ReportPath)) {
        Add-Failure "$Label - smoke report was not written to $ReportPath."
        Write-Host "  [FAIL] $Label - no smoke report" -ForegroundColor Red
        return $null
    }
    try {
        $report = Get-Content -LiteralPath $ReportPath -Raw | ConvertFrom-Json
    } catch {
        Add-Failure "$Label - smoke report is not valid JSON: $($_.Exception.Message)"
        return $null
    }
    Assert-Check "$Label - process exit code 0" ($exitCode -eq 0) "exit code $exitCode"
    Assert-Check "$Label - smoke session ok" ([bool]$report.ok -eq $true) ("error: " + $report.error)
    return $report
}

function Assert-Layout([string]$Label, [string]$Root, [string]$ExpectedRoot) {
    $fullRoot = [System.IO.Path]::GetFullPath($Root).TrimEnd('\')
    $expected = [System.IO.Path]::GetFullPath($ExpectedRoot).TrimEnd('\')
    Assert-Check "$Label - data root is the expected folder" ($fullRoot -ieq $expected) "got '$fullRoot', expected '$expected'"
    foreach ($file in @('app.db', 'settings.json')) {
        Assert-Check "$Label - $file exists in the data folder" (Test-Path -LiteralPath (Join-Path $fullRoot $file) -PathType Leaf)
    }
    foreach ($dir in @('webview', 'backups', 'exports', 'logs')) {
        Assert-Check "$Label - $dir/ exists in the data folder" (Test-Path -LiteralPath (Join-Path $fullRoot $dir) -PathType Container)
        $hasContent = $false
        if (Test-Path -LiteralPath (Join-Path $fullRoot $dir) -PathType Container) {
            $hasContent = @(Get-ChildItem -LiteralPath (Join-Path $fullRoot $dir) -Force -ErrorAction SilentlyContinue).Count -gt 0
        }
        Assert-Check "$Label - $dir/ received app data" $hasContent
    }
    $webviewFiles = @(Get-ChildItem -LiteralPath (Join-Path $fullRoot 'webview') -Recurse -Force -ErrorAction SilentlyContinue)
    Assert-Check "$Label - WebView2 profile lives inside the data folder" ($webviewFiles.Count -gt 0)

    $tmpDir = Join-Path $fullRoot 'tmp'
    $tmpLeftovers = @()
    if (Test-Path -LiteralPath $tmpDir -PathType Container) {
        $tmpLeftovers = @(Get-ChildItem -LiteralPath $tmpDir -Force -ErrorAction SilentlyContinue)
    }
    Assert-Check "$Label - tmp/ is empty after exit" ($tmpLeftovers.Count -eq 0) ("leftovers: " + (($tmpLeftovers | ForEach-Object { $_.Name }) -join ', '))

    $backups = @(Get-ChildItem -LiteralPath (Join-Path $fullRoot 'backups') -Filter '*.db' -File -ErrorAction SilentlyContinue)
    Assert-Check "$Label - at least one backup exists" ($backups.Count -ge 1) "found $($backups.Count)"
    $exports = @(Get-ChildItem -LiteralPath (Join-Path $fullRoot 'exports') -File -ErrorAction SilentlyContinue)
    Assert-Check "$Label - JSON/CSV exports were written to exports/" ($exports.Count -ge 2) "found $($exports.Count)"
}

$before = Get-FootprintSnapshot

try {
    # -----------------------------------------------------------------------
    # 1. --data-dir: fully portable, nothing beside the exe, nothing in AppData.
    # -----------------------------------------------------------------------
    Write-Host ''
    Write-Host 'Run 1: --data-dir (explicit data root, exe in its own folder)'
    $exeDir1 = Join-Path $workspace 'exe-only'
    New-Item -ItemType Directory -Path $exeDir1 -Force | Out-Null
    $exe1 = Join-Path $exeDir1 'Daily Consistency Tracker.exe'
    Copy-Item -LiteralPath $exe -Destination $exe1
    $data1 = Join-Path $workspace 'data-cli'
    $report1 = Invoke-Smoke -Label '--data-dir smoke' -RunExe $exe1 `
        -Arguments @('--data-dir', "`"$data1`"", '--smoke-test') `
        -ReportPath (Join-Path $workspace 'smoke-cli.json') -WorkingDirectory $exeDir1
    if ($report1) {
        Assert-Layout '--data-dir' $data1 $data1
        Assert-Check '--data-dir - report dataRoot matches' (([System.IO.Path]::GetFullPath([string]$report1.dataRoot).TrimEnd('\')) -ieq ([System.IO.Path]::GetFullPath($data1).TrimEnd('\'))) ([string]$report1.dataRoot)
    }
    $exeDir1Entries = @(Get-ChildItem -LiteralPath $exeDir1 -Force | Where-Object { $_.Name -ne 'Daily Consistency Tracker.exe' } | ForEach-Object { $_.Name })
    Assert-Check '--data-dir - nothing was created next to the executable' ($exeDir1Entries.Count -eq 0) ("unexpected: " + ($exeDir1Entries -join ', '))
    Assert-Check '--data-dir - no smoke-result.json leaked into the data folder' (-not (Test-Path -LiteralPath (Join-Path $data1 'smoke-result.json')))

    # -----------------------------------------------------------------------
    # 2. DCT_DATA_DIR: used when --data-dir is absent.
    # -----------------------------------------------------------------------
    Write-Host ''
    Write-Host 'Run 2: DCT_DATA_DIR (environment variable)'
    $exeDir2 = Join-Path $workspace 'exe-env'
    New-Item -ItemType Directory -Path $exeDir2 -Force | Out-Null
    $exe2 = Join-Path $exeDir2 'Daily Consistency Tracker.exe'
    Copy-Item -LiteralPath $exe -Destination $exe2
    $data2 = Join-Path $workspace 'data-env'
    $report2 = Invoke-Smoke -Label 'DCT_DATA_DIR smoke' -RunExe $exe2 `
        -Arguments @('--smoke-test') -Environment @{ DCT_DATA_DIR = $data2 } `
        -ReportPath (Join-Path $workspace 'smoke-env.json') -WorkingDirectory $exeDir2
    if ($report2) {
        Assert-Layout 'DCT_DATA_DIR' $data2 $data2
    }
    $exeDir2Entries = @(Get-ChildItem -LiteralPath $exeDir2 -Force | Where-Object { $_.Name -ne 'Daily Consistency Tracker.exe' } | ForEach-Object { $_.Name })
    Assert-Check 'DCT_DATA_DIR - nothing was created next to the executable' ($exeDir2Entries.Count -eq 0) ("unexpected: " + ($exeDir2Entries -join ', '))

    # -----------------------------------------------------------------------
    # 3. Zero-footprint: executable placed inside its own data folder.
    # -----------------------------------------------------------------------
    Write-Host ''
    Write-Host 'Run 3: zero-footprint mode (exe inside the data folder)'
    $zeroDir = Join-Path $workspace 'zero-footprint'
    New-Item -ItemType Directory -Path $zeroDir -Force | Out-Null
    $exe3 = Join-Path $zeroDir 'Daily Consistency Tracker.exe'
    Copy-Item -LiteralPath $exe -Destination $exe3
    $report3 = Invoke-Smoke -Label 'zero-footprint smoke' -RunExe $exe3 `
        -Arguments @('--data-dir', "`"$zeroDir`"", '--smoke-test') `
        -ReportPath (Join-Path $workspace 'smoke-zero.json') -WorkingDirectory $zeroDir
    if ($report3) {
        Assert-Layout 'zero-footprint' $zeroDir $zeroDir
        Assert-Check 'zero-footprint - no data_location.json bootstrap file was needed' (-not (Test-Path -LiteralPath (Join-Path $zeroDir 'data_location.json')))
    }

    # -----------------------------------------------------------------------
    # 4. No AppData / registry footprint.
    # -----------------------------------------------------------------------
    Write-Host ''
    if ($CheckSetup) {
        Push-Location (Join-Path $PSScriptRoot '..')
        try {
            foreach($mode in @('setup','default')){
                node scripts/screens.mjs $mode
                Assert-Check "Setup crash recovery and $mode folder inventory" ($LASTEXITCODE -eq 0)
            }
        } finally { Pop-Location }
    }
    Write-Host 'Run 4: OS footprint snapshot'
    Start-Sleep -Milliseconds 400
    $after = Get-FootprintSnapshot
    $footprintProblems = @(Compare-Snapshot $before $after)
    Assert-Check 'no new AppData folders or HKCU\Software keys named after the app' ($footprintProblems.Count -eq 0) ($footprintProblems -join '; ')
    foreach ($candidate in (Get-AppDataCandidatePaths)) {
        $wasThere = @($before.Candidates) -contains $candidate
        $isThere = Test-Path -LiteralPath $candidate
        if (-not $wasThere) {
            Assert-Check "not created by the app: $candidate" (-not $isThere)
        } else {
            Write-Host ("  [INFO] already existed before the run (left untouched): {0}" -f $candidate)
        }
    }
}
finally {
    if ($KeepArtifacts) {
        Write-Host ''
        Write-Host "Artifacts kept at: $workspace"
    } else {
        try {
            if ($workspace -match 'dct-verify-') { Remove-Item -LiteralPath $workspace -Recurse -Force -ErrorAction SilentlyContinue }
        } catch { }
    }
}

Write-Host ''
if ($failures.Count -gt 0) {
    Write-Host "PORTABLE VERIFICATION FAILED: $($failures.Count) of $checks check(s) failed." -ForegroundColor Red
    foreach ($failure in $failures) { Write-Host "  - $failure" -ForegroundColor Red }
    exit 1
}
Write-Host "PORTABLE VERIFICATION PASSED: $checks checks." -ForegroundColor Green
exit 0
