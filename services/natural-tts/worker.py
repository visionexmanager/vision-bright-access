"""One reading, in its own process, so that its memory is given back when it ends.

Run by server.py as `python worker.py <job folder>`. The folder holds
`pieces.json` ([{"text", "pause"}]); this writes `result.wav`, keeps `progress`
(pieces done) and `peak_mb` up to date, and on failure leaves the name of the
exception in `error`. Its standard output goes nowhere: the library prints the
text it is speaking, and a sender's words must never reach a log.
"""

import functools
import json
import os
import resource
import sys
import wave
from concurrent.futures import ThreadPoolExecutor

VOICE_DIR = os.environ.get("VOICE_DIR", "/opt/models/voice")
# The setting the owner chose: 16 steps. 32 sounds better and takes twice as
# long or more; set NATURAL_STEPS once the server has the room for it.
STEPS = int(os.environ.get("NATURAL_STEPS", "16"))
SEED = 11
THREADS = int(os.environ.get("OMP_NUM_THREADS", "3"))


def note(folder, name, value):
    with open(os.path.join(folder, name), "w", encoding="utf-8") as f:
        f.write(str(value))


def load():
    import torch
    torch.set_num_threads(THREADS)

    import silma_tts.api as api
    from silma_tts.infer import utils_infer

    reference = os.path.join(VOICE_DIR, "reference.wav")
    with open(os.path.join(VOICE_DIR, "reference.txt"), encoding="utf-8") as f:
        words = f.read()
    # The recording was cut and transcribed when the image was built; the library
    # would do it again, with a recogniser that is not here.
    if not hasattr(api, "preprocess_ref_audio_text") or not hasattr(utils_infer, "ThreadPoolExecutor"):
        raise RuntimeError("silma_tts is not the version this was written for")
    api.preprocess_ref_audio_text = lambda *args, **kwargs: (reference, words)
    # One batch at a time: the library would otherwise run a long piece's batches
    # side by side, each with its own share of memory.
    utils_infer.ThreadPoolExecutor = functools.partial(ThreadPoolExecutor, max_workers=1)
    return api.SilmaTTS(), reference, words


def speak(folder):
    with open(os.path.join(folder, "pieces.json"), encoding="utf-8") as f:
        pieces = json.load(f)
    tts, reference, words = load()
    piece_path = os.path.join(folder, "piece.wav")
    result = os.path.join(folder, "result.part")
    out = None
    try:
        for number, piece in enumerate(pieces, 1):
            tts.infer(ref_file=reference, ref_text=words, gen_text=piece["text"], file_wave=piece_path,
                      seed=SEED, speed=1.0, nfe_step=STEPS, show_info=lambda *args, **kwargs: None)
            with wave.open(piece_path) as heard:
                if out is None:
                    out = wave.open(result, "wb")
                    out.setnchannels(heard.getnchannels())
                    out.setsampwidth(heard.getsampwidth())
                    out.setframerate(heard.getframerate())
                out.writeframes(heard.readframes(heard.getnframes()))
                silence = int(heard.getframerate() * piece["pause"])
                out.writeframes(b"\x00" * silence * heard.getsampwidth() * heard.getnchannels())
            note(folder, "progress", number)
            note(folder, "peak_mb", resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024)
    finally:
        if out is not None:
            out.close()
    os.replace(result, os.path.join(folder, "result.wav"))


if __name__ == "__main__":
    job = sys.argv[1]
    try:
        speak(job)
    except BaseException as error:  # the class only: a message can quote the text
        note(job, "error", type(error).__name__)
        sys.exit(1)
