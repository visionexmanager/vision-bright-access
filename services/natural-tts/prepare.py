"""Everything the natural voice needs, fetched while the image is built.

Two steps, run separately (see the Dockerfile):

  reference  The reference voice SILMA ships for commercial use is longer than the
             library accepts, so the library cuts it and transcribes what is left
             with a speech recogniser of about 1.6 GB. That happens here, once:
             the cut recording and its words are kept, and the recogniser is not.
             This is the same recording and the same words as the sample the
             owner heard.
  models     The voice, its vocoder and the diacritiser, each large file checked
             against its SHA-256. A build that downloads anything else fails.
"""

import hashlib
import os
import shutil
import sys
import urllib.request

REFERENCE_URL = ("https://raw.githubusercontent.com/SILMA-AI/silma-tts/main/"
                 "src/silma_tts/infer/ref_audio_samples/silma-ref-voice-commercial.wav")
REFERENCE_SHA256 = "1c2e349fe42bf562932c00a51001e94970d3c210128e6a1ade89bb18148bd6ec"
PINNED = (
    ("silma-ai/silma-tts", "model.pt", "f43256d0b78b8803c638aed0875da5a4b372b4a784690a0156e5baff14f7336c"),
    ("silma-ai/silma-tts", "vocab.txt", None),
    ("charactr/vocos-mel-24khz", "config.yaml", None),
    ("charactr/vocos-mel-24khz", "pytorch_model.bin",
     "97ec976ad1fd67a33ab2682d29c0ac7df85234fae875aefcc5fb215681a91b2a"),
)
OUT = os.environ.get("VOICE_DIR", "/opt/models/voice")


def sha256_of(path):
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def check(path, expected):
    found = sha256_of(path)
    if found != expected:
        sys.exit(f"checksum mismatch for {os.path.basename(path)}: {found}")


def prepare_reference():
    from silma_tts.infer.utils_infer import preprocess_ref_audio_text

    original = "/tmp/reference-original.wav"
    urllib.request.urlretrieve(REFERENCE_URL, original)
    check(original, REFERENCE_SHA256)
    # No text given: the library cuts the recording and writes down what it hears.
    processed, words = preprocess_ref_audio_text(original, "")
    if not any("؀" <= ch <= "ۿ" for ch in words):
        sys.exit("the reference recording was not transcribed")
    os.makedirs(OUT, exist_ok=True)
    shutil.copyfile(processed, os.path.join(OUT, "reference.wav"))
    with open(os.path.join(OUT, "reference.txt"), "w", encoding="utf-8") as f:
        f.write(words)
    # A published recording of an invented-for-the-library sentence, nobody's text.
    print(f"reference words: {words}")


def fetch_models():
    from huggingface_hub import hf_hub_download
    from silma_tts.infer.utils_infer import load_tashkeel_model

    # No revision: the library asks for the main branch, and offline mode answers
    # only for a name it has seen. The checksum is what pins the content.
    for repo, name, expected in PINNED:
        path = hf_hub_download(repo, name)
        if expected:
            check(path, expected)
        print(f"fetched {repo}/{name}")
    load_tashkeel_model()
    print("fetched the diacritiser")


if __name__ == "__main__":
    {"reference": prepare_reference, "models": fetch_models}[sys.argv[1]]()
