"""Reads one JSON string per line and answers with the length of a WAV file, then the file.

Runs the Kokoro voice model on this computer. An empty answer (length 0) means it failed.
Ends when Ami does, and after a quiet minute, to give the memory back.
"""

import io
import json
import os
import sys
import threading
import wave

import numpy as np
from kokoro_onnx import Kokoro

QUIET_SECONDS = 60

out = sys.stdout.buffer
sys.stdout = sys.stderr  # nothing else may print into the answers
model = Kokoro(sys.argv[1], sys.argv[2])


def wav(text: str) -> bytes:
    # A little fast, because Ami plays it slower to make it deeper.
    samples, rate = model.create(text, voice="am_michael", speed=1.1, lang="en-us")
    file = io.BytesIO()
    with wave.open(file, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
    return file.getvalue()


while True:
    timer = threading.Timer(QUIET_SECONDS, os._exit, [0])
    timer.daemon = True
    timer.start()
    line = sys.stdin.readline()
    timer.cancel()
    if not line:
        break
    try:
        sound = wav(json.loads(line))
    except Exception as e:
        print(e, file=sys.stderr)
        sound = b""
    out.write(b"%d\n" % len(sound) + sound)
    out.flush()
