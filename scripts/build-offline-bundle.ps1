param([string]$Cab="",[switch]$ExtractOnly)
$ErrorActionPreference="Stop"
Set-Location "$PSScriptRoot\.."
$version='159.0.4402.55'
$url="https://msedge.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/23187849-6448-4ddb-a795-f73e2e5381e5/Microsoft.WebView2.FixedVersionRuntime.$version.x64.cab"
$sha='959CD7B6A485455E48C4434C8A91D41D35D2F46412AB4C9A75DEF82320BE3FE4'
$work = New-Item -ItemType Directory -Force ".verify\fixed-$version"
if(!$Cab){
 $Cab=Join-Path $work 'webview.cab'
 if(!(Test-Path $Cab)){curl.exe -fLS --retry 3 $url -o $Cab}
}
if((Get-FileHash $Cab).Hash -ne $sha){throw 'WebView2 hash mismatch'}
$stage=New-Item -ItemType Directory -Force "$work\package"
$runtime="$stage\WebView2Runtime"
if(!(Test-Path "$runtime\msedgewebview2.exe")){
 expand.exe -F:* (Resolve-Path $Cab) $work | Out-Null
 if($LASTEXITCODE){throw 'CAB extraction failed'}
 $folder=Get-Item "$work\Microsoft.WebView2.FixedVersionRuntime.$version.x64"
 Move-Item -LiteralPath $folder.FullName -Destination $runtime
}
if((Get-Item "$runtime\msedgewebview2.exe").VersionInfo.ProductVersion -notlike "$version*"){throw "Unexpected runtime version"}
if($ExtractOnly){return}
$release='src-tauri\target\release'
Copy-Item "$release\daily-consistency-tracker.exe" $stage -Force
"Extract everything together. Run daily-consistency-tracker.exe. Keep WebView2Runtime beside the executable. Runtime $version is fixed and must be updated manually." | Set-Content "$stage\README.txt"
tar.exe -a -cf "$release\Daily-Consistency-Tracker-offline-x64.zip" -C $stage README.txt daily-consistency-tracker.exe WebView2Runtime
if($LASTEXITCODE){throw "ZIP failed"}
