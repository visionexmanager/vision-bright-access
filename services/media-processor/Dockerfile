# The local processing service: what Visionex can do to a file without sending
# it anywhere.
#
# ── Why a container and not just apt on the host ────────────────────────────
#
# Everything installed below parses hostile input for a living. Tesseract reads
# whatever bytes it is handed; ffmpeg has a demuxer for almost every container
# format ever shipped; zbar decodes arbitrary images. That is a large parsing
# surface, and it is being pointed at files that arrived from the internet.
#
# The host runs the live website. Isolating this from it is the whole reason the
# audit called sandboxing a requirement rather than a nicety: a bug in a decoder
# should cost a container, not visionex.app.
#
# ── Debian rather than Alpine ───────────────────────────────────────────────
#
# Alpine would be smaller, but Tesseract's language data packaging is better on
# Debian and the Arabic model is what this channel actually needs. A hundred
# megabytes is not worth a worse `ara.traineddata`.

FROM node:22-bookworm-slim

# ── The tools ────────────────────────────────────────────────────────────────
#
# tesseract-ocr-ara is the one that matters here. Arabic is the language most of
# this channel's traffic arrives in, and the default English-only install would
# have made local OCR useless for exactly the people it is for.
#
# `--no-install-recommends` keeps the image to what is named: without it,
# ffmpeg alone pulls in most of a desktop.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      tesseract-ocr \
      tesseract-ocr-ara \
      tesseract-ocr-eng \
      tesseract-ocr-osd \
      tesseract-ocr-fas \
      tesseract-ocr-urd \
      tesseract-ocr-fra \
      tesseract-ocr-spa \
      tesseract-ocr-deu \
      tesseract-ocr-ita \
      tesseract-ocr-por \
      tesseract-ocr-tur \
      tesseract-ocr-rus \
      tesseract-ocr-hin \
      tesseract-ocr-ben \
      tesseract-ocr-jpn \
      tesseract-ocr-kor \
      tesseract-ocr-chi-sim \
      tesseract-ocr-chi-tra \
      ffmpeg \
      libheif-examples \
      zbar-tools \
      unzip \
      poppler-utils \
      curl \
      ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# ── The document engine ──────────────────────────────────────────────────────
#
# LibreOffice, headless: PDF to Word and back, Word/Excel/PowerPoint to PDF.
# Writer, Calc and Impress are the three formats people send; Draw is what opens
# a PDF. No Java and no GUI libraries beyond what those four pull in.
#
# The fonts are the other half of the install. A conversion to PDF draws the
# page with whatever fonts the container has, so without an Arabic-capable face
# every Arabic letter would come out as a box. fonts-noto-core carries the Arabic
# (Naskh and Sans), Hebrew, Devanagari, Bengali, Thai and the other non-CJK
# scripts; fonts-noto-cjk covers Chinese, Japanese and Korean; Amiri and
# Liberation are what Word documents most often name, so layout keeps their
# metrics.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libreoffice-core \
      libreoffice-writer \
      libreoffice-calc \
      libreoffice-impress \
      libreoffice-draw \
      fonts-noto-core \
      fonts-noto-cjk \
      fonts-hosny-amiri \
      fonts-liberation \
      fonts-dejavu-core \
 && fc-cache -f \
 && apt-get clean

# ── The Arabic model: tessdata_best, pinned ──────────────────────────────────
#
# The Debian package ships the "fast" Arabic model. Measured 2026-10-27 on a real
# printed certificate and a real Lebanese residence form, tessdata_best read the
# body text with the words in the right order, including the full legal warning
# sentence. The sha256 is of the 4.1.0 tag, so a moved branch cannot swap it, and
# the build fails if the download is not exactly this file.
RUN curl -fsSL -o /tmp/ara.traineddata \
      https://github.com/tesseract-ocr/tessdata_best/raw/4.1.0/ara.traineddata \
 && echo "ab9d157d8e38ca00e7e39c7d5363a5239e053f5b0dbdb3167dde9d8124335896  /tmp/ara.traineddata" | sha256sum -c - \
 && install -m 0644 /tmp/ara.traineddata "$(dirname "$(find /usr/share -name ara.traineddata | head -n1)")/ara.traineddata" \
 && rm /tmp/ara.traineddata

# ── The studio's ready music and recorded sounds ─────────────────────────────
#
# CC0 files, fetched rather than committed and pinned the same way: the build
# fails if any of them is not exactly the file that was listened to. Sources and
# authors are listed in assets.sh, which turns them into what the studio plays.
COPY assets.sh /tmp/assets.sh
RUN set -eu \
 && mkdir -p /tmp/sources/rain && cd /tmp/sources \
 && B=https://opengameart.org/sites/default/files \
 && curl -fsSL -o calm1.mp3 "$B/003_Vaporware_2.mp3" \
 && curl -fsSL -o emo1.ogg "$B/emotional_piano_solo_0.ogg" \
 && curl -fsSL -o power1.mp3 "$B/A%20Legend%20Will%20Rise.mp3" \
 && for n in 1 2 3 4; do curl -fsSL -o "wave$n.flac" "$B/wave_0${n}_cc0-18363__jasinski__alkaibeach.flac"; done \
 && curl -fsSL -o rain.zip "$B/Rain%20OGG.zip" \
 && curl -fsSL -o chime.mp3 "$B/the_chime_0.mp3" \
 && curl -fsSL -o whoosh.wav "$B/whoosh2_0.wav" \
 && printf '%s  %s\n' \
      1697fa1b7ed6f3fe1eca4daa4f9d1a2eb3db8fe40a0f3c283529ab47e57b5b38 calm1.mp3 \
      78fd14ad3cb28e9f9f608f15efa1eeaceefde2f045db189b8d18d971d3f22c58 emo1.ogg \
      6c38472a541777c3ac2826e8623f1424a1d2ccc3757e16cafb270b004e64a65b power1.mp3 \
      fcfca178eca2eac536e8c2a4ed5cf8096e44c921acd587047b3d9f1d7845435c wave1.flac \
      53b5c28c0edc36f049e77e65f2cf8a86135103328c44c1507c416e6469d18096 wave2.flac \
      fc795f95f352b354867d69a587daecb8815334e28e3b56a7798c5f3005349054 wave3.flac \
      3c490e736365fdd617ce8405470d8878fc6146d9a8dba448d622addb01cfff3b wave4.flac \
      e68f3e1c77493cf43bec84cebff5043bff6be9ce16d59b24caa988cd460aa75b rain.zip \
      909c8baff85ea59828e91849316291a2a83fef7bff2b222a5e753c5f9541bde9 chime.mp3 \
      d3fbff5bb78b289af16b2dfa29083f07ef83b0cbaff4514c48dfda16d082b468 whoosh.wav \
    | sha256sum -c - \
 && unzip -q rain.zip -d rain \
 && sh /tmp/assets.sh /tmp/sources /opt/montage-assets \
 && rm -f rain/*.ogg ./*.mp3 ./*.ogg ./*.flac ./*.wav ./*.zip /tmp/assets.sh \
 && cd / && rmdir /tmp/sources/rain /tmp/sources

# ── Who it runs as ───────────────────────────────────────────────────────────
#
# Never root. The `node` user ships with the base image; it owns nothing on the
# host and can write only to the tmpfs the container is given at runtime.
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node src/ ./src/

USER node

# No dependencies to install: the service is plain Node with no packages. That
# is deliberate for something that will eventually be reachable from the
# internet — there is no lockfile to audit and no transitive code in the path.

ENV NODE_ENV=production \
    HOME=/tmp \
    PORT=8081 \
    HOST=0.0.0.0

EXPOSE 8081

# The health endpoint is the readiness signal the deploy workflow waits on, so
# it is also the container's own check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8081/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.mjs"]
