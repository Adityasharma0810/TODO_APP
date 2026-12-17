<#
.SYNOPSIS
    Guard rails for the "strictly portable" contract of Daily Consistency Tracker.

.DESCRIPTION
    Fails (exit code 1) when the code base shows signs of leaving data outside the
    user-chosen data folder:
      * Tauri / OS AppData path resolver APIs in the Rust backend
      * browser storage (localStorage, IndexedDB, cookies) in the frontend
      * runtime network calls in the frontend
      * extra windows declared in tauri.conf.json (all windows must be built in Rust)
      * WebviewWindowBuilder calls that do not pin a data directory
      * banned plugins (autostart, window-state, log)

    This script is intentionally dependency free so it runs on a bare windows-latest CI runner.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = ''
)

$ErrorActionPreference = 'Stop'
if (-not $RepoRoot) {
    $scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
    $RepoRoot = (Resolve-Path (Join-Path $scriptDir '..')).Path
}
$RepoRoot = [System.IO.Path]::GetFullPath($RepoRoot).TrimEnd('\')
$failures = New-Object System.Collections.Generic.List[string]
$checks = 0

function Add-Failure([string]$message) {
    $script:failures.Add($message)
}

function Get-SourceFiles([string]$relativeDir, [string[]]$extensions) {
    $dir = Join-Path $RepoRoot $relativeDir
    if (-not (Test-Path -LiteralPath $dir)) { return @() }
    $files = @()
    foreach ($ext in $extensions) {
        $files += Get-ChildItem -LiteralPath $dir -Recurse -File -Filter "*$ext"
    }
    return $files
}

function Test-ForbiddenPatterns {
    param(
        [string]$Label,
        [System.IO.FileInfo[]]$Files,
        [string[]]$Patterns,
        [string[]]$ExcludePaths = @()
    )
    $script:checks++
    $hits = 0
    foreach ($file in $Files) {
        $relative = $file.FullName.Substring($RepoRoot.Length).TrimStart('\', '/')
        $skip = $false
        foreach ($exclude in $ExcludePaths) {
            if ($relative -like $exclude) { $skip = $true; break }
        }
        if ($skip) { continue }

        $lineNumber = 0
        foreach ($line in [System.IO.File]::ReadLines($file.FullName)) {
            $lineNumber++
            # Only the read-only previous-version discovery expression is allowed.
            if ($relative -eq 'src-tauri\src\legacy.rs' -and $line.Trim() -ceq 'let root = PathBuf::from(std::env::var_os("APPDATA")?);') { continue }
            foreach ($pattern in $Patterns) {
                if ($line -cmatch $pattern) {
                    Add-Failure "$Label`: $relative`:$lineNumber matches /$pattern/ -> $($line.Trim())"
                    $hits++
                }
            }
        }
    }
    Write-Host ("  [{0}] {1} ({2} files scanned, {3} hit(s))" -f $(if ($hits -eq 0) { 'PASS' } else { 'FAIL' }), $Label, $Files.Count, $hits)
}

Write-Host 'Checking forbidden APIs and portability guard rails...'

# ---------------------------------------------------------------------------
# 1. Rust backend must never use OS / Tauri AppData locations.
# ---------------------------------------------------------------------------
$rustFiles = [System.IO.FileInfo[]](Get-SourceFiles 'src-tauri\src' @('.rs'))
$rustPatterns = @(
    'app_data_dir',
    'app_config_dir',
    'app_cache_dir',
    'app_local_data_dir',
    'app_log_dir',
    'BaseDirectory',
    'dirs::',
    'SHGetKnownFolderPath',
    'FOLDERID_',
    'known_folder',
    '\bAPPDATA\b',
    '\bLOCALAPPDATA\b',
    '\.path\(\)\s*\.\s*(app|data|config|cache|log|local_data|temp|resource|app_data|app_config|app_cache|app_local_data|app_log)_dir'
)
Test-ForbiddenPatterns -Label 'Rust: no AppData / path-resolver APIs' -Files $rustFiles -Patterns $rustPatterns

# ---------------------------------------------------------------------------
# 2. Frontend must not persist app data in the webview profile.
# ---------------------------------------------------------------------------
$frontendFiles = [System.IO.FileInfo[]](Get-SourceFiles 'src' @('.ts', '.tsx', '.js', '.jsx'))
$frontendStoragePatterns = @(
    '\blocalStorage\b',
    '\bsessionStorage\b',
    '\bindexedDB\b',
    '\bdocument\.cookie\b',
    '\bwindow\.name\s*='
)
Test-ForbiddenPatterns -Label 'Frontend: no browser storage' -Files $frontendFiles -Patterns $frontendStoragePatterns

# ---------------------------------------------------------------------------
# 3. Frontend must make zero runtime network requests.
# ---------------------------------------------------------------------------
$frontendNetworkPatterns = @(
    '\bfetch\s*\(',
    '\bXMLHttpRequest\b',
    '\bnew\s+WebSocket\b',
    '\bnew\s+EventSource\b',
    '\bsendBeacon\b',
    '\bimportScripts\s*\('
)
Test-ForbiddenPatterns -Label 'Frontend: no runtime network calls' -Files $frontendFiles -Patterns $frontendNetworkPatterns

# ---------------------------------------------------------------------------
# 4. Every WebviewWindowBuilder must pin its own data directory, and the
#    WEBVIEW2_USER_DATA_FOLDER environment variable must be set at startup.
# ---------------------------------------------------------------------------
$checks++
$builderCount = 0
$dataDirCount = 0
$allRustText = ($rustFiles | ForEach-Object { [System.IO.File]::ReadAllText($_.FullName) }) -join "`n"
$builderCount = ([regex]::Matches($allRustText, 'WebviewWindowBuilder::new\s*\(')).Count
$dataDirCount = ([regex]::Matches($allRustText, '\.data_directory\s*\(')).Count
if ($builderCount -eq 0) {
    Add-Failure 'Windows: no WebviewWindowBuilder::new call was found - expected windows to be created from Rust.'
} elseif ($dataDirCount -lt $builderCount) {
    Add-Failure "Windows: found $builderCount WebviewWindowBuilder::new calls but only $dataDirCount .data_directory(...) calls."
}
$hasWebviewEnv = $allRustText -match 'WEBVIEW2_USER_DATA_FOLDER'
if (-not $hasWebviewEnv) {
    Add-Failure 'Windows: WEBVIEW2_USER_DATA_FOLDER is never set in the Rust backend.'
}
Write-Host ("  [{0}] Windows: every Rust-built window pins a data directory (builders={1}, data_directory={2}, env={3})" -f $(if ($builderCount -gt 0 -and $dataDirCount -ge $builderCount -and $hasWebviewEnv) { 'PASS' } else { 'FAIL' }), $builderCount, $dataDirCount, $hasWebviewEnv)

# ---------------------------------------------------------------------------
# 5. tauri.conf.json must not declare any windows (all windows are Rust-built).
# ---------------------------------------------------------------------------
$checks++
$configPath = Join-Path $RepoRoot 'src-tauri\tauri.conf.json'
try {
    $config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
    $windowCount = @($config.app.windows).Count
    $csp = [string]$config.app.security.csp
    if ($windowCount -ne 0) {
        Add-Failure "tauri.conf.json: app.windows must be empty (found $windowCount) - windows are created in Rust."
    }
    if ($csp -notmatch "default-src 'self'" -or $csp -notmatch "object-src 'none'") {
        Add-Failure 'tauri.conf.json: production CSP is missing or too permissive.'
    }
    if ($config.identifier -ne 'com.dailyconsistency.tracker') {
        Add-Failure "tauri.conf.json: unexpected identifier '$($config.identifier)'."
    }
    if ($config.version -ne '1.0.0') {
        Add-Failure "tauri.conf.json: unexpected version '$($config.version)'."
    }
    if ($config.bundle.targets -notcontains 'nsis') {
        Add-Failure 'tauri.conf.json: bundle.targets must include nsis.'
    }
    $ok = ($windowCount -eq 0 -and $csp -match "default-src 'self'" -and $config.identifier -eq 'com.dailyconsistency.tracker')
    Write-Host ("  [{0}] tauri.conf.json: no declared windows, strict CSP, identifier/version/targets" -f $(if ($ok) { 'PASS' } else { 'FAIL' }))
} catch {
    Add-Failure "tauri.conf.json could not be parsed: $($_.Exception.Message)"
    Write-Host '  [FAIL] tauri.conf.json'
}

# ---------------------------------------------------------------------------
# 6. Banned plugins in Cargo.toml / package.json.
# ---------------------------------------------------------------------------
$checks++
$cargoText = Get-Content -LiteralPath (Join-Path $RepoRoot 'src-tauri\Cargo.toml') -Raw
$packageText = Get-Content -LiteralPath (Join-Path $RepoRoot 'package.json') -Raw
$banned = @('tauri-plugin-autostart', 'tauri-plugin-window-state', 'tauri-plugin-log')
$bannedHits = @()
foreach ($name in $banned) {
    if ($cargoText -match [regex]::Escape($name) -or $packageText -match [regex]::Escape($name)) {
        $bannedHits += $name
    }
}
foreach ($hit in $bannedHits) { Add-Failure "Dependencies: banned plugin '$hit' is referenced." }
Write-Host ("  [{0}] Dependencies: no autostart / window-state / log plugins" -f $(if ($bannedHits.Count -eq 0) { 'PASS' } else { 'FAIL' }))

# ---------------------------------------------------------------------------
# 7. Only the tiny data_location.json bootstrap file may sit next to the exe
#    by default: make sure no other hard-coded file names are written beside it.
# ---------------------------------------------------------------------------
$checks++
$pathsText = Get-Content -LiteralPath (Join-Path $RepoRoot 'src-tauri\src\paths.rs') -Raw
$locationName = ([regex]::Match($pathsText, 'LOCATION_FILE_NAME:\s*&str\s*=\s*"([^"]+)"')).Groups[1].Value
$defaultDirName = ([regex]::Match($pathsText, 'DEFAULT_DATA_DIR_NAME:\s*&str\s*=\s*"([^"]+)"')).Groups[1].Value
if ($locationName -ne 'data_location.json') { Add-Failure "paths.rs: LOCATION_FILE_NAME is '$locationName' (expected data_location.json)." }
if ($defaultDirName -ne 'DCT_Data') { Add-Failure "paths.rs: DEFAULT_DATA_DIR_NAME is '$defaultDirName' (expected DCT_Data)." }
Write-Host ("  [{0}] paths.rs: bootstrap file '{1}' and default folder '{2}'" -f $(if ($locationName -eq 'data_location.json' -and $defaultDirName -eq 'DCT_Data') { 'PASS' } else { 'FAIL' }), $locationName, $defaultDirName)

# ---------------------------------------------------------------------------
Write-Host ''
if ($failures.Count -gt 0) {
    Write-Host "FAILED: $($failures.Count) problem(s) found." -ForegroundColor Red
    foreach ($failure in $failures) { Write-Host "  - $failure" -ForegroundColor Red }
    exit 1
}
Write-Host "OK: all $checks guard-rail checks passed."
exit 0
