/**
 * file-convert — the website's door to the local conversion service.
 *
 * ── Why a proxy and not a direct call ───────────────────────────────────────
 *
 * The processing service on the VPS is behind a bearer token, and a browser
 * cannot hold one: anything the page knows, every visitor knows. So the token
 * stays here, on the server side, and this function is the only thing on the
 * public internet that may spend the box's cores.
 *
 * That makes the interesting part of this file the gate rather than the
 * forwarding. A conversion is 90 s of four dedicated cores shared with the
 * website itself; an unauthenticated one is a free CPU-burning service for
 * whoever finds the URL.
 *
 * ── What it fixes ───────────────────────────────────────────────────────────
 *
 * `/services/file-studio` is linked from the navbar, the footer and the service
 * catalog, and its video, archive and most of its audio conversions have
 * answered "requires server processing. Available in Phase 12" since the day it
 * shipped. Phase 12 was never built. This is the server processing.
 *
 * It is also the door to the montage studio (`?kind=montage`): the same gate,
 * the same daily allowance and the same box, so it is this function rather
 * than another one. That upload is raw bytes, not JSON — several files in
 * base64 would not fit this runtime's memory comfortably.
 *
 * And to the audiobook (`?kind=audiobook`): one document or a typed text, read
 * aloud by the same studio, behind the same gate. Its progress is asked after as
 * a montage's, because to the server it is one.
 *
 * ── What it deliberately does not do ────────────────────────────────────────
 *
 * No queue, no job row, no storage. This is a request the browser is waiting
 * on, and a browser waiting is not Meta redelivering — the reason the WhatsApp
 * path needed a queue does not apply here. The bytes go through and are kept
 * nowhere, which is the same choice the WhatsApp path makes for the same
 * reason: a converted file that rests on a server is a file that has to be
 * protected, expired and swept, and not keeping it is stronger than all three.
 */

import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";

import { maySeeSection, sectionRefusal } from "../_shared/entitlements.ts";
import { subscriptionGate } from "../_shared/subscriptionGate.ts";
import { trialMontage } from "../_shared/montageTrialWeb.ts";
import {
  convertMediaLocally,
  fetchDocJob,
  MAX_CONVERT_UPLOAD_BYTES,
  MONTAGE_BODY_LIMIT,
  collectMontageJob,
  montageBusy,
  montageLocally,
  type MontageResult,
  processorConfig,
  readMontageUpload,
  audiobookLocally,
} from "../_shared/whatsappProcessor.ts";
import { prepareReading } from "../_shared/whatsappAudiobook.ts";
import { extractPdfText } from "../_shared/whatsappPdfText.ts";
import { readOfficeLocally } from "../_shared/whatsappOffice.ts";

const json = (data: unknown, status: number, cors: Record<string, string>) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

/**
 * The query, rebuilt from what the caller asked for.
 *
 * Not forwarded. A caller sends a target and a small set of named options, and
 * this constructs the query string from them — so a request cannot smuggle a
 * parameter the browser was never offered, whatever the service would have done
 * with it. The service holds the allowlist and refuses anything not on it; this
 * is the layer that decides what may even be attempted.
 */
const FORWARDED_OPTIONS = ["bitrate", "rate", "channels", "height", "fps", "quality", "volume"];
const FORWARDED_FLAGS = ["normalize", "mute"];

function buildQuery(body: Record<string, unknown>): string | null {
  const target = body.target;
  // A format name and nothing else. The service's own allowlist is the
  // authority on which names are real; this only decides the shape.
  if (typeof target !== "string" || !/^[a-z0-9]{2,5}$/.test(target)) return null;

  const params = new URLSearchParams({ to: target });
  for (const name of FORWARDED_OPTIONS) {
    const value = body[name];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" && typeof value !== "number") continue;
    params.set(name, String(value));
  }
  for (const name of FORWARDED_FLAGS) {
    if (body[name] === true) params.set(name, "1");
  }
  return params.toString();
}

/**
 * The query for a document conversion: a source and a target, both short names.
 * The service checks them against its own allowlists; this only fixes the shape.
 */
function buildDocumentQuery(body: Record<string, unknown>): string | null {
  const target = body.target;
  const from = body.from;
  if (typeof target !== "string" || !/^[a-z0-9]{2,5}$/.test(target)) return null;
  if (typeof from !== "string" || !/^[a-z0-9]{2,5}$/.test(from)) return null;
  return new URLSearchParams({ from, to: target }).toString();
}

/** The largest document the page may send to be read aloud. */
const MAX_READING_UPLOAD_BYTES = 16 * 1024 * 1024;

/**
 * One document or typed text, read aloud. The body is the file's own bytes, or
 * the text as UTF-8 when `source=text`. The file's name is never sent: it can
 * say what is in it, and a query is logged.
 */
async function renderReading(req: Request, url: URL, cors: Record<string, string>): Promise<Response> {
  const refuse = (code: string, status = 422) => json({ error: "conversion_failed", code }, status, cors);
  if (Number(req.headers.get("content-length") ?? "0") > MAX_READING_UPLOAD_BYTES) return refuse("too_large", 413);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength > MAX_READING_UPLOAD_BYTES) return refuse("too_large", 413);

  const asText = url.searchParams.get("source") === "text";
  const ext = url.searchParams.get("ext") ?? "";
  const reading = await prepareReading({
    text: asText ? new TextDecoder().decode(bytes) : "",
    bytes: asText ? undefined : bytes,
    mimeType: url.searchParams.get("mime") ?? "",
    filename: /^[a-z0-9]{1,8}$/.test(ext) ? `document.${ext}` : "",
    readPdf: (input) => extractPdfText(input),
    readOffice: (input, mime) => readOfficeLocally({ bytes: input, mimeType: mime }),
    language: url.searchParams.get("language") ?? "en",
    voice: url.searchParams.get("voice"),
    music: url.searchParams.get("music"),
  });
  if (!reading.ok) return refuse(reading.code);

  const made = await audiobookLocally({ text: reading.text, query: reading.query });
  if (made.code === "job" && made.jobId) return json({ job: made.jobId }, 202, cors);
  return montageResponse(made, cors);
}

/** The upload read and rendered. The caller has already been let in. */
async function renderMontageUpload(
  req: Request, url: URL, cors: Record<string, string>, long: boolean,
): Promise<Response> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MONTAGE_BODY_LIMIT) return json({ error: "conversion_failed", code: "too_large" }, 413, cors);
  const upload = readMontageUpload(url.searchParams, new Uint8Array(await req.arrayBuffer()));
  if (!upload) return json({ error: "conversion_failed", code: "bad_request" }, 400, cors);

  const made = await montageLocally({ ...upload, long });
  // Longer than a request can wait: the page asks for it by this id.
  if (made.code === "job" && made.jobId) return json({ job: made.jobId }, 202, cors);
  return montageResponse(made, cors);
}

/** A finished montage, or why there is none. */
function montageResponse(made: MontageResult, cors: Record<string, string>): Response {
  if (!made.ok || !made.bytes || !made.mime) {
    const code = made.code ?? "render_failed";
    const status = code === "busy" ? 503 : code === "timeout" ? 504 : code === "too_large" ? 413 : 422;
    // A label only. Never a file, a line of the poem or the user.
    console.error(`[file-convert] montage refused: ${code}`);
    return json({ error: "conversion_failed", code }, status, cors);
  }
  return new Response(made.bytes as unknown as BodyInit, {
    status: 200,
    headers: {
      ...cors,
      "Content-Type": made.mime,
      "Content-Length": String(made.bytes.byteLength),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      // What is on screen when, for a page that has to say it in words.
      ...(made.timeline ? { "X-Montage-Timeline": made.timeline } : {}),
      ...(made.repeated ? { "X-Montage-Repeated": "1" } : {}),
      "Access-Control-Expose-Headers": "X-Montage-Timeline, X-Montage-Repeated",
    },
  });
}

Deno.serve(async (req: Request) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, cors);

  // ── The gate ──────────────────────────────────────────────────────────────
  //
  // A real signed-in user, not an anon key. The same rule the voice endpoints
  // were moved to: a service that costs the box real work is not something to
  // leave open because it happens to be free of an API bill.
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Unauthorized" }, 401, cors);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !anonKey || !serviceKey) return json({ error: "Not configured" }, 503, cors);

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  // The entitlement resolver and the rate counter are both revoked from a
  // session — a browser that could call them would be reading other people's
  // plans and writing other people's counters — so both go through the service
  // role, which only this function holds.
  const serviceClient = createClient(supabaseUrl, serviceKey);

  const { data: { user }, error: authErr } = await userClient.auth.getUser();
  if (authErr || !user) return json({ error: "Unauthorized" }, 401, cors);

  // "Is it my turn?", asked by a page that was told the studio is busy. It
  // renders nothing, counts nothing and says one boolean, so it sits ahead of
  // the plan and the daily allowance.
  const turn = new URL(req.url).searchParams;
  if (turn.get("kind") === "montage" && turn.get("ask") === "turn") {
    return json({ busy: await montageBusy() }, 200, cors);
  }

  // Asking after a long montage, and collecting it. No work is done here, and
  // the id, 128 random bits, was given only to the page that passed the gates.
  if (turn.get("kind") === "montage" && (turn.get("ask") === "job" || turn.get("ask") === "result")) {
    const found = await collectMontageJob({ jobId: turn.get("job") ?? "", stateOnly: turn.get("ask") === "job" });
    if (turn.get("ask") === "result") return montageResponse(found, cors);
    // A look that did not get through says nothing about the montage.
    const state = found.ok ? "done"
      : ["job", "network", "upstream"].includes(found.code ?? "") ? "running"
      : "failed";
    return json({ state, ...(state === "failed" ? { code: found.code } : {}) }, 200, cors);
  }

  // A montage the service was too busy for did no work: its count is handed back.
  const renderMontageCounted = async (url: URL, long: boolean): Promise<Response> => {
    const made = await renderMontageUpload(req, url, cors, long);
    // 503 from the render means `busy` and nothing else.
    if (made.status === 503) {
      await serviceClient.rpc("refund_ai_rate_limit", { _user_id: user.id, _function_name: "file-convert" });
    }
    return made;
  };

  // Subscription gate: no AI work, limit, VX charge or provider call without an active paid plan.
  const refused = await subscriptionGate(serviceClient, req, user.id, cors);
  // The one thing the free week may do here: its single montage of each kind
  // (the owner's decision, 20261202000000). No model and no paid provider: it is
  // ffmpeg on our own server. Only a real refusal, never a gate that could not
  // be asked, and nothing else in this function is reached.
  const asked = new URL(req.url);
  if (refused?.status === 403 && asked.searchParams.get("kind") === "montage" && processorConfig()) {
    const trial = await trialMontage(
      {
        rpc: (fn, args) => serviceClient.rpc(fn, args),
        withinDailyLimit: async () =>
          (await serviceClient.rpc("check_ai_rate_limit", { _user_id: user.id, _function_name: "file-convert" }))
            .data !== false,
        // The free week's montage keeps the five-minute limit it was given.
        render: () => renderMontageCounted(asked, false),
      },
      { userId: user.id, output: asked.searchParams.get("output"), headers: cors },
    );
    if (trial) return trial;
  }
  if (refused) return refused;

  // The File Studio is a `professional` section, which only Business opens.
  // Authentication was the protection this function was given; it is the right
  // protection against strangers and no protection at all against a signed-in
  // account on the free tier.
  const entitled = await maySeeSection(serviceClient, user.id, "professional");
  if (!entitled.allowed) return sectionRefusal("professional", entitled.unavailable);

  // JSON with base64 rather than a multipart body, because that is what a
  // browser `fetch` composes without ceremony and this runtime parses without a
  // dependency. It costs a third in size on the way in, which is why the
  // ceiling below is checked against the decoded length rather than the
  // encoded one. Read before the allowance is counted, because asking about a
  // job is not a conversion.
  const url = new URL(req.url);
  const isMontage = url.searchParams.get("kind") === "montage";
  const isReading = url.searchParams.get("kind") === "audiobook";
  let body: Record<string, unknown> = {};
  if (!isMontage && !isReading) {
    try {
      body = await req.json() as Record<string, unknown>;
    } catch {
      return json({ error: "Invalid JSON body" }, 400, cors);
    }
  }

  // ── Collecting a long document ────────────────────────────────────────────
  //
  // A long PDF read by eye is a job on the server: the first call answers 202
  // and an id, and the browser asks about it here until it is done. Asking is
  // free — the allowance was spent when the job was started — but it is behind
  // the same gate, because the job id is the only thing that names the result.
  if (body.kind === "document-status" || body.kind === "document-result") {
    const config = processorConfig();
    if (!config) return json({ error: "Conversion is unavailable" }, 503, cors);
    const jobId = typeof body.job === "string" ? body.job : "";
    try {
      const seen = await fetchDocJob({ config, jobId, result: body.kind === "document-result" });
      if (body.kind === "document-result" && seen.bytes) {
        return new Response(seen.bytes as unknown as BodyInit, {
          status: 200,
          headers: {
            ...cors,
            "Content-Type": seen.mime || "application/octet-stream",
            "Content-Length": String(seen.bytes.byteLength),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      const reason = seen.json?.reason;
      return json({
        state: typeof seen.json?.state === "string" ? seen.json.state : null,
        pages_done: typeof seen.json?.pages_done === "number" ? seen.json.pages_done : 0,
        pages_total: typeof seen.json?.pages_total === "number" ? seen.json.pages_total : 0,
        code: typeof reason === "string" && /^[a-z_]{1,40}$/.test(reason) ? reason : undefined,
      }, seen.status === 404 ? 404 : seen.status >= 500 ? 502 : seen.status === 409 ? 409 : 200, cors);
    } catch {
      return json({ error: "conversion_failed", code: "network" }, 502, cors);
    }
  }

  // ── Ten a day ───────────────────────────────────────────────────────────
  //
  // The tightest band in the table, beside `generate-diet-plan` and
  // `realtime-session`, because this is the only one of the four that spends
  // *our* CPU rather than a provider's: sixteen megabytes per request, video
  // and archive targets included, on the shared box that also serves the site.
  // Ten full-size transcodes a day is well beyond any real File Studio session
  // and well short of what would hurt the machine.
  const { data: withinLimit } = await serviceClient.rpc("check_ai_rate_limit", {
    _user_id: user.id,
    _function_name: "file-convert",
  });
  if (withinLimit === false) {
    return json({ error: "Daily limit reached (10 conversions/day). Try again tomorrow." }, 429, cors);
  }

  if (!processorConfig()) return json({ error: "Conversion is unavailable" }, 503, cors);

  // ── An audiobook ──────────────────────────────────────────────────────────

  if (isReading) {
    const made = await renderReading(req, url, cors);
    // Nothing was synthesised for a busy studio or a document that was refused.
    if (made.status !== 200 && made.status !== 202) {
      await serviceClient.rpc("refund_ai_rate_limit", { _user_id: user.id, _function_name: "file-convert" });
    }
    return made;
  }

  // ── A montage ─────────────────────────────────────────────────────────────

  // Only a page that says it can follow a background render is given one: a
  // page loaded before this would take the id for the montage itself.
  if (isMontage) return await renderMontageCounted(url, url.searchParams.get("long") === "1");

  // ── The request ───────────────────────────────────────────────────────────

  const isDocument = body.kind === "document";
  const query = isDocument ? buildDocumentQuery(body) : buildQuery(body);
  if (!query) return json({ error: "A target format is required" }, 400, cors);

  const encoded = body.file;
  if (typeof encoded !== "string" || !encoded) {
    return json({ error: "A file is required" }, 400, cors);
  }

  let bytes: Uint8Array;
  try {
    const binary = atob(encoded);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } catch {
    return json({ error: "The file could not be read" }, 400, cors);
  }

  if (bytes.byteLength === 0) return json({ error: "The file is empty" }, 400, cors);
  if (bytes.byteLength > MAX_CONVERT_UPLOAD_BYTES) {
    return json({ error: "That file is too large to convert" }, 413, cors);
  }

  // ── The work ──────────────────────────────────────────────────────────────

  const result = await convertMediaLocally({ bytes, query, path: isDocument ? "/doc-convert" : "/convert" });

  // A long PDF, accepted and being read: hand the id to the browser to follow.
  if (result.code === "job" && result.jobId) {
    return json({ job: result.jobId, pages: result.pages ?? null }, 202, cors);
  }

  if (!result.ok || !result.bytes || !result.mime) {
    // The service's code, and nothing else. It is a label out of a fixed list —
    // `unsupported_target`, `timeout`, `busy` — so it can be shown to a caller
    // and turned into a sentence there, without any of it having come from the
    // file or from ffmpeg's own output.
    const code = result.code ?? "conversion_failed";
    const status = code === "busy" ? 503 : code === "timeout" ? 504 : 422;
    // A count and a label. Never the filename, never the bytes, never the user.
    console.error(`[file-convert] refused: ${code}`);
    return json({ error: "conversion_failed", code }, status, cors);
  }

  return new Response(result.bytes as unknown as BodyInit, {
    status: 200,
    headers: {
      ...cors,
      "Content-Type": result.mime,
      "Content-Length": String(result.bytes.byteLength),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
