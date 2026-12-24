# Run in Windows PowerShell from an x64 MSVC developer shell with US English speech.
# Exercise the production grammar using synthesized files, without opening the mic.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$folder = New-Item -ItemType Directory -Force .verify/commands
$phrases = @('status report', 'how many tasks are left', 'tasks remaining', 'open tracker',
             'show tasks', 'mini mode', 'mute voice', 'unmute voice')
$files = foreach ($phrase in $phrases) {
    $path = Join-Path $folder "$phrase.wav"
    $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
    try {
        $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(
            16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
            [System.Speech.AudioFormat.AudioChannel]::Mono)
        $voice.SetOutputToWaveFile($path, $format)
        $voice.Volume = 65
        $prompt = New-Object System.Speech.Synthesis.PromptBuilder
        $prompt.AppendBreak([TimeSpan]::FromMilliseconds(750))
        $prompt.AppendText($phrase)
        $prompt.AppendBreak([TimeSpan]::FromMilliseconds(1500))
        $voice.Speak($prompt)
    } finally { $voice.Dispose() }
    $path
}
@"
#include <cstdio>
extern "C" int recognize_command(const wchar_t*, int (*)());
int running() { return 0; }
int wmain(int argc, wchar_t** argv) {
    if (argc != 9) return 1;
    for (int i=1; i<argc; ++i) {
        const int result=recognize_command(argv[i], running);
        wprintf(L"%ls => %d\n", argv[i], result);
        if (result != i) return 1;
    }
    return 0;
}
"@ | Set-Content -Encoding ASCII .verify/commands/probe.cpp
cl.exe /nologo /EHsc /std:c++17 src-tauri/speech.cpp .verify/commands/probe.cpp /Fo.verify/commands/ /Fe.verify/commands/probe.exe /link winmm.lib sapi.lib ole32.lib uuid.lib
if ($LASTEXITCODE) { throw 'Could not build the speech probe' }
& .verify/commands/probe.exe @files
if ($LASTEXITCODE) { throw 'Offline recognition failed' }
Write-Output 'PASS 8 commands, local SAPI audio input only'
