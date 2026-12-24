<#
.SYNOPSIS
    Reconnect a verified portable EXE to an existing tracker folder and create Windows shortcuts.
.EXAMPLE
    .\scripts\restore-portable.ps1 -DataFolder 'D:\My Tasks' -ExePath '.\daily-consistency-tracker.exe'
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$DataFolder,
    [string]$ExePath,
    [string[]]$ShortcutFolders = @(
        [Environment]::GetFolderPath('Desktop')
        [Environment]::GetFolderPath('Programs')
    )
)
$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath $DataFolder).FullName
if (-not (Test-Path -LiteralPath (Join-Path $root 'app.db') -PathType Leaf)) {
    throw 'Select the existing tracker folder containing app.db.'
}
if ($env:DCT_DATA_DIR) {
    throw 'DCT_DATA_DIR overrides the saved folder. Clear it before restoring the launcher.'
}

$exe = Join-Path $root 'daily-consistency-tracker.exe'
if (-not $ExePath) { $ExePath = $exe }
$source = Get-Item -LiteralPath $ExePath
if ($source.Name -ne 'daily-consistency-tracker.exe' -or $source.VersionInfo.ProductName -ne 'Daily Consistency Tracker') {
    throw 'Use the portable daily-consistency-tracker.exe from the Windows release.'
}
if ((Test-Path -LiteralPath $exe) -and $source.FullName -ne $exe) {
    if ((Get-FileHash -LiteralPath $exe).Hash -ne (Get-FileHash -LiteralPath $source.FullName).Hash) {
        throw "A different executable already exists at $exe. It was left in place."
    }
}

# A relative pointer also works after moving the whole folder. With a missing
# database the tracker will show recovery instead of creating an empty database.
$config = Join-Path $root 'data_location.json'
if (Test-Path -LiteralPath $config) {
    $saved = (Get-Content -LiteralPath $config -Raw -Encoding UTF8 | ConvertFrom-Json).data_root
    if ($saved -ne '.' -and $saved -ne $root) {
        throw "Check the existing data_location.json before continuing. It points elsewhere."
    }
} else {
    $stream = [IO.File]::Open($config, [IO.FileMode]::CreateNew)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes('{"data_root":"."}')
        $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
}
if (-not (Test-Path -LiteralPath $exe)) {
    [IO.File]::Copy($source.FullName, $exe, $false)
}

$shell = New-Object -ComObject WScript.Shell
foreach ($folder in $ShortcutFolders) {
    $path = Join-Path $folder 'Daily Consistency Tracker.lnk'
    if (Test-Path -LiteralPath $path) {
        Write-Warning "Kept existing shortcut at $path. Check its target if needed."
        continue
    }
    $link = $shell.CreateShortcut($path)
    $link.TargetPath = $exe
    $link.WorkingDirectory = $root
    $link.IconLocation = "$exe,0"
    $link.Description = 'Open Daily Consistency Tracker with your saved tasks'
    $link.Save()
    Write-Output "Created $path"
}
Write-Output "Reopen your tracker with $exe"
