$ErrorActionPreference='Stop'
$script=Get-Content "$PSScriptRoot\..\src-tauri\target\release\nsis\x64\installer.nsi" -Raw
$hook=Get-Content "$PSScriptRoot\..\src-tauri\protect-data.nsh" -Raw
if(!$script.Contains('!define INSTALLMODE "currentUser"')){throw "Unexpected installation mode"}
if(!$script.Contains('protect-data.nsh') -or !$hook.Contains('StrCpy $DeleteAppDataCheckboxState 0')){throw "Missing protection"}
$section=$script.Substring($script.IndexOf('Section Uninstall'))
$i=$section.IndexOf('!insertmacro NSIS_HOOK_PREUNINSTALL')
$j=$section.IndexOf('$DeleteAppDataCheckboxState = 1')
if($i -lt 0 -or $j -le $i -or $section.Substring($i,$j-$i).Contains('StrCpy $DeleteAppDataCheckboxState')){throw 'Invalid hook order'}
if($section -match '(?im)^\s*RMDir\s+/r\s+"\$INSTDIR' -or $section.Contains('DCT_Data')){throw "Unsafe uninstall target"}
'PASS generated NSIS script uses currentUser and disables the recursive application-data deletion branch before uninstall.'
