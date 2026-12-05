// A montage: recordings, music, photos and videos, mastered to one MP3 or MP4.
//
// Everything is optional except that there must be something to make:
//   * recordings are joined in order, with a breath between them;
//   * music tracks are joined with a crossfade and step back under speech;
//   * photos and videos play in the order they were sent;
//   * a title, a closing credit and the poem's lines are drawn over them.
//
// Nothing here reaches the network, and every value that reaches a command line
// is a number computed here or a string from a table in this file. Caller text
// goes into a subtitle file with ffmpeg's markup removed, never onto a command
// line.
//
// The voice is polished before anything else (mud down, presence and air up,
// esses tamed), and a room around it is a real convolution whose level is
// measured, not guessed: the filter's own gain differs between ffmpeg versions.
// Photos zoom and drift, scenes dissolve into each other, and a change between
// two photos lands on a hit in the music when there is one close enough.
//
// Levels are set by measuring each stem and applying one fixed gain. A
// single-pass `loudnorm` over the finished mix rides the level up whenever the
// voice stops, which undoes the ducking in exactly the places it matters.
//
// The picture is encoded one segment at a time and the segments are joined
// without re-encoding. One filter graph over a dozen inputs holds them all in
// memory at once; this holds one.

import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MAX_VOICE_BYTES = 16 * 1024 * 1024;
export const MAX_MUSIC_BYTES = 16 * 1024 * 1024;
export const MAX_PICTURE_BYTES = 6 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 16 * 1024 * 1024;
// 4,000 characters of Arabic is a little over 8 KB in UTF-8.
export const MAX_VERSES_BYTES = 16 * 1024;
export const MAX_CAPTION_BYTES = 400;
/** Every part together. Under the proxy's 40 MB ceiling, with room to spare. */
export const MAX_MONTAGE_BODY_BYTES = 39 * 1024 * 1024;

export const MAX_VOICES = 3;
export const MAX_TRACKS = 3;
export const MAX_CLIPS = 12;

/** A longer result is refused, never cut: half a poem is not a result. */
export const MAX_TOTAL_SECONDS = 300;
export const MAX_VOICE_SECONDS = MAX_TOTAL_SECONDS;
/**
 * With `job=1`: a montage that may outlast the request that asked for it. Half
 * an hour is what still fits in one WhatsApp audio or video message (16 MB).
 */
export const LONG_MAX_SECONDS = 1800;
export const LONG_TIMEOUT_MS = 20 * 60_000;
/** A picture that moves needs far more than a held photo, so those stop sooner. */
export const LONG_VIDEO_MAX_SECONDS = 600;
export const MAX_VERSE_LINES = 80;
export const MAX_VERSE_CHARS = 140;
export const MAX_CAPTION_CHARS = 80;
/**
 * For the whole render, every pass together. Under the proxy's 120 s, so a slow
 * render is reported by name and not as a gateway error.
 */
export const MONTAGE_TIMEOUT_MS = 105_000;

const VOICE_LUFS = -17;
const MASTER_LUFS = -16;
const VOICE_GAP_SECONDS = 0.8;
const CROSSFADE_SECONDS = 2;
export const FPS = 24;
/** Past the ordinary limit: fewer frames a second, so that half an hour is drawn in minutes and fits. */
export const LONG_FPS = 12;
/** Longer results are drawn smaller, so that they still render in time. */
export const FULL_SIZE_UP_TO_SECONDS = 150;
const MIN_STILL_SECONDS = 3;
const MAX_SEGMENTS = 40;
const LONG_MAX_SEGMENTS = 240;
/** More than this is not read out, and would not fit a response header. */
const DESCRIBED_SEGMENTS = 40;
/** How much larger than the frame a moving photo is composed. */
const MOTION_ROOM = 1.08;
/** The same for the stronger motion: more travel, so the photo is drawn a little smaller. */
const LIVELY_ROOM = 1.18;
/** A zoom costs about twice a drift to draw, so only shorter results get one. */
export const ZOOM_UP_TO_SECONDS = 90;
export const DISSOLVE_SECONDS = 0.7;
/** How far a change of photo may move to meet the music, and the shortest it may leave. */
export const HIT_REACH_SECONDS = 0.6;
const MIN_SNAPPED_SECONDS = 1.5;
const HIT_RATE = 8000;
/** WhatsApp takes 16 MB; the picture's budget leaves room for the container. */
const TARGET_BYTES = 15 * 1024 * 1024;
const AUDIO_KBPS = 128;

/**
 * `musicLufs` is how loud the music is on its own; under speech the compressor
 * pulls it further down, and `release` is how slowly it comes back.
 */
export const STYLES = {
  calm: { intro: 5, outro: 6, reverb: "light", musicLufs: -20, ratio: 8, release: 900 },
  emotional: { intro: 8, outro: 8, reverb: "hall", musicLufs: -19, ratio: 8, release: 1300 },
  powerful: { intro: 3, outro: 4, reverb: "none", musicLufs: -18, ratio: 6, release: 600 },
};

export const MUSIC_LEVELS = { low: -5, normal: 0, high: 4 };
/** Seconds before and after a recording that has no music behind it. */
export const BARE_EDGES = { intro: 0.5, outro: 1 };
export const INTROS = ["0", "3", "5", "8", "12"];
export const TRANSITIONS = ["fade", "white", "cut", "black", "slide", "circle"];
/** The changes that need the scene before them, and what draws the two newer ones. */
const OUT_OF_PREVIOUS = { fade: null, slide: "slideleft", circle: "circleopen" };
/**
 * Drawn over the picture. `dots` are drawn on a grid `cellW` by `cellH` and blown
 * up, so a dot becomes a streak or a flake; `fall` is frame heights a second.
 */
export const WEATHER = {
  none: null,
  rain: { cellW: 2, cellH: 28, flags: "neighbor", dots: 0.012, alpha: 0.55, fall: 1.2, sway: 0 },
  snow: { cellW: 8, cellH: 8, flags: "bicubic", dots: 0.008, alpha: 1, fall: 0.09, sway: 10 },
};
/** What happens to a video's own sound. `null` is silence. */
export const CLIP_SOUND = { off: null, low: -28, full: -17 };
/** How long a photo stays when no recording decides it. */
export const STILL_SECONDS = ["3", "5", "8"];

/** `wet` is how far under the voice the room is heard, in LU. */
export const ROOMS = {
  none: null,
  light: { seconds: 0.9, predelay: 18, wet: -17 },
  hall: { seconds: 2.2, predelay: 35, wet: -13 },
};

/**
 * What can be done to the recorded voice. `auto` is the mood's own echo when
 * there is music, and nothing otherwise. Boosts start by stepping down, so the
 * working file never clips; the master brings the level back.
 */
export const VOICE_EFFECTS = {
  auto: null,
  none: null,
  room: ROOMS.light,
  hall: ROOMS.hall,
  warm: "volume=-5dB,bass=g=5:f=170,treble=g=-2",
  clear: "volume=-6dB,highpass=f=90,equalizer=f=3000:t=q:w=1:g=5,acompressor=threshold=0.125:ratio=3:attack=10:release=200:makeup=2",
  radio: "volume=-4dB,highpass=f=380,lowpass=f=3000,acompressor=threshold=0.1:ratio=4:attack=5:release=120:makeup=2",
};

/** The room this voice is heard in, if any. */
export function roomFor(voicefx, style, music) {
  if (voicefx === "auto") return music ? ROOMS[style.reverb] : null;
  return voicefx === "room" ? ROOMS.light : voicefx === "hall" ? ROOMS.hall : null;
}

/**
 * Added sounds. The image carries a recording of each (see assets.sh); these
 * generated ones stand in where it does not, as on a developer's machine.
 */
export const SOUND_EFFECTS = ["none", "chime", "whoosh", "rain", "waves"];
/** Where the image keeps what assets.sh made. Without it the sounds are generated and there is no ready music. */
const ASSETS = process.env.MONTAGE_ASSETS || "/opt/montage-assets";
/** Used only when it is asked for and no music was sent: one piece for each mood. */
export const READY_MUSIC = { calm: "music-calm.mp3", emotional: "music-emotional.mp3", powerful: "music-powerful.mp3" };
export const RECORDED_SOUNDS = { chime: "chime.wav", whoosh: "whoosh.wav", rain: "rain.flac", waves: "waves.flac" };
/** A length asked for, in seconds; "0" lets the files decide. A recording is never cut to fit one. */
export const LENGTHS = ["0", "15", "30", "60"];
/** `scenes` writes each line under its own picture or video; `speech` follows the recording. */
export const CAPTION_TIMINGS = ["speech", "scenes"];
/** A recording with no music still needs room for a bell before and after it. */
export const CHIME_EDGES = { intro: 1.8, outro: 2 };
/** The two that run under the whole montage are levelled; this far down. */
const AMBIENCE_LUFS = { rain: -32, waves: -30 };
const CHIME_SECONDS = 2.4;
const WHOOSH_SECONDS = 0.8;

const SOUND_SOURCES = {
  // Three rising notes, each dying away.
  chime: () => `aevalsrc=exprs='0.16*(sin(2*PI*784*t)*exp(-4*t)+gte(t,0.18)*sin(2*PI*988*(t-0.18))*exp(-4*(t-0.18))+gte(t,0.36)*sin(2*PI*1319*(t-0.36))*exp(-3*(t-0.36)))':s=48000:d=${CHIME_SECONDS}`,
  whoosh: () => `anoisesrc=color=pink:amplitude=0.35:r=48000:seed=3:d=${WHOOSH_SECONDS},highpass=f=500,lowpass=f=4500,afade=t=in:st=0:d=0.45:curve=exp,afade=t=out:st=0.45:d=0.35`,
  rain: (total) => `anoisesrc=color=pink:amplitude=0.2:r=48000:seed=11:d=${total},highpass=f=500,lowpass=f=7000,tremolo=f=0.3:d=0.2`,
  waves: (total) => `anoisesrc=color=brown:amplitude=0.6:r=48000:seed=5:d=${total},lowpass=f=900,volume='0.2+0.8*pow(sin(PI*t/8),2)':eval=frame`,
};

/**
 * One added sound as a file: the whole length for an ambience, one stroke
 * otherwise. `recorded` is the file of that sound; without it one is generated.
 */
export function effectArgs(kind, total, output, recorded = null) {
  const bed = kind in AMBIENCE_LUFS;
  const fades = bed ? `afade=t=in:st=0:d=1.5,afade=t=out:st=${Math.max(total - 2, 0)}:d=2` : "";
  const head = [...quiet, "-loglevel", "error"];
  if (recorded) {
    return [...head, ...(bed ? ["-stream_loop", "-1"] : []), "-i", recorded,
      ...(bed ? ["-t", String(total), "-af", fades] : []), ...asWav, output];
  }
  return [...head, "-f", "lavfi", "-i", `${SOUND_SOURCES[kind](total)}${fades ? `,${fades}` : ""}`, ...asWav, output];
}

/** When each stroke begins: a bell at both ends, a sweep into every new scene. */
export function effectStarts(kind, total, segments) {
  if (kind === "chime") return [0, Math.max(round(total - CHIME_SECONDS - 0.1), 0)];
  if (kind === "whoosh") return segments.slice(1).map((s) => Math.max(round(s.start - 0.45), 0));
  return [0];
}

/** The same stroke at each of those moments, on a track as long as the montage. */
export function placeArgs(input, starts, total, output) {
  const split = starts.map((_, i) => `[c${i}]`).join("");
  const delayed = starts.map((start, i) => `[c${i}]adelay=${Math.round(start * 1000)}:all=1[d${i}]`).join(";");
  const names = starts.map((_, i) => `[d${i}]`).join("");
  const graph = `[0:a]asplit=${starts.length}${split};${delayed};${names}amix=inputs=${starts.length}:duration=longest:normalize=0,apad=whole_dur=${total},atrim=0:${total}[out]`;
  return [...quiet, "-loglevel", "error", "-i", input, "-filter_complex", graph, "-map", "[out]", ...asWav, output];
}

/** Colour treatments for the pictures. Words on screen are drawn after, and stay white. */
export const LOOKS = {
  none: null,
  // Chroma tables rather than `colorbalance`, which is ten times slower on video.
  warm: "lutyuv=u=val-7:v=val+6",
  bw: "hue=s=0,eq=contrast=1.08",
  vintage: "format=rgb24,colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131,format=yuv420p,eq=contrast=0.94:brightness=0.02,vignette=PI/4.5:dither=0",
  cinema: "eq=contrast=1.12:saturation=0.86,lutyuv=u=val+4:v=val-3,vignette=PI/5:dither=0",
  vivid: "eq=saturation=1.4:contrast=1.07",
};

export const SHAPES = {
  portrait: { w: 720, h: 1280 },
  square: { w: 960, h: 960 },
  landscape: { w: 1280, h: 720 },
};

const SMALL_SHAPES = {
  portrait: { w: 540, h: 960 },
  square: { w: 720, h: 720 },
  landscape: { w: 960, h: 540 },
};

/** Past the ordinary limit: small enough to be clear at the little a long file can spend. */
const LONG_SHAPES = {
  portrait: { w: 360, h: 640 },
  square: { w: 480, h: 480 },
  landscape: { w: 640, h: 360 },
};

/** Containers a voice or a piece of music may arrive in. Playlists are not among them. */
const AUDIO_CONTAINERS = new Set([
  "mp3", "wav", "ogg", "flac", "aac", "mov", "mp4", "m4a", "3gp", "3g2", "mj2",
  "matroska", "webm", "amr", "amrwb", "aiff", "asf",
]);
const VIDEO_CONTAINERS = new Set(["mov", "mp4", "m4a", "3gp", "3g2", "mj2", "matroska", "webm"]);
const MAX_PICTURE_PIXELS = 50_000_000;
const MAX_VIDEO_PIXELS = 4096 * 2304;

/** Which parts a body may hold, how many of each, and how large each may be. */
const ROLES = {
  voice: { count: MAX_VOICES, bytes: MAX_VOICE_BYTES },
  music: { count: MAX_TRACKS, bytes: MAX_MUSIC_BYTES },
  clip: { count: MAX_CLIPS, bytes: MAX_VIDEO_BYTES },
  verses: { count: 1, bytes: MAX_VERSES_BYTES },
  title: { count: 1, bytes: MAX_CAPTION_BYTES },
  credit: { count: 1, bytes: MAX_CAPTION_BYTES },
};

const fail = (code) => Object.assign(new Error(code), { code });

/** `voice:120,clip:4096` — or, from a caller deployed before this, one length per name. */
function readParts(params) {
  const listed = params.get("parts");
  const pairs = listed !== null
    ? listed.split(",").map((item) => item.split(":"))
    : [["voice", "voice"], ["music", "music"], ["clip", "picture"], ["verses", "verses"]]
      .map(([role, name]) => [role, params.get(name) ?? "0"])
      .filter(([, raw]) => raw !== "0");
  if (pairs.length > MAX_VOICES + MAX_TRACKS + MAX_CLIPS + 3) return { reason: "bad_parts" };

  const parts = [];
  const seen = {};
  let total = 0;
  for (const [role, raw, extra] of pairs) {
    if (extra !== undefined || !Object.hasOwn(ROLES, role) || !/^\d{1,9}$/.test(raw ?? "")) return { reason: "bad_parts" };
    const bytes = Number(raw);
    if (bytes === 0) return { reason: "bad_parts" };
    seen[role] = (seen[role] ?? 0) + 1;
    if (seen[role] > ROLES[role].count) return { reason: "too_many" };
    if (bytes > ROLES[role].bytes) return { reason: "too_large" };
    total += bytes;
    parts.push({ role, bytes });
  }
  if (total > MAX_MONTAGE_BODY_BYTES) return { reason: "too_large" };
  return { parts, seen };
}

/** The query, validated. The parts are listed in the order they sit in the body. */
export function readMontageOptions(params) {
  const refuse = (reason) => ({ ok: false, reason });
  const choice = (name, allowed, fallback) => {
    const value = params.get(name) ?? fallback;
    return allowed.includes(value) ? value : null;
  };
  const output = choice("output", ["mp3", "mp4"], "mp3");
  if (!output) return refuse("bad_output");
  const style = choice("style", Object.keys(STYLES), "calm");
  if (!style) return refuse("bad_style");
  const level = choice("level", Object.keys(MUSIC_LEVELS), "normal");
  if (!level) return refuse("bad_level");
  const shape = choice("shape", Object.keys(SHAPES), "portrait");
  if (!shape) return refuse("bad_shape");
  const intro = params.get("intro");
  if (intro !== null && !INTROS.includes(intro)) return refuse("bad_intro");
  const transition = choice("transition", TRANSITIONS, "fade");
  if (!transition) return refuse("bad_transition");
  const still = choice("still", STILL_SECONDS, "5");
  if (!still) return refuse("bad_still");
  const voicefx = choice("voicefx", Object.keys(VOICE_EFFECTS), "auto");
  if (!voicefx) return refuse("bad_voicefx");
  const fx = choice("fx", SOUND_EFFECTS, "none");
  if (!fx) return refuse("bad_fx");
  const look = choice("look", Object.keys(LOOKS), "none");
  if (!look) return refuse("bad_look");
  const weather = choice("weather", Object.keys(WEATHER), "none");
  if (!weather) return refuse("bad_weather");
  const length = choice("length", LENGTHS, "0");
  if (!length) return refuse("bad_length");
  const captions = choice("captions", CAPTION_TIMINGS, "speech");
  if (!captions) return refuse("bad_captions");

  const read = readParts(params);
  if (read.reason) return refuse(read.reason);
  const { parts, seen } = read;
  if (!seen.voice && !seen.music && !seen.clip) return refuse("bad_parts");

  // Under a recitation a video is background; on its own it is heard.
  const sound = choice("sound", Object.keys(CLIP_SOUND), seen.voice ? "off" : "full");
  if (!sound) return refuse("bad_sound");

  return {
    ok: true,
    options: {
      output, style, level, shape, transition, sound, voicefx, fx, look, captions, weather,
      length: Number(length),
      intro: intro === null ? STYLES[style].intro : Number(intro),
      still: Number(still),
      motion: params.get("motion") !== "0",
      lively: params.get("motion") === "2",
      denoise: params.get("denoise") === "1",
      ready: params.get("ready") === "1",
      parts,
    },
  };
}

/** The body cut into its parts. The lengths must account for every byte. */
export function splitMontageBody(body, parts) {
  if (parts.reduce((sum, part) => sum + part.bytes, 0) !== body.length) return null;
  const files = { voices: [], music: [], clips: [], verses: "", title: "", credit: "" };
  let at = 0;
  for (const { role, bytes } of parts) {
    const slice = body.subarray(at, (at += bytes));
    if (role === "voice") files.voices.push(slice);
    else if (role === "music") files.music.push(slice);
    else if (role === "clip") files.clips.push(slice);
    else files[role] = slice.toString("utf8");
  }
  return files;
}

/** A picture by its first bytes rather than by a claim. */
export function pictureKind(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  return null;
}

/**
 * The EXIF orientation of a JPEG, 1 to 8. A phone often stores a photo sideways
 * and says so here, and the ffmpeg in the image does not read it. Somebody who
 * cannot see the result would never know it came out lying down.
 */
export function jpegOrientation(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (marker === 0xda || length < 2) break;
    if (marker === 0xe1 && bytes.subarray(at + 4, at + 10).toString("latin1") === "Exif\u0000\u0000") {
      const tiff = bytes.subarray(at + 10, at + 2 + length);
      const little = tiff.subarray(0, 2).toString("latin1") === "II";
      const u16 = (i) => (little ? tiff.readUInt16LE(i) : tiff.readUInt16BE(i));
      const u32 = (i) => (little ? tiff.readUInt32LE(i) : tiff.readUInt32BE(i));
      if (tiff.length < 8) return 1;
      const directory = u32(4);
      if (directory + 2 > tiff.length) return 1;
      for (let i = 0; i < u16(directory); i++) {
        const entry = directory + 2 + i * 12;
        if (entry + 12 > tiff.length) break;
        if (u16(entry) === 0x0112) {
          const value = u16(entry + 8);
          return value >= 1 && value <= 8 ? value : 1;
        }
      }
      return 1;
    }
    at += 2 + length;
  }
  return 1;
}

/**
 * The same JPEG without its EXIF blocks. Newer ffmpeg reads the orientation
 * from them and older ffmpeg does not, so a photo turned here would come out
 * turned twice on one of them. Where the photo was taken goes with them.
 */
export function stripExif(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const kept = [bytes.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda) {
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2 || at + 2 + length > bytes.length) break;
    const exif = bytes[at + 1] === 0xe1 && bytes.subarray(at + 4, at + 10).toString("latin1") === "Exif\u0000\u0000";
    if (!exif) kept.push(bytes.subarray(at, at + 2 + length));
    at += 2 + length;
  }
  kept.push(bytes.subarray(at));
  return Buffer.concat(kept);
}

const ORIENT = {
  1: [], 2: ["hflip"], 3: ["hflip", "vflip"], 4: ["vflip"],
  5: ["transpose=0"], 6: ["transpose=1"], 7: ["transpose=3"], 8: ["transpose=2"],
};
export const orientationFilters = (orientation) => ORIENT[orientation] ?? [];

// Control characters, and the three that mean something to a subtitle renderer.
const UNSAFE_IN_VERSE = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}{}\\\\]`,
  "g",
);

const cleanLine = (line, limit) =>
  [...line.replace(UNSAFE_IN_VERSE, " ").replace(/\s+/g, " ").trim()].slice(0, limit).join("");

/** The poem as lines safe to draw. Blank lines are only spacing in a poem and are dropped. */
export function cleanVerses(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => cleanLine(line, MAX_VERSE_CHARS))
    .filter(Boolean)
    .slice(0, MAX_VERSE_LINES);
}

/** A title or a credit: one line. */
export const cleanCaption = (text) => cleanLine(String(text ?? "").replace(/\r?\n/g, " "), MAX_CAPTION_CHARS);

/** The stretches where somebody is speaking, from `silencedetect`'s report. */
export function speechSegments(report, duration) {
  const segments = [];
  let from = 0;
  for (const match of String(report).matchAll(/silence_(start|end):\s*(-?[\d.]+)/g)) {
    const at = Math.min(Math.max(Number(match[2]), 0), duration);
    if (match[1] === "start") {
      if (at - from > 0.15) segments.push({ start: from, end: at });
      from = duration;
    } else {
      from = at;
    }
  }
  if (duration - from > 0.15) segments.push({ start: from, end: duration });
  return segments.length ? segments : [{ start: 0, end: duration }];
}

/**
 * When each line is on screen.
 *
 * Each line gets a share of the *speaking* time in proportion to its length, and
 * a boundary that falls close to a real pause moves onto it. This follows the
 * reader's pauses; it does not recognise words, so it is close rather than exact.
 */
export function planVerses(lines, segments, offset = 0) {
  if (!lines.length || !segments.length) return [];
  const spoken = segments.reduce((sum, s) => sum + (s.end - s.start), 0);
  const weights = lines.map((line) => Math.max([...line.replace(/\s/g, "")].length, 4));
  const weight = weights.reduce((a, b) => a + b, 0);

  /** A position in speaking time, as a position on the recording. */
  const realTime = (target) => {
    let passed = 0;
    for (const s of segments) {
      const length = s.end - s.start;
      if (target <= passed + length) return s.start + (target - passed);
      passed += length;
    }
    return segments[segments.length - 1].end;
  };
  // Where each pause falls, in speaking time, with the moment speech resumes.
  const pauses = [];
  let passed = 0;
  for (let i = 0; i < segments.length - 1; i++) {
    passed += segments[i].end - segments[i].start;
    pauses.push({ at: passed, resume: segments[i + 1].start, used: false });
  }

  const starts = [segments[0].start];
  let share = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    share += weights[i];
    const target = (share / weight) * spoken;
    const reach = Math.max(0.8, (weights[i] / weight) * spoken * 0.45);
    let best = null;
    for (const pause of pauses) {
      if (pause.used || Math.abs(pause.at - target) > reach) continue;
      if (!best || Math.abs(pause.at - target) < Math.abs(best.at - target)) best = pause;
    }
    if (best) best.used = true;
    const start = best ? best.resume : realTime(target);
    starts.push(Math.max(start, starts[i] + 0.4));
  }

  const last = segments[segments.length - 1].end;
  return lines.map((text, i) => ({
    text,
    start: offset + starts[i],
    end: offset + (i + 1 < lines.length ? starts[i + 1] : Math.max(last + 1.2, starts[i] + 1.5)),
  }));
}

const round = (n) => Math.round(n * 1000) / 1000;

/**
 * What is on screen, and for how long.
 *
 * With a recording, the recording sets the length: videos play as they are and
 * the photos share what is left. Videos on their own are repeated to fill it.
 * Without a recording, the photos and videos set the length. Nothing the sender
 * gave is cut to fit: if they need longer than the recording, the music carries
 * on after it.
 *
 * `clips` are `{ kind: "photo" | "video", seconds }`.
 */
/**
 * What each file gets of a length that was asked for, so that every one is
 * shown: a video shorter than its share keeps its own length, and the rest is
 * divided evenly among the others.
 */
export function shareLength(clips, length) {
  const natural = clips.map((c) => (c.kind === "video" ? c.seconds : Infinity));
  const shares = new Array(clips.length).fill(0);
  let left = length;
  const open = natural.map((_, i) => i).sort((a, b) => natural[a] - natural[b]);
  while (open.length) {
    const i = open.shift();
    shares[i] = Math.min(natural[i], left / (open.length + 1));
    left -= shares[i];
  }
  return shares;
}

export function planTimeline({ clips, voiced, still, length = 0, limit = MAX_TOTAL_SECONDS }) {
  const videos = clips.reduce((sum, c) => sum + (c.kind === "video" ? c.seconds : 0), 0);
  const photos = clips.filter((c) => c.kind === "photo").length;
  let repeated = false;
  let photoSeconds = still;
  let total = videos + photos * still;

  if (voiced !== null) {
    const natural = videos + photos * MIN_STILL_SECONDS;
    total = Math.max(voiced, natural);
    photoSeconds = photos ? (total - videos) / photos : 0;
  }
  // A recording decides the length itself; otherwise one that was asked for does.
  const asked = voiced === null && length > 0 ? shareLength(clips, length) : null;
  if (asked) total = length;
  // A full-length recitation keeps its music before and after it.
  if (total > Math.max(limit, voiced ?? 0) + 0.5) throw fail("too_long");

  const segments = [];
  let start = 0;
  const most = total > MAX_TOTAL_SECONDS ? LONG_MAX_SEGMENTS : MAX_SEGMENTS;
  for (let i = 0; total - start > 0.05 && segments.length < most; i++) {
    if (i >= clips.length) repeated = true;
    const clip = i % clips.length;
    const natural = asked ? asked[clip] : clips[clip].kind === "video" ? clips[clip].seconds : photoSeconds;
    let seconds = Math.min(natural, total - start);
    // A sliver at the end is held on the last frame instead of flashing by.
    if (total - start - seconds < 1) seconds = total - start;
    segments.push({ clip, start: round(start), seconds: round(seconds) });
    start += seconds;
  }
  // Out of segments with time left over: the last one is held until the end.
  const last = segments[segments.length - 1];
  if (last && total - start > 0.05) last.seconds = round(total - last.start);
  return { total: round(total), segments, repeated };
}

/** `p1@0+12,v2@12+8`: which of the sender's files is on screen, from when, for how long. */
export const describeTimeline = (segments, clips) =>
  segments.slice(0, DESCRIBED_SEGMENTS).map((s) => `${clips[s.clip].kind === "video" ? "v" : "p"}${s.clip + 1}@${Math.round(s.start)}+${Math.round(s.seconds)}`).join(",");

const stamp = (seconds) => {
  const cs = Math.max(0, Math.round(seconds * 100));
  const two = (n) => String(n).padStart(2, "0");
  return `${Math.floor(cs / 360000)}:${two(Math.floor(cs / 6000) % 60)}:${two(Math.floor(cs / 100) % 60)}.${two(cs % 100)}`;
};

/** One line under each scene, in order, for as long as that scene lasts. */
export const sceneCaptions = (lines, segments) =>
  lines.map((text, i) => ({
    text,
    start: round(segments[i].start + 0.2),
    end: round(Math.max(segments[i].start + segments[i].seconds - 0.2, segments[i].start + 0.8)),
  }));

const ARABIC_SCRIPT = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
/** A heading face for the title and the credit; libass falls back by glyph. */
const headingFont = (text) => (ARABIC_SCRIPT.test(text) ? "Noto Kufi Arabic" : "Noto Sans");

/**
 * Everything written on the picture, as one ASS script: the poem one centred
 * line at a time, the title near the top at the start, the credit near the
 * bottom at the end, each of the two with a gold rule beside it.
 */
export function versesScript(timed, frame, { title = "", credit = "", total = 0 } = {}) {
  const short = Math.min(frame.w, frame.h);
  const margin = Math.round(frame.w * 0.08);
  const edge = Math.round(frame.h * 0.1);
  // Encoding -1 lets the renderer take the line's direction from its own text.
  const style = (name, font, scale, bold, alignment, vertical, colour = "&H00FFFFFF", outline = 3, shadow = 2) =>
    `Style: ${name},${font},${Math.round(short * scale)},${colour},&H00FFFFFF,&H50101010,&H96000000,${bold},0,0,0,100,100,0,0,1,${outline},${shadow},${alignment},${margin},${margin},${vertical},-1`;
  const line = (name, start, end, text, enter = "{\\fad(350,250)\\blur1.5}") =>
    `Dialogue: 0,${stamp(start)},${stamp(end)},${name},,0,0,0,,${enter}${text}`;
  const grow = "{\\fad(500,300)\\blur1\\fscx88\\fscy88\\t(0,700,\\fscx100\\fscy100)}";
  const wide = Math.round(short * 0.22);
  const thick = Math.max(Math.round(short * 0.008), 4);
  /** A short bar, centred, which opens from its middle. */
  const rule = (start, end, y) => line("Accent", start, end,
    `m 0 0 l ${wide} 0 ${wide} ${thick} 0 ${thick}`,
    `{\\an5\\pos(${Math.round(frame.w / 2)},${y})\\fad(500,300)\\fscx0\\t(100,800,\\fscx100)\\p1}`);
  const gap = Math.round(frame.h * 0.025);
  const shown = Math.min(5, total || 5);
  const ending = Math.max(total - shown, 0);
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${frame.w}`,
    `PlayResY: ${frame.h}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    // Amiri is in the image for Arabic poetry.
    style("Verse", "Amiri", 0.11, 0, 5, 40),
    style("Title", headingFont(title), 0.12, -1, 8, edge),
    style("Credit", headingFont(credit), 0.065, 0, 2, edge),
    // Gold, written blue-green-red as ASS wants it.
    style("Accent", "Noto Sans", 0.05, 0, 5, 0, "&H0042C5F5", 0, 0),
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...(title ? [line("Title", 0.4, shown, title, grow), rule(0.4, shown, edge - gap)] : []),
    ...timed.map((v) => line("Verse", v.start, v.end, v.text)),
    ...(credit ? [line("Credit", ending, total, credit, grow), rule(ending, total, frame.h - edge + gap)] : []),
    "",
  ].join("\n");
}

const quiet = ["-nostdin", "-hide_banner", "-y"];
const asWav = ["-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le"];
const stereo = "aresample=48000,aformat=channel_layouts=stereo";

/** One recording, cleaned and trimmed of the silence at both ends. */
export function voiceArgs(input, output, { denoise, limit = MAX_VOICE_SECONDS, long = false, end = null }) {
  const trim = "silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.15";
  const chain = [
    stereo,
    // A long one is cut at the end that was found for it, never reversed.
    ...(long && end ? [`atrim=end=${end}`] : []),
    "highpass=f=70",
    ...(denoise ? ["afftdn=nr=14:nf=-35:tn=1"] : []),
    ...(long ? [trim] : [trim, "areverse", trim, "areverse"]),
    // Stepped down first, so that the boosts cannot clip the working file.
    "volume=-4dB",
    "equalizer=f=250:t=q:w=1:g=-2.5",
    "equalizer=f=3500:t=q:w=1:g=2.5",
    "treble=g=2:f=9000",
    "deesser=i=0.35",
    "acompressor=threshold=-24dB:ratio=3:attack=10:release=200",
  ];
  return [...quiet, "-loglevel", "error", "-i", input, "-map", "0:a:0",
    // Past the limit, so "too long" is visible after trimming.
    "-t", String(limit + 60), "-af", chain.join(","), ...asWav, output];
}

/**
 * Where a long recording's closing silence begins, from `silencedetect`'s
 * report, or null. A short one is trimmed by reversing it, which holds all of
 * it in memory: more than a gigabyte for half an hour.
 */
export function trailingSilence(report, duration) {
  const last = [...String(report).matchAll(/silence_start:\s*(-?[\d.]+)/g)].at(-1);
  if (!last || !duration) return null;
  const closed = /silence_end:\s*([\d.]+)/.exec(String(report).slice(last.index));
  // A silence that ended before the recording did is a pause, not the end.
  if (closed && Number(closed[1]) < duration - 0.25) return null;
  const end = Math.round((Number(last[1]) + 0.15) * 1000) / 1000;
  return end > 1 ? end : null;
}

/** The gain that brings a measured stem to a wanted loudness, bounded so silence is not amplified into noise. */
export const gainFor = (measured, wanted) =>
  Number.isFinite(measured) && measured > -69
    ? Math.round(Math.min(Math.max(wanted - measured, -30), 24) * 100) / 100
    : 0;

/** The integrated loudness out of `ebur128`'s closing summary. */
export function readLoudness(report) {
  const summary = String(report).split("Summary:").pop();
  const match = /I:\s*(-?[\d.]+) LUFS/.exec(summary);
  return match ? Number(match[1]) : NaN;
}

/** Recordings, each at the same loudness, one after another with a breath between. */
export function joinVoicesArgs(inputs, gains, output) {
  const chains = inputs.map((_, i) =>
    `[${i}:a]volume=${gains[i]}dB${i < inputs.length - 1 ? `,apad=pad_dur=${VOICE_GAP_SECONDS}` : ""}[v${i}]`);
  const graph = `${chains.join(";")};${inputs.map((_, i) => `[v${i}]`).join("")}concat=n=${inputs.length}:v=0:a=1[out]`;
  return [...quiet, "-loglevel", "error", ...inputs.flatMap((f) => ["-i", f]),
    "-filter_complex", graph, "-map", "[out]", ...asWav, output];
}

/** Music tracks, each at its level, each fading into the next. */
export function joinMusicArgs(inputs, gains, crossfade, output) {
  const chains = inputs.map((_, i) => `[${i}:a]volume=${gains[i]}dB[m${i}]`);
  let last = "m0";
  for (let i = 1; i < inputs.length; i++) {
    chains.push(`[${last}][m${i}]acrossfade=d=${crossfade}[x${i}]`);
    last = `x${i}`;
  }
  chains.push(`[${last}]anull[out]`);
  return [...quiet, "-loglevel", "error", ...inputs.flatMap((f) => ["-i", f]),
    "-filter_complex", chains.join(";"), "-map", "[out]", ...asWav, output];
}

/** A room's impulse response: noise dying away, different in each ear. */
export function impulseArgs(room, output) {
  const decay = `exp(-6.9*t/${room.seconds})`;
  const exprs = `(random(0)*2-1)*${decay}|st(0,ld(0)+eq(n,0)*4241);(random(0)*2-1)*${decay}`;
  return [...quiet, "-loglevel", "error", "-f", "lavfi", "-i", `aevalsrc=exprs='${exprs}':s=48000:d=${room.seconds}`,
    "-af", `highpass=f=220,lowpass=f=5500,adelay=${room.predelay}:all=1`, ...asWav, output];
}

/** The voice as the room alone returns it, tail included. */
export function wetArgs(voice, impulse, room, output) {
  return [...quiet, "-loglevel", "error", "-i", voice, "-i", impulse,
    "-filter_complex", `[0:a]apad=pad_dur=${room.seconds}[padded];[padded][1:a]afir[out]`,
    "-map", "[out]", ...asWav, output];
}

/** The dry voice with the room set under it. */
export function roomArgs(voice, wet, gain, output) {
  return [...quiet, "-loglevel", "error", "-i", voice, "-i", wet,
    "-filter_complex", `[1:a]volume=${gain}dB[room];[0:a][room]amix=inputs=2:duration=longest:normalize=0[out]`,
    "-map", "[out]", ...asWav, output];
}

/** Where the music strikes: the moments its loudness jumps, from mono samples. */
export function findHits(samples, rate = HIT_RATE) {
  const hop = Math.round(rate / 50);
  const energy = [];
  for (let at = 0; at + hop <= samples.length; at += hop) {
    let sum = 0;
    for (let i = at; i < at + hop; i++) sum += (samples[i] / 32768) ** 2;
    energy.push(Math.log10(1e-4 + sum / hop));
  }
  const rise = energy.map((e, i) => (i ? Math.max(e - energy[i - 1], 0) : 0));
  if (!rise.length) return [];
  const mean = rise.reduce((a, b) => a + b, 0) / rise.length;
  const spread = Math.sqrt(rise.reduce((a, b) => a + (b - mean) ** 2, 0) / rise.length);
  // A held note or a pad never jumps this much, and then nothing is moved.
  const threshold = Math.max(mean + 1.5 * spread, 0.15);
  const hits = [];
  rise.forEach((value, i) => {
    if (value < threshold) return;
    for (let j = i - 5; j <= i + 5; j++) if (rise[j] > value) return;
    const at = (i * hop) / rate;
    if (!hits.length || at - hits[hits.length - 1] >= 0.25) hits.push(round(at));
  });
  return hits;
}

/**
 * The same timeline with each change between two photos moved onto the nearest
 * hit. A video is never made longer or shorter, and the whole keeps its length.
 */
export function snapToHits(segments, clips, hits) {
  const moved = segments.map((s) => ({ ...s }));
  for (let i = 1; i < moved.length; i++) {
    const before = moved[i - 1];
    const after = moved[i];
    if (clips[before.clip]?.kind !== "photo" || clips[after.clip]?.kind !== "photo") continue;
    const end = after.start + after.seconds;
    let best = null;
    for (const hit of hits) {
      if (Math.abs(hit - after.start) > HIT_REACH_SECONDS) continue;
      if (hit - before.start < MIN_SNAPPED_SECONDS || end - hit < MIN_SNAPPED_SECONDS) continue;
      if (best === null || Math.abs(hit - after.start) < Math.abs(best - after.start)) best = hit;
    }
    if (best === null) continue;
    before.seconds = round(best - before.start);
    after.start = round(best);
    after.seconds = round(end - best);
  }
  return moved;
}

/** The videos' own sound, each piece placed where its picture is. */
export function clipSoundArgs(pieces, total, output) {
  const chains = pieces.map((p, i) => {
    const fadeOut = Math.max(p.seconds - 0.3, 0);
    return `[${i}:a]volume=${p.gain}dB,afade=t=in:st=0:d=0.3,afade=t=out:st=${fadeOut}:d=0.3,adelay=${Math.round(p.start * 1000)}:all=1[s${i}]`;
  });
  const names = pieces.map((_, i) => `[s${i}]`).join("");
  const graph = `${chains.join(";")};${names}amix=inputs=${pieces.length}:duration=longest:normalize=0,apad=whole_dur=${total},atrim=0:${total}[out]`;
  return [...quiet, "-loglevel", "error", ...pieces.flatMap((p) => ["-i", p.file]),
    "-filter_complex", graph, "-map", "[out]", ...asWav, output];
}

/**
 * The finished soundtrack. The music loops to length and steps back while the
 * recitation, or a video played at full sound, is heard.
 */
export function mixArgs({
  voice, music, clips = null, clipsLead = false, effects = null, voicefx = "auto",
  output, style, intro, total, voiceGain = 0, musicGain = 0,
}) {
  const inputs = [];
  const graph = [];
  const heard = [];
  const keys = [];
  const add = (args) => { inputs.push(args); return inputs.length - 1; };

  if (voice) {
    const index = add(["-i", voice]);
    // A room was put around the voice before it came here.
    const treatment = typeof VOICE_EFFECTS[voicefx] === "string" ? VOICE_EFFECTS[voicefx] : null;
    const delay = Math.round(intro * 1000);
    const chain = [
      `volume=${voiceGain}dB`,
      ...(treatment ? [treatment] : []),
      ...(delay > 0 ? [`adelay=${delay}:all=1`] : []),
      `apad=whole_dur=${total}`,
      `atrim=0:${total}`,
    ].join(",");
    graph.push(music ? `[${index}:a]${chain},asplit=2[voice][vkey]` : `[${index}:a]${chain}[voice]`);
    heard.push("voice");
    if (music) keys.push("vkey");
  }
  if (clips) {
    const index = add(["-i", clips]);
    const leads = clipsLead && music;
    graph.push(leads ? `[${index}:a]asplit=2[sound][ckey]` : `[${index}:a]anull[sound]`);
    heard.push("sound");
    if (leads) keys.push("ckey");
  }
  if (effects) {
    const index = add(["-i", effects]);
    graph.push(`[${index}:a]anull[added]`);
    heard.push("added");
  }
  if (music) {
    const index = add(["-stream_loop", "-1", "-i", music]);
    graph.push(`[${index}:a]${stereo},atrim=0:${total},volume=${musicGain}dB[bed]`);
    let bed = "bed";
    if (keys.length) {
      let key = keys[0];
      if (keys.length > 1) {
        graph.push(`${keys.map((k) => `[${k}]`).join("")}amix=inputs=${keys.length}:duration=longest:normalize=0[keys]`);
        key = "keys";
      }
      graph.push(`[bed][${key}]sidechaincompress=threshold=0.025:ratio=${style.ratio}:attack=120:release=${style.release}:knee=4[ducked]`);
      bed = "ducked";
    }
    const fadeIn = Math.min(2, Math.max(voice ? intro : 1, 0.4));
    const fadeOut = Math.max(style.outro - 1, 2);
    graph.push(`[${bed}]afade=t=in:st=0:d=${fadeIn},afade=t=out:st=${Math.max(total - fadeOut, 0)}:d=${fadeOut}[faded]`);
    heard.unshift("faded");
  }
  graph.push(heard.length > 1
    ? `${heard.map((n) => `[${n}]`).join("")}amix=inputs=${heard.length}:duration=longest:normalize=0,atrim=0:${total}[out]`
    : `[${heard[0]}]atrim=0:${total}[out]`);

  return [...quiet, "-loglevel", "error", ...inputs.flat(),
    "-filter_complex", graph.join(";"), "-map", "[out]", ...asWav, output];
}

const master = (gain) => `volume=${gain}dB,alimiter=limit=0.84:level=false:attack=5:release=80,aresample=48000`;

export function mp3Args(mix, output, gain, total = 0) {
  return [...quiet, "-loglevel", "error", "-i", mix, "-af", master(gain),
    "-c:a", "libmp3lame", "-b:a", `${mp3Kbps(total)}k`, output];
}

export const frameFor = (shape, total) =>
  (total > MAX_TOTAL_SECONDS ? LONG_SHAPES : total > FULL_SIZE_UP_TO_SECONDS ? SMALL_SHAPES : SHAPES)[shape];

/** The sound's bitrate in a video: full for an ordinary montage, less the longer a long one is. */
export function audioKbps(total) {
  if (total <= MAX_TOTAL_SECONDS) return AUDIO_KBPS;
  return total <= 900 ? 64 : 48;
}

/** An MP3 on its own: stepped down only as far as it must to stay under 16 MB. */
export function mp3Kbps(total) {
  if (total <= 600) return 192;
  return [128, 96, 80].find((rate) => (rate * 1000 * total) / 8 <= TARGET_BYTES) ?? 64;
}

/** The picture's bitrate ceiling, so the whole file stays inside what WhatsApp takes. */
export function videoKbps(total) {
  const budget = (TARGET_BYTES * 8) / Math.max(total, 1) / 1000 - audioKbps(total);
  const floor = total <= MAX_TOTAL_SECONDS ? 200 : 16;
  return Math.round(Math.min(Math.max(budget * 0.92, floor), 2200));
}

const even = (n) => Math.round(n / 2) * 2;

/**
 * A picture or a video frame fitted whole into the frame, over a blurred copy of
 * itself. Nothing is ever cropped away: the sender may not be able to see that a
 * face or a line of writing was cut off.
 */
function fitWhole(canvas, inner) {
  const smallW = even(canvas.w / 8);
  const smallH = even(canvas.h / 8);
  return [
    "split=2[back][front]",
    `;[back]scale=${smallW}:${smallH}:force_original_aspect_ratio=increase,crop=${smallW}:${smallH},boxblur=4:2,scale=${canvas.w}:${canvas.h},eq=brightness=-0.18[backdrop]`,
    `;[front]scale=${inner.w}:${inner.h}:force_original_aspect_ratio=decrease:force_divisible_by=2[whole]`,
    ";[backdrop][whole]overlay=(W-w)/2:(H-h)/2",
  ].join("");
}

/** A photo made ready once, so that a large original is not decoded for every frame. */
export function stillArgs({ input, output, frame, motion, orientation, look = "none", lively = false }) {
  const room = lively ? LIVELY_ROOM : MOTION_ROOM;
  const canvas = motion ? { w: even(frame.w * room), h: even(frame.h * room) } : frame;
  // The window moves inside the canvas, so the photo is fitted into what every
  // position of the window can see.
  const inner = motion ? { w: 2 * frame.w - canvas.w, h: 2 * frame.h - canvas.h } : frame;
  const turn = orientationFilters(orientation);
  const colour = LOOKS[look] ? `,${LOOKS[look]}` : "";
  const graph = `[0:v]${turn.length ? `${turn.join(",")},` : ""}${fitWhole(canvas, inner)}${colour}[out]`;
  return [...quiet, "-loglevel", "error", "-noautorotate", "-i", input,
    "-filter_complex", graph, "-map", "[out]", "-frames:v", "1", "-q:v", "2", output];
}

/**
 * How a photo moves while it is shown: in, across, out, up, taken in turn. The
 * window is the frame inside the larger canvas the still was composed on, so
 * every position of it holds the whole photo. `seconds` of `null` is the last
 * position, held. A zoom is a perspective warp because it moves by less than a
 * pixel; cropping and scaling would shake.
 */
export function motionFilters({ index, seconds, frame, zoom, fps = FPS, lively = false }) {
  const room = lively ? LIVELY_ROOM : MOTION_ROOM;
  const held = seconds === null;
  const turn = index % 4;
  if (zoom && turn % 2 === 0) {
    const dx = (even(frame.w * room) - frame.w) / 2;
    const dy = (even(frame.h * room) - frame.h) / 2;
    const along = held ? "1" : `min(on/${Math.max(Math.round(seconds * fps) - 1, 1)},1)`;
    // Turn 0 closes in, turn 2 draws back.
    const p = turn === 0 ? along : `(1-${along})`;
    const left = `'${dx}*${p}'`;
    const right = `'W-${dx}*${p}'`;
    const top = `'${dy}*${p}'`;
    const bottom = `'H-${dy}*${p}'`;
    return [
      `perspective=x0=${left}:y0=${top}:x1=${right}:y1=${top}:x2=${left}:y2=${bottom}:x3=${right}:y3=${bottom}:interpolation=linear:eval=frame`,
      `scale=${frame.w}:${frame.h}`,
    ];
  }
  const along = held ? "1" : `min(t/${seconds}\\,1)`;
  const [x, y] = [
    [`(in_w-out_w)*${along}`, "(in_h-out_h)/2"],
    ["(in_w-out_w)/2", `(in_h-out_h)*(1-${along})`],
    [`(in_w-out_w)*(1-${along})`, "(in_h-out_h)/2"],
    ["(in_w-out_w)/2", `(in_h-out_h)*${along}`],
  ][turn];
  return [`crop=${frame.w}:${frame.h}:x=${x}:y=${y}`];
}

/**
 * The picture a scene ends on, for the next one to dissolve out of. Taken from
 * the source and not from the finished piece, which has words written on it.
 */
export function tailArgs({ source, output, frame, index, motion, zoom, look = "none", shown, fps = FPS, lively = false }) {
  const head = [...quiet, "-loglevel", "error"];
  if (source.kind === "photo") {
    const chain = motion ? motionFilters({ index, seconds: null, frame, zoom, fps, lively }) : [];
    return [...head, "-i", source.file, ...(chain.length ? ["-vf", chain.join(",")] : []),
      "-frames:v", "1", "-q:v", "2", output];
  }
  const from = Math.max(Math.min(shown, source.seconds ?? shown) - 0.5, 0);
  const chain = [`fps=${fps}`, fitWhole(frame, frame), ...(LOOKS[look] ? [LOOKS[look]] : [])];
  // Every frame of the last half second is written over the one before.
  return [...head, "-ss", String(round(from)), "-t", "0.5", "-i", source.file, "-map", "0:v:0", "-an",
    "-vf", chain.join(","), "-update", "1", "-q:v", "2", output];
}

const weatherPad = (kind) => WEATHER[kind].sway;

/**
 * The sheet of rain or snow, drawn once: see-through, wider than the frame by what
 * it sways, and two frames tall with the lower half a copy of the upper, so that
 * it can fall for ever without a seam.
 */
export function weatherArgs({ output, frame, kind }) {
  const { cellW, cellH, flags, dots, alpha } = WEATHER[kind];
  const width = even(frame.w + 2 * weatherPad(kind));
  const grid = `${even(width / cellW)}x${even(frame.h / cellH)}`;
  // A scatter worked out from each dot's own place: ffmpeg's random() starts over
  // in every slice of the frame, which laid the snow out in a grid.
  const chosen = `lt(mod(abs(sin(X*12.9898+Y*78.233))*43758.5453\\,1)\\,${dots})`;
  const graph = [
    `[0:v]format=gray,geq=lum='if(${chosen}\\,${Math.round(255 * alpha)}\\,0)',scale=${width}:${frame.h}:flags=${flags},format=gray[dots]`,
    `color=c=white:s=${width}x${frame.h}:d=1,format=rgb24[white]`,
    "[white][dots]alphamerge,split[upper][lower]",
    "[upper][lower]vstack[out]",
  ].join(";");
  return [...quiet, "-loglevel", "error", "-f", "lavfi", "-i", `color=c=black:s=${grid}:d=1`,
    "-filter_complex", graph, "-map", "[out]", "-frames:v", "1", output];
}

/** Where the sheet lies at each moment, counted from the start of the whole montage. */
function weatherOverlay({ kind, offset }, frame) {
  const { fall, sway } = WEATHER[kind];
  const t = `(t+${offset})`;
  const x = sway ? `'-${weatherPad(kind)}+${sway}*sin(${t}*0.9)'` : "0";
  return `overlay=x=${x}:y='-${frame.h}+mod(${t}*${Math.round(frame.h * fall)}\\,${frame.h})':eval=frame`;
}

/**
 * One stretch of picture. `source` is `{ kind: "photo" | "video" | "backdrop", file }`;
 * `at` and `frames` place it, in frames, on the finished timeline. `script` is a
 * bare file name: the render runs inside its directory. `tail` is the picture the
 * scene before ended on.
 */
export function segmentArgs({
  source, output, frame, at, frames, index, first, last, motion, transition, script, kbps, look = "none",
  zoom = false, tail = null, fps = FPS, lively = false, weather = null,
}) {
  const seconds = round(frames / fps);
  let input;
  const chain = [];
  if (source.kind === "backdrop") {
    input = ["-f", "lavfi", "-i",
      `gradients=s=${frame.w}x${frame.h}:r=${fps}:n=3:c0=0x0b1026:c1=0x2a1a47:c2=0x0e2c3b:speed=${fps < FPS ? 0.00001 : 0.004}:seed=7`];
  } else if (source.kind === "photo") {
    input = ["-loop", "1", "-framerate", String(fps), "-i", source.file];
    if (motion) chain.push(...motionFilters({ index, seconds, frame, zoom, fps, lively }));
  } else {
    input = ["-i", source.file];
    chain.push(`fps=${fps}`, fitWhole(frame, frame), ...(LOOKS[look] ? [LOOKS[look]] : []),
      // A video shorter than its place holds its last frame.
      `tpad=stop_mode=clone:stop_duration=${Math.ceil(seconds) + 1}`);
  }

  const after = [];
  if (script) {
    const offset = round(at / fps);
    if (source.kind !== "backdrop") after.push("eq=brightness=-0.14");
    after.push(`setpts=PTS+${offset}/TB`, `ass=${script}`, `setpts=PTS-${offset}/TB`);
  }
  // "fade" dissolves one scene into the next, "slide" pushes it out and "circle"
  // opens the next from the middle; "white" and "black" pass through that colour.
  const changes = Object.hasOwn(OUT_OF_PREVIOUS, transition) && !first && Boolean(tail);
  const dips = transition === "white" || transition === "black";
  const fadeIn = first ? 1.2 : dips ? 0.4 : 0;
  const fadeOut = last ? 2 : dips ? 0.4 : 0;
  // The montage opens from black and closes to it; only the changes between turn white.
  const white = (end) => (transition === "white" && !end ? ":color=white" : "");
  if (fadeIn) after.push(`fade=t=in:st=0:d=${Math.min(fadeIn, seconds / 2)}${white(first)}`);
  if (fadeOut) {
    const length = Math.min(fadeOut, seconds / 2);
    after.push(`fade=t=out:st=${round(seconds - length)}:d=${length}${white(last)}`);
  }
  after.push("setsar=1", "format=yuv420p");

  let filters = ["-map", "0:v:0", "-an", "-vf", [...chain, ...after].join(",")];
  if (changes || weather) {
    const now = [...chain, `fps=${fps}`, "format=yuv420p", "setsar=1"];
    const graph = [];
    let picture = "now";
    let inputs = 1;
    if (changes) {
      const over = round(Math.min(DISSOLVE_SECONDS, seconds / 2));
      input = [...input, "-loop", "1", "-framerate", String(fps), "-t", String(over), "-i", tail];
      const named = OUT_OF_PREVIOUS[transition];
      if (named) {
        graph.push(
          `[0:v]${[...now, "settb=AVTB"].join(",")}[now]`,
          `[1:v]fps=${fps},format=yuv420p,setsar=1,settb=AVTB[before]`,
          `[before][now]xfade=transition=${named}:duration=${over}:offset=0[changed]`,
        );
      } else {
        // The old picture lies over the new one and thins away. Once it has run
        // out the overlay passes frames through, so only the change itself costs.
        graph.push(
          `[0:v]${now.join(",")}[now]`,
          `[1:v]format=yuva420p,setsar=1,fade=t=out:st=0:d=${over}:alpha=1[before]`,
          "[now][before]overlay=eof_action=pass[changed]",
        );
      }
      picture = "changed";
      inputs = 2;
    } else {
      graph.push(`[0:v]${now.join(",")}[now]`);
    }
    // Under the words, so that they stay readable through it.
    if (weather) {
      input = [...input, "-loop", "1", "-framerate", String(fps), "-i", weather.file];
      graph.push(`[${picture}][${inputs}:v]${weatherOverlay(weather, frame)}[sky]`);
      picture = "sky";
    }
    graph.push(`[${picture}]${after.join(",")}[out]`);
    filters = ["-filter_complex", graph.join(";"), "-map", "[out]", "-an"];
  }

  return [...quiet, "-loglevel", "error", ...input, ...filters,
    "-frames:v", String(frames), "-r", String(fps),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
    // A long picture is mostly held still: few whole frames, and tuned for it.
    ...(fps < FPS ? ["-g", String(fps * 60), ...(source.kind === "video" ? [] : ["-tune", "stillimage"])] : []),
    "-maxrate", `${kbps}k`,
    // A long one has little to spend each second: a whole frame may draw on half a minute of it.
    "-bufsize", `${kbps * (fps < FPS ? 30 : 2)}k`,
    "-video_track_timescale", "12288", output];
}

/** The finished video: the segments as they are, with the soundtrack encoded once. */
export function assembleArgs({ list, mix, output, total, gain }) {
  return [...quiet, "-loglevel", "error", "-f", "concat", "-i", list, "-i", mix,
    "-map", "0:v:0", "-map", "1:a:0", "-t", String(total),
    "-c:v", "copy", "-af", master(gain), "-c:a", "aac", "-b:a", `${audioKbps(total)}k`,
    "-movflags", "+faststart", output];
}

function run(command, args, { cwd, deadline }) {
  return new Promise((resolve, reject) => {
    const left = deadline - Date.now();
    if (left <= 0) return reject(fail("timeout"));
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => { if (stdout.length < 64_000) stdout += c.toString(); });
    // The tail is what matters: loudness is summarised at the end.
    child.stderr.on("data", (c) => { stderr = (stderr + c.toString()).slice(-256_000); });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(fail("timeout"));
    }, left);
    child.on("error", () => { clearTimeout(timer); reject(fail("spawn_failed")); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(fail("render_failed"));
    });
  });
}

async function probe(file, refusal, context) {
  try {
    const { stdout } = await run("ffprobe", [
      "-v", "error", "-protocol_whitelist", "file",
      "-show_entries", "format=format_name,duration:stream=codec_type,width,height:stream_disposition=attached_pic",
      "-of", "json", file,
    ], context);
    return JSON.parse(stdout);
  } catch (error) {
    throw fail(error.code === "timeout" ? "timeout" : refusal);
  }
}

const inContainer = (probed, allowed) =>
  String(probed?.format?.format_name ?? "").split(",").some((name) => allowed.has(name));

/** A file ffmpeg may be handed as audio, or a refusal naming which one it was. */
async function checkAudio(file, which, context) {
  const probed = await probe(file, `bad_${which}`, context);
  if (!inContainer(probed, AUDIO_CONTAINERS)) throw fail(`bad_${which}`);
  if (!probed.streams?.some((s) => s.codec_type === "audio")) throw fail(`bad_${which}`);
  return Number.parseFloat(probed.format?.duration) || 0;
}

/** A photo or a video that is safe to decode. */
async function checkClip(file, picture, context) {
  const probed = await probe(file, "bad_clip", context);
  const video = probed.streams?.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const pixels = (video?.width ?? 0) * (video?.height ?? 0);
  if (!video || pixels === 0) throw fail("bad_clip");
  // A small file can declare an enormous frame, which is memory when decoded.
  if (pixels > (picture ? MAX_PICTURE_PIXELS : MAX_VIDEO_PIXELS)) throw fail("clip_too_big");
  if (picture) return { seconds: 0, sound: false };
  if (!inContainer(probed, VIDEO_CONTAINERS)) throw fail("bad_clip");
  const seconds = Number.parseFloat(probed.format?.duration) || 0;
  if (seconds < 0.5) throw fail("bad_clip");
  return { seconds, sound: probed.streams.some((s) => s.codec_type === "audio") };
}

async function seconds(file, context) {
  const { stdout } = await run("ffprobe", [
    "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file,
  ], context);
  return Number.parseFloat(stdout.trim()) || 0;
}

async function loudness(file, context) {
  // `verbose` hides the running lines at this log level. `quiet` would say it
  // better, but the ffmpeg 5.1 in this image does not know the word.
  const { stderr } = await run("ffmpeg", [
    ...quiet, "-loglevel", "info", "-nostats", "-i", file, "-af", "ebur128=framelog=verbose", "-f", "null", "-",
  ], context);
  return readLoudness(stderr);
}

/** Render one request. The temporary directory is removed on every path. */
export async function renderMontage(
  options, files, { timeoutMs = MONTAGE_TIMEOUT_MS, maxSeconds = MAX_TOTAL_SECONDS } = {},
) {
  const style = STYLES[options.style];
  const dir = await mkdtemp(join(tmpdir(), "montage-"));
  const context = { cwd: dir, deadline: Date.now() + timeoutMs };
  const at = (name) => join(dir, name);
  // The tmpfs is shared and small: what has been used is let go at once.
  const drop = (...names) => Promise.all(names.map((name) => rm(at(name), { force: true })));
  const ffmpeg = (args) => run("ffmpeg", args, context);
  try {
    // Somebody's own music always comes first.
    if (options.ready && !files.music.length) {
      const track = await readFile(join(ASSETS, READY_MUSIC[options.style])).catch(() => { throw fail("no_ready_music"); });
      files = { ...files, music: [track] };
    }
    // ── The photos and videos, checked before any work is spent ──────────
    const clips = [];
    for (const [i, bytes] of files.clips.entries()) {
      const picture = pictureKind(bytes);
      if (picture && bytes.length > MAX_PICTURE_BYTES) throw fail("too_large");
      const name = `clip${i}.${picture ?? "bin"}`;
      await writeFile(at(name), picture === "jpg" ? stripExif(bytes) : bytes);
      const checked = await checkClip(at(name), Boolean(picture), context);
      clips.push({
        kind: picture ? "photo" : "video", name, ...checked,
        orientation: picture === "jpg" ? jpegOrientation(bytes) : 1,
      });
    }

    const limit = options.output === "mp4" && clips.some((c) => c.kind === "video")
      ? Math.min(maxSeconds, LONG_VIDEO_MAX_SECONDS) : maxSeconds;

    // ── The recordings, joined ───────────────────────────────────────────
    let spoken = 0;
    if (files.voices.length) {
      const ready = [];
      const gains = [];
      for (const [i, bytes] of files.voices.entries()) {
        await writeFile(at(`voice${i}.in`), bytes);
        const length = await checkAudio(at(`voice${i}.in`), "voice", context);
        // Unknown counts as long: it cannot be shown to be short.
        const long = limit > MAX_TOTAL_SECONDS && !(length > 0 && length <= MAX_TOTAL_SECONDS);
        let end = null;
        if (long) {
          const { stderr } = await ffmpeg([...quiet, "-loglevel", "info", "-nostats", "-i", at(`voice${i}.in`),
            "-map", "0:a:0", "-af", "highpass=f=70,silencedetect=noise=-48dB:d=0.15", "-f", "null", "-"]);
          end = trailingSilence(stderr, length);
        }
        await ffmpeg(voiceArgs(at(`voice${i}.in`), at(`voice${i}.wav`), { ...options, limit, long, end }));
        await drop(`voice${i}.in`);
        if (await seconds(at(`voice${i}.wav`), context) < 1) throw fail("voice_silent");
        gains.push(gainFor(await loudness(at(`voice${i}.wav`), context), VOICE_LUFS));
        ready.push(at(`voice${i}.wav`));
      }
      await ffmpeg(joinVoicesArgs(ready, gains, at("voice.wav")));
      await drop(...files.voices.map((_, i) => `voice${i}.wav`));
      spoken = await seconds(at("voice.wav"), context);
      if (spoken > limit) throw fail("voice_too_long");
    }
    // The room is mixed into a copy: the dry voice is what the pauses are read from.
    let heardVoice = "voice.wav";
    const room = spoken ? roomFor(options.voicefx, style, files.music.length > 0) : null;
    if (room) {
      await ffmpeg(impulseArgs(room, at("impulse.wav")));
      await ffmpeg(wetArgs(at("voice.wav"), at("impulse.wav"), room, at("wet.wav")));
      const level = gainFor(await loudness(at("wet.wav"), context), VOICE_LUFS + room.wet);
      await ffmpeg(roomArgs(at("voice.wav"), at("wet.wav"), level, at("roomed.wav")));
      await drop("impulse.wav", "wet.wav");
      heardVoice = "roomed.wav";
    }

    const trackSeconds = [];
    for (const [i, bytes] of files.music.entries()) {
      await writeFile(at(`music${i}.in`), bytes);
      trackSeconds.push(await checkAudio(at(`music${i}.in`), "music", context));
    }

    // ── How long it is, and what is on screen when ───────────────────────
    // The lead-in and the tail are for music. Without it they would be silence.
    const music = files.music.length > 0;
    const edges = options.fx === "chime" ? CHIME_EDGES : BARE_EDGES;
    const intro = !files.voices.length ? 0 : music ? options.intro : edges.intro;
    const outro = music ? style.outro : edges.outro;
    const voiced = files.voices.length ? intro + spoken + outro : null;
    let total;
    let segments = [];
    let repeated = false;
    if (clips.length) {
      ({ total, segments, repeated } = planTimeline({ clips, voiced, still: options.still, length: options.length, limit }));
    } else {
      // No pictures: the recording, or the music itself, from end to end.
      total = voiced ?? (options.length ||
        trackSeconds.reduce((a, b) => a + b, 0) - CROSSFADE_SECONDS * (trackSeconds.length - 1));
      total = Math.round(total * 100) / 100;
    }
    if (total > limit + 0.5 && voiced === null) throw fail("too_long");
    if (total < 1) throw fail("too_short");

    // ── The music ────────────────────────────────────────────────────────
    if (files.music.length) {
      const ready = [];
      const gains = [];
      for (const i of files.music.keys()) {
        await ffmpeg([...quiet, "-loglevel", "error", "-i", at(`music${i}.in`), "-map", "0:a:0",
          "-t", String(total), ...asWav, at(`music${i}.wav`)]);
        await drop(`music${i}.in`);
        gains.push(gainFor(await loudness(at(`music${i}.wav`), context), style.musicLufs + MUSIC_LEVELS[options.level]));
        ready.push(at(`music${i}.wav`));
      }
      const shortest = Math.min(...trackSeconds.map((s) => Math.min(s || total, total)));
      const crossfade = Math.round(Math.min(CROSSFADE_SECONDS, Math.max(shortest / 3, 0.05)) * 100) / 100;
      await ffmpeg(joinMusicArgs(ready, gains, crossfade, at("music.wav")));
      await drop(...files.music.map((_, i) => `music${i}.wav`));
    }

    // ── Changes of photo that meet the music ─────────────────────────────
    if (music && options.output === "mp4" && segments.length > 1) {
      await ffmpeg([...quiet, "-loglevel", "error", "-i", at("music.wav"), "-ac", "1", "-ar", String(HIT_RATE),
        "-f", "s16le", at("hits.raw")]);
      const raw = await readFile(at("hits.raw"));
      await drop("hits.raw");
      const samples = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2));
      const once = findHits(samples);
      // The music loops under a longer montage, and its hits come round with it.
      const length = samples.length / HIT_RATE;
      const hits = [];
      for (let from = 0; once.length && length > 1 && from < total; from += length) {
        hits.push(...once.map((hit) => from + hit));
      }
      segments = snapToHits(segments, clips, hits);
    }

    // ── The videos' own sound ────────────────────────────────────────────
    const wantedSound = CLIP_SOUND[options.sound];
    const pieces = [];
    if (wantedSound !== null) {
      for (const [i, segment] of segments.entries()) {
        const clip = clips[segment.clip];
        if (!clip.sound) continue;
        const name = `sound${i}.wav`;
        await ffmpeg([...quiet, "-loglevel", "error", "-i", at(clip.name), "-map", "0:a:0",
          "-t", String(segment.seconds), ...asWav, at(name)]);
        pieces.push({
          file: at(name), name, start: segment.start, seconds: segment.seconds,
          gain: gainFor(await loudness(at(name), context), wantedSound),
        });
      }
    }
    if (pieces.length) {
      await ffmpeg(clipSoundArgs(pieces, total, at("sounds.wav")));
      await drop(...pieces.map((p) => p.name));
    }

    const sent = files.voices.length > 0 || files.music.length > 0 || pieces.length > 0;
    // An added sound is an addition: on its own it is not a recording to send back.
    if (!sent && options.output === "mp3") throw fail("nothing_to_hear");

    // ── The added sound ──────────────────────────────────────────────────
    // A sweep belongs to a change of scene, so an audio file has none.
    const scenes = options.output === "mp4" ? segments : [];
    const starts = options.fx === "none" ? [] : effectStarts(options.fx, total, scenes);
    let added = null;
    if (starts.length) {
      const file = join(ASSETS, RECORDED_SOUNDS[options.fx]);
      const recorded = await access(file).then(() => file, () => null);
      await ffmpeg(effectArgs(options.fx, total, at("stroke.wav"), recorded));
      if (options.fx in AMBIENCE_LUFS) {
        const gain = gainFor(await loudness(at("stroke.wav"), context), AMBIENCE_LUFS[options.fx]);
        await ffmpeg([...quiet, "-loglevel", "error", "-i", at("stroke.wav"), "-af", `volume=${gain}dB`, ...asWav, at("added.wav")]);
      } else {
        await ffmpeg(placeArgs(at("stroke.wav"), starts, total, at("added.wav")));
      }
      await drop("stroke.wav");
      added = at("added.wav");
    }

    if (sent || added) {
      await ffmpeg(mixArgs({
        voice: files.voices.length ? at(heardVoice) : null,
        music: files.music.length ? at("music.wav") : null,
        clips: pieces.length ? at("sounds.wav") : null,
        clipsLead: options.sound === "full",
        effects: added, voicefx: options.voicefx,
        output: at("mix.wav"), style, intro, total,
      }));
    } else {
      // Photos with nothing to hear: silence, so that every player accepts it.
      await ffmpeg([...quiet, "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
        "-t", String(total), ...asWav, at("mix.wav")]);
    }
    await drop("music.wav", "sounds.wav", "added.wav", "roomed.wav");
    const gain = gainFor(await loudness(at("mix.wav"), context), MASTER_LUFS);

    const out = at(`out.${options.output}`);
    let lines = 0;
    if (options.output === "mp3") {
      await ffmpeg(mp3Args(at("mix.wav"), out, gain, total));
    } else {
      const frame = frameFor(options.shape, total);
      const verses = cleanVerses(files.verses);
      const title = cleanCaption(files.title);
      const credit = cleanCaption(files.credit);
      lines = verses.length;
      let script = null;
      if (verses.length || title || credit) {
        let timed = [];
        // With more lines than scenes there is no "its own picture" for each.
        if (verses.length && options.captions === "scenes" && segments.length >= verses.length) {
          timed = sceneCaptions(verses, segments);
        } else if (verses.length && files.voices.length) {
          // The pauses are read from the dry voice, before reverb fills them in.
          const { stderr } = await ffmpeg([...quiet, "-loglevel", "info", "-nostats",
            "-i", at("voice.wav"), "-af", "silencedetect=noise=-34dB:d=0.35", "-f", "null", "-"]);
          timed = planVerses(verses, speechSegments(stderr, spoken), intro);
        } else if (verses.length) {
          timed = planVerses(verses, [{ start: 0, end: Math.max(total - 1.5, 1) }], 0.5);
        }
        script = "text.ass";
        await writeFile(at(script), versesScript(timed, frame, { title, credit, total }), "utf8");
      }
      await drop("voice.wav");

      const places = segments.length ? segments : [{ clip: -1, start: 0, seconds: total }];
      const kbps = videoKbps(total);
      const long = total > MAX_TOTAL_SECONDS;
      const fps = long ? LONG_FPS : FPS;
      // A drift over minutes cannot be seen, and costs bits the picture needs.
      const motion = options.motion && !long;
      const lively = options.lively;
      // Falling dots are the hardest thing there is to compress; a long file cannot spare it.
      const weather = options.weather && options.weather !== "none" && !long ? options.weather : null;
      if (weather) await ffmpeg(weatherArgs({ output: at("weather.png"), frame, kind: weather }));
      const stills = new Map();
      const list = [];
      const zoom = total <= ZOOM_UP_TO_SECONDS;
      let before = null;
      for (const [i, place] of places.entries()) {
        const clip = clips[place.clip];
        let source = { kind: "backdrop" };
        if (clip?.kind === "video") source = { kind: "video", file: at(clip.name), seconds: clip.seconds };
        if (clip?.kind === "photo") {
          if (!stills.has(place.clip)) {
            const name = `still${place.clip}.jpg`;
            await ffmpeg(stillArgs({
              input: at(clip.name), output: at(name), frame,
              motion, orientation: clip.orientation, look: options.look, lively,
            }));
            stills.set(place.clip, name);
          }
          source = { kind: "photo", file: at(stills.get(place.clip)) };
        }
        // Counted from the start of the whole, so rounding never accumulates.
        const from = Math.round(place.start * fps);
        const frames = Math.max(Math.round((place.start + place.seconds) * fps) - from, 1);
        const name = `part${i}.mp4`;
        let tail = null;
        if (Object.hasOwn(OUT_OF_PREVIOUS, options.transition) && before) {
          // A video whose picture ends before its sound has no frame there to
          // take, and some builds of ffmpeg call that a failure. The scene then
          // simply follows without a dissolve.
          tail = await ffmpeg(tailArgs({ ...before, output: at("tail.jpg"), frame, motion, zoom, look: options.look, fps, lively }))
            .then(() => readFile(at("tail.jpg")))
            .then(() => at("tail.jpg"), (error) => {
              if (error.code === "timeout") throw error;
              return null;
            });
        }
        await ffmpeg(segmentArgs({
          source, output: at(name), frame, at: from, frames, index: i,
          first: i === 0, last: i === places.length - 1,
          motion, transition: options.transition, script, kbps, look: options.look,
          zoom, tail, fps, lively,
          weather: weather ? { file: at("weather.png"), kind: weather, offset: round(from / fps) } : null,
        }));
        await drop("tail.jpg");
        before = source.kind === "backdrop" ? null : { source, index: i, shown: frames / fps };
        list.push(`file '${name}'`);
      }
      await drop(...clips.map((c) => c.name));
      await writeFile(at("parts.txt"), `${list.join("\n")}\n`, "utf8");
      await ffmpeg(assembleArgs({ list: "parts.txt", mix: at("mix.wav"), output: out, total, gain }));
    }

    const bytes = await readFile(out);
    if (bytes.length === 0) throw fail("empty_output");
    return {
      bytes, seconds: total, lines, repeated,
      timeline: options.output === "mp4" ? describeTimeline(segments, clips) : "",
      mime: options.output === "mp3" ? "audio/mpeg" : "video/mp4",
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
