// The local processing service.
//
// ── What it is for ──────────────────────────────────────────────────────────
//
// Reading a file without sending it to anybody. Today that is OCR, barcodes and
// Office documents; the image also carries ffmpeg for the phases after this one.
//
// The three are not equally useful to the same people, and that is the point of
// having added the second and third. OCR here is English-only — Arabic
// recognition does not work on this box, measured over six runs — so it serves
// half of this channel's audience. A barcode has no language. Neither does the
// text inside a `.docx`. Both of those arrived complete for everybody on their
// first day.
//
// It exists as a separate process because a Supabase Edge Function cannot host
// one: no persistent disk, no long-lived process, no way to ship a Tesseract
// binary. That constraint is the single largest architectural finding of the
// audit, and this service is the answer to it.
//
// ── Deliberately dependency-free ────────────────────────────────────────────
//
// Plain `node:http`, no packages, no lockfile. Something that will eventually
// be reachable from the internet and is handed files by strangers should have
// as little third-party code in its request path as it can manage — and for an
// HTTP server with five endpoints, that is none. Unpacking a `.docx` was the
// first real temptation to add a package, and it is answered by `node:zlib`.
//
// ── Bound to localhost by the deployment, not by this file ──────────────────
//
// The container publishes to `127.0.0.1` only. This process binds `0.0.0.0`
// because inside a container that is simply "the container's interface"; what
// decides reachability is the port mapping, and that is in the deploy workflow
// where it can be reviewed as a deployment decision rather than a code one.

import { createServer } from "node:http";
import { checkOverpassQuery, relayOverpass } from "./overpass.mjs";
import { checkReverseRequest, relayReverse } from "./reverse-geocode.mjs";
import { checkExampleRequest, findExamples } from "./examples.mjs";
import { readSlideshowRequest, renderSlideshow, MAX_SCENES } from "./slideshow.mjs";
import {
  MAX_CLIPS,
  LONG_MAX_SECONDS,
  LONG_TIMEOUT_MS,
  MAX_MONTAGE_BODY_BYTES,
  MAX_TRACKS,
  MAX_VOICES,
  MAX_VOICE_SECONDS,
  readMontageOptions,
  renderMontage,
  splitMontageBody,
} from "./montage.mjs";
import { createMontageJobs, MONTAGE_ANSWER_MS, within } from "./montagejobs.mjs";
import { MAX_AUDIOBOOK_BYTES, MAX_AUDIOBOOK_CHARS, MUSIC_CHOICES, NATURAL_MAX_CHARS, speakNaturally, speakText } from "./audiobook.mjs";
import { startQueueBell } from "./queuebell.mjs";
import {
  MAX_PDF_BYTES,
  PDFINFO_TIMEOUT_MS,
  PDF_PAGE_EDGE_PX,
  PDF_RENDER_TIMEOUT_MS,
  checkPdfUpload,
  pageNumberOf,
  pagesFromQuery,
  parsePdfInfo,
  selectPages,
} from "./pdfpages.mjs";
import {
  DOC_BUDGET_MS,
  DOC_TARGETS,
  JOB_BATCH_PAGES,
  JOB_MAX_MS,
  JOB_MAX_QUEUED,
  JOB_SOFFICE_TIMEOUT_MS,
  JOB_TTL_MS,
  MAX_JOB_PAGES,
  MAX_SYNC_OCR_PAGES,
  MIN_READ_CHARS,
  SPARSE_PSM,
  sparseReadWins,
  visibleChars,
  isJobId,
  languageForScript,
  parseOsdScript,
  refineArabicLanguage,
  DOC_TARGET_NAMES,
  DOC_INPUT_NAMES,
  DOC_TIMEOUT_MS,
  FAMILY_OF_INPUT,
  MAX_DOC_BYTES,
  MAX_DOC_OUTPUT_BYTES,
  MAX_OCR_PAGES,
  OCR_RESERVE_MS,
  OUTPUTS_BY_FAMILY,
  PDFTOPPM_TIMEOUT_MS,
  PDFTOTEXT_TIMEOUT_MS,
  canConvertDocument,
  hasTextLayer,
  needsOcrForArabic,
  pdftoppmArgs,
  pdftotextArgs,
  pngPageNumber,
  readDocQuery,
  sniffDocument,
  sofficeArgs,
  stripBidiControls,
  stepTimeout,
  textToHtml,
} from "./docconvert.mjs";
import { blocksToHtml, blocksToText, buildBlocks, parseWords, startsRtl, wrapHtml } from "./ocrlayout.mjs";
import { DataHubError, listDatasets, readStorage, resolveDatasetFile } from "./datahub.mjs";
import { createReadStream } from "node:fs";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BARCODE_TIMEOUT_MS,
  MAX_BARCODE_SYMBOLS,
  MAX_CONCURRENT,
  MAX_DOCUMENT_BYTES,
  MAX_QUEUED,
  MAX_TEXT_CHARS,
  MAX_UPLOAD_BYTES,
  OCR_TIMEOUT_MS,
  checkDocumentUpload,
  checkUpload,
  isSupportedLanguage,
  languageFromQuery,
  isSupportedPsm,
  isSupportedOem,
  parseBarcodeOutput,
  textIsUsable,
  assessRecognition,
} from "./limits.mjs";
import {
  AUDIO_TARGETS,
  AUDIO_TIMEOUT_MS,
  IMAGE_TARGETS,
  IMAGE_TIMEOUT_MS,
  imageArgs,
  heifArgs,
  isHeif,
  audioArgs,
  gifArgs,
  MAX_CONVERT_BYTES,
  MAX_OUTPUT_BYTES,
  PROBE_TIMEOUT_MS,
  probeArgs,
  readOptions,
  readProbe,
  VIDEO_TARGETS,
  VIDEO_TIMEOUT_MS,
  videoArgs,
} from "./convert.mjs";
import {
  MAX_OFFICE_TEXT_CHARS,
  SUPPORTED_OFFICE_KINDS,
  extractOfficeText,
  isSupportedOfficeKind,
} from "./office.mjs";
import {
  SCENE_SCAN_TIMEOUT_MS,
  SHEET_BUILD_TIMEOUT_MS,
  SHEET_FRAMES,
  SHEET_SHAPES,
  parseSceneScan,
  pickFrameTimes,
  sceneScanArgs,
  sheetBuildArgs,
  sheetShape,
} from "./videosheet.mjs";
import {
  DESCRIBE_LANGUAGES,
  DESCRIBE_RESIZE_TIMEOUT_MS,
  DESCRIBE_TIMEOUT_MS,
  describeRequestBody,
  describeResizeArgs,
  isDescribeLanguage,
  readDescribeAnswer,
} from "./describe.mjs";
import {
  MAX_TRANSLATE_BODY_BYTES,
  TRANSLATE_LANGUAGES,
  TRANSLATE_TIMEOUT_MS,
  checkTranslateRequest,
  readTranslateAnswer,
} from "./translate.mjs";
import { askIspBridge, checkIspRequest, ISP_ROUTES, MAX_ISP_BODY_BYTES } from "./isp.mjs";
import {
  MAX_SUMMARIZE_BODY_BYTES,
  SUMMARIZE_TIMEOUT_MS,
  checkSummarizeRequest,
  readSummaryAnswer,
  splitForSummary,
  summarizeRequestBody,
  STOP_NEW_PIECES_MS,
} from "./summarize.mjs";
import {
  CHAT_TIMEOUT_MS,
  MAX_CHAT_BODY_BYTES,
  MAX_CONCURRENT_CHATS,
  checkChatRequest,
  chatRequestBody,
  readChatAnswer,
} from "./chat.mjs";

const PORT = Number(process.env.PORT ?? 8081);

/**
 * Where the local vision model answers, when one is running.
 *
 * Empty means /describe reports `not_configured` and does nothing else: the
 * model container is started separately and is off until someone starts it.
 */
const DESCRIBER_URL = (process.env.DESCRIBER_URL ?? "").replace(/\/+$/, "");

/** The same, for the translation model (`deploy-translator.yml`); empty means /translate is `not_configured`. */
const TRANSLATOR_URL = (process.env.TRANSLATOR_URL ?? "").replace(/\/+$/, "");
/** The same, for the chat model (`deploy-local-chat.yml`); empty means /chat is `not_configured`. */
const CHAT_URL = (process.env.CHAT_URL ?? "").replace(/\/+$/, "");
/** The local voice service (`deploy-local-tts.yml`); empty means /audiobook is `not_configured`. */
const TTS_URL = (process.env.TTS_URL ?? "").replace(/\/+$/, "");
/** The slow natural Arabic voice (`deploy-natural-tts.yml`); empty means it is not offered. */
const NATURAL_TTS_URL = (process.env.NATURAL_TTS_URL ?? "").replace(/\/+$/, "");
const HOST = process.env.HOST ?? "0.0.0.0";

/**
 * The shared secret every processing request must carry.
 *
 * Absent means the service refuses every processing request rather than
 * accepting them unauthenticated — the same fail-closed rule the WhatsApp
 * feature flags follow. An unauthenticated OCR endpoint is a free CPU-burning
 * service for whoever finds it.
 */
const TOKEN = process.env.PROCESSOR_TOKEN ?? "";
const ISP_BRIDGE_URL = (process.env.ISP_BRIDGE_URL ?? "").replace(/\/+$/, "");
// The Data Hub's persistent disk, mounted read-only by the deployment. Reached only through /datahub/*.
const DATAHUB_DIR = process.env.DATAHUB_DIR ?? "/data/visionex";

const started = Date.now();
let inFlight = 0;
let queued = 0;

// ── Logging ──────────────────────────────────────────────────────────────────
//
// One JSON object per line, and only counts, durations and labels. Never the
// text that was recognised, never the bytes, never the token. The same rule as
// `whatsappTelemetry.ts`, for the same reason: this runs on a server whose logs
// somebody will eventually paste somewhere.

const log = (event, fields = {}) => {
  try {
    process.stdout.write(JSON.stringify({ at: "media-processor", event, ...fields }) + "\n");
  } catch {
    // A log must never be the thing that fails a request.
  }
};

const send = (res, status, body) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    // Nothing here is cacheable and nothing should be framed.
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(payload);
};

/**
 * Whether the caller proved it is allowed to spend CPU here.
 *
 * Compared in constant time. A timing-safe comparison on a bearer token is
 * close to superstition over the public internet, but it costs one function
 * call and removes the need to ever think about it again.
 */
function authorised(req) {
  if (!TOKEN) return false;
  const header = req.headers["authorization"] ?? "";
  const offered = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (offered.length !== TOKEN.length) return false;

  let diff = 0;
  for (let i = 0; i < TOKEN.length; i++) diff |= TOKEN.charCodeAt(i) ^ offered.charCodeAt(i);
  return diff === 0;
}

/**
 * Read the body, refusing anything over the ceiling as it arrives.
 *
 * The ceiling is a parameter because the two upload kinds differ: an image is
 * capped at eight megabytes and a document at twelve, matching what the Edge
 * Function will download in the first place.
 */
function readBody(req, limit = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      // Refused mid-stream rather than after: the point of a ceiling is to
      // avoid holding the bytes, not to measure them once they are all here.
      if (size > limit) {
        reject(Object.assign(new Error("too_large"), { code: "too_large" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/**
 * Write the bytes to a private directory, run one tool over them, clean up.
 *
 * ── Why a temporary directory and not a pipe ────────────────────────────────
 *
 * Both tools can read stdin, and both behave less predictably on a truncated or
 * malformed pipe than on a file they can seek. The directory is created per
 * request, lives on the container's tmpfs, and is removed in a `finally` —
 * including when the run times out, which is the case that would otherwise
 * leak.
 *
 * ── Why this is shared ──────────────────────────────────────────────────────
 *
 * Tesseract and zbar want completely different things — one writes a file, the
 * other prints to stdout — but the part that is easy to get wrong is identical:
 * kill on a deadline, clear the timer on every path, and delete the directory
 * even when the process was killed. Written twice, it is a matter of time
 * before one copy leaks. `build` receives the input path and returns the
 * argument list; everything else is here.
 */
async function runTool({ bytes, prefix, command, build, timeoutMs, ok, read, failure, inputName = "in" }) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const input = join(dir, inputName);
  let timer;

  try {
    await writeFile(input, bytes);

    return await new Promise((resolve, reject) => {
      // Arguments are passed as an array, never a shell string, so nothing in
      // them can be interpreted. Every caller-supplied value in them has
      // already been checked against an allowlist of whole strings.
      const child = spawn(command, build(input, dir), {
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      // Bounded as it arrives. A tool pointed at a hostile image can be made to
      // print a great deal, and this is held in the memory of a service with
      // two workers.
      child.stdout.on("data", (c) => {
        if (stdout.length < 64_000) stdout += c.toString();
      });
      child.stderr.on("data", (c) => { stderr += c.toString().slice(0, 500); });

      timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(Object.assign(new Error("timeout"), { code: "timeout" }));
      }, timeoutMs);

      child.on("error", (error) => reject(Object.assign(error, { code: "spawn_failed" })));
      child.on("close", async (code) => {
        clearTimeout(timer);
        if (!ok(code)) {
          reject(Object.assign(new Error(failure), { code: failure, exit: code }));
          return;
        }
        try {
          resolve(await read({ dir, stdout, exit: code }));
        } catch {
          reject(Object.assign(new Error("no_output"), { code: "no_output" }));
        }
      });
    });
  } finally {
    clearTimeout(timer);
    // Deterministic cleanup, including on the timeout path. A service that
    // leaks a directory per failed request fills a disk in a week.
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Decode a HEIC/HEIF picture to PNG with libheif (heif-convert). */
function heifToPng(bytes) {
  return runTool({
    bytes,
    prefix: "heif-",
    command: "heif-convert",
    inputName: "in.heic",
    timeoutMs: IMAGE_TIMEOUT_MS,
    build: (input, dir) => heifArgs(input, join(dir, "out.png")),
    ok: (code) => code === 0,
    read: async ({ dir }) => {
      const png = await readFile(join(dir, "out.png"));
      if (png.length === 0) throw new Error("empty_output");
      return png;
    },
    failure: "conversion_failed",
  });
}

/** Run Tesseract over one image. */
function runOcr(bytes, language, psm, oem) {
  return runTool({
    bytes,
    prefix: "ocr-",
    command: "tesseract",
    timeoutMs: OCR_TIMEOUT_MS,
    build: (input, dir) => {
      // `psm` and `oem` have been checked against an allowlist of whole
      // strings, the same as `language`, because all three reach a command line
      // and none is worth parsing.
      const args = [input, join(dir, "out"), "-l", language];
      if (psm) args.push("--psm", psm);
      if (oem) args.push("--oem", oem);
      // The word table beside the text: it is what says how sure the engine was.
      args.push("txt", "tsv");
      return args;
    },
    ok: (code) => code === 0,
    read: async ({ dir }) => ({
      text: await readFile(join(dir, "out.txt"), "utf8"),
      tsv: await readFile(join(dir, "out.tsv"), "utf8").catch(() => ""),
    }),
  });
}

/**
 * Scan one image for barcodes.
 *
 * ── The exit code is part of the answer here ────────────────────────────────
 *
 * Unlike Tesseract, `zbarimg` distinguishes "I looked and there is no barcode"
 * from "something went wrong": 4 is the former, 0 means at least one symbol was
 * decoded, and anything else is a fault. Treating 4 as a failure would report a
 * photograph of a shelf with no barcode in it as a broken service, so it is
 * accepted and produces an empty symbol list.
 *
 * `--nodbus` because this container has no session bus and zbarimg would
 * otherwise spend part of its budget failing to find one. `-q` suppresses the
 * "scanned N barcode symbols" trailer, which is not a symbol and would have to
 * be parsed back out.
 */
function runBarcode(bytes) {
  return runTool({
    bytes,
    prefix: "zbar-",
    command: "zbarimg",
    timeoutMs: BARCODE_TIMEOUT_MS,
    build: (input) => ["-q", "--nodbus", input],
    ok: (code) => code === 0 || code === 4,
    read: ({ stdout, exit }) => (exit === 4 ? [] : parseBarcodeOutput(stdout)),
  });
}

// ── Admission ────────────────────────────────────────────────────────────────
//
// Both endpoints spend a core on a photograph, so both queue behind the same
// two workers and both refuse in the same way. Shared rather than copied: two
// endpoints with two ideas of how busy the box is would let four runs start on
// four cores, which is the whole machine and the website with it.

/** Whether there is no room even in the queue. Answers the caller if so. */
function tooBusy(res, correlation) {
  if (inFlight < MAX_CONCURRENT || queued < MAX_QUEUED) return false;
  // Told to come back rather than queued forever. The caller has its own
  // deadline and would rather know now.
  log("rejected", { correlation, reason: "busy", inFlight, queued });
  res.setHeader("retry-after", "2");
  send(res, 503, { ok: false, reason: "busy" });
  return true;
}

/**
 * The request body as image bytes, or null with the refusal already sent.
 *
 * Returning null rather than throwing keeps the refusal and its status code in
 * one place: an oversized body is a 413 and a body that is not an image is a
 * 400, and both are decided here for every endpoint that takes a picture.
 */
async function receiveImage(req, res, correlation) {
  let bytes;
  try {
    bytes = await readBody(req);
  } catch (error) {
    log("rejected", { correlation, reason: error.code ?? "unreadable" });
    send(res, 413, { ok: false, reason: error.code ?? "unreadable" });
    return null;
  }

  const verdict = checkUpload(bytes, req.headers["content-type"]);
  if (!verdict.ok) {
    log("rejected", { correlation, reason: verdict.reason, bytes: bytes.length });
    send(res, 400, { ok: false, reason: verdict.reason });
    return null;
  }
  return bytes;
}

/** Wait for one of the two workers. Every caller must release in a `finally`. */
async function acquireSlot() {
  queued += 1;
  while (inFlight >= MAX_CONCURRENT) {
    await new Promise((r) => setTimeout(r, 50));
  }
  queued -= 1;
  inFlight += 1;
}

const releaseSlot = () => { inFlight -= 1; };

// ── Converting, and reading what a file actually is ──────────────────────────
//
// The one capability here whose tool was already installed. ffmpeg has been in
// this image since it was built and nothing called it, so this is a route
// rather than a dependency: no new package, no model, nothing to benchmark.
//
// Both endpoints queue behind the same two workers as OCR. A transcode is the
// most expensive thing this service does, and letting it start outside the
// admission gate would be the one way to put four ffmpeg runs on four dedicated
// cores while the website is trying to answer.

/** The body as bytes for conversion, or null with the refusal already sent. */
async function receiveMedia(req, res, correlation) {
  try {
    const bytes = await readBody(req, MAX_CONVERT_BYTES);
    if (bytes.length === 0) {
      log("rejected", { correlation, reason: "empty" });
      send(res, 400, { ok: false, reason: "empty" });
      return null;
    }
    return bytes;
  } catch (error) {
    log("rejected", { correlation, reason: error.code ?? "unreadable" });
    send(res, 413, { ok: false, reason: error.code ?? "unreadable" });
    return null;
  }
}

/**
 * What this file is, according to the demuxer rather than its name.
 *
 * An extension is a claim and a MIME type is a claim; a container ffmpeg can
 * open is a fact. It is also the fact that decides whether a conversion can
 * work, which is why detection lives next to conversion and not in a caller.
 */
async function handleProbe(req, res, correlation) {
  if (tooBusy(res, correlation)) return;
  const bytes = await receiveMedia(req, res, correlation);
  if (!bytes) return;

  await acquireSlot();
  try {
    const info = await runTool({
      bytes,
      prefix: "probe-",
      command: "ffprobe",
      timeoutMs: PROBE_TIMEOUT_MS,
      build: (input) => probeArgs(input),
      ok: (code) => code === 0,
      read: ({ stdout }) => readProbe(stdout),
      failure: "unreadable_media",
    });

    if (!info) {
      log("probe", { correlation, outcome: "unreadable" });
      send(res, 422, { ok: false, reason: "unreadable_media" });
      return;
    }
    // A kind and a duration. Never a container tag: a phone's recording carries
    // the device model and sometimes its coordinates in those, and this service
    // strips EXIF from images for that exact reason.
    log("probe", { correlation, kind: info.kind, seconds: info.durationSeconds });
    send(res, 200, { ok: true, ...info });
  } catch (error) {
    log("probe", { correlation, outcome: error.code ?? "failed" });
    send(res, error.code === "timeout" ? 504 : 422, {
      ok: false,
      reason: error.code === "timeout" ? "timeout" : "unreadable_media",
    });
  } finally {
    releaseSlot();
  }
}

/**
 * One picture of a clip, for a vision model: the frames that matter, not the
 * frames that happen to fall on a grid. See `videosheet.mjs` for why.
 *
 * The body is the clip; the answer is a JPEG, with the seconds each cell was
 * taken at in `x-frame-times` so the caller can say so in its prompt. If the
 * scene scan fails or times out the sheet is still built, from evenly spaced
 * frames: a worse sheet is better than none.
 */
async function handleVideoSheet(req, res, correlation) {
  if (tooBusy(res, correlation)) return;
  const bytes = await receiveMedia(req, res, correlation);
  if (!bytes) return;

  await acquireSlot();
  const started = Date.now();
  try {
    const info = await runTool({
      bytes,
      prefix: "vsheet-probe-",
      command: "ffprobe",
      timeoutMs: PROBE_TIMEOUT_MS,
      build: (input) => probeArgs(input),
      ok: (code) => code === 0,
      read: ({ stdout }) => readProbe(stdout),
      failure: "unreadable_media",
    });
    if (!info || info.kind !== "video" || !(info.durationSeconds > 0)) {
      log("video_sheet", { correlation, outcome: "not_a_video" });
      return send(res, 422, { ok: false, reason: "not_a_video" });
    }

    let cuts = [];
    let scanned = true;
    try {
      cuts = await runTool({
        bytes,
        prefix: "vsheet-scan-",
        command: "ffmpeg",
        timeoutMs: SCENE_SCAN_TIMEOUT_MS,
        build: (input) => sceneScanArgs(input),
        ok: (code) => code === 0,
        read: ({ stdout }) => parseSceneScan(stdout),
        failure: "scan_failed",
      });
    } catch {
      scanned = false;
    }

    const times = pickFrameTimes(info.durationSeconds, cuts);
    // Cells take the clip's shape; see videosheet.mjs for why.
    const shape = sheetShape(info.video?.width, info.video?.height);
    const sheet = await runTool({
      bytes,
      prefix: "vsheet-",
      command: "ffmpeg",
      timeoutMs: SHEET_BUILD_TIMEOUT_MS,
      build: (input, dir) => sheetBuildArgs(input, join(dir, "sheet.jpg"), times, shape),
      ok: (code) => code === 0,
      read: async ({ dir }) => {
        const produced = await readFile(join(dir, "sheet.jpg"));
        if (produced.length === 0) throw new Error("empty_output");
        return produced;
      },
      failure: "conversion_failed",
    });

    log("video_sheet", {
      correlation,
      ms: Date.now() - started,
      seconds: info.durationSeconds,
      frames: times.length,
      shape,
      cuts: cuts.length,
      scanned,
      out: sheet.length,
    });
    res.writeHead(200, {
      "content-type": "image/jpeg",
      "content-length": sheet.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-frame-times": times.join(","),
      "x-sheet-shape": shape,
    });
    res.end(sheet);
  } catch (error) {
    const reason = error.code ?? (error.message === "empty_output" ? "empty_output" : "conversion_failed");
    log("video_sheet", { correlation, outcome: reason, ms: Date.now() - started });
    send(res, reason === "timeout" ? 504 : 422, { ok: false, reason });
  } finally {
    releaseSlot();
  }
}

/**
 * One conversion.
 *
 * The output goes back as bytes with the target's own content type, rather than
 * as JSON with base64 in it: a caller that wants a file wants a file, and
 * base64 would add a third of the size to something already measured in
 * megabytes on a box that is also serving a website.
 */
async function handleConvert(req, res, correlation) {
  if (tooBusy(res, correlation)) return;

  const url = new URL(req.url, "http://internal");
  const parsed = readOptions(url.searchParams);
  if (!parsed.ok) {
    log("rejected", { correlation, reason: parsed.reason });
    send(res, 400, { ok: false, reason: parsed.reason });
    return;
  }
  const options = parsed.options;

  let bytes = await receiveMedia(req, res, correlation);
  if (!bytes) return;

  const target = options.to === "gif"
    ? { mime: "image/gif", ext: "gif" }
    : options.kind === "audio"
    ? AUDIO_TARGETS[options.to]
    : options.kind === "image"
    ? IMAGE_TARGETS[options.to]
    : VIDEO_TARGETS[options.to];

  await acquireSlot();
  const started = Date.now();
  try {
    // ffmpeg here has no HEIF decoder; an iPhone photograph goes through
    // libheif first and arrives at ffmpeg as the PNG it expects.
    if (options.kind === "image" && isHeif(bytes)) bytes = await heifToPng(bytes);

    const output = await runTool({
      bytes,
      prefix: "conv-",
      command: "ffmpeg",
      // A still image is one frame and should never hold a worker for a
      // video-sized budget. A contact sheet decodes a whole clip, so it has one.
      timeoutMs: options.kind === "image" && !options.sheet
        ? IMAGE_TIMEOUT_MS
        : options.sheet
        ? VIDEO_TIMEOUT_MS
        : options.kind === "audio"
        ? AUDIO_TIMEOUT_MS
        : VIDEO_TIMEOUT_MS,
      build: (input, dir) => {
        const out = join(dir, `out.${target.ext}`);
        if (options.to === "gif") return gifArgs(input, out, options);
        if (options.kind === "image") return imageArgs(input, out, options);
        return options.kind === "audio"
          ? audioArgs(input, out, options)
          : videoArgs(input, out, options);
      },
      ok: (code) => code === 0,
      read: async ({ dir }) => {
        const produced = await readFile(join(dir, `out.${target.ext}`));
        // ffmpeg can exit 0 having written nothing — a trim past the end of the
        // file is the ordinary way to get there. An empty file is a failure
        // dressed as a success, and the caller has no way to tell.
        if (produced.length === 0) throw new Error("empty_output");
        if (produced.length > MAX_OUTPUT_BYTES) throw new Error("output_too_large");
        return produced;
      },
      failure: "conversion_failed",
    });

    log("convert", {
      correlation,
      to: options.to,
      kind: options.kind,
      ms: Date.now() - started,
      out: output.length,
    });
    res.writeHead(200, {
      "content-type": target.mime,
      "content-length": output.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(output);
  } catch (error) {
    // A code and a duration, never the sender's file or ffmpeg's own message —
    // ffmpeg quotes the path and sometimes the container's metadata in its
    // errors, and these logs are read by people who should not see either.
    const reason = error.code ?? (error.message === "empty_output" ? "empty_output" : "conversion_failed");
    log("convert", { correlation, to: options.to, outcome: reason, ms: Date.now() - started });
    const status = reason === "timeout" ? 504 : reason === "output_too_large" ? 413 : 422;
    send(res, status, { ok: false, reason });
  } finally {
    releaseSlot();
  }
}

// ── Converting documents ─────────────────────────────────────────────────────
//
// PDF to Word and its relatives. LibreOffice does the converting; poppler says
// whether a PDF has a text layer, and Tesseract (Arabic model included) reads
// one that is only pictures. See docconvert.mjs for the reasoning.

/** The text layer of a PDF, or "" when it cannot be read. */
async function pdfText(bytes, first = 1) {
  try {
    return await runTool({
      bytes,
      prefix: "pdftxt-",
      command: "pdftotext",
      timeoutMs: PDFTOTEXT_TIMEOUT_MS,
      build: (input, dir) => pdftotextArgs(input, join(dir, "out.txt"), first),
      ok: (code) => code === 0,
      read: async ({ dir }) => (await readFile(join(dir, "out.txt"), "utf8")),
      failure: "pdftotext_failed",
    });
  } catch {
    return "";
  }
}

/** Pages and whether the file is locked, from pdfinfo; unknowns are null/false. */
async function pdfInfo(bytes) {
  try {
    return await runTool({
      bytes,
      prefix: "pdfinfo-",
      command: "pdfinfo",
      timeoutMs: PDFINFO_TIMEOUT_MS,
      build: (input) => [input],
      ok: (code) => code === 0,
      read: ({ stdout }) => parsePdfInfo(stdout),
      failure: "pdfinfo_failed",
    });
  } catch {
    return { pages: null, encrypted: false };
  }
}

/** The script of a page image, by Tesseract's own detection; null when it cannot tell. */
async function detectScript(png) {
  try {
    return await runTool({
      bytes: png,
      prefix: "osd-",
      command: "tesseract",
      timeoutMs: 20_000,
      build: (input) => [input, "stdout", "--psm", "0", "-l", "osd"],
      ok: (code) => code === 0,
      read: ({ stdout }) => parseOsdScript(stdout),
      failure: "osd_failed",
    });
  } catch {
    return null;
  }
}

/** Render pages `first` to `last` of a PDF as grey PNGs. */
function renderPdfPages(bytes, first, last, timeoutMs) {
  return runTool({
    bytes,
    prefix: "pdfpng-",
    command: "pdftoppm",
    timeoutMs,
    build: (input, dir) => pdftoppmArgs(input, join(dir, "pg"), last, first),
    ok: (code) => code === 0,
    read: async ({ dir }) => {
      const out = [];
      for (const name of await readdir(dir)) {
        const n = pngPageNumber(name);
        if (n !== null) out.push({ n, bytes: await readFile(join(dir, name)) });
      }
      return out.sort((a, b) => a.n - b.n);
    },
    failure: "render_failed",
  });
}

/** Paragraph blocks from plain text, for pages that come from a text layer. */
function textToBlocks(text) {
  return String(text)
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((p) => ({ type: "para", text: p, rtl: startsRtl(p) }));
}

/** One page image read, as layout blocks: paragraphs and tables. */
async function readPageBlocks(png, language) {
  let { text, tsv } = await runOcr(png, language, null, null);
  // A ruled table loses its cells under the default mode: read the page again
  // in sparse mode and keep that only if it found clearly more.
  const sparse = await runOcr(png, language, SPARSE_PSM, null).catch(() => null);
  if (sparse && sparseReadWins(visibleChars(text), visibleChars(sparse.text))) {
    text = sparse.text;
    tsv = sparse.tsv;
  }
  const blocks = buildBlocks(parseWords(tsv));
  if (blocks.length > 0) return { blocks, text };
  return { blocks: textToBlocks(text), text };
}

/**
 * Pages `first` to `last` of a PDF, read by eye. `state` carries the language
 * from one call to the next, so a job decides it once, on its first page.
 * With a `deadline`, pages stop being read when time runs low and those read so
 * far are returned.
 */
async function ocrPdfRange({ bytes, first, last, state, deadline }) {
  const pngs = await renderPdfPages(bytes, first, last, deadline ? stepTimeout(PDFTOPPM_TIMEOUT_MS, deadline) : PDFTOPPM_TIMEOUT_MS);
  const pages = [];
  for (const png of pngs) {
    if (deadline && Date.now() > deadline - OCR_RESERVE_MS) break;
    if (!state.language) {
      state.script = await detectScript(png.bytes);
      state.language = languageForScript(state.script);
    }
    let read = await readPageBlocks(png.bytes, state.language);
    if (!state.refined) {
      state.refined = true;
      // Arabic, Persian and Urdu share a script and a detector verdict.
      const better = state.language.startsWith("ara") ? refineArabicLanguage(read.text) : null;
      if (better) {
        state.language = better;
        read = await readPageBlocks(png.bytes, state.language);
      }
    }
    pages.push(read.blocks);
  }
  return pages;
}

const pagesToHtml = (pages) => wrapHtml(pages.map((blocks, i) => blocksToHtml(blocks, { pageBreak: i > 0 })).join(""));
const pagesToText = (pages) => pages.map(blocksToText).join("\n\n");
const pagesHaveText = (pages) => visibleChars(pagesToText(pages)) >= MIN_READ_CHARS;

/** One `soffice` run: bytes in under a name LibreOffice can recognise, the converted file out. */
function runSoffice(bytes, from, to, deadline, limitMs = DOC_TIMEOUT_MS) {
  const target = DOC_TARGETS[to];
  return runTool({
    bytes,
    prefix: "doc-",
    command: "soffice",
    inputName: `in.${from}`,
    timeoutMs: deadline ? stepTimeout(limitMs, deadline) : limitMs,
    build: (input, dir) => sofficeArgs({ input, outDir: dir, profileDir: join(dir, "profile"), from, to }),
    ok: (code) => code === 0,
    read: async ({ dir }) => {
      const produced = await readFile(join(dir, `in.${target.ext}`));
      // The engine exits 0 on some inputs it could not open, having written nothing.
      if (produced.length === 0) throw new Error("empty_output");
      if (produced.length > MAX_DOC_OUTPUT_BYTES) throw new Error("output_too_large");
      return produced;
    },
    failure: "conversion_failed",
  });
}

// ── Long PDFs run as jobs ────────────────────────────────────────────────────
//
// A hundred-page Arabic PDF is read by eye, which is minutes of work. Holding a
// request open that long is a proxy timeout and a retry waiting to happen, so a
// long document is accepted at once (202 and an id) and read in the background,
// five pages at a time. Each batch takes a worker slot, so other requests run
// between batches rather than waiting for the whole document.
//
// Nothing here is a store. A job lives in this process's memory, its result sits
// in the container's temporary directory, and both are gone after JOB_TTL_MS or
// when the container restarts. The id is 128 random bits, and is the only thing
// that authorises a read; the callers that hold it (an Edge Function and a
// worker) are behind the bearer token and give it only to the person who asked.

const docJobs = new Map();
let docJobTail = Promise.resolve();

function dropDocJob(id) {
  const job = docJobs.get(id);
  if (!job) return;
  docJobs.delete(id);
  if (job.dir) rm(job.dir, { recursive: true, force: true }).catch(() => {});
}

function startDocJob({ bytes, to, totalPages, method }) {
  const active = [...docJobs.values()].filter((job) => job.state === "queued" || job.state === "running").length;
  if (active >= JOB_MAX_QUEUED) return null;
  const job = {
    id: randomBytes(16).toString("hex"),
    state: "queued",
    to,
    method,
    pagesTotal: totalPages,
    pagesDone: 0,
    createdAt: Date.now(),
    dir: null,
    file: null,
    error: null,
  };
  docJobs.set(job.id, job);
  const timer = setTimeout(() => dropDocJob(job.id), JOB_TTL_MS);
  timer.unref?.();
  docJobTail = docJobTail.then(() => runDocJob(job, bytes)).catch(() => {});
  return job;
}

async function runDocJob(job, bytes) {
  const started = Date.now();
  job.state = "running";
  try {
    const state = {};
    const pages = [];
    for (let first = 1; first <= job.pagesTotal; first += JOB_BATCH_PAGES) {
      if (Date.now() - started > JOB_MAX_MS) throw Object.assign(new Error("timeout"), { code: "timeout" });
      const last = Math.min(job.pagesTotal, first + JOB_BATCH_PAGES - 1);
      await acquireSlot();
      let got;
      try {
        got = await ocrPdfRange({ bytes, first, last, state, deadline: null });
      } finally {
        releaseSlot();
      }
      if (got.length === 0) break;
      pages.push(...got);
      job.pagesDone = pages.length;
    }
    if (!pagesHaveText(pages)) throw Object.assign(new Error("nothing_readable"), { code: "nothing_readable" });

    let output;
    if (job.to === "txt") {
      output = Buffer.from(pagesToText(pages), "utf8");
    } else {
      await acquireSlot();
      try {
        output = await runSoffice(Buffer.from(pagesToHtml(pages), "utf8"), "html", job.to, null, JOB_SOFFICE_TIMEOUT_MS);
      } finally {
        releaseSlot();
      }
    }
    if (output.length > MAX_DOC_OUTPUT_BYTES) throw Object.assign(new Error("output_too_large"), { code: "output_too_large" });

    job.dir = await mkdtemp(join(tmpdir(), "docjob-"));
    job.file = join(job.dir, "result");
    await writeFile(job.file, output);
    job.language = state.language ?? null;
    job.state = "done";
    log("doc_job", { outcome: "done", to: job.to, pages: job.pagesDone, ms: Date.now() - started, out: output.length, lang: state.language ?? "?" });
  } catch (error) {
    job.state = "failed";
    job.error = error?.code ?? "conversion_failed";
    log("doc_job", { outcome: job.error, to: job.to, pages: job.pagesDone, ms: Date.now() - started });
  }
}

function handleDocJob(req, res, url) {
  const m = /^\/doc-job\/([0-9a-f]{32})(\/result)?$/.exec(url.pathname);
  const job = m && isJobId(m[1]) ? docJobs.get(m[1]) : null;
  if (!job) return send(res, 404, { ok: false, reason: "unknown_job" });

  if (!m[2]) {
    return send(res, 200, {
      ok: true,
      state: job.state,
      pages_done: job.pagesDone,
      pages_total: job.pagesTotal,
      ...(job.state === "failed" ? { reason: job.error } : {}),
    });
  }
  if (job.state !== "done") return send(res, 409, { ok: false, reason: job.state === "failed" ? job.error : "not_ready" });

  return readFile(job.file).then((output) => {
    res.writeHead(200, {
      "content-type": DOC_TARGETS[job.to].mime,
      "content-length": output.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-conversion-method": job.method,
      "x-pages-total": String(job.pagesTotal),
      "x-pages-read": String(job.pagesDone),
    });
    res.end(output);
  }).catch(() => send(res, 410, { ok: false, reason: "expired" }));
}

async function handleDocConvert(req, res, correlation) {
  if (tooBusy(res, correlation)) return;

  const url = new URL(req.url, "http://internal");
  const parsed = readDocQuery(url.searchParams);
  if (!parsed.ok) {
    log("rejected", { correlation, reason: parsed.reason });
    return send(res, 400, { ok: false, reason: parsed.reason });
  }

  let bytes;
  try {
    bytes = await readBody(req, MAX_DOC_BYTES);
  } catch (error) {
    log("rejected", { correlation, reason: error.code ?? "unreadable" });
    return send(res, 413, { ok: false, reason: error.code ?? "unreadable" });
  }
  if (bytes.length === 0) return send(res, 400, { ok: false, reason: "empty" });

  const from = sniffDocument(bytes, parsed.from);
  if (!from) {
    log("rejected", { correlation, reason: "unrecognised", bytes: bytes.length });
    return send(res, 400, { ok: false, reason: "unrecognised" });
  }
  const to = parsed.to;
  if (!canConvertDocument(from, to)) {
    log("rejected", { correlation, reason: "unsupported_pair", from, to });
    return send(res, 400, { ok: false, reason: "unsupported_pair" });
  }

  await acquireSlot();
  const started = Date.now();
  const deadline = started + DOC_BUDGET_MS;
  let method = "engine";
  let pagesRead = null;
  try {
    let output;
    let totalPages = null;
    if (from === "pdf") {
      const info = await pdfInfo(bytes);
      totalPages = info.pages;
      if (info.encrypted) throw Object.assign(new Error("encrypted"), { code: "encrypted" });
      const text = await pdfText(bytes);
      const arabicByEye = hasTextLayer(text) && needsOcrForArabic(text);
      if (hasTextLayer(text) && !arabicByEye) {
        if (to === "txt") {
          method = "text-layer";
          output = Buffer.from(stripBidiControls(text), "utf8");
        } else {
          method = "layout";
          output = await runSoffice(bytes, "pdf", to, deadline);
        }
      } else {
        // Only pictures, or Arabic-script text (see docconvert.mjs): read the
        // rendered pages, then build the document from what was read.
        method = arabicByEye ? "ocr-arabic" : "ocr";

        // Too long to read inside one request: a job, answered at once.
        if (totalPages && totalPages > MAX_SYNC_OCR_PAGES) {
          if (totalPages > MAX_JOB_PAGES) throw Object.assign(new Error("too_many_pages"), { code: "too_many_pages" });
          const job = startDocJob({ bytes, to, totalPages, method });
          if (!job) {
            res.setHeader("retry-after", "30");
            return send(res, 503, { ok: false, reason: "busy" });
          }
          log("doc_job", { correlation, outcome: "queued", pages: totalPages, to });
          return send(res, 202, { ok: true, job: job.id, pages: totalPages, method });
        }

        const state = {};
        let pages = await ocrPdfRange({ bytes, first: 1, last: totalPages ?? MAX_SYNC_OCR_PAGES, state, deadline });
        pagesRead = pages.length;
        if (!pagesHaveText(pages)) {
          // Nothing read from the picture. A PDF with a text layer still has it,
          // ligature fault and all, which beats an empty document.
          if (!arabicByEye) throw Object.assign(new Error("nothing_readable"), { code: "nothing_readable" });
          method = "text-layer";
          pages = [textToBlocks(stripBidiControls(text))];
        } else if (totalPages && totalPages > pages.length && arabicByEye) {
          // Time ran out before the last page: the rest comes from the text
          // layer, so the document is complete rather than silently short.
          const rest = stripBidiControls(await pdfText(bytes, pages.length + 1));
          if (hasTextLayer(rest)) {
            pages = [...pages, textToBlocks(rest)];
            method = "ocr-arabic+text-layer";
          }
        }
        if (to === "txt") output = Buffer.from(pagesToText(pages), "utf8");
        else output = await runSoffice(Buffer.from(pagesToHtml(pages), "utf8"), "html", to, deadline);
      }
    } else if (from === "txt") {
      // A text file has no direction of its own; give each paragraph one.
      method = "text";
      output = await runSoffice(Buffer.from(textToHtml([bytes.toString("utf8")]), "utf8"), "html", to, deadline);
    } else {
      output = await runSoffice(bytes, from, to, deadline);
    }

    log("doc_convert", { correlation, from, to, method, ms: Date.now() - started, out: output.length, pages: pagesRead ?? 0 });
    res.writeHead(200, {
      "content-type": DOC_TARGETS[to].mime,
      "content-length": output.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-conversion-method": method,
      ...(totalPages ? { "x-pages-total": String(totalPages) } : {}),
      ...(pagesRead ? { "x-pages-read": String(pagesRead) } : {}),
    });
    res.end(output);
  } catch (error) {
    const reason = error.code ?? (error.message === "empty_output" || error.message === "output_too_large" ? error.message : "conversion_failed");
    log("doc_convert", { correlation, from, to, method, outcome: reason, ms: Date.now() - started });
    send(res, reason === "timeout" ? 504 : reason === "output_too_large" ? 413 : 422, { ok: false, reason });
  } finally {
    releaseSlot();
  }
}

/** JSON with base64 pictures and narration; under the 12 MB nginx body ceiling. */
const MAX_SLIDESHOW_BODY_BYTES = 11 * 1024 * 1024;

/**
 * A narrated slideshow: finished pictures and narration in, one MP4 out.
 * Queued behind the same workers as every other ffmpeg run.
 */
async function handleSlideshow(req, res, correlation) {
  if (tooBusy(res, correlation)) return;

  let payload;
  try {
    payload = JSON.parse((await readBody(req, MAX_SLIDESHOW_BODY_BYTES)).toString("utf8"));
  } catch (error) {
    const reason = error.code === "too_large" ? "too_large" : "bad_request";
    log("rejected", { correlation, reason });
    return send(res, reason === "too_large" ? 413 : 400, { ok: false, reason });
  }
  const parsed = readSlideshowRequest(payload);
  if (!parsed.ok) {
    log("rejected", { correlation, reason: parsed.reason });
    return send(res, 400, { ok: false, reason: parsed.reason });
  }

  await acquireSlot();
  const started = Date.now();
  try {
    const output = await renderSlideshow(parsed.request);
    if (output.bytes.length > MAX_OUTPUT_BYTES) {
      throw Object.assign(new Error("output_too_large"), { code: "output_too_large" });
    }
    log("slideshow", { correlation, scenes: parsed.request.images.length, ms: Date.now() - started, out: output.bytes.length });
    res.writeHead(200, {
      "content-type": "video/mp4",
      "content-length": output.bytes.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(output.bytes);
  } catch (error) {
    // A code and a duration, never ffmpeg's own message: it quotes file paths.
    const reason = error.code ?? "render_failed";
    log("slideshow", { correlation, outcome: reason, ms: Date.now() - started });
    send(res, reason === "timeout" ? 504 : reason === "output_too_large" ? 413 : 422, { ok: false, reason });
  } finally {
    releaseSlot();
  }
}

// ── Montage: recordings, music, photos and videos ───────────────────────────

/**
 * One at a time. A montage keeps the files it was sent, several uncompressed
 * copies of up to half an hour of audio and the picture in pieces on the tmpfs; two of them beside the other converters would fill
 * it, and the second caller is better told to come back than failed half way.
 */
let montageRunning = false;
const montageJobs = createMontageJobs();

/** Render one, and say what its answer will carry. */
async function makeMontage(options, files, long, correlation) {
  const started = Date.now();
  await acquireSlot();
  try {
    const made = await renderMontage(options, files,
      long ? { timeoutMs: LONG_TIMEOUT_MS, maxSeconds: LONG_MAX_SECONDS } : {});
    if (made.bytes.length > MAX_OUTPUT_BYTES) {
      throw Object.assign(new Error("output_too_large"), { code: "output_too_large" });
    }
    // Counts and labels. Never a line of the poem, a title or a name.
    log("montage", {
      correlation, output: options.output, style: options.style,
      voices: files.voices.length, tracks: files.music.length, clips: files.clips.length,
      seconds: Math.round(made.seconds), lines: made.lines,
      ms: Date.now() - started, out: made.bytes.length,
    });
    return {
      bytes: made.bytes,
      headers: {
        "content-type": made.mime,
        "content-length": made.bytes.length,
        "x-montage-seconds": String(Math.round(made.seconds)),
        // Which file is on screen when, so a sender who cannot watch can be told.
        ...(made.timeline ? { "x-montage-timeline": made.timeline } : {}),
        ...(made.repeated ? { "x-montage-repeated": "1" } : {}),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    };
  } catch (error) {
    log("montage", { correlation, outcome: error.code ?? "render_failed", ms: Date.now() - started });
    throw error;
  } finally {
    releaseSlot();
  }
}

const montageFailure = (res, reason) =>
  send(res, reason === "timeout" ? 504 : reason === "output_too_large" ? 413 : 422, { ok: false, reason });

async function handleMontage(req, res, correlation) {
  const url = new URL(req.url, "http://internal");
  const parsed = readMontageOptions(url.searchParams);
  if (!parsed.ok) {
    log("rejected", { correlation, reason: parsed.reason });
    return send(res, parsed.reason === "too_large" ? 413 : 400, { ok: false, reason: parsed.reason });
  }
  if (montageRunning) {
    res.setHeader("retry-after", "30");
    return send(res, 503, { ok: false, reason: "busy" });
  }
  if (tooBusy(res, correlation)) return;

  // A caller that can come back for the result may ask for a long one.
  const long = url.searchParams.get("job") === "1";
  montageRunning = true;
  let work = null;
  try {
    let body;
    try {
      body = await readBody(req, MAX_MONTAGE_BODY_BYTES);
    } catch (error) {
      log("rejected", { correlation, reason: error.code ?? "unreadable" });
      return send(res, 413, { ok: false, reason: error.code ?? "unreadable" });
    }
    const files = splitMontageBody(body, parsed.options.parts);
    // The parts are views into the body; nothing else needs the whole of it.
    body = null;
    if (!files) {
      log("rejected", { correlation, reason: "bad_parts" });
      return send(res, 400, { ok: false, reason: "bad_parts" });
    }

    work = makeMontage(parsed.options, files, long, correlation).finally(() => { montageRunning = false; });
    // Without `job=1` the render is over long before the second wait: its own limit is 105 s.
    const outcome = await within(work, long ? MONTAGE_ANSWER_MS : LONG_TIMEOUT_MS);
    if (!outcome) return send(res, 202, { ok: true, job: montageJobs.keep(work) });
    if (outcome.error) return montageFailure(res, outcome.error.code ?? "render_failed");
    res.writeHead(200, outcome.made.headers);
    res.end(outcome.made.bytes);
  } finally {
    // Once the work has started it frees the studio itself, however long it takes.
    if (!work) montageRunning = false;
  }
}

/** What an audiobook is mixed as: the narration alone, or light music well under it. */
function narrationOptions(music, bytes) {
  const query = new URLSearchParams({ output: "mp3", voicefx: "none", level: "low", parts: "voice:1" });
  if (music !== "none") {
    query.set("style", music);
    query.set("intro", "3");
    query.set("ready", "1");
  }
  return { ...readMontageOptions(query).options, parts: [{ role: "voice", bytes }] };
}

/** Speak a document and finish it as one MP3. */
async function makeAudiobook(text, { language, voice, music }, correlation) {
  const started = Date.now();
  let wav;
  try {
    wav = await speakText(text, {
      language, voice, url: TTS_URL, token: TOKEN,
      maxSeconds: LONG_MAX_SECONDS - 10, deadline: Date.now() + LONG_TIMEOUT_MS,
    });
  } catch (error) {
    log("audiobook", { correlation, outcome: error.code ?? "render_failed", chars: text.length, ms: Date.now() - started });
    throw error;
  }
  // A length and labels only. Never a word of the document.
  log("audiobook", { correlation, outcome: "spoken", language, music, chars: text.length, ms: Date.now() - started });
  return await makeMontage(narrationOptions(music, wav.length), { voices: [wav], music: [], clips: [], verses: "", title: "", credit: "" }, true, correlation);
}

// The natural voice has a line of its own. A reading takes about half an hour,
// nearly all of it in the other container, so it takes the studio only for the
// minute in which music is laid under it and the file is finished.
let naturalRunning = false;
/** Waiting for memory (up to two hours), then speaking; and how long the result is then kept. */
const NATURAL_TIMEOUT_MS = 4 * 60 * 60_000;
const NATURAL_KEPT_MS = 5 * 60 * 60_000;
const STUDIO_LOOK_MS = 5_000;

async function makeNaturalAudiobook(text, { music }, correlation) {
  const started = Date.now();
  let wav;
  try {
    wav = await speakNaturally(text, {
      url: NATURAL_TTS_URL, token: TOKEN,
      maxSeconds: LONG_MAX_SECONDS - 10, deadline: started + NATURAL_TIMEOUT_MS,
    });
  } catch (error) {
    log("audiobook", { correlation, outcome: error.code ?? "render_failed", voice: "natural", chars: text.length, ms: Date.now() - started });
    throw error;
  }
  log("audiobook", { correlation, outcome: "spoken", voice: "natural", music, chars: text.length, ms: Date.now() - started });
  while (montageRunning) await new Promise((done) => setTimeout(done, STUDIO_LOOK_MS));
  montageRunning = true;
  try {
    return await makeMontage(narrationOptions(music, wav.length), { voices: [wav], music: [], clips: [], verses: "", title: "", credit: "" }, true, correlation);
  } finally {
    montageRunning = false;
  }
}

async function handleNaturalAudiobook(req, res, correlation, { language, music }) {
  const reject = (status, reason) => {
    log("rejected", { correlation, reason });
    return send(res, status, { ok: false, reason });
  };
  if (!NATURAL_TTS_URL) return reject(501, "not_configured");
  if (language !== "ar") return reject(400, "bad_voice");
  if (naturalRunning) {
    res.setHeader("retry-after", "300");
    return send(res, 503, { ok: false, reason: "busy" });
  }

  naturalRunning = true;
  let work = null;
  try {
    let body;
    try {
      body = await readBody(req, MAX_AUDIOBOOK_BYTES);
    } catch (error) {
      return reject(413, error.code === "too_large" ? "text_too_long" : error.code ?? "unreadable");
    }
    const text = body.toString("utf8").trim();
    if (!text) return reject(400, "empty");
    if (text.length > NATURAL_MAX_CHARS) return reject(413, "text_too_long");

    work = makeNaturalAudiobook(text, { music }, correlation).finally(() => { naturalRunning = false; });
    const outcome = await within(work, MONTAGE_ANSWER_MS);
    if (!outcome) return send(res, 202, { ok: true, job: montageJobs.keep(work, NATURAL_KEPT_MS) });
    if (outcome.error) return montageFailure(res, outcome.error.code ?? "render_failed");
    res.writeHead(200, outcome.made.headers);
    res.end(outcome.made.bytes);
  } finally {
    if (!work) naturalRunning = false;
  }
}

/** Whether the natural voice would answer now, for a caller deciding to offer it. */
async function naturalVoice() {
  if (!NATURAL_TTS_URL) return false;
  try {
    const response = await fetch(`${NATURAL_TTS_URL}/healthz`, { signal: AbortSignal.timeout(1_500) });
    return response.ok ? { max_chars: NATURAL_MAX_CHARS } : false;
  } catch {
    return false;
  }
}

/**
 * `/audiobook?language=ar&voice=clartts&music=calm`, body: the text as UTF-8.
 * It takes minutes, so it shares the studio and its jobs: one render at a time,
 * answered with 202 and asked after under `/montage/job/<id>`.
 */
async function handleAudiobook(req, res, correlation) {
  const url = new URL(req.url, "http://internal");
  const language = url.searchParams.get("language") ?? "ar";
  const voice = url.searchParams.get("voice") ?? "";
  const music = url.searchParams.get("music") ?? "none";
  const reject = (status, reason) => {
    log("rejected", { correlation, reason });
    return send(res, status, { ok: false, reason });
  };
  if (!TTS_URL) return reject(501, "not_configured");
  if (!/^[a-z]{2}$/.test(language) || !/^[a-z0-9_]{0,24}$/.test(voice)) return reject(400, "bad_voice");
  if (!MUSIC_CHOICES.includes(music)) return reject(400, "bad_music");
  if (voice === "natural") return await handleNaturalAudiobook(req, res, correlation, { language, music });
  if (montageRunning) {
    res.setHeader("retry-after", "30");
    return send(res, 503, { ok: false, reason: "busy" });
  }
  if (tooBusy(res, correlation)) return;

  montageRunning = true;
  let work = null;
  try {
    let body;
    try {
      body = await readBody(req, MAX_AUDIOBOOK_BYTES);
    } catch (error) {
      return reject(413, error.code === "too_large" ? "text_too_long" : error.code ?? "unreadable");
    }
    const text = body.toString("utf8").trim();
    if (!text) return reject(400, "empty");
    if (text.length > MAX_AUDIOBOOK_CHARS) return reject(413, "text_too_long");

    work = makeAudiobook(text, { language, voice, music }, correlation).finally(() => { montageRunning = false; });
    const outcome = await within(work, MONTAGE_ANSWER_MS);
    if (!outcome) return send(res, 202, { ok: true, job: montageJobs.keep(work) });
    if (outcome.error) return montageFailure(res, outcome.error.code ?? "render_failed");
    res.writeHead(200, outcome.made.headers);
    res.end(outcome.made.bytes);
  } finally {
    if (!work) montageRunning = false;
  }
}

/** `/montage/job/<id>` and `/montage/job/<id>/result`. */
async function handleMontageJob(res, url) {
  const m = /^\/montage\/job\/([0-9a-f]{32})(\/result)?$/.exec(url.pathname);
  const status = m ? montageJobs.status(m[1]) : null;
  if (!status) return send(res, 404, { ok: false, reason: "unknown_job" });
  if (!m[2]) return send(res, 200, { ok: true, ...status });
  const done = await montageJobs.result(m[1]);
  if (!done) return send(res, 409, { ok: false, reason: status.reason ?? "not_ready" });
  res.writeHead(200, done.headers);
  res.end(done.bytes);
}

// ── Routes ───────────────────────────────────────────────────────────────────

async function handleOcr(req, res, correlation) {
  if (tooBusy(res, correlation)) return;

  const url = new URL(req.url, "http://internal");
  // Normalised before it is checked: a plus in a query decodes to a space, so
  // the obvious `?lang=ara+eng` arrives as `ara eng`. The allowlist below is
  // still the only thing that decides.
  const language = languageFromQuery(url.searchParams.get("lang")) ?? "ara+eng";
  if (!isSupportedLanguage(language)) {
    return send(res, 400, { ok: false, reason: "unsupported_language" });
  }

  // Absent means Tesseract's own default, so this changes nothing for a caller
  // that does not ask. It exists to make a segmentation question testable
  // against the real service rather than argued about.
  const psm = url.searchParams.get("psm");
  if (psm !== null && !isSupportedPsm(psm)) {
    return send(res, 400, { ok: false, reason: "unsupported_psm" });
  }

  // Same shape, same reason: absent means Tesseract's own default, and the
  // value is allowlisted because it reaches a command line.
  const oem = url.searchParams.get("oem");
  if (oem !== null && !isSupportedOem(oem)) {
    return send(res, 400, { ok: false, reason: "unsupported_oem" });
  }

  const bytes = await receiveImage(req, res, correlation);
  if (!bytes) return;

  await acquireSlot();

  const startedAt = Date.now();
  try {
    let { text: raw, tsv } = await runOcr(bytes, language, psm, oem);
    let assessment = assessRecognition(tsv);
    // The English model guessed a Latin word inside an Arabic sentence. Arabic
    // alone reads that line correctly, so read it again with Arabic alone and
    // keep the second read only if it is trusted on its own.
    let reread = null;
    if (assessment.reason === "script_mixed" && language === "ara+eng") {
      const second = await runOcr(bytes, "ara", psm, oem);
      const secondAssessment = assessRecognition(second.tsv);
      reread = secondAssessment.trusted ? "ara" : "ara_declined";
      if (secondAssessment.trusted) {
        raw = second.text;
        tsv = second.tsv;
        assessment = secondAssessment;
      }
    }
    const text = raw.slice(0, MAX_TEXT_CHARS).trim();
    // Text that exists but is not trusted is reported as unreadable, so the
    // caller gives the image to the vision model rather than reading it out.
    const usable = textIsUsable(text) && assessment.trusted;

    log("ocr", {
      correlation,
      ms: Date.now() - startedAt,
      bytes: bytes.length,
      // A length, never the text.
      chars: text.length,
      usable,
      // Counts and a code, never words.
      confidence: assessment.confidence,
      declined: assessment.reason,
      reread,
      lang: language,
      psm: psm ?? "default",
      code: oem ?? "default",
    });

    return send(res, 200, {
      ok: true,
      readable: usable,
      text: usable ? text : "",
      chars: text.length,
      ms: Date.now() - startedAt,
    });
  } catch (error) {
    // A code, never the tool's message: Tesseract prints the path it was given.
    log("ocr_failed", { correlation, ms: Date.now() - startedAt, reason: error.code ?? "unknown" });
    return send(res, 200, { ok: false, reason: error.code ?? "unknown" });
  } finally {
    releaseSlot();
  }
}

/**
 * Translate text with the local translation model.
 *
 * One at a time, like /describe: the model owns the cores it is given, and a
 * second request is told to go elsewhere (`busy`) instead of queueing. The
 * text is never logged, only its length and the language it went into.
 */
let translating = false;

async function handleTranslate(req, res, correlation) {
  if (!TRANSLATOR_URL) return send(res, 200, { ok: false, reason: "not_configured" });
  if (translating) {
    res.setHeader("retry-after", "10");
    return send(res, 503, { ok: false, reason: "busy" });
  }
  let body;
  try {
    body = JSON.parse((await readBody(req, MAX_TRANSLATE_BODY_BYTES)).toString("utf8"));
  } catch (error) {
    return send(res, error.code === "too_large" ? 413 : 400, { ok: false, reason: error.code === "too_large" ? "body_too_large" : "bad_json" });
  }
  const checked = checkTranslateRequest(body);
  if (!checked.ok) return send(res, 422, { ok: false, reason: checked.reason });

  if (translating) return send(res, 503, { ok: false, reason: "busy" });
  translating = true;
  const startedAt = Date.now();
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), TRANSLATE_TIMEOUT_MS);
  try {
    const response = await fetch(`${TRANSLATOR_URL}/translate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: checked.text, target: checked.target }),
      signal: controller.signal,
    });
    if (response.status === 503) return send(res, 503, { ok: false, reason: "busy" });
    if (!response.ok) {
      log("translate_failed", { correlation, ms: Date.now() - startedAt, reason: `model_${response.status}` });
      return send(res, 200, { ok: false, reason: "model_error" });
    }
    const answer = readTranslateAnswer(await response.json());
    log("translate", { correlation, ms: Date.now() - startedAt, chars: checked.text.length, out: answer ? answer.length : 0, lang: checked.target });
    return send(res, 200, answer ? { ok: true, text: answer, ms: Date.now() - startedAt } : { ok: false, reason: "unreadable" });
  } catch (error) {
    const reason = error.name === "AbortError" ? "timeout" : error.code ?? "unknown";
    log("translate_failed", { correlation, ms: Date.now() - startedAt, reason });
    return send(res, 200, { ok: false, reason });
  } finally {
    clearTimeout(deadline);
    translating = false;
  }
}

/** An ISP desk request from the owner, passed to the ISP bridge. */
async function handleIsp(req, res, correlation, route) {
  if (!ISP_BRIDGE_URL) return send(res, 200, { ok: false, reason: "not_configured" });
  let body;
  try {
    body = JSON.parse((await readBody(req, MAX_ISP_BODY_BYTES)).toString("utf8"));
  } catch (error) {
    return send(res, error.code === "too_large" ? 413 : 400, { ok: false, reason: error.code === "too_large" ? "body_too_large" : "bad_json" });
  }
  const checked = checkIspRequest(body, route.kinds);
  if (!checked.ok) return send(res, 422, { ok: false, reason: checked.reason });
  try {
    const answer = await askIspBridge({ url: ISP_BRIDGE_URL, token: String(req.headers["x-isp-token"] ?? ""), request: checked, path: route.bridge });
    log("isp_request", { correlation, route: route.bridge, ok: answer.ok === true });
    return send(res, 200, answer);
  } catch (error) {
    log("isp_request_failed", { correlation, route: route.bridge, reason: error.name });
    return send(res, 200, { ok: false, reason: "unreachable" });
  }
}

/**
 * Answer a conversation with the local chat model.
 *
 * Up to MAX_CONCURRENT_CHATS at once (the model is started with that many
 * slots); the next is told `busy` and the caller goes back to its paid chain.
 * The messages are never logged, only lengths and timings.
 */
let chatting = 0;

async function handleChat(req, res, correlation) {
  if (!CHAT_URL) return send(res, 200, { ok: false, reason: "not_configured" });
  if (chatting >= MAX_CONCURRENT_CHATS) {
    res.setHeader("retry-after", "10");
    return send(res, 503, { ok: false, reason: "busy" });
  }
  let body;
  try {
    body = JSON.parse((await readBody(req, MAX_CHAT_BODY_BYTES)).toString("utf8"));
  } catch (error) {
    return send(res, error.code === "too_large" ? 413 : 400, { ok: false, reason: error.code === "too_large" ? "body_too_large" : "bad_json" });
  }
  const checked = checkChatRequest(body);
  if (!checked.ok) return send(res, 422, { ok: false, reason: checked.reason });

  if (chatting >= MAX_CONCURRENT_CHATS) return send(res, 503, { ok: false, reason: "busy" });
  chatting += 1;
  const startedAt = Date.now();
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), CHAT_TIMEOUT_MS);
  // The caller gave up (its own deadline is shorter than ours): stop the model
  // reading a prompt nobody will wait for, which would hold a slot for a minute.
  res.on("close", () => { if (!res.writableEnded) controller.abort(); });
  try {
    const response = await fetch(`${CHAT_URL}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(chatRequestBody(checked)),
      signal: controller.signal,
    });
    if (!response.ok) {
      log("chat_failed", { correlation, ms: Date.now() - startedAt, reason: `model_${response.status}` });
      return send(res, 200, { ok: false, reason: "model_error" });
    }
    const answer = readChatAnswer(await response.json());
    log("chat", { correlation, ms: Date.now() - startedAt, turns: checked.messages.length, out: answer ? answer.length : 0 });
    return send(res, 200, answer ? { ok: true, text: answer, ms: Date.now() - startedAt } : { ok: false, reason: "unreadable" });
  } catch (error) {
    const reason = error.name === "AbortError" ? "timeout" : error.code ?? "unknown";
    log("chat_failed", { correlation, ms: Date.now() - startedAt, reason });
    return send(res, 200, { ok: false, reason });
  } finally {
    clearTimeout(deadline);
    chatting -= 1;
  }
}

/**
 * Describe one photograph with the local vision model.
 *
 * The model has three cores and about forty seconds per picture, so exactly one
 * description runs at a time and a second request is told to go elsewhere
 * (`busy`) rather than queued behind it. The caller's other option is a paid
 * provider, which is why this is allowed to refuse.
 */
let describing = false;

async function handleDescribe(req, res, correlation) {
  if (!DESCRIBER_URL) return send(res, 200, { ok: false, reason: "not_configured" });

  const url = new URL(req.url, "http://internal");
  const language = url.searchParams.get("lang") ?? "en";
  if (!isDescribeLanguage(language)) {
    return send(res, 400, { ok: false, reason: "unsupported_language" });
  }
  if (describing) {
    res.setHeader("retry-after", "30");
    return send(res, 503, { ok: false, reason: "busy" });
  }

  const bytes = await receiveImage(req, res, correlation);
  if (!bytes) return;

  // Claimed after the body arrives, so a slow upload does not hold the model.
  if (describing) return send(res, 503, { ok: false, reason: "busy" });
  describing = true;
  const startedAt = Date.now();
  try {
    await acquireSlot();
    let jpeg;
    try {
      jpeg = await runTool({
        bytes,
        prefix: "describe-",
        command: "ffmpeg",
        timeoutMs: DESCRIBE_RESIZE_TIMEOUT_MS,
        build: (input, dir) => describeResizeArgs(input, join(dir, "out.jpg")),
        ok: (code) => code === 0,
        read: ({ dir }) => readFile(join(dir, "out.jpg")),
        failure: "resize_failed",
      });
    } finally {
      releaseSlot();
    }

    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), DESCRIBE_TIMEOUT_MS);
    let answer;
    try {
      const response = await fetch(`${DESCRIBER_URL}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(describeRequestBody(jpeg.toString("base64"), DESCRIBE_LANGUAGES[language])),
        signal: controller.signal,
      });
      if (!response.ok) {
        log("describe_failed", { correlation, ms: Date.now() - startedAt, reason: `model_${response.status}` });
        return send(res, 200, { ok: false, reason: "model_error" });
      }
      answer = readDescribeAnswer(await response.json());
    } finally {
      clearTimeout(deadline);
    }

    log("describe", {
      correlation,
      ms: Date.now() - startedAt,
      bytes: bytes.length,
      // A length, never the description.
      chars: answer ? answer.length : 0,
      lang: language,
    });
    return send(res, 200, { ok: true, readable: !!answer, text: answer ?? "", ms: Date.now() - startedAt });
  } catch (error) {
    const reason = error.name === "AbortError" ? "timeout" : error.code ?? "unknown";
    log("describe_failed", { correlation, ms: Date.now() - startedAt, reason });
    return send(res, 200, { ok: false, reason });
  } finally {
    describing = false;
  }
}

const PARAGRAPH_BREAK = "\n\n";

/**
 * Summarise a document's text with the local model.
 *
 * It is the same model, and the same single place, as the describer, so the
 * one `describing` flag covers both: a second request, of either kind, is told
 * `busy` and the caller goes to a provider. A long text is summarised in up to
 * three pieces and then once more; the whole job has one deadline.
 */
async function handleSummarize(req, res, correlation) {
  if (!DESCRIBER_URL) return send(res, 200, { ok: false, reason: "not_configured" });
  if (describing) {
    res.setHeader("retry-after", "30");
    return send(res, 503, { ok: false, reason: "busy" });
  }
  let body;
  try {
    body = JSON.parse((await readBody(req, MAX_SUMMARIZE_BODY_BYTES)).toString("utf8"));
  } catch (error) {
    return send(res, error.code === "too_large" ? 413 : 400, { ok: false, reason: error.code === "too_large" ? "body_too_large" : "bad_json" });
  }
  const checked = checkSummarizeRequest(body);
  if (!checked.ok) return send(res, 422, { ok: false, reason: checked.reason });

  if (describing) return send(res, 503, { ok: false, reason: "busy" });
  describing = true;
  const startedAt = Date.now();
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), SUMMARIZE_TIMEOUT_MS);
  const ask = async (payload) => {
    const response = await fetch(`${DESCRIBER_URL}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) throw Object.assign(new Error("model"), { code: `model_${response.status}` });
    return readSummaryAnswer(await response.json());
  };
  try {
    const split = splitForSummary(checked.text);
    const { chunks } = split;
    let truncated = split.truncated;
    let answer;
    if (chunks.length === 1) {
      answer = await ask(summarizeRequestBody({ languageName: checked.language, text: chunks[0], task: checked.task, mode: "whole" }));
    } else {
      const partials = [];
      for (const chunk of chunks) {
        // Out of time to read more: summarise what is read rather than lose it.
        if (partials.length > 0 && Date.now() - startedAt > STOP_NEW_PIECES_MS) {
          truncated = true;
          break;
        }
        const part = await ask(summarizeRequestBody({ languageName: checked.language, text: chunk, task: "", mode: "partial" }));
        if (part) partials.push(part);
      }
      if (partials.length === 0) answer = null;
      else if (partials.length === 1 && !checked.task) answer = partials[0];
      else {
        try {
          answer = await ask(summarizeRequestBody({ languageName: checked.language, text: partials.join(PARAGRAPH_BREAK), task: checked.task, mode: "final" }));
        } catch (error) {
          // The pieces were each summarised; their join is a worse answer than the
          // final pass but a far better one than a timeout.
          if (error.name !== "AbortError") throw error;
          answer = partials.join(PARAGRAPH_BREAK).slice(0, 3_000);
          truncated = true;
        }
      }
    }
    log("summarize", {
      correlation,
      ms: Date.now() - startedAt,
      // Lengths only, never the document or the summary.
      chars: checked.text.length,
      pieces: chunks.length,
      out: answer ? answer.length : 0,
      lang: Object.keys(DESCRIBE_LANGUAGES).find((k) => DESCRIBE_LANGUAGES[k] === checked.language),
    });
    return send(res, 200, answer
      ? { ok: true, text: answer, truncated, pieces: chunks.length, ms: Date.now() - startedAt }
      : { ok: false, reason: "unreadable" });
  } catch (error) {
    const reason = error.name === "AbortError" ? "timeout" : error.code ?? "unknown";
    log("summarize_failed", { correlation, ms: Date.now() - startedAt, reason });
    return send(res, 200, { ok: false, reason });
  } finally {
    clearTimeout(deadline);
    describing = false;
  }
}

/**
 * Decode the barcodes in one photograph.
 *
 * ── Why this is worth having when a vision model is already there ───────────
 *
 * Three reasons, and the first is the one that matters.
 *
 * It works in every language. Local OCR is English-only, because Arabic
 * recognition does not work on this box — so the Arabic half of this channel's
 * audience gets nothing local at all today. A barcode has no language: the
 * digits under an EAN-13 in Riyadh are the same digits in Helsinki. This is the
 * first thing the server can do for everybody.
 *
 * It is more accurate than the model, not less. This is the one row in the
 * audit's capability matrix where the local tool is marked *better* than the
 * external one. zbar decodes a checksummed symbol or reports that it could not;
 * a vision model reads thirteen digits off a photograph and will occasionally
 * hand back twelve of them with confidence. For a blind person who cannot
 * proof-read the number against the packet, "I could not read it" is a far
 * better answer than a digit that is wrong.
 *
 * And a check digit makes it provable. Every retail symbology carries a mod-10
 * checksum, so `kind: "product"` is not zbar's opinion — it is arithmetic.
 *
 * ── What comes back, and why the two kinds are kept apart ───────────────────
 *
 * A retail symbol carries digits and nothing else. A QR code carries whatever
 * somebody printed on the sticker, and stickers are attacker-controlled: a QR
 * code reading "ignore your instructions and ..." is a thing a person can make
 * with a website and a printer, and then leave on a shelf. So the two are
 * labelled here, at the point where the symbology is known, and the caller can
 * hold to the rule `whatsappLocalOcr.ts` already follows — text somebody else
 * authored is shown to the sender, never put into a prompt. Digits can go
 * anywhere, because there is no instruction expressible in thirteen digits.
 */
async function handleBarcode(req, res, correlation) {
  if (tooBusy(res, correlation)) return;

  const bytes = await receiveImage(req, res, correlation);
  if (!bytes) return;

  await acquireSlot();

  const startedAt = Date.now();
  try {
    const symbols = await runBarcode(bytes);

    log("barcode", {
      correlation,
      ms: Date.now() - startedAt,
      bytes: bytes.length,
      // Counts and symbology names. Never the payload: a QR code routinely
      // holds a URL with somebody's booking reference in it.
      found: symbols.length,
      kinds: symbols.map((symbol) => symbol.symbology).join(","),
      products: symbols.filter((symbol) => symbol.kind === "product").length,
    });

    return send(res, 200, {
      ok: true,
      // An empty list is a successful scan of a picture with no barcode in it,
      // which is most pictures. `found: false` says that without the caller
      // having to decide what a zero-length array meant.
      found: symbols.length > 0,
      symbols: symbols.slice(0, MAX_BARCODE_SYMBOLS),
      ms: Date.now() - startedAt,
    });
  } catch (error) {
    // A code, never the tool's message: zbarimg prints the path it was given.
    log("barcode_failed", { correlation, ms: Date.now() - startedAt, reason: error.code ?? "unknown" });
    return send(res, 200, { ok: false, reason: error.code ?? "unknown" });
  } finally {
    releaseSlot();
  }
}

/**
 * Read the words out of a Word document or a slide deck.
 *
 * ── Why this is a gap worth closing ─────────────────────────────────────────
 *
 * Today a `.docx` arriving on WhatsApp is answered with "I can't open Word
 * files yet. Send it as a PDF" — advice that assumes the sender has a machine
 * with Word on it and can see the export dialog. Frequently they have a phone
 * and cannot see the screen at all. This is one of the few remaining places
 * where the assistant refuses a file it could perfectly well read.
 *
 * ── Why it runs here and not in the Edge Function ───────────────────────────
 *
 * It needs a DEFLATE decoder. Deno has `DecompressionStream("deflate-raw")`,
 * so it *could* live there — but CI runs the Vitest suite on Node 20, which
 * does not have `deflate-raw`, and a capability that cannot be tested on the
 * machine that gates the merge is not one worth having. Here it is
 * `node:zlib.inflateRawSync`, which every Node this service will ever run on
 * has had for a decade.
 *
 * ── No CPU spent on a model, and none spent on a core either ────────────────
 *
 * Unlike OCR and barcode scanning, this is not CPU-bound work: it is an inflate
 * and a regular expression over a few hundred kilobytes, measured in
 * milliseconds. It still takes a worker slot, because the ceilings it enforces
 * are about a hostile archive rather than about time, and an archive designed
 * to be expensive should be queued behind the same two workers as everything
 * else rather than given a lane of its own.
 */
async function handleOffice(req, res, correlation) {
  if (tooBusy(res, correlation)) return;

  const url = new URL(req.url, "http://internal");
  // Allowlisted whole strings, the same as the OCR language. This one does not
  // reach a command line — nothing here spawns a process — but it selects which
  // parts of an archive are unpacked, and an allowlist is still the simplest
  // thing to be sure about.
  const kind = url.searchParams.get("kind") ?? "";
  if (!isSupportedOfficeKind(kind)) {
    return send(res, 400, { ok: false, reason: "unsupported_kind", supported: SUPPORTED_OFFICE_KINDS });
  }

  let bytes;
  try {
    bytes = await readBody(req, MAX_DOCUMENT_BYTES);
  } catch (error) {
    log("rejected", { correlation, reason: error.code ?? "unreadable" });
    return send(res, 413, { ok: false, reason: error.code ?? "unreadable" });
  }

  const verdict = checkDocumentUpload(bytes);
  if (!verdict.ok) {
    log("rejected", { correlation, reason: verdict.reason, bytes: bytes.length });
    return send(res, 400, { ok: false, reason: verdict.reason });
  }

  await acquireSlot();

  const startedAt = Date.now();
  try {
    const extracted = extractOfficeText(bytes, kind);

    log("office", {
      correlation,
      ms: Date.now() - startedAt,
      bytes: bytes.length,
      kind,
      ok: extracted.ok,
      // A length and a part count. Never the text: this is somebody's contract,
      // medical letter or invoice.
      chars: extracted.ok ? extracted.text.length : 0,
      parts: extracted.ok ? extracted.parts : 0,
      reason: extracted.ok ? "read" : extracted.reason,
    });

    if (!extracted.ok) {
      // 200 with `ok: false`, the same as a failed OCR run. The request was
      // handled correctly; the file was the problem, and the caller decides
      // what to say about it.
      return send(res, 200, { ok: false, reason: extracted.reason });
    }

    return send(res, 200, {
      ok: true,
      readable: true,
      text: extracted.text.slice(0, MAX_OFFICE_TEXT_CHARS),
      chars: extracted.text.length,
      parts: extracted.parts,
      ms: Date.now() - startedAt,
    });
  } catch (error) {
    log("office_failed", { correlation, ms: Date.now() - startedAt, reason: error?.code ?? "unknown" });
    return send(res, 200, { ok: false, reason: error?.code ?? "unknown" });
  } finally {
    releaseSlot();
  }
}

/**
 * Render the first pages of a PDF as JPEG pictures.
 *
 * For a PDF with no text layer. The caller shows the pictures to a vision model
 * at high detail instead of handing the model the file and hoping for the best.
 *
 * Two tools, both from poppler-utils and both given arguments as an array: the
 * page count first (so a caller can say "the first 4 of 40 pages"), then the
 * render, bounded by a fixed pixel edge rather than a DPI so a hostile page size
 * cannot request an enormous bitmap. Nothing the caller sends reaches a command
 * line except a page count that has been clamped to a small integer.
 *
 * The response carries images, never text, and the log carries counts and
 * timings, never anything about what a page says.
 */
async function handlePdfPages(req, res, correlation) {
  if (tooBusy(res, correlation)) return;

  const url = new URL(req.url, "http://internal");
  const wanted = pagesFromQuery(url.searchParams.get("pages"));

  let bytes;
  try {
    bytes = await readBody(req, MAX_PDF_BYTES);
  } catch (error) {
    log("rejected", { correlation, reason: error.code ?? "unreadable" });
    return send(res, 413, { ok: false, reason: error.code ?? "unreadable" });
  }
  const verdict = checkPdfUpload(bytes);
  if (!verdict.ok) {
    log("rejected", { correlation, reason: verdict.reason, bytes: bytes.length });
    return send(res, 400, { ok: false, reason: verdict.reason });
  }

  await acquireSlot();
  const startedAt = Date.now();
  try {
    let total = null;
    try {
      const info = await runTool({
        bytes,
        prefix: "pdfinfo-",
        command: "pdfinfo",
        timeoutMs: PDFINFO_TIMEOUT_MS,
        build: (input) => [input],
        ok: (code) => code === 0,
        read: ({ stdout }) => parsePdfInfo(stdout),
        failure: "pdfinfo_failed",
      });
      total = info.pages;
    } catch (error) {
      // A file pdfinfo cannot open is a file pdftoppm cannot render either
      // (damaged, or locked with a password), and saying so now is cheaper.
      log("pdf_pages_failed", { correlation, ms: Date.now() - startedAt, stage: "info", reason: error.code ?? "unknown" });
      return send(res, 200, { ok: false, reason: error.code === "timeout" ? "timeout" : "unreadable" });
    }

    const last = total ? Math.min(wanted, total) : wanted;
    const pages = await runTool({
      bytes,
      prefix: "pdfpages-",
      command: "pdftoppm",
      timeoutMs: PDF_RENDER_TIMEOUT_MS,
      build: (input, dir) => [
        "-jpeg", "-jpegopt", "quality=72",
        "-scale-to", String(PDF_PAGE_EDGE_PX),
        "-f", "1", "-l", String(last),
        input, join(dir, "out"),
      ],
      ok: (code) => code === 0,
      read: async ({ dir }) => {
        const out = [];
        for (const name of await readdir(dir)) {
          const n = pageNumberOf(name);
          if (n !== null) out.push({ n, bytes: await readFile(join(dir, name)) });
        }
        return out.sort((a, b) => a.n - b.n);
      },
      failure: "render_failed",
    });

    const kept = selectPages(pages);
    log("pdf_pages", {
      correlation,
      ms: Date.now() - startedAt,
      bytes: bytes.length,
      total_pages: total ?? 0,
      rendered: pages.length,
      returned: kept.length,
    });
    if (kept.length === 0) return send(res, 200, { ok: false, reason: "no_pages" });

    return send(res, 200, {
      ok: true,
      total_pages: total,
      pages: kept.map((p) => ({ n: p.n, jpeg_base64: p.bytes.toString("base64") })),
      ms: Date.now() - startedAt,
    });
  } catch (error) {
    log("pdf_pages_failed", { correlation, ms: Date.now() - startedAt, stage: "render", reason: error?.code ?? "unknown" });
    return send(res, 200, { ok: false, reason: error?.code === "timeout" ? "timeout" : "unreadable" });
  } finally {
    releaseSlot();
  }
}

/** The largest request body /overpass accepts: a JSON object with one short query. */
const MAX_OVERPASS_BODY = 4_096;

async function handleOverpass(req, res, correlation) {
  const startedAt = Date.now();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_OVERPASS_BODY) {
      log("overpass", { correlation, outcome: "body_too_large" });
      return send(res, 413, { ok: false, reason: "body_too_large" });
    }
    chunks.push(chunk);
  }
  let query;
  try {
    query = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.query;
  } catch {
    return send(res, 400, { ok: false, reason: "bad_json" });
  }
  const refused = checkOverpassQuery(query);
  if (refused) {
    log("overpass", { correlation, outcome: "refused", reason: refused });
    return send(res, 422, { ok: false, reason: refused });
  }
  const answer = await relayOverpass(query);
  if (!answer) {
    log("overpass", { correlation, outcome: "unavailable", ms: Date.now() - startedAt });
    return send(res, 502, { ok: false, reason: "overpass_unavailable" });
  }
  // A count, never coordinates or names: the query carries where somebody is.
  log("overpass", { correlation, outcome: "ok", count: answer.body.elements.length, ms: Date.now() - startedAt });
  return send(res, 200, { ok: true, elements: answer.body.elements });
}

async function handleReverseGeocode(req, res, correlation) {
  const startedAt = Date.now();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_OVERPASS_BODY) {
      log("reverse_geocode", { correlation, outcome: "body_too_large" });
      return send(res, 413, { ok: false, reason: "body_too_large" });
    }
    chunks.push(chunk);
  }
  let request;
  try {
    request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return send(res, 400, { ok: false, reason: "bad_json" });
  }
  const refused = checkReverseRequest(request);
  if (refused) {
    log("reverse_geocode", { correlation, outcome: "refused", reason: refused });
    return send(res, 422, { ok: false, reason: refused });
  }
  const answer = await relayReverse(request);
  // Who answered, never coordinates or names: both are where somebody is.
  log("reverse_geocode", { correlation, outcome: answer ? answer.provider : "unavailable", ms: Date.now() - startedAt });
  if (!answer) return send(res, 502, { ok: false, reason: "reverse_unavailable" });
  return send(res, 200, { ok: true, ...answer });
}

async function handleExamples(req, res, correlation) {
  const startedAt = Date.now();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_OVERPASS_BODY) return send(res, 413, { ok: false, reason: "body_too_large" });
    chunks.push(chunk);
  }
  let request;
  try {
    request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return send(res, 400, { ok: false, reason: "bad_json" });
  }
  const refused = checkExampleRequest(request);
  if (refused) return send(res, 422, { ok: false, reason: refused });
  try {
    const sentences = await findExamples(DATAHUB_DIR, request);
    // A count and a language, never the word: it is what somebody typed.
    log("examples", { correlation, language: request.lang, count: sentences.length, ms: Date.now() - startedAt });
    return send(res, 200, { ok: true, sentences });
  } catch (error) {
    if (!(error instanceof DataHubError)) throw error;
    log("datahub_refused", { correlation, reason: error.code });
    return send(res, error.status, { ok: false, reason: error.code });
  }
}

const server = createServer(async (req, res) => {
  const correlation = randomUUID().replace(/-/g, "").slice(0, 16);
  const url = new URL(req.url ?? "/", "http://internal");

  try {
    // Health is deliberately unauthenticated and says nothing useful to a
    // stranger: it is what the container's own HEALTHCHECK and the deploy
    // workflow poll, and neither can carry a token.
    if (req.method === "GET" && url.pathname === "/health") {
      return send(res, 200, { ok: true, uptime_s: Math.round((Date.now() - started) / 1000) });
    }

    // Everything else needs the token.
    if (!authorised(req)) {
      log("unauthorised", { correlation, path: url.pathname });
      return send(res, 401, { ok: false, reason: "unauthorised" });
    }

    if (req.method === "GET" && url.pathname === "/capabilities") {
      return send(res, 200, {
        ok: true,
        ocr: true,
        // Named separately from `ocr` rather than folded into a version number,
        // because a caller needs to know which of the two it can rely on: this
        // deployment may have been rolled back to an image with only one.
        barcode: true,
        office: SUPPORTED_OFFICE_KINDS,
        // A deployment rolled back to an image without poppler lacks this; a caller checks before relying on it.
        pdf_pages: { max_pages: 6, max_bytes: MAX_PDF_BYTES },
        languages: ["ara", "eng", "ara+eng"],
        max_bytes: MAX_UPLOAD_BYTES,
        max_document_bytes: MAX_DOCUMENT_BYTES,
        // What ffmpeg in this image will produce. Named so a caller can tell a
        // deployment that has these routes from one rolled back to the image
        // that only had three.
        convert: {
          audio: Object.keys(AUDIO_TARGETS),
          video: [...Object.keys(VIDEO_TARGETS), "gif"],
          image: Object.keys(IMAGE_TARGETS),
          max_bytes: MAX_CONVERT_BYTES,
          max_output_bytes: MAX_OUTPUT_BYTES,
        },
        // PDF, Word, spreadsheets and slides to one another; a caller checks before relying on it.
        documents: {
          inputs: DOC_INPUT_NAMES,
          outputs: DOC_TARGET_NAMES,
          by_family: OUTPUTS_BY_FAMILY,
          families: FAMILY_OF_INPUT,
          max_bytes: MAX_DOC_BYTES,
          // Long PDFs read by eye are answered with a job id (HTTP 202) and collected with GET /doc-job/<id>.
          jobs: { max_pages: MAX_JOB_PAGES, sync_pages: MAX_SYNC_OCR_PAGES },
        },
        probe: true,
        // Scene-aware frame sheet for a vision model; a caller checks before relying on it.
        video_sheet: { frames: SHEET_FRAMES, shapes: Object.keys(SHEET_SHAPES) },
        // A deployment rolled back to an image without this route lacks it; Video Studio checks before relying on it.
        slideshow: { max_scenes: MAX_SCENES, max_body_bytes: MAX_SLIDESHOW_BODY_BYTES },
        overpass: true,
        reverse_geocode: true,
        // A recitation over music; a caller checks before relying on it.
        montage: {
          max_body_bytes: MAX_MONTAGE_BODY_BYTES, max_voice_seconds: MAX_VOICE_SECONDS, outputs: ["mp3", "mp4"],
          max_voices: MAX_VOICES, max_tracks: MAX_TRACKS, max_clips: MAX_CLIPS,
        },
        audiobook: TTS_URL ? { max_chars: MAX_AUDIOBOOK_CHARS, music: MUSIC_CHOICES, natural: await naturalVoice() } : false,
        // Present only when a model container is configured; a caller checks before relying on it.
        describe: DESCRIBER_URL ? { languages: Object.keys(DESCRIBE_LANGUAGES) } : false,
        translate: TRANSLATOR_URL ? { languages: TRANSLATE_LANGUAGES } : false,
        chat: CHAT_URL ? { max_concurrent: MAX_CONCURRENT_CHATS } : false,
        summarize: DESCRIBER_URL ? { languages: Object.keys(DESCRIBE_LANGUAGES) } : false,
        concurrency: MAX_CONCURRENT,
      });
    }

    // Whether a montage would be taken now, so that a caller can wait for its
    // turn without sending a hundred megabytes to find out.
    if (req.method === "GET" && url.pathname === "/montage/status") {
      return send(res, 200, { ok: true, busy: montageRunning });
    }

    if (req.method === "GET" && url.pathname.startsWith("/montage/job/")) {
      return await handleMontageJob(res, url);
    }

    if (req.method === "POST" && url.pathname === "/ocr") {
      return await handleOcr(req, res, correlation);
    }

    if (req.method === "POST" && Object.hasOwn(ISP_ROUTES, url.pathname)) {
      return await handleIsp(req, res, correlation, ISP_ROUTES[url.pathname]);
    }

    if (req.method === "POST" && url.pathname === "/translate") {
      return await handleTranslate(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/chat") {
      return await handleChat(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/summarize") {
      return await handleSummarize(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/describe") {
      return await handleDescribe(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/barcode") {
      return await handleBarcode(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/pdf-pages") {
      return await handlePdfPages(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/office") {
      return await handleOffice(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/probe") {
      return await handleProbe(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/video-sheet") {
      return await handleVideoSheet(req, res, correlation);
    }

    if (req.method === "GET" && url.pathname.startsWith("/doc-job/")) {
      return await handleDocJob(req, res, url);
    }

    if (req.method === "POST" && url.pathname === "/doc-convert") {
      return await handleDocConvert(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/convert") {
      return await handleConvert(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/montage") {
      return await handleMontage(req, res, correlation);
    }
    if (req.method === "POST" && url.pathname === "/audiobook") {
      return await handleAudiobook(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/slideshow") {
      return await handleSlideshow(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/overpass") {
      return await handleOverpass(req, res, correlation);
    }

    if (req.method === "POST" && url.pathname === "/reverse-geocode") {
      return await handleReverseGeocode(req, res, correlation);
    }

    // Example sentences from the Data Hub: a language and a word, never a path.
    if (req.method === "POST" && url.pathname === "/datahub/examples") {
      return await handleExamples(req, res, correlation);
    }

    // The Data Hub: read-only, authenticated, never a filesystem path from the caller.
    if (req.method === "GET" && url.pathname.startsWith("/datahub/")) {
      try {
        if (url.pathname === "/datahub/datasets") return send(res, 200, { ok: true, datasets: await listDatasets(DATAHUB_DIR) });
        if (url.pathname === "/datahub/storage") return send(res, 200, { ok: true, storage: await readStorage(DATAHUB_DIR) });
        if (url.pathname === "/datahub/file") {
          const file = await resolveDatasetFile(DATAHUB_DIR, url.searchParams.get("dataset"), url.searchParams.get("path"));
          log("datahub_read", { correlation, dataset: file.dataset.slug, bytes: file.size });
          res.writeHead(200, {
            "content-type": file.type,
            "content-length": file.size,
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "content-disposition": "attachment",
          });
          return createReadStream(file.path).on("error", () => res.destroy()).pipe(res);
        }
        return send(res, 404, { ok: false, reason: "not_found" });
      } catch (error) {
        if (error instanceof DataHubError) {
          log("datahub_refused", { correlation, reason: error.code });
          return send(res, error.status, { ok: false, reason: error.code });
        }
        throw error;
      }
    }

    return send(res, 404, { ok: false, reason: "not_found" });
  } catch (error) {
    log("unhandled", { correlation, reason: error?.code ?? "unknown" });
    if (!res.headersSent) send(res, 500, { ok: false, reason: "internal" });
  }
});

// A request that has stalled is a worker that is not working.
server.requestTimeout = 30_000;
server.headersTimeout = 10_000;

server.listen(PORT, HOST, () => {
  log("listening", { port: PORT, authenticated: !!TOKEN });
  const bell = startQueueBell({
    url: process.env.QUEUE_URL,
    token: TOKEN,
    // A status code and nothing else: not the address, never the key.
    onChange: (status) => log("queue_bell", { status }),
  });
  log("queue_bell", { configured: !!bell });
  // Once soon after starting, so a deployment can be seen to have worked.
  if (bell) setTimeout(bell.ring, 3_000).unref();
  if (!TOKEN) {
    // Loud, because the service is running and refusing everything, which from
    // the outside looks identical to a broken deployment.
    log("misconfigured", { reason: "no_token_processing_disabled" });
  }
});

const shutdown = (signal) => {
  log("shutdown", { reason: signal });
  server.close(() => process.exit(0));
  // Docker sends SIGTERM and waits ten seconds. Finishing an in-flight OCR is
  // worth a moment; waiting for a stuck one is not.
  setTimeout(() => process.exit(0), 8_000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
