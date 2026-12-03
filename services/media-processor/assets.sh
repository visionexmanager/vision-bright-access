#!/bin/sh
# The studio's ready music and recorded sounds, made from their sources.
#
#   assets.sh <downloaded sources> <where to put the results>
#
# The Dockerfile downloads the sources, checks each against its sha256 and then
# runs this. Every one is published as CC0 on its own page at opengameart.org:
#
#   calm1.mp3    "Calm Piano 1 (Vaporware)" by cynicmusic   /content/calm-piano-1-vaporware
#   emo1.ogg     "Emotional Piano" by Centurion_of_war      /content/emotional-piano-0
#   power1.mp3   "A Legend Will Rise" by CodeManu           /content/a-legend-will-rise-orchestral
#   wave1-4.flac "Beach Ocean Waves" by qubodup             /content/beach-ocean-waves
#   rain/3.ogg   "Rain (loopable)" by Ylmir                 /content/rain-loopable
#   chime.mp3    "The Chime" by Pro Sensory                 /content/the-chime
#   whoosh.wav   "Air whoosh" by pyranostudios              /content/air-whoosh
set -eu
src=$1
out=$2
mkdir -p "$out"

make() { ffmpeg -nostdin -hide_banner -loglevel error -y "$@"; }
# Silence at either end, which a loop would repeat.
trim="silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse"
tracks="-ar 48000 -ac 2 -c:a libmp3lame -b:a 160k"
sounds="-ar 48000 -ac 2 -sample_fmt s16"

make -i "$src/calm1.mp3" -map 0:a:0 -af "$trim" $tracks "$out/music-calm.mp3"
make -i "$src/emo1.ogg" -map 0:a:0 -af "$trim" $tracks "$out/music-emotional.mp3"
make -i "$src/power1.mp3" -map 0:a:0 -af "$trim" $tracks "$out/music-powerful.mp3"

# A bed that repeats: its last second is faded into its first, so that where it
# starts again cannot be heard.
loop() {
  make -i "$1" -filter_complex \
    "[0:a]asplit=2[x][y];[x]atrim=start=1,asetpts=PTS-STARTPTS[body];[y]atrim=0:1[head];[body][head]acrossfade=d=1[out]" \
    -map "[out]" $sounds "$2"
}

make -i "$src/wave1.flac" -i "$src/wave2.flac" -i "$src/wave3.flac" -i "$src/wave4.flac" \
  -filter_complex "[0][1]acrossfade=d=0.8[a];[a][2]acrossfade=d=0.8[b];[b][3]acrossfade=d=0.8[out]" \
  -map "[out]" $sounds "$out/waves-once.wav"
loop "$out/waves-once.wav" "$out/waves.flac"
rm "$out/waves-once.wav"
loop "$src/rain/3.ogg" "$out/rain.flac"

make -i "$src/chime.mp3" -map 0:a:0 \
  -af "atrim=0:2.4,afade=t=out:st=1.2:d=1.2,loudnorm=I=-22:TP=-3" $sounds "$out/chime.wav"
# The file holds several sweeps; this is the first. It is set back so that its
# loudest moment falls where a scene changes.
make -i "$src/whoosh.wav" -map 0:a:0 \
  -af "atrim=0:0.85,afade=t=out:st=0.6:d=0.25,loudnorm=I=-20:TP=-3,adelay=200:all=1" $sounds "$out/whoosh.wav"
