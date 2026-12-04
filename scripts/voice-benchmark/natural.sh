#!/usr/bin/env bash
# Measure the natural Arabic voice (SILMA TTS) on the production server: how long
# a second of speech takes, how much memory it needs, and what it sounds like.
#
# Everything happens inside one throwaway Docker container, limited to three cores
# and 6 GB, yielding to every other service, and removed on exit (model weights
# Apache-2.0, code MIT). The downloaded models are kept in $CACHE until a run
# succeeds, because fetching them once took an hour, and deleted then. Nothing is
# installed on the host. It refuses to run when the server is busy. The text spoken is invented
# here; the reference voice is the one SILMA ships for commercial use. The two
# recordings are left in ~/vx-natural-out for the workflow to fetch and delete.
set -uo pipefail

W=/var/tmp/vxnatural
CACHE=/var/tmp/vxnatural-cache
REF_URL=https://raw.githubusercontent.com/SILMA-AI/silma-tts/main/src/silma_tts/infer/ref_audio_samples/silma-ref-voice-commercial.wav
REF_SHA=1c2e349fe42bf562932c00a51001e94970d3c210128e6a1ade89bb18148bd6ec
# What the reference recording says, made elsewhere so that no speech recogniser
# has to be downloaded here.
REF_TEXT_B64="${REF_TEXT_B64:-}"
OUT="$HOME/vx-natural-out"
cleanup() {
  sudo docker rm -f vx-natural >/dev/null 2>&1
  sudo rm -rf "$W"
}
trap cleanup EXIT
sudo rm -rf "$W" "$OUT"
mkdir -p "$W" "$OUT" || exit 1

cores=$(nproc)
load=$(cut -d' ' -f1 /proc/loadavg)
free_mb=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
disk_gb=$(df -BG --output=avail /var/tmp | tail -1 | tr -dc 0-9)
echo "cores=$cores  load1=$load  mem_free_mb=$free_mb  disk_free_gb=$disk_gb"

if awk -v l="$load" -v c="$cores" 'BEGIN{exit !(l > c*0.6)}'; then echo "SKIPPED: the server is busy."; exit 1; fi
if [ "$free_mb" -lt 6500 ]; then echo "SKIPPED: under 6500 MB of memory available."; exit 1; fi
if [ "$disk_gb" -lt 20 ]; then echo "SKIPPED: under 20 GB free."; exit 1; fi

# Everything small that can be wrong is checked before anything large is fetched.
[ -n "$REF_TEXT_B64" ] || { echo "FAILED: no transcript for the reference voice."; exit 1; }
curl -fsSL -o "$W/ref.wav" "$REF_URL" || { echo "FAILED: the reference voice could not be fetched."; exit 1; }
echo "$REF_SHA  $W/ref.wav" | sha256sum -c --status || { echo "FAILED: the reference voice has changed."; exit 1; }
sudo mkdir -p "$CACHE"

cat > "$W/inner.py" <<'PY'
import base64, inspect, os, resource, subprocess, sys, time, wave

SENTENCES = [
    "في قرية صغيرة على كتف الجبل، كانت ليلى تنتظر المطر كل مساء.",
    "قالت لجدتها: هل سيأتي الليلة؟ فابتسمت الجدة وأشارت إلى الغيم البعيد.",
    "وبعد قليل، سمعت القطرات الأولى على السقف، فضحكت من قلبها.",
]
THREADS = 3

import torch
torch.set_num_threads(THREADS)

started = time.time()
from silma_tts.api import SilmaTTS
tts = SilmaTTS()
print(f"load_seconds={time.time() - started:.0f} (includes downloading the model)", flush=True)

reference = "/w/ref.wav"
reference_text = base64.b64decode(os.environ["REF_TEXT_B64"]).decode("utf-8")
accepts_steps = "nfe_step" in inspect.signature(tts.infer).parameters
# 32 steps is the default and what the liked sample used; 16 is half the work.
for steps in ([32, 16] if accepts_steps else [None]):
    frames, params, spent, spoken = [], None, 0.0, 0.0
    for number, sentence in enumerate(SENTENCES):
        path = f"/tmp/{number}.wav"
        extra = {} if steps is None else {"nfe_step": steps}
        began = time.time()
        tts.infer(ref_file=reference, ref_text=reference_text, gen_text=sentence, file_wave=path, seed=11, speed=1.0, **extra)
        took = time.time() - began
        with wave.open(path) as w:
            params = w.getparams()
            seconds = w.getnframes() / w.getframerate()
            frames.append(w.readframes(w.getnframes()))
        frames.append(b"\x00" * (int(params.framerate * 0.35) * params.sampwidth * params.nchannels))
        spent, spoken = spent + took, spoken + seconds
        print(f"steps={steps} sentence={number + 1} synth_seconds={took:.0f} audio_seconds={seconds:.1f}", flush=True)
    with wave.open("/tmp/joined.wav", "wb") as w:
        w.setparams(params)
        w.writeframes(b"".join(frames))
    name = f"silma-{steps or 'default'}-steps"
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-i", "/tmp/joined.wav", "-af",
                    "highpass=f=60,loudnorm=I=-18:TP=-2:LRA=11", "-ar", "44100", "-ac", "1",
                    "-b:a", "128k", f"/out/{name}.mp3"], check=True)
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024
    print(f"RESULT {name}: seconds_to_make_one_second={spent / spoken:.1f} "
          f"audio_seconds={spoken:.1f} peak_memory_mb={peak}", flush=True)
PY

started=$(date +%s)
sudo docker run --name vx-natural --rm \
  --cpus 3 --cpu-shares 256 --memory 6g --memory-swap 6g \
  -e OMP_NUM_THREADS=3 -e HF_HOME=/tmp/hf -e HF_HUB_DISABLE_XET=1 -e REF_TEXT_B64="$REF_TEXT_B64" \
  -v "$W":/w:ro -v "$OUT":/out -v "$CACHE":/tmp/hf \
  python:3.11-slim bash -c '
    set -e
    apt-get update -qq >/dev/null && apt-get install -y -qq ffmpeg build-essential >/dev/null  # cdifflib compiles
    pip install -q --no-cache-dir torch torchaudio torchvision --index-url https://download.pytorch.org/whl/cpu
    pip install -q --no-cache-dir "silma-tts==1.0.5" --extra-index-url https://download.pytorch.org/whl/cpu
    du -sm "$(python -c "import site; print(site.getsitepackages()[0])")" | awk "{print \"python_packages_mb=\" \$1}"
    python /w/inner.py
    du -sm /tmp/hf 2>/dev/null | awk "{print \"downloaded_models_mb=\" \$1}"
  '
code=$?
echo "total_seconds=$(( $(date +%s) - started ))  exit=$code"
[ "$code" = 137 ] && echo "FAILED: the container was stopped for using more than 6 GB."
if [ "$code" = 0 ]; then sudo rm -rf "$CACHE"; echo "The downloaded models were deleted."
else echo "The downloaded models stay in $CACHE for the next try."; fi
exit "$code"
