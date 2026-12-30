// How the Edge Function reaches Visionex's own processing service.
//
// ── Why this is its own module ──────────────────────────────────────────────
//
// There is one service on the VPS, one URL and one token, and there are now two
// capabilities behind them: reading the words in a picture and decoding the
// barcodes in one. Those are separate features with separate failure modes, but
// they are not separate deployments — and the moment two modules each read
// `MEDIA_PROCESSOR_URL` and each decide for themselves what a valid one looks
// like, one of them will accept a URL the other refuses. Then the feature is
// half on, which is the worst of the three possible states.
//
// So the configuration is read and validated exactly once, here, and both
// clients are handed the result.
//
// This module is pure: no `Deno` at import time, no fetch, no provider. The
// Vitest suite runs under Node and imports it directly.

/**
 * The environment is probed rather than referenced.
 *
 * `Deno` is undefined under Vitest, and a bare `Deno.env.get` at module scope
 * would throw at import time and take the whole test file with it — the same
 * reason `meta.ts` does this. Passing an explicit reader also lets the tests
 * drive every configuration state without touching a real environment.
 */
export type EnvReader = (name: string) => string | undefined;

export interface ProcessorConfig {
  url: string;
  token: string;
}

const denoEnv: EnvReader = (name) => {
  const deno = (globalThis as {
    Deno?: { env?: { get(key: string): string | undefined } };
  }).Deno;
  return deno?.env?.get(name);
};

/**
 * Configuration, or nothing at all.
 *
 * Returning null is a supported, quiet state — not an error. It is what every
 * deployment looks like until the secrets are set, and what a deployment that
 * wants local processing switched off looks like afterwards. Every caller
 * treats it the same way: use the provider that was being used before.
 *
 * Unsetting either variable is therefore the rollback for every capability
 * behind this service at once, and it takes effect on the next invocation with
 * no deploy and no revert.
 *
 * The URL must be HTTPS. The image is a photograph somebody sent privately, and
 * it is not going over a plaintext hop because a config value had a typo in the
 * scheme. A hostname is required for the same reason: an IP literal cannot be
 * checked against a certificate the way a name can.
 */
export function processorConfig(read: EnvReader = denoEnv): ProcessorConfig | null {
  const url = (read("MEDIA_PROCESSOR_URL") ?? "").trim();
  const token = (read("MEDIA_PROCESSOR_TOKEN") ?? "").trim();
  if (!url || !token) return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  // Rejects `https://127.0.0.1/…` and `https://[::1]/…`: the Edge Function is
  // not on the box, so a loopback address here is always a misconfiguration,
  // and one that would otherwise fail slowly on every single photograph.
  if (!parsed.hostname || /^[\d.]+$/.test(parsed.hostname) || parsed.hostname.includes(":")) {
    return null;
  }

  return { url: parsed.toString().replace(/\/+$/, ""), token };
}

/** Whether the processing service is available at all. Read for telemetry. */
export const processorAvailable = (read: EnvReader = denoEnv): boolean => processorConfig(read) !== null;

/**
 * The upload ceiling, matching the service and the nginx `client_max_body_size`.
 *
 * Checked on this side as well so an oversized photograph is refused before it
 * is put on the wire, rather than after nginx has read eight megabytes of it
 * and closed the connection.
 */
export const MAX_PROCESSOR_UPLOAD_BYTES = 8 * 1024 * 1024;

/**
 * The image bytes as a body this runtime will actually accept.
 *
 * An explicit `ArrayBuffer`, for two separate reasons.
 *
 * A `Uint8Array` is not assignable to `BodyInit` under the lib types CI
 * resolves — the npm and pnpm trees differ here and only the pnpm job sees it —
 * and declaring the buffer is the honest fix rather than a cast that silences
 * the checker without answering it.
 *
 * And it copies exactly this view's range. The bytes handed in are the output
 * of EXIF stripping; if that ever returns a subarray of the original, the
 * backing buffer still holds the metadata that was supposed to be gone. Sending
 * `.buffer` would send it. This cannot.
 */
export function imageBody(bytes: Uint8Array): ArrayBuffer {
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  return body;
}

// ── Conversion ───────────────────────────────────────────────────────────────

/**
 * The upload ceiling for a conversion, which is larger than for a photograph.
 *
 * Matches `MAX_CONVERT_BYTES` in the service and `client_max_body_size` in
 * nginx, and matches what WhatsApp will hand over for audio and video in the
 * first place. Checked here as well so an oversized recording is refused before
 * it is put on the wire.
 */
export const MAX_CONVERT_UPLOAD_BYTES = 16 * 1024 * 1024;

/**
 * Targets the document engine makes. No audio, video or image target shares a
 * name with one of these, so the target alone says which route a job needs.
 * Mirrors `DOC_TARGETS` in the service; `whatsapp-doc-convert.test.ts` checks.
 */
const DOCUMENT_TARGETS = new Set(["pdf", "docx", "odt", "rtf", "txt", "html", "xlsx", "ods", "csv", "pptx", "odp"]);

/**
 * A whole conversion, including the queue behind the service's two workers.
 *
 * Longer than the service's own video ceiling of 90 s, because this deadline
 * has to cover waiting for a worker as well as using one — and shorter than the
 * job's lease, so a run that is going to be abandoned is abandoned by the caller
 * that can record it rather than by the lease expiring silently.
 */
export const CONVERT_TIMEOUT_MS = 110_000;

/** What the service answered, in the shape `runMediaJob` expects. */
export interface LocalConvertResult {
  ok: boolean;
  bytes?: Uint8Array;
  mime?: string;
  code?: string;
  /** Set with code "job": the document is long and is being read in the background. */
  jobId?: string;
  pages?: number;
}

const JOB_ID = /^[0-9a-f]{32}$/;
const JOB_POLL_MS = 3_000;

/** One look at a document job: its state, or its finished file. */
export async function fetchDocJob(params: {
  config: ProcessorConfig;
  jobId: string;
  result?: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{ status: number; json?: Record<string, unknown>; bytes?: Uint8Array; mime?: string }> {
  if (!JOB_ID.test(params.jobId)) return { status: 400 };
  const doFetch = params.fetchImpl ?? fetch;
  const response = await doFetch(`${params.config.url}/doc-job/${params.jobId}${params.result ? "/result" : ""}`, {
    method: "GET",
    signal: params.signal,
    headers: { authorization: `Bearer ${params.config.token}` },
  });
  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim();
  if (response.ok && params.result) {
    return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()), mime: type };
  }
  let json: Record<string, unknown> | undefined;
  try {
    json = await response.json() as Record<string, unknown>;
  } catch {
    // A body that is not JSON tells us nothing beyond the status.
  }
  return { status: response.status, json };
}

/** Wait for a document job and return its file, or the service's reason it failed. */
async function followDocJob(params: {
  config: ProcessorConfig;
  jobId: string;
  fetchImpl?: typeof fetch;
  signal: AbortSignal;
}): Promise<LocalConvertResult> {
  for (;;) {
    const status = await fetchDocJob({ ...params });
    if (status.status === 404) return { ok: false, code: "unknown_job" };
    const state = status.json?.state;
    if (state === "failed") {
      const reason = status.json?.reason;
      return { ok: false, code: typeof reason === "string" && /^[a-z_]{1,40}$/.test(reason) ? reason : "conversion_failed" };
    }
    if (state === "done") {
      const done = await fetchDocJob({ ...params, result: true });
      if (!done.bytes || done.bytes.byteLength === 0) return { ok: false, code: "empty_output" };
      return { ok: true, bytes: done.bytes, mime: done.mime || "application/octet-stream" };
    }
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS));
  }
}

/**
 * Convert one file on the VPS.
 *
 * The refusal codes are the service's own, passed through rather than
 * translated: `whatsappMediaJobs.ts` decides which are worth retrying, and it
 * can only do that if it sees what the service actually said. A status this
 * does not recognise becomes `upstream`, which is retryable — the safe reading
 * of "something between here and there answered strangely".
 */
export async function convertMediaLocally(params: {
  bytes: Uint8Array;
  query: string;
  /** "/doc-convert" for PDF, Word and the other documents; audio, video and images use the default. */
  path?: "/convert" | "/doc-convert";
  /** Wait for a long document's job instead of returning its id. For a caller that is already in the background. */
  followJobs?: boolean;
  config?: ProcessorConfig | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<LocalConvertResult> {
  const config = params.config === undefined ? processorConfig() : params.config;
  if (!config) return { ok: false, code: "not_configured" };
  if (params.bytes.byteLength > MAX_CONVERT_UPLOAD_BYTES) return { ok: false, code: "too_large" };

  const doFetch = params.fetchImpl ?? fetch;
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), params.timeoutMs ?? CONVERT_TIMEOUT_MS);

  try {
    const response = await doFetch(`${config.url}${params.path ?? (DOCUMENT_TARGETS.has(new URLSearchParams(params.query).get("to") ?? "") ? "/doc-convert" : "/convert")}?${params.query}`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        authorization: `Bearer ${config.token}`,
        "content-type": "application/octet-stream",
      },
      body: imageBody(params.bytes),
    });

    if (response.status === 202) {
      // A long PDF: accepted, and being read. Either hand the id back or wait.
      let accepted: { job?: unknown; pages?: unknown } = {};
      try {
        accepted = await response.json() as typeof accepted;
      } catch {
        // Falls through to the upstream error below.
      }
      const jobId = typeof accepted.job === "string" && JOB_ID.test(accepted.job) ? accepted.job : null;
      if (!jobId) return { ok: false, code: "upstream" };
      const pages = typeof accepted.pages === "number" ? accepted.pages : undefined;
      if (!params.followJobs) return { ok: false, code: "job", jobId, pages };
      return await followDocJob({ config, jobId, fetchImpl: params.fetchImpl, signal: controller.signal });
    }

    if (!response.ok) {
      // The service answers a refusal as JSON with a `reason`; anything else on
      // a non-2xx is a proxy or a runtime, and `upstream` is the honest name
      // for "not the file's fault, try again".
      let reason = "upstream";
      try {
        const body = await response.json() as { reason?: unknown };
        if (typeof body?.reason === "string" && /^[a-z_]{1,40}$/.test(body.reason)) reason = body.reason;
      } catch {
        // A body that is not JSON tells us nothing beyond the status.
      }
      if (response.status === 503) reason = "busy";
      if (response.status === 504) reason = "timeout";
      return { ok: false, code: reason };
    }

    const mime = (response.headers.get("content-type") ?? "").split(";")[0].trim();
    const bytes = new Uint8Array(await response.arrayBuffer());
    // A 200 with nothing in it is the failure this endpoint is most likely to
    // have and the one that looks most like success.
    if (bytes.byteLength === 0) return { ok: false, code: "empty_output" };
    return { ok: true, bytes, mime: mime || "application/octet-stream" };
  } catch (e) {
    // A code, never the message: a fetch failure quotes the URL it was given,
    // and that URL carries the service's hostname and the job's options.
    const aborted = e instanceof Error && e.name === "AbortError";
    return { ok: false, code: aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(deadline);
  }
}

/**
 * Whether the service is rendering somebody's montage right now. False when it
 * cannot be asked: the render itself is still refused if it is, so a failed
 * question must never be what stops somebody.
 */
export async function montageBusy(params: { config?: ProcessorConfig | null; fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  const config = params.config === undefined ? processorConfig() : params.config;
  if (!config) return false;
  try {
    const response = await (params.fetchImpl ?? fetch)(`${config.url}/montage/status`, {
      headers: { authorization: `Bearer ${config.token}` },
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok && ((await response.json()) as { busy?: unknown }).busy === true;
  } catch {
    return false;
  }
}

/** The montage's own ceiling: the service allows a render 105 s, and the upload and answer sit around it. */
export const MONTAGE_REQUEST_TIMEOUT_MS = 118_000;

/** Matching `services/media-processor/src/montage.mjs`. A test keeps the two in step. */
export const MONTAGE_ROLES = {
  voice: { count: 3, bytes: 16 * 1024 * 1024 },
  music: { count: 3, bytes: 16 * 1024 * 1024 },
  clip: { count: 12, bytes: 16 * 1024 * 1024 },
  verses: { count: 1, bytes: 16 * 1024 },
  title: { count: 1, bytes: 400 },
  credit: { count: 1, bytes: 400 },
} as const;

export type MontageRole = keyof typeof MONTAGE_ROLES;

export interface MontagePart {
  role: MontageRole;
  bytes: Uint8Array;
}

/** The whole of a montage upload, which travels as one body. */
export const MONTAGE_BODY_LIMIT = 39 * 1024 * 1024;

const MONTAGE_OPTION_NAMES = [
  "output", "style", "level", "shape", "intro", "denoise", "transition", "sound", "still", "motion",
  "voicefx", "fx", "look", "weather", "length", "captions", "ready",
] as const;

/** Lengths must be within each role's ceiling and count, and within the whole. */
function montagePartsFit(parts: readonly MontagePart[]): boolean {
  const seen: Partial<Record<MontageRole, number>> = {};
  let total = 0;
  for (const { role, bytes } of parts) {
    const limit = MONTAGE_ROLES[role];
    seen[role] = (seen[role] ?? 0) + 1;
    if (!bytes.byteLength || bytes.byteLength > limit.bytes || (seen[role] as number) > limit.count) return false;
    total += bytes.byteLength;
  }
  return total <= MONTAGE_BODY_LIMIT && Boolean(seen.voice || seen.music || seen.clip);
}

export interface MontageUpload {
  parts: MontagePart[];
  options: Record<string, string>;
}

/**
 * A browser's montage upload: the parts end to end, listed in the query as
 * `parts=voice:120,clip:4096`. A page loaded before that sends one length per
 * name instead, and is still understood.
 *
 * Rebuilt rather than forwarded, like a conversion's query: only the named
 * options go on, so a request cannot carry one the page never offered. Null
 * when the lengths do not account for the body exactly.
 */
export function readMontageUpload(query: URLSearchParams, body: Uint8Array): MontageUpload | null {
  const listed = query.get("parts");
  const pairs = listed !== null
    ? listed.split(",").map((item) => item.split(":"))
    : [["voice", "voice"], ["music", "music"], ["clip", "picture"], ["verses", "verses"]]
      .map(([role, name]) => [role, query.get(name) ?? "0"])
      .filter(([, length]) => length !== "0");

  const parts: MontagePart[] = [];
  let at = 0;
  for (const [role, length, extra] of pairs) {
    if (extra !== undefined || !Object.prototype.hasOwnProperty.call(MONTAGE_ROLES, role) || !/^\d{1,9}$/.test(length ?? "")) return null;
    parts.push({ role: role as MontageRole, bytes: body.subarray(at, at + Number(length)) });
    at += Number(length);
    if (at > body.byteLength) return null;
  }
  if (at !== body.byteLength || !montagePartsFit(parts)) return null;

  const options: Record<string, string> = {};
  for (const name of MONTAGE_OPTION_NAMES) {
    const value = query.get(name);
    if (value !== null && /^[a-z0-9]{1,12}$/.test(value)) options[name] = value;
  }
  return { parts, options };
}

export interface MontageResult extends LocalConvertResult {
  /** `p1@0+12,v2@12+8`: which file is on screen, from which second, for how long. */
  timeline?: string;
  /** The videos were shown again to fill the time. */
  repeated?: boolean;
  seconds?: number;
}

const TIMELINE = /^[pv]\d{1,2}@\d{1,4}\+\d{1,4}(,[pv]\d{1,2}@\d{1,4}\+\d{1,4}){0,39}$/;

/** A finished montage as the service answers it. */
async function montageAnswer(response: Response): Promise<MontageResult> {
  const mime = (response.headers.get("content-type") ?? "").split(";")[0].trim();
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0) return { ok: false, code: "empty_output" };
  const timeline = response.headers.get("x-montage-timeline") ?? "";
  const seconds = Number(response.headers.get("x-montage-seconds"));
  return {
    ok: true,
    bytes,
    mime: mime || "application/octet-stream",
    ...(TIMELINE.test(timeline) ? { timeline } : {}),
    ...(response.headers.get("x-montage-repeated") === "1" ? { repeated: true } : {}),
    ...(Number.isFinite(seconds) && seconds > 0 ? { seconds } : {}),
  };
}

/**
 * A long montage that was answered with an id: still being made (`job`),
 * finished, failed by name, or forgotten (`unknown_job`, after a restart).
 */
export async function collectMontageJob(params: {
  jobId: string;
  /** Only whether it is ready: the finished file is not fetched. */
  stateOnly?: boolean;
  config?: ProcessorConfig | null;
  fetchImpl?: typeof fetch;
}): Promise<MontageResult> {
  const config = params.config === undefined ? processorConfig() : params.config;
  if (!config) return { ok: false, code: "not_configured" };
  if (!JOB_ID.test(params.jobId)) return { ok: false, code: "unknown_job" };
  const doFetch = params.fetchImpl ?? fetch;
  const ask = (path: string, ms: number) => doFetch(`${config.url}/montage/job/${params.jobId}${path}`, {
    headers: { authorization: `Bearer ${config.token}` },
    signal: AbortSignal.timeout(ms),
  });
  try {
    const status = await ask("", 10_000);
    if (status.status === 404) return { ok: false, code: "unknown_job" };
    if (!status.ok) return { ok: false, code: "upstream" };
    const said = await status.json() as { state?: unknown; reason?: unknown };
    if (said.state === "running") return { ok: false, code: "job", jobId: params.jobId };
    if (said.state !== "done") {
      const reason = typeof said.reason === "string" && /^[a-z_]{1,40}$/.test(said.reason) ? said.reason : "render_failed";
      // A render that ran out its own twenty minutes would only do so again.
      return { ok: false, code: reason === "timeout" ? "render_failed" : reason };
    }
    if (params.stateOnly) return { ok: true };
    const response = await ask("/result", 60_000);
    return response.ok ? await montageAnswer(response) : { ok: false, code: "upstream" };
  } catch {
    return { ok: false, code: "network" };
  }
}

/**
 * A montage, rendered by the processing service.
 *
 * The parts travel end to end in one body with their lengths in the query, so
 * neither side needs a multipart parser or a third of extra weight in base64.
 */
export async function montageLocally(params: {
  parts: readonly MontagePart[];
  /** The service holds the allowlist. */
  options: Record<string, string>;
  /** The caller can come back for it, so it may be longer than five minutes. */
  long?: boolean;
  config?: ProcessorConfig | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<MontageResult> {
  const config = params.config === undefined ? processorConfig() : params.config;
  if (!config) return { ok: false, code: "not_configured" };
  if (!montagePartsFit(params.parts)) return { ok: false, code: "too_large" };

  const query = new URLSearchParams(params.options);
  query.set("parts", params.parts.map((p) => `${p.role}:${p.bytes.byteLength}`).join(","));
  if (params.long) query.set("job", "1");
  const body = new Uint8Array(params.parts.reduce((sum, p) => sum + p.bytes.byteLength, 0));
  let at = 0;
  for (const { bytes } of params.parts) {
    body.set(bytes, at);
    at += bytes.byteLength;
  }

  return await askStudio(`${config.url}/montage?${query}`, config, body, params.fetchImpl, params.timeoutMs);
}

/** One request to the studio: a finished file, a job to come back for, or why not. */
async function askStudio(
  address: string,
  config: ProcessorConfig,
  body: Uint8Array,
  fetchImpl?: typeof fetch,
  timeoutMs?: number,
): Promise<MontageResult> {
  const doFetch = fetchImpl ?? fetch;
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), timeoutMs ?? MONTAGE_REQUEST_TIMEOUT_MS);
  try {
    const response = await doFetch(address, {
      method: "POST",
      signal: controller.signal,
      headers: { authorization: `Bearer ${config.token}`, "content-type": "application/octet-stream" },
      body: imageBody(body),
    });
    if (!response.ok) {
      let reason = "upstream";
      try {
        const answer = await response.json() as { reason?: unknown };
        if (typeof answer?.reason === "string" && /^[a-z_]{1,40}$/.test(answer.reason)) reason = answer.reason;
      } catch {
        // Not the service's own refusal: a proxy or a runtime.
      }
      if (response.status === 503) reason = "busy";
      if (response.status === 504) reason = "timeout";
      return { ok: false, code: reason };
    }
    // Still being made: an id to ask about, not a file.
    if (response.status === 202) {
      const jobId = ((await response.json()) as { job?: unknown }).job;
      return typeof jobId === "string" && JOB_ID.test(jobId)
        ? { ok: false, code: "job", jobId }
        : { ok: false, code: "upstream" };
    }
    return await montageAnswer(response);
  } catch (e) {
    const aborted = e instanceof Error && e.name === "AbortError";
    return { ok: false, code: aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(deadline);
  }
}

/**
 * Have a text read aloud. It takes minutes, so the answer is nearly always a job
 * to ask about with `collectMontageJob`: the reading and the montage share one
 * studio on the server.
 */
export async function audiobookLocally(params: {
  text: string;
  query: { language: string; voice: string; music: string };
  config?: ProcessorConfig | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<MontageResult> {
  const config = params.config === undefined ? processorConfig() : params.config;
  if (!config) return { ok: false, code: "not_configured" };
  const query = new URLSearchParams({ language: params.query.language, music: params.query.music });
  if (params.query.voice) query.set("voice", params.query.voice);
  return await askStudio(
    `${config.url}/audiobook?${query}`, config, new TextEncoder().encode(params.text), params.fetchImpl, params.timeoutMs,
  );
}

/**
 * One picture of a clip for a vision model, with the second each cell was taken
 * at. The processor picks the frames (first, last, the scene changes, then the
 * widest gaps) where the older `sheet=` conversion took equal intervals.
 *
 * A deployment that predates the route answers 404, which comes back as
 * `upstream`; the caller then falls back to the equal-interval sheet.
 */
export async function videoSheetLocally(params: {
  bytes: Uint8Array;
  config?: ProcessorConfig | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ ok: true; bytes: Uint8Array; times: number[] } | { ok: false; code: string }> {
  const config = params.config === undefined ? processorConfig() : params.config;
  if (!config) return { ok: false, code: "not_configured" };
  if (params.bytes.byteLength > MAX_CONVERT_UPLOAD_BYTES) return { ok: false, code: "too_large" };

  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), params.timeoutMs ?? CONVERT_TIMEOUT_MS);
  try {
    const response = await (params.fetchImpl ?? fetch)(`${config.url}/video-sheet`, {
      method: "POST",
      signal: controller.signal,
      headers: { authorization: `Bearer ${config.token}`, "content-type": "application/octet-stream" },
      body: imageBody(params.bytes),
    });
    if (!response.ok) {
      if (response.status === 503) return { ok: false, code: "busy" };
      if (response.status === 504) return { ok: false, code: "timeout" };
      return { ok: false, code: response.status === 422 ? "unreadable_media" : "upstream" };
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0) return { ok: false, code: "empty_output" };
    // Numbers only, bounded: the header is read back into a prompt.
    const times = (response.headers.get("x-frame-times") ?? "")
      .split(",")
      // `Number("")` is 0, so an empty segment would pass for the first second.
      .filter((v) => v.trim() !== "")
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v) && v >= 0 && v < 100_000)
      .slice(0, 16);
    if (times.length === 0) return { ok: false, code: "bad_response" };
    return { ok: true, bytes, times };
  } catch (e) {
    const aborted = e instanceof Error && e.name === "AbortError";
    return { ok: false, code: aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(deadline);
  }
}

// ── Is the processor there, and does it take our token? ───────────────────────

/** What the function can say about the processor without sending it a file. */
export type ProcessorProbe =
  | { state: "not_configured" }
  | { state: "unreachable" }
  | { state: "unauthorised"; status: number }
  | { state: "bad_response"; status: number }
  | { state: "ok"; convert: { audio: string[]; video: string[]; image: string[] } | null };

/**
 * Asks /capabilities with the token this function really holds. The answer is a
 * state, never the token, the address or the body: 401 means the processor was
 * started with a different token than the one the functions were given, which is
 * why every conversion would fail while the service itself reads as healthy.
 */
export async function probeProcessor(params: { config?: ProcessorConfig | null; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<ProcessorProbe> {
  const config = params.config === undefined ? processorConfig() : params.config;
  if (!config) return { state: "not_configured" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 8_000);
  try {
    const res = await (params.fetchImpl ?? fetch)(`${config.url}/capabilities`, { headers: { authorization: `Bearer ${config.token}` }, signal: controller.signal });
    if (res.status === 401 || res.status === 403) return { state: "unauthorised", status: res.status };
    if (!res.ok) return { state: "bad_response", status: res.status };
    const body = await res.json().catch(() => null) as { convert?: { audio?: unknown; video?: unknown; image?: unknown } } | null;
    const names = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 12) : []);
    return { state: "ok", convert: body?.convert ? { audio: names(body.convert.audio), video: names(body.convert.video), image: names(body.convert.image) } : null };
  } catch {
    return { state: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

/** Whether the processor has the natural voice up now. False whenever that cannot be known. */
export async function naturalVoiceReady(params: { config?: ProcessorConfig | null; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<boolean> {
  const config = params.config === undefined ? processorConfig() : params.config;
  if (!config) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 3_000);
  try {
    const res = await (params.fetchImpl ?? fetch)(`${config.url}/capabilities`, { headers: { authorization: `Bearer ${config.token}` }, signal: controller.signal });
    if (!res.ok) return false;
    const body = await res.json() as { audiobook?: { natural?: unknown } | false };
    return Boolean(body?.audiobook && body.audiobook.natural);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// ── Overpass, from the VPS ───────────────────────────────────────────────────

/** The elements Overpass returned, as the service passes them through. */
export type OverpassElements = Array<{
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
}>;

const OVERPASS_RELAY_TIMEOUT_MS = 14_000;

/** How long a probe may take: ffprobe reads a header, not the whole file. */
export const PROBE_TIMEOUT_MS = 20_000;

/**
 * What a media file is, according to the VPS's ffprobe: its length in seconds
 * and whether it is a video. A code on failure, never the service's message.
 */
export async function probeMediaLocally(params: {
  bytes: Uint8Array;
  config?: ProcessorConfig | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ ok: true; durationSeconds: number | null; kind: "video" | "audio" | null } | { ok: false; code: string }> {
  const config = params.config === undefined ? processorConfig() : params.config;
  if (!config) return { ok: false, code: "not_configured" };
  if (params.bytes.byteLength > MAX_CONVERT_UPLOAD_BYTES) return { ok: false, code: "too_large" };
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), params.timeoutMs ?? PROBE_TIMEOUT_MS);
  try {
    const response = await (params.fetchImpl ?? fetch)(`${config.url}/probe`, {
      method: "POST",
      signal: controller.signal,
      headers: { authorization: `Bearer ${config.token}`, "content-type": "application/octet-stream" },
      body: imageBody(params.bytes),
    });
    if (!response.ok) return { ok: false, code: response.status === 422 ? "unreadable_media" : "upstream" };
    const body = await response.json() as { durationSeconds?: unknown; kind?: unknown };
    const seconds = typeof body.durationSeconds === "number" && Number.isFinite(body.durationSeconds) && body.durationSeconds > 0
      ? body.durationSeconds
      : null;
    const kind = body.kind === "video" || body.kind === "audio" ? body.kind : null;
    return { ok: true, durationSeconds: seconds, kind };
  } catch (e) {
    const aborted = e instanceof Error && e.name === "AbortError";
    return { ok: false, code: aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(deadline);
  }
}

export async function reverseViaProcessor(
  latitude: number,
  longitude: number,
  language: string,
  options: { read?: EnvReader; fetchImpl?: typeof fetch } = {},
): Promise<{ provider: string; body: unknown } | null> {
  const config = processorConfig(options.read ?? denoEnv);
  if (!config) return null;
  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REVERSE_RELAY_TIMEOUT_MS);
  try {
    const response = await doFetch(`${config.url}/reverse-geocode`, {
      method: "POST",
      signal: controller.signal,
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ latitude, longitude, language }),
    });
    if (!response.ok) {
      console.error(`[whatsapp-geo] reverse relay responded ${response.status}`);
      return null;
    }
    const answer = await response.json() as { ok?: boolean; provider?: string; body?: unknown };
    return answer?.ok && answer.provider ? { provider: answer.provider, body: answer.body } : null;
  } catch {
    // Never the message: it would quote the URL.
    console.error("[whatsapp-geo] reverse relay failed");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Two providers at five seconds each, on the far side. */
const REVERSE_RELAY_TIMEOUT_MS = 11_000;

/**
 * Ask Overpass through the processing service.
 *
 * overpass-api.de answers 406 to Supabase's network and about a second to an
 * ordinary server, so "what is near me" asks from the VPS. `null` means the
 * relay is not configured or did not answer; the caller then asks Overpass
 * directly and Photon in parallel, exactly as before.
 */
export async function overpassViaProcessor(
  query: string,
  options: { read?: EnvReader; fetchImpl?: typeof fetch } = {},
): Promise<OverpassElements | null> {
  const config = processorConfig(options.read ?? denoEnv);
  if (!config) return null;
  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OVERPASS_RELAY_TIMEOUT_MS);
  try {
    const response = await doFetch(`${config.url}/overpass`, {
      method: "POST",
      signal: controller.signal,
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    if (!response.ok) {
      console.error(`[whatsapp-geo] overpass relay responded ${response.status}`);
      return null;
    }
    const body = await response.json() as { ok?: boolean; elements?: OverpassElements };
    return body?.ok && Array.isArray(body.elements) ? body.elements : null;
  } catch {
    // Never the message: it would quote the URL.
    console.error("[whatsapp-geo] overpass relay failed");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Sentences with a word, searched on the server. Empty on any failure. */
export async function examplesViaProcessor(
  request: { lang: string; term: string; to?: string },
  options: { read?: EnvReader; fetchImpl?: typeof fetch } = {},
): Promise<string[]> {
  const config = processorConfig(options.read ?? denoEnv);
  if (!config) return [];
  try {
    const response = await (options.fetchImpl ?? fetch)(`${config.url}/datahub/examples`, {
      method: "POST",
      signal: AbortSignal.timeout(8_000),
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      console.error(`[whatsapp-examples] search responded ${response.status}`);
      return [];
    }
    const answer = await response.json() as { sentences?: unknown };
    return Array.isArray(answer.sentences) ? answer.sentences.filter((x): x is string => typeof x === "string").slice(0, 5) : [];
  } catch {
    console.error("[whatsapp-examples] search failed");
    return [];
  }
}
