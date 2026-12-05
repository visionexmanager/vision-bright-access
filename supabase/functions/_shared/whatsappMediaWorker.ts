// Doing one queued conversion, from the media id to the message that carries
// the result.
//
// ── Why the I/O is handed in ────────────────────────────────────────────────
//
// Four network calls in a row — download from Meta, convert on the VPS, upload
// to Meta, send — and the interesting part is none of them. It is the order,
// what happens when the third one fails after the second succeeded, and which
// failures are worth the box's cores a second time. Every one of those is a
// decision, and a decision that can only be exercised by standing up four
// services is a decision nobody exercises. So the ports are parameters and the
// suite drives them directly.
//
// ── Why there is no scheduler behind this ───────────────────────────────────
//
// `EdgeRuntime.waitUntil` runs this after the webhook has already answered
// Meta, which is the whole point: the delivery returns 200 in milliseconds and
// the ninety seconds happen afterwards, where no redelivery is waiting on them.
// The queue row is what makes that safe rather than reckless — if the runtime is
// torn down mid-job the row keeps its lease, the lease expires, and the next
// delivery to arrive picks it up. This repository deliberately does not use
// pg_net (see `20260929000000_voice_cloning_consent.sql`), and this needs no
// cron at all: the webhook is called often enough to be its own drain.

import { nextStatus, shouldTellSender, jobQuery, type JobStatus } from "./whatsappMediaJobs.ts";
import type { Reading, ReadingRefusal } from "./whatsappAudiobook.ts";
import { translateDocument } from "./whatsappTranslateDoc.ts";
import type { DeliveryResult } from "./whatsappAssetDelivery.ts";
import { MONTAGE_BODY_LIMIT, type MontagePart, type MontageResult } from "./whatsappProcessor.ts";
import { WHATSAPP_DELIVERABLE_TARGETS } from "./whatsappConvertFormats.ts";

/** A job as the claim hands it back. Only the fields the work needs. */
export interface MediaJob {
  id: string;
  target: string;
  options?: Record<string, unknown> | null;
  source_media_id: string;
  source_mime?: string | null;
  /** The sender's own file name, when Meta gave one (documents). */
  source_filename?: string | null;
  attempts: number;
  /** Since it was asked for: how long a busy service is waited on. */
  waitedMs?: number;
}

/**
 * What the conversion service answered.
 *
 * One shape with optional halves rather than the discriminated union this
 * obviously wants to be, and that is a deliberate concession to the compiler
 * this repository actually configures: `tsconfig` sets `strict: false` and
 * `strictNullChecks: false`, and without the latter TypeScript widens `ok: true`
 * and `ok: false` to `boolean` and cannot discriminate on them at all. The union
 * version compiles nowhere in this project and fails with an error — "Property
 * 'code' does not exist on type 'ConvertResult'" — that reads like a mistake in
 * the union rather than like a missing compiler flag.
 *
 * So the fields are checked rather than narrowed, which is more typing at the
 * one call site and cannot silently stop working.
 */
export interface ConvertResult {
  ok: boolean;
  /** Set when `ok`. */
  bytes?: Uint8Array;
  mime?: string;
  /** Set when not `ok`. One of the service's refusal codes. */
  code?: string;
}

export interface WorkerPorts {
  /** Meta's media download. `null` means it could not be fetched. */
  download(mediaId: string): Promise<Uint8Array | null>;
  /** The VPS conversion service. */
  convert(bytes: Uint8Array, query: string): Promise<ConvertResult>;
  /**
   * Put the converted file in front of the sender: upload, send, and the
   * transient retries of both (whatsappAssetDelivery.ts deliverAsset).
   */
  deliver(bytes: Uint8Array, mime: string, filename: string): Promise<DeliveryResult>;
  /** Record how it ended. */
  finish(status: JobStatus, errorCode: string | null): Promise<void>;
  /** One sentence to the sender, when they are owed one. */
  notify(kind: "failed" | "too_large"): Promise<void>;
}

/**
 * What to call the file the sender receives.
 *
 * WhatsApp shows this name, and it is read out by a screen reader before
 * anything else about the attachment — so it has to say what the file is. For a
 * document the sender sent, that is its own name with the new extension
 * ("report.pdf" comes back as "report.docx"): it is the name they will look for.
 * Meta gives no name for an audio note, a video or a photo, and then it is
 * `visionex.<ext>`.
 *
 * The sender's name is cleaned first, because it is text somebody typed that
 * ends up in a field neither end validates: control and bidirectional-override
 * characters, path separators and the characters a file system refuses are
 * removed, runs of spaces collapse, and it is cut to eighty characters. Letters
 * of every script are kept — an Arabic name stays Arabic. What is left empty
 * falls back to `visionex`.
 */
export function outputFilename(target: string, sourceName?: string | null): string {
  return `${safeBaseName(sourceName) ?? "visionex"}.${target}`;
}

const MAX_BASE_NAME = 80;

// Built from code points rather than written out: a control character, a direction
// override or a byte-order mark typed into a source file is invisible there.
const UNSAFE_CHARACTERS = new RegExp(
  `[${[[0, 0x1f], [0x7f, 0x9f], [0x200e, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff]]
    .map(([from, to]) => String.fromCharCode(from) + "-" + String.fromCharCode(to)).join("")}]`,
  "gu",
);

/** The sender's file name without its extension and without anything unsafe, or null. */
export function safeBaseName(sourceName?: string | null): string | null {
  if (typeof sourceName !== "string") return null;
  const withoutExtension = sourceName.replace(/\.[A-Za-z0-9]{1,5}$/u, "");
  const cleaned = withoutExtension
    .normalize("NFC")
    // Control characters, direction marks and overrides, isolates, the BOM.
    .replace(UNSAFE_CHARACTERS, "")
    // Path separators and what a file system refuses.
    .replace(/[\\/:*?"<>|]/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/^[\s.]+|[\s.]+$/gu, "");
  const bounded = [...cleaned].slice(0, MAX_BASE_NAME).join("").trim();
  return bounded.length > 0 ? bounded : null;
}

/**
 * Run one claimed job to its end.
 *
 * Returns the status it recorded, which is what the caller logs. Never throws:
 * a job that throws is a job whose row stays `running` until its lease expires,
 * and the sender hears nothing at all in the meantime.
 */
export async function runMediaJob(job: MediaJob, ports: WorkerPorts): Promise<JobStatus> {
  let code: string | null = null;

  try {
    // A format WhatsApp will not carry back is not made at all. The menu no
    // longer offers one; this catches a job queued before it stopped.
    if (!WHATSAPP_DELIVERABLE_TARGETS.has(job.target)) code = "undeliverable";

    const source = code ? null : await ports.download(job.source_media_id);
    // Meta keeps inbound media for thirty days and this queue's rows for one,
    // so a download that fails is far more likely to be a bad minute than an
    // expired id — which is why `upstream` is on the retryable list.
    if (!code && (!source || source.length === 0)) code = "upstream";

    if (!code) {
      const converted = await ports.convert(source as Uint8Array, jobQuery(job));
      // Both halves checked, not just the flag. A service that answered `ok`
      // with no bytes is a bug on the other side of a network call, and the
      // honest reading of it here is "nothing came back" rather than an upload
      // of `undefined`.
      if (converted.ok && converted.bytes?.length && converted.mime) {
        const filename = outputFilename(job.target, job.source_filename);
        const delivered = await ports.deliver(converted.bytes, converted.mime, filename);
        // A delivery failure is not a conversion failure, and is told apart:
        //  - too large for WhatsApp: will not change on a retry, and the sender
        //    is told what to do about it;
        //  - a transport fault that outlived deliverAsset's own retries: the
        //    queue tries again. That re-converts, because nothing about the
        //    file is kept between attempts — the design of this queue — and
        //    it is now rare, since the upload and send retry in place first;
        //  - anything else Meta refused: a code of its own, not retried.
        if (!delivered.outcome.startsWith("delivered_")) {
          const reason = "reason" in delivered ? delivered.reason : "whatsapp_transport_error";
          code = reason === "asset_too_large" ? "too_large"
            : reason === "whatsapp_transport_error" ? "upstream"
            : reason;
        }
      } else {
        code = converted.code ?? "conversion_failed";
      }
    }
  } catch {
    // A code, never the exception. Whatever threw quotes a URL, and that URL
    // carries a media id belonging to somebody's file.
    code = "network";
  }

  const status = nextStatus({ errorCode: code, attempts: job.attempts, waitedMs: job.waitedMs });
  await ports.finish(status, code);

  // Only at the end, and only once. A job going back into the queue is not
  // news: the sender was already told the work is happening, and "still working
  // on it" three times is three notifications that say nothing.
  if (status === "failed" && shouldTellSender(status)) await ports.notify(code === "too_large" ? "too_large" : "failed");

  return status;
}

// ── A montage ────────────────────────────────────────────────────────────────
//
// The same queue, claim and sweep. What differs is that it gathers every file
// the sender gave before the service is asked for anything.

export interface MontageJob {
  id: string;
  /** "mp3" or "mp4". */
  target: string;
  /** The first file. All of them are named in the options. */
  source_media_id: string;
  options?: Record<string, unknown> | null;
  attempts: number;
  /** Since it was asked for: how long a busy service is waited on. */
  waitedMs?: number;
}

export type MontageNotice = "failed" | "too_large" | "too_long" | "nothing_to_hear";

export interface MontagePorts {
  download(mediaId: string, kind: "audio" | "video" | "image"): Promise<Uint8Array | null>;
  render(input: { parts: MontagePart[]; options: Record<string, string>; long: boolean }): Promise<MontageResult>;
  /** Ask after a render that outlasted its request. */
  collect(jobId: string): Promise<MontageResult>;
  /** Keep the job as running until the next look. `first` when it has just gone long. */
  hold(jobId: string, first: boolean): Promise<void>;
  deliver(bytes: Uint8Array, mime: string, filename: string): Promise<DeliveryResult>;
  finish(status: JobStatus, errorCode: string | null): Promise<void>;
  notify(kind: MontageNotice): Promise<void>;
  /** In words, what is on screen when: the sender may not be able to watch. */
  report(timeline: string, repeated: boolean): Promise<void>;
  /** After a delivery: offer the changes that need no file sent again. */
  offerAdjustments(): Promise<void>;
}

const word = (value: unknown, fallback: string): string => (typeof value === "string" && value ? value : fallback);

interface MontageFile {
  role: "voice" | "music" | "clip";
  id: string;
  kind: "audio" | "video" | "image";
}

/** The files a job names, in the order they are to be used. */
function montageFiles(job: MontageJob): MontageFile[] {
  const options = job.options ?? {};
  const listed = (value: unknown, role: MontageFile["role"]): MontageFile[] =>
    (Array.isArray(value) ? value : []).flatMap((item) => {
      const entry = item as { id?: unknown; kind?: unknown } | null;
      if (typeof entry?.id !== "string" || !entry.id) return [];
      const kind = entry.kind === "video" || entry.kind === "image" ? entry.kind : "audio";
      return [{ role, id: entry.id, kind }];
    });
  if (options.voices || options.tracks || options.clips) {
    return [...listed(options.voices, "voice"), ...listed(options.tracks, "music"), ...listed(options.clips, "clip")];
  }
  // A job queued before this: one recitation, one piece of music, one picture.
  const music = word(options.music_id, "");
  const picture = word(options.picture_id, "");
  if (!music) return [];
  const sound = (value: unknown): "audio" | "video" => (value === "video" ? "video" : "audio");
  return [
    { role: "voice", id: job.source_media_id, kind: sound(options.voice_kind) },
    { role: "music", id: music, kind: sound(options.music_kind) },
    ...(picture ? [{ role: "clip" as const, id: picture, kind: "image" as const }] : []),
  ];
}

const NOTICE_FOR: Record<string, MontageNotice> = {
  voice_too_long: "too_long", too_long: "too_long",
  too_large: "too_large", output_too_large: "too_large",
  nothing_to_hear: "nothing_to_hear",
};

/** Run one claimed montage to its end. Never throws, for the reason `runMediaJob` does not. */
export async function runMontageJob(job: MontageJob, ports: MontagePorts): Promise<JobStatus> {
  let code: string | null = null;
  let made: MontageResult | null = null;
  const options = job.options ?? {};

  const pending = word(options.processor_job, "");
  try {
    // Already being made: it is only asked after. A service that has forgotten
    // it (a restart) makes it again from the sender's files.
    if (pending) {
      const found = await ports.collect(pending);
      if (found.code !== "unknown_job") made = found;
    }

    const files = made ? [] : montageFiles(job);
    if (!made && !files.length) code = "bad_request";

    const parts: MontagePart[] = [];
    let total = 0;
    for (const file of files) {
      if (code) break;
      const bytes = await ports.download(file.id, file.kind);
      if (!bytes?.length) code = "upstream";
      else if ((total += bytes.length) > MONTAGE_BODY_LIMIT) code = "too_large";
      else parts.push({ role: file.role, bytes });
    }

    if (!code && !made) {
      const query: Record<string, string> = {
        output: job.target,
        style: word(options.style, "calm"),
        level: word(options.level, "normal"),
        shape: word(options.shape, "portrait"),
      };
      if (typeof options.intro === "string" && options.intro) query.intro = options.intro;
      for (const name of ["sound", "voicefx", "fx", "look", "transition", "motion", "weather", "length", "captions"]) {
        const chosen = options[name];
        if (typeof chosen === "string" && chosen) query[name] = chosen;
      }
      if (options.denoise === true) query.denoise = "1";
      if (options.ready === true) query.ready = "1";
      for (const role of ["verses", "title", "credit"] as const) {
        const text = options[role];
        if (job.target === "mp4" && typeof text === "string" && text) {
          parts.push({ role, bytes: new TextEncoder().encode(text) });
        }
      }

      // The free week's montage keeps the five-minute limit it was given.
      made = await ports.render({ parts, options: query, long: typeof options.trial !== "string" });
    }

    if (!code && made) {
      // Not finished: no attempt is spent and nothing is said but, once, that it is long.
      if (made.code === "job" && made.jobId) {
        await ports.hold(made.jobId, made.jobId !== pending);
        return "queued";
      }
      if (made.ok && made.bytes?.length && made.mime) {
        const delivered = await ports.deliver(made.bytes, made.mime, `visionex-montage.${job.target}`);
        if (!delivered.outcome.startsWith("delivered_")) {
          const reason = "reason" in delivered ? delivered.reason : "whatsapp_transport_error";
          code = reason === "asset_too_large" ? "too_large"
            : reason === "whatsapp_transport_error" ? "upstream"
            : reason;
        }
      } else {
        code = made.code ?? "render_failed";
      }
    }
  } catch {
    code = "network";
  }

  const status = nextStatus({ errorCode: code, attempts: job.attempts, waitedMs: job.waitedMs });
  await ports.finish(status, code);
  if (status === "done") {
    if (made?.timeline) await ports.report(made.timeline, made.repeated === true);
    await ports.offerAdjustments();
  }
  if (status === "failed") await ports.notify(NOTICE_FOR[code ?? ""] ?? "failed");
  return status;
}

// ── An audiobook ─────────────────────────────────────────────────────────────
//
// Queued as a montage, because it is made by the same studio, one at a time. What
// differs is that a document is read before the service is asked for anything.

export interface AudiobookPorts {
  /** The file downloaded, its words taken out and their language decided. */
  read(): Promise<Reading>;
  render(input: Extract<Reading, { ok: true }>): Promise<MontageResult>;
  collect(jobId: string): Promise<MontageResult>;
  hold(jobId: string, first: boolean): Promise<void>;
  deliver(bytes: Uint8Array, mime: string, filename: string): Promise<DeliveryResult>;
  finish(status: JobStatus, errorCode: string | null): Promise<void>;
  /** Why there is no file. */
  notify(kind: ReadingRefusal | "failed" | "too_large"): Promise<void>;
}

const READING_NOTICES: Record<string, ReadingRefusal | "too_large"> = {
  wrong_file: "wrong_file", empty: "empty", scanned: "scanned", protected: "protected",
  too_long: "too_long", text_too_long: "too_long", voice_too_long: "too_long",
  natural_too_long: "natural_too_long",
  wrong_language: "wrong_language", too_large: "too_large", output_too_large: "too_large",
};

/** Run one claimed reading to its end. Never throws, for the reason `runMediaJob` does not. */
export async function runAudiobookJob(job: MontageJob, ports: AudiobookPorts): Promise<JobStatus> {
  let code: string | null = null;
  let made: MontageResult | null = null;
  const pending = word(job.options?.processor_job, "");
  try {
    if (pending) {
      const found = await ports.collect(pending);
      if (found.code !== "unknown_job") made = found;
    }
    if (!made) {
      const reading = await ports.read();
      if (reading.ok === false) code = reading.code;
      else made = await ports.render(reading);
    }
    if (!code && made) {
      if (made.code === "job" && made.jobId) {
        await ports.hold(made.jobId, made.jobId !== pending);
        return "queued";
      }
      if (made.ok && made.bytes?.length && made.mime) {
        const delivered = await ports.deliver(made.bytes, made.mime, "visionex-audiobook.mp3");
        if (!delivered.outcome.startsWith("delivered_")) {
          const reason = "reason" in delivered ? delivered.reason : "whatsapp_transport_error";
          code = reason === "asset_too_large" ? "too_large"
            : reason === "whatsapp_transport_error" ? "upstream"
            : reason;
        }
      } else {
        // The voices restarting is a moment, not an answer.
        code = made.code === "tts_unavailable" ? "upstream" : made.code ?? "render_failed";
      }
    }
  } catch {
    code = "network";
  }

  const status = nextStatus({ errorCode: code, attempts: job.attempts, waitedMs: job.waitedMs });
  await ports.finish(status, code);
  if (status === "failed") await ports.notify(READING_NOTICES[code ?? ""] ?? "failed");
  return status;
}

// ── Translating a document ───────────────────────────────────────────────────
//
// The second thing that cannot happen inside a webhook, and for a sharper
// reason than a transcode: a conversion is one call to ffmpeg, and a
// translation is one provider call per chunk. A PDF is many chunks, so it is
// slower than the thing the queue was built for, not faster.
//
// It shares the queue, the claim, the lease and the sweep. What is different is
// only what happens between the download and the send, so that is all this is.

/** A translation job as the claim hands it back. */
export interface TranslateJob {
  id: string;
  /** The language to translate into, as this channel's own code. */
  target: string;
  source_media_id: string;
  source_mime?: string | null;
  source_filename?: string | null;
  attempts: number;
  /** Since it was asked for: how long a busy service is waited on. */
  waitedMs?: number;
}

export interface TranslatePorts {
  download(mediaId: string): Promise<Uint8Array | null>;
  /** The words out of the file, or a reason there are none. */
  extract(bytes: Uint8Array, mimeType: string, filename?: string): Promise<
    { ok: boolean; text?: string; reason?: string }
  >;
  /** One chunk. Null means this one did not work. */
  translate(text: string, target: string): Promise<string | null>;
  /** The result as a message, when it is prose. */
  sendText(text: string): Promise<boolean>;
  /** The result as a file, when it is subtitles and must stay one. */
  sendFile(content: string, filename: string, mime: string): Promise<boolean>;
  finish(status: JobStatus, errorCode: string | null): Promise<void>;
  /** One sentence, naming what went wrong in terms the sender can act on. */
  notify(reason: string): Promise<void>;
}

/**
 * What a failed extraction should tell the sender.
 *
 * Each of these needs a different thing from them, which is why they are not
 * one message: a scan needs a photograph of the page — which this assistant
 * reads well — an empty file needs a different file, a protected one needs an
 * unprotected copy, and a format nothing can open needs a different format.
 * Collapsing them into "that didn't work" would leave somebody retrying the
 * one thing that cannot succeed.
 */
export const EXTRACT_FAILURE_REASONS = [
  "scanned_pdf",
  "encrypted_pdf",
  "unsupported_format",
  "empty",
] as const;

/**
 * A translated subtitle file keeps its extension; prose has no file at all.
 *
 * The target is an endonym — "العربية", "中文" — because that is what a model is
 * told to translate into. A filename is not the place for it: WhatsApp shows
 * the name and some clients mangle non-ASCII in one, so anything outside a
 * narrow set is dropped and the name falls back to a word rather than to an
 * empty stem.
 */
export const translatedFilename = (target: string, format: string): string => {
  const stem = (target ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  return `visionex-${stem || "translated"}.${format}`;
};

/**
 * Run one claimed translation to its end.
 *
 * Never throws, for the reason `runMediaJob` does not: a job that throws is a
 * row stuck at `running` until its lease expires, with the sender hearing
 * nothing at all in the meantime.
 */
export async function runTranslateJob(
  job: TranslateJob,
  ports: TranslatePorts,
): Promise<JobStatus> {
  let code: string | null = null;
  let told = false;

  try {
    const source = await ports.download(job.source_media_id);
    if (!source || source.length === 0) {
      code = "upstream";
    } else {
      const extracted = await ports.extract(
        source,
        job.source_mime ?? "",
        job.source_filename ?? undefined,
      );

      if (!extracted.ok || !extracted.text) {
        // Not retryable and not a mystery: the file is what it is. The sender
        // is told which of the four it was, because each needs a different
        // thing from them.
        const reason = extracted.reason ?? "extract_failed";
        await ports.notify(reason);
        told = true;
        code = reason === "extract_failed" ? "extract_failed" : reason;
      } else {
        const outcome = await translateDocument({
          source: extracted.text,
          translate: (text) => ports.translate(text, job.target),
        });

        if (!outcome.ok || !outcome.output) {
          code = outcome.reason === "too_long" ? "too_long" : "translation_failed";
        } else if (outcome.format) {
          // Subtitles go back as a file, because that is what they are for. A
          // wall of dialogue in a message is not a subtitle track.
          const sent = await ports.sendFile(
            outcome.output,
            translatedFilename(job.target, outcome.format),
            outcome.format === "vtt" ? "text/vtt" : "application/x-subrip",
          );
          if (!sent) code = "upstream";
        } else if (!await ports.sendText(outcome.output)) {
          code = "upstream";
        }
      }
    }
  } catch {
    code = "network";
  }

  const status = nextStatus({ errorCode: code, attempts: job.attempts, waitedMs: job.waitedMs });
  await ports.finish(status, code);

  // Told once, and only if they have not been told something more useful
  // already. "I couldn't translate this" after "there is no text layer in that
  // PDF" is a second notification that removes information.
  if (status === "failed" && !told && shouldTellSender(status)) {
    await ports.notify(code ?? "translation_failed");
  }

  return status;
}
