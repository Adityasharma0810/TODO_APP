"""Build the offline English voice bank. No model or Python install at runtime.

Run from the repository root with kokoro-onnx==0.6.1, CPU onnxruntime and
FFmpeg. Place kokoro-v1.0.int8.onnx and voices-v1.0.bin in .verify/tts
from https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0
"""
from pathlib import Path
import struct
import subprocess
import wave

import numpy as np
import onnxruntime as ort
from kokoro_onnx import Kokoro

root = Path(".verify/tts")
options = ort.SessionOptions()
options.intra_op_num_threads = 3
session = ort.InferenceSession(str(root / "kokoro-v1.0.int8.onnx"), options,
                               providers=["CPUExecutionProvider"])
voices = str(root / "voices-v1.0.bin")
tts = Kokoro.from_session(session, voices)
with np.load(voices) as profiles:
    voice = (0.62 * profiles["bm_george"] + 0.25 * profiles["bm_fable"]
             + 0.13 * profiles["bm_lewis"]).astype(np.float32)

words = ("zero one two three four five six seven eight nine ten eleven twelve "
         "thirteen fourteen fifteen sixteen seventeen eighteen nineteen").split()
tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split()


def number(n):
    if n < 20:
        return words[n]
    return tens[n // 10] + (" " + words[n % 10] if n % 10 else "")


lines = {
    "done0": "Very good, sir.",
    "done1": "Task complete, sir.",
    "done2": "Nicely done, sir.",
    "done3": "Consider it done, sir.",
    "status": "Of course, sir.",
    "inactive": "Sir, it's been four hours since you last completed a task.",
    "first": "Sir, you haven't completed a task in the last four hours.",
    "clear": "Your schedule is clear for today.",
    "all0": "Excellent work, sir. That's everything for today.",
    "all1": "All tasks complete, sir. Enjoy the rest of your day.",
    "all2": "Very good, sir. Nothing left on today's list.",
    "ready": "Good to see you, sir. All systems online.",
    "left1": "Just one task remains for today.",
    "prefix": "You have",
    "suffix": "tasks remaining today.",
    "hundred": "hundred",
    "thousand": "thousand",
    "million": "million",
}
for n in range(2, 41):
    count = number(n)
    lines[f"left{n}"] = [
        f"You have {count} tasks remaining today.",
        f"{count} tasks left on today's list.",
        f"There are {count} tasks still to go today.",
    ][n % 3]
for n in [*range(1, 20), *range(20, 100, 10)]:
    lines[f"n{n}"] = number(n)
bank = bytearray()
rendered = {}
for key, text in lines.items():
    print(key, text, flush=True)
    samples, rate = tts.create(text, voice=voice, speed=1.02, lang="en-gb")
    pcm = subprocess.run([
        "ffmpeg", "-loglevel", "error", "-f", "f32le", "-ar", str(rate), "-ac", "1",
        "-i", "-", "-af", "highpass=f=90,equalizer=f=2900:t=q:w=1.7:g=2.4,"
        "acompressor=threshold=0.1:ratio=2:attack=7:release=65:makeup=1.6,"
        "aecho=0.9:0.96:22|41:0.085|0.035,alimiter=limit=0.94",
        "-ar", "22050", "-f", "s16le", "-"
    ], input=samples.astype("<f4").tobytes(), stdout=subprocess.PIPE, check=True).stdout
    if len(pcm) < 6500:
        raise ValueError(key)
    rendered[key] = pcm
    bank.extend(struct.pack("<12sI", key.encode(), len(pcm)))
    bank.extend(pcm)
output = Path("src-tauri/voice")
output.mkdir(exist_ok=True)
(output / "assistant.pcm").write_bytes(bank)
for name, keys in {"sample": ["done1", "left3"], "reminder": ["first", "left2"],
                   "ready": ["ready"]}.items():
    with wave.open(str(root / (name + ".wav")), "wb") as stream:
        stream.setparams((1, 2, 22050, 0, "NONE", "NONE"))
        stream.writeframes(bytes(4000).join(rendered[k] for k in keys))
print(len(lines), "units,", len(bank), "bytes")
