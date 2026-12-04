# The natural Arabic voice: SILMA TTS (code MIT, weights Apache-2.0) with the
# reference voice SILMA ships for commercial use. Audio made with it is
# synthetic and is to be presented as such.
#
# A container of its own: it needs PyTorch and about 3 GB of packages beside 3 GB
# of models, none of which belong in the processor that parses files from the
# internet, or in the small fast voice service.
#
# Everything is fetched while the image is built, and checked (prepare.py). At run
# time the model hub is switched off, so a missing file fails instead of being
# downloaded.

FROM python:3.11-slim

ENV HOME=/opt/models/home \
    HF_HOME=/opt/models/hf \
    HF_HUB_DISABLE_XET=1 \
    VOICE_DIR=/opt/models/voice \
    PYTHONUNBUFFERED=1

# The versions that were measured on the server. cdifflib compiles from source,
# so a compiler is needed for the length of this one step.
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends ffmpeg build-essential >/dev/null \
 && pip install -q --no-cache-dir "torch==2.15.0" torchaudio torchvision --index-url https://download.pytorch.org/whl/cpu \
 && pip install -q --no-cache-dir "silma-tts==1.0.5" --extra-index-url https://download.pytorch.org/whl/cpu \
 && apt-get purge -y -qq build-essential >/dev/null \
 && apt-get autoremove -y -qq >/dev/null \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY prepare.py ./

# The speech recogniser used once on the reference recording lives in /tmp and is
# deleted in the same layer, so it is not part of the image.
RUN mkdir -p /opt/models/home /opt/models/voice \
 && HF_HOME=/tmp/asr python /app/prepare.py reference \
 && rm -rf /tmp/asr /tmp/reference-original.wav /tmp/tmp*.wav

RUN python /app/prepare.py models \
 && chmod -R a+rX /opt/models

COPY server.py worker.py ./

# Never root. The deploy runs it read-only with a tmpfs for /tmp.
RUN useradd --system --uid 10001 --no-create-home tts
USER 10001

ENV PORT=8091 HOST=0.0.0.0 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
    OMP_NUM_THREADS=3 \
    MPLCONFIGDIR=/tmp/matplotlib NUMBA_CACHE_DIR=/tmp/numba
EXPOSE 8091
CMD ["python", "/app/server.py"]
