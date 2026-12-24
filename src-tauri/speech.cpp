// One-shot local command recognition. No shared recognizer or network dictation.
#include <windows.h>
#include <sapi.h>
#include <mmsystem.h>
#include <wrl/client.h>
using Microsoft::WRL::ComPtr;

namespace {
struct Apartment {
    HRESULT status = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    ~Apartment() { if (SUCCEEDED(status)) CoUninitialize(); }
};
const wchar_t* commands[] = {
    L"status report", L"how many tasks are left", L"tasks remaining",
    L"open tracker", L"show tasks", L"mini mode", L"mute voice", L"unmute voice"
};
}

// The optional recording is only supplied by the local test runner. The production
// command accepts no file path. All COM references stay on this worker thread.
extern "C" int recognize_command(const wchar_t* recording, int (*cancelled)()) {
    Apartment com;
    if (FAILED(com.status)) return -1;
    ComPtr<ISpRecognizer> engine;
    if (FAILED(CoCreateInstance(CLSID_SpInprocRecognizer, nullptr, CLSCTX_INPROC_SERVER,
                                IID_PPV_ARGS(&engine)))) return -1;
    engine->SetRecoState(SPRST_INACTIVE);
    engine->SetPropertyNum(SPPROP_ADAPTATION_ON, 0);
    ComPtr<ISpStream> stream;
    ComPtr<ISpAudio> mic;
    if (recording) {
        if (FAILED(CoCreateInstance(CLSID_SpStream, nullptr, CLSCTX_INPROC_SERVER,
                                     IID_PPV_ARGS(&stream))) ||
            FAILED(stream->BindToFile(recording, SPFM_OPEN_READONLY, nullptr, nullptr, 0)) ||
            FAILED(engine->SetInput(stream.Get(), TRUE))) return -2;
    } else {
        if (FAILED(CoCreateInstance(CLSID_SpMMAudioIn, nullptr, CLSCTX_INPROC_SERVER,
                                     IID_PPV_ARGS(&mic))) ||
            FAILED(engine->SetInput(mic.Get(), TRUE))) return -2;
    }
    ComPtr<ISpRecoContext> context;
    ComPtr<ISpRecoGrammar> grammar;
    const ULONGLONG events = SPFEI(SPEI_RECOGNITION);
    if (FAILED(engine->CreateRecoContext(&context)) ||
        FAILED(context->SetNotifyWin32Event()) ||
        FAILED(context->SetInterest(events, events)) ||
        FAILED(context->CreateGrammar(1, &grammar)) ||
        FAILED(grammar->ResetGrammar(MAKELANGID(LANG_ENGLISH, SUBLANG_ENGLISH_US)))) return -1;
    SPSTATEHANDLE rule = nullptr;
    if (FAILED(grammar->GetRule(L"Tracker", 1, SPRAF_TopLevel | SPRAF_Active | SPRAF_Dynamic, TRUE, &rule))) return -1;
    for (auto text : commands) {
        if (FAILED(grammar->AddWordTransition(rule, nullptr, text, L" ", SPWT_LEXICAL, 1, nullptr))) return -1;
    }
    if (cancelled()) return -3;
    if (FAILED(grammar->Commit(0)) ||
        FAILED(grammar->SetRuleIdState(1, SPRS_ACTIVE)) ||
        FAILED(engine->SetRecoState(SPRST_ACTIVE_ALWAYS))) return -2;
    const auto end = GetTickCount64() + 6500;
    while (!cancelled() && GetTickCount64() < end) {
        const auto wait = WaitForSingleObject(context->GetNotifyEventHandle(), 100);
        if (wait == WAIT_FAILED) return -2;
        if (wait != WAIT_OBJECT_0) continue;
        SPEVENT event{};
        ULONG fetched = 0;
        while (context->GetEvents(1, &event, &fetched) == S_OK && fetched) {
            if (event.elParamType != SPET_LPARAM_IS_OBJECT || !event.lParam) continue;
            ComPtr<ISpRecoResult> result;
            result.Attach(reinterpret_cast<ISpRecoResult*>(event.lParam));
            SPPHRASE* phrase = nullptr;
            if (FAILED(result->GetPhrase(&phrase))) continue;
            const bool confident = phrase->Rule.Confidence >= SP_NORMAL_CONFIDENCE;
            CoTaskMemFree(phrase);
            if (!confident) continue;
            WCHAR* words = nullptr;
            if (FAILED(result->GetText(0, SP_GETWHOLEPHRASE, FALSE, &words, nullptr))) continue;
            int id = 0;
            for (int i=0; i<static_cast<int>(_countof(commands)); ++i)
                if (_wcsicmp(words, commands[i])==0) id=i+1;
            CoTaskMemFree(words);
            if (id) return id;
        }
    }
    return cancelled() ? -3 : 0;
}

// The worker owns the PCM buffer until waveOut has released it. Wake promptly
// on mute, switching companions, or a newer report replacing this one.
extern "C" int speak_pcm(const char* pcm, DWORD size, unsigned long long ticket,
                         int (*cancelled)(unsigned long long)) {
    WAVEFORMATEX format{WAVE_FORMAT_PCM, 1, 22050, 44100, 2, 16, 0};
    HWAVEOUT out = nullptr;
    HANDLE wake = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    if (!wake) return -1;
    int status = -1;
    if (waveOutOpen(&out, WAVE_MAPPER, &format, reinterpret_cast<DWORD_PTR>(wake),
                    0, CALLBACK_EVENT) == MMSYSERR_NOERROR) {
        WAVEHDR header{};
        header.lpData = const_cast<char*>(pcm);
        header.dwBufferLength = size;
        if (waveOutPrepareHeader(out, &header, sizeof(header)) == MMSYSERR_NOERROR) {
            if (!cancelled(ticket) && waveOutWrite(out, &header, sizeof(header)) == MMSYSERR_NOERROR) {
                const auto end = GetTickCount64() + size / 44 + 1500;
                while (!cancelled(ticket) && GetTickCount64() < end && !(header.dwFlags & WHDR_DONE))
                    WaitForSingleObject(wake, 40);
                if (header.dwFlags & WHDR_DONE) status = 0;
                else waveOutReset(out);
            }
            waveOutUnprepareHeader(out, &header, sizeof(header));
        }
        waveOutClose(out);
    }
    CloseHandle(wake);
    return status;
}
