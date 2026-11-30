// A recitation laid over music, mastered to one MP3 or one MP4.
//
// Two files come in (a voice and a piece of music), optionally a picture and the
// poem's lines. Nothing here reaches the network, and every value that reaches a
// command line is a number computed here or a string from a table in this file.
// The poem's lines are the one piece of caller text, and they go into a subtitle
// file with ffmpeg's markup characters removed, never onto a command line.
//
// Levels are set by measuring each stem and applying one fixed gain. A
// single-pass `loudnorm` over the finished mix rides the level up whenever the
// voice stops, which undoes the ducking in exactly the places it matters.

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MAX_VOICE_BYTES = 16 * 1024 * 1024;
export const MAX_MUSIC_BYTES = 16 * 1024 * 1024;
export const MAX_PICTURE_BYTES = 6 * 1024 * 1024;
// 4,000 characters of Arabic is a little over 8 KB in UTF-8.
export const MAX_VERSES_BYTES = 16 * 1024;
export const MAX_MONTAGE_BODY_BYTES =
  MAX_VOICE_BYTES + MAX_MUSIC_BYTES + MAX_PICTURE_BYTES + MAX_VERSES_BYTES;

/** A longer recitation is refused, never cut: half a poem is not a result. */
export const MAX_VOICE_SECONDS = 300;
export const MAX_VERSE_LINES = 80;
export const MAX_VERSE_CHARS = 140;
/**
 * For the whole render, every pass together. Under the proxy's 120 s, so a slow
 * render is reported by name and not as a gateway error.
 */
export const MONTAGE_TIMEOUT_MS = 105_000;

const VOICE_LUFS = -17;
const MASTER_LUFS = -16;
const VIDEO_FPS = 10;

/**
 * `musicLufs` is how loud the music is on its own; under the voice the
 * compressor pulls it further down, and `release` is how slowly it comes back.
 */
export const STYLES = {
  calm: { intro: 5, outro: 6, reverb: "light", musicLufs: -20, ratio: 8, release: 900 },
  emotional: { intro: 8, outro: 8, reverb: "hall", musicLufs: -19, ratio: 8, release: 1300 },
  powerful: { intro: 3, outro: 4, reverb: "none", musicLufs: -18, ratio: 6, release: 600 },
};

export const MUSIC_LEVELS = { low: -5, normal: 0, high: 4 };
export const INTROS = ["0", "3", "5", "8", "12"];

const REVERBS = {
  none: null,
  light: "aecho=0.9:0.9:43|71:0.14|0.09",
  hall: "aecho=0.85:0.88:61|113|179:0.22|0.15|0.09",
};

export const SHAPES = {
  portrait: { w: 720, h: 1280 },
  square: { w: 960, h: 960 },
  landscape: { w: 1280, h: 720 },
};

/** Containers a voice or a piece of music may arrive in. Playlists are not among them. */
const AUDIO_CONTAINERS = new Set([
  "mp3", "wav", "ogg", "flac", "aac", "mov", "mp4", "m4a", "3gp", "3g2", "mj2",
  "matroska", "webm", "amr", "amrwb", "aiff", "asf",
]);

const fail = (code) => Object.assign(new Error(code), { code });

/**
 * The query, validated. `voice`, `music`, `picture` and `verses` are the byte
 * lengths of the parts of the body, in that order.
 */
export function readMontageOptions(params) {
  const refuse = (reason) => ({ ok: false, reason });
  const output = params.get("output") ?? "mp3";
  if (output !== "mp3" && output !== "mp4") return refuse("bad_output");
  const style = params.get("style") ?? "calm";
  if (!Object.hasOwn(STYLES, style)) return refuse("bad_style");
  const level = params.get("level") ?? "normal";
  if (!Object.hasOwn(MUSIC_LEVELS, level)) return refuse("bad_level");
  const shape = params.get("shape") ?? "portrait";
  if (!Object.hasOwn(SHAPES, shape)) return refuse("bad_shape");
  const intro = params.get("intro");
  if (intro !== null && !INTROS.includes(intro)) return refuse("bad_intro");

  const limits = {
    voice: MAX_VOICE_BYTES,
    music: MAX_MUSIC_BYTES,
    picture: MAX_PICTURE_BYTES,
    verses: MAX_VERSES_BYTES,
  };
  const parts = {};
  for (const [name, limit] of Object.entries(limits)) {
    const raw = params.get(name) ?? "0";
    if (!/^\d{1,9}$/.test(raw)) return refuse("bad_parts");
    parts[name] = Number(raw);
    if (parts[name] > limit) return refuse("too_large");
  }
  if (parts.voice === 0 || parts.music === 0) return refuse("bad_parts");

  return {
    ok: true,
    options: {
      output, style, level, shape,
      intro: intro === null ? STYLES[style].intro : Number(intro),
      denoise: params.get("denoise") === "1",
      parts,
    },
  };
}

/** The body cut into its parts. The lengths must account for every byte. */
export function splitMontageBody(body, parts) {
  const total = parts.voice + parts.music + parts.picture + parts.verses;
  if (total !== body.length) return null;
  let at = 0;
  const take = (n) => body.subarray(at, (at += n));
  return {
    voice: take(parts.voice),
    music: take(parts.music),
    picture: take(parts.picture),
    verses: take(parts.verses),
  };
}

/** A picture by its first bytes rather than by a claim. */
export function pictureKind(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  return null;
}

// Control characters, and the three that mean something to a subtitle renderer.
const UNSAFE_IN_VERSE = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}{}\\\\]`,
  "g",
);

/** The poem as lines safe to draw. Blank lines are only spacing in a poem and are dropped. */
export function cleanVerses(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(UNSAFE_IN_VERSE, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, MAX_VERSE_LINES)
    .map((line) => [...line].slice(0, MAX_VERSE_CHARS).join(""));
}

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

const stamp = (seconds) => {
  const cs = Math.max(0, Math.round(seconds * 100));
  const two = (n) => String(n).padStart(2, "0");
  return `${Math.floor(cs / 360000)}:${two(Math.floor(cs / 6000) % 60)}:${two(Math.floor(cs / 100) % 60)}.${two(cs % 100)}`;
};

/** The poem as an ASS script: one centred line at a time, fading in and out. */
export function versesScript(timed, frame) {
  const size = Math.round(Math.min(frame.w, frame.h) * 0.125);
  const margin = Math.round(frame.w * 0.08);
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
    // Amiri is in the image for Arabic; libass falls back by glyph for other scripts.
    // Encoding -1 lets the renderer take the line's direction from its own text.
    `Style: Verse,Amiri,${size},&H00FFFFFF,&H00FFFFFF,&H00101010,&H96000000,0,0,0,0,100,100,0,0,1,3,2,5,${margin},${margin},40,-1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...timed.map((v) => `Dialogue: 0,${stamp(v.start)},${stamp(v.end)},Verse,,0,0,0,,{\\fad(350,250)}${v.text}`),
    "",
  ].join("\n");
}

const quiet = ["-nostdin", "-hide_banner", "-y"];
const asWav = ["-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le"];
const stereo = "aresample=48000,aformat=channel_layouts=stereo";

/** The recitation, cleaned and trimmed of the silence at both ends. */
export function voiceArgs(input, output, { denoise }) {
  const trim = "silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.15";
  const chain = [
    stereo,
    "highpass=f=70",
    ...(denoise ? ["afftdn=nr=14:nf=-35:tn=1"] : []),
    trim, "areverse", trim, "areverse",
    "acompressor=threshold=-21dB:ratio=2.5:attack=12:release=220",
  ];
  return [...quiet, "-loglevel", "error", "-i", input, "-map", "0:a:0",
    // One second past the limit, so "too long" is visible after trimming.
    "-t", String(MAX_VOICE_SECONDS + 60), "-af", chain.join(","), ...asWav, output];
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

/** Voice over music: the music loops to length, steps back while the voice is heard, and fades out. */
export function mixArgs({ voice, music, output, style, intro, total, voiceGain, musicGain }) {
  const reverb = REVERBS[style.reverb];
  const delay = Math.round(intro * 1000);
  const fadeIn = Math.min(2, Math.max(intro, 0.4));
  const fadeOut = Math.max(style.outro - 1, 2);
  const voiceChain = [
    `volume=${voiceGain}dB`,
    ...(reverb ? [reverb] : []),
    ...(delay > 0 ? [`adelay=${delay}:all=1`] : []),
    `apad=whole_dur=${total}`,
    "asplit=2[voice][key]",
  ].join(",");
  const musicChain = [
    stereo,
    `atrim=0:${total}`,
    `volume=${musicGain}dB`,
  ].join(",");
  const graph = [
    `[0:a]${voiceChain}`,
    `[1:a]${musicChain}[bed]`,
    `[bed][key]sidechaincompress=threshold=0.025:ratio=${style.ratio}:attack=120:release=${style.release}:knee=4[ducked]`,
    `[ducked]afade=t=in:st=0:d=${fadeIn},afade=t=out:st=${Math.max(total - fadeOut, 0)}:d=${fadeOut}[faded]`,
    `[faded][voice]amix=inputs=2:duration=longest:normalize=0,atrim=0:${total}[out]`,
  ].join(";");
  return [...quiet, "-loglevel", "error", "-i", voice, "-stream_loop", "-1", "-i", music,
    "-filter_complex", graph, "-map", "[out]", ...asWav, output];
}

const master = (gain) => `volume=${gain}dB,alimiter=limit=0.84:level=false:attack=5:release=80,aresample=48000`;

export function mp3Args(mix, output, gain) {
  return [...quiet, "-loglevel", "error", "-i", mix, "-af", master(gain),
    "-c:a", "libmp3lame", "-b:a", "192k", output];
}

/** The video. `script` is a bare file name: the render runs inside its directory. */
export function videoArgs({ mix, picture, script, output, frame, total, gain }) {
  const background = picture
    ? ["-loop", "1", "-framerate", String(VIDEO_FPS), "-i", picture]
    : ["-f", "lavfi", "-i",
      `gradients=s=${frame.w}x${frame.h}:r=${VIDEO_FPS}:n=3:c0=0x0b1026:c1=0x2a1a47:c2=0x0e2c3b:speed=0.004:seed=7`];
  const filters = [
    ...(picture
      ? [`scale=${frame.w}:${frame.h}:force_original_aspect_ratio=increase`, `crop=${frame.w}:${frame.h}`]
      : []),
    // Darkened only when there are words to read over it.
    ...(picture && script ? ["eq=brightness=-0.16"] : []),
    "setsar=1",
    ...(script ? [`ass=${script}`] : []),
    "fade=t=in:st=0:d=1.2",
    `fade=t=out:st=${Math.max(total - 2, 0)}:d=2`,
    "format=yuv420p",
  ];
  return [...quiet, "-loglevel", "error", ...background, "-i", mix,
    "-map", "0:v:0", "-map", "1:a:0", "-t", String(total),
    "-vf", filters.join(","), "-af", master(gain),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", ...(picture ? ["-tune", "stillimage"] : []),
    // A ceiling on the picture's bitrate keeps five minutes inside WhatsApp's 16 MB.
    "-maxrate", "260k", "-bufsize", "1M",
    "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", output];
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

/** A file ffmpeg may be handed as audio, or a refusal naming which one it was. */
async function checkAudio(file, which, context) {
  let probed;
  try {
    const { stdout } = await run("ffprobe", [
      "-v", "error", "-protocol_whitelist", "file",
      "-show_entries", "format=format_name:stream=codec_type", "-of", "json", file,
    ], context);
    probed = JSON.parse(stdout);
  } catch (error) {
    throw fail(error.code === "timeout" ? "timeout" : `bad_${which}`);
  }
  const names = String(probed?.format?.format_name ?? "").split(",");
  if (!names.some((name) => AUDIO_CONTAINERS.has(name))) throw fail(`bad_${which}`);
  if (!probed.streams?.some((s) => s.codec_type === "audio")) throw fail(`bad_${which}`);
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
export async function renderMontage(options, files, { timeoutMs = MONTAGE_TIMEOUT_MS } = {}) {
  const style = STYLES[options.style];
  const picture = files.picture.length ? pictureKind(files.picture) : null;
  if (files.picture.length && !picture) throw fail("bad_picture");

  const dir = await mkdtemp(join(tmpdir(), "montage-"));
  const context = { cwd: dir, deadline: Date.now() + timeoutMs };
  const at = (name) => join(dir, name);
  try {
    await writeFile(at("voice.in"), files.voice);
    await writeFile(at("music.in"), files.music);
    await checkAudio(at("voice.in"), "voice", context);
    await checkAudio(at("music.in"), "music", context);

    await run("ffmpeg", voiceArgs(at("voice.in"), at("voice.wav"), options), context);
    const spoken = await seconds(at("voice.wav"), context);
    if (spoken < 1) throw fail("voice_silent");
    if (spoken > MAX_VOICE_SECONDS) throw fail("voice_too_long");
    const total = Math.round((options.intro + spoken + style.outro) * 100) / 100;

    // The music is measured over what will be heard, not over a whole album track.
    await run("ffmpeg", [...quiet, "-loglevel", "error", "-i", at("music.in"), "-map", "0:a:0",
      "-t", String(total), ...asWav, at("music.wav")], context);

    const voiceGain = gainFor(await loudness(at("voice.wav"), context), VOICE_LUFS);
    const musicGain = gainFor(
      await loudness(at("music.wav"), context),
      style.musicLufs + MUSIC_LEVELS[options.level],
    );

    await run("ffmpeg", mixArgs({
      voice: at("voice.wav"), music: at("music.wav"), output: at("mix.wav"),
      style, intro: options.intro, total, voiceGain, musicGain,
    }), context);
    // The tmpfs is shared and small: what the mix already holds is let go.
    await Promise.all(["voice.in", "music.in", "music.wav"].map((name) => rm(at(name), { force: true })));
    const gain = gainFor(await loudness(at("mix.wav"), context), MASTER_LUFS);

    const out = at(`out.${options.output}`);
    let lines = 0;
    if (options.output === "mp3") {
      await run("ffmpeg", mp3Args(at("mix.wav"), out, gain), context);
    } else {
      const verses = cleanVerses(files.verses.toString("utf8"));
      lines = verses.length;
      let script = null;
      if (verses.length) {
        // The pauses are read from the dry voice, before reverb fills them in.
        const { stderr } = await run("ffmpeg", [...quiet, "-loglevel", "info", "-nostats",
          "-i", at("voice.wav"), "-af", "silencedetect=noise=-34dB:d=0.35", "-f", "null", "-"], context);
        const timed = planVerses(verses, speechSegments(stderr, spoken), options.intro);
        script = "verses.ass";
        await writeFile(at(script), versesScript(timed, SHAPES[options.shape]), "utf8");
      }
      let still = null;
      if (picture) {
        still = `picture.${picture}`;
        await writeFile(at(still), files.picture);
      }
      await run("ffmpeg", videoArgs({
        mix: at("mix.wav"), picture: still, script, output: out,
        frame: SHAPES[options.shape], total, gain,
      }), context);
    }

    const bytes = await readFile(out);
    if (bytes.length === 0) throw fail("empty_output");
    return { bytes, seconds: total, lines, mime: options.output === "mp3" ? "audio/mpeg" : "video/mp4" };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
