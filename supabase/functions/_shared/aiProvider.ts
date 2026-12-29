// Unified AI provider layer for VisionEx edge functions.
//
// One entry point — streamChatCompletion() — that talks to any supported
// provider and ALWAYS returns an OpenAI-shaped SSE stream
// (`data: {"choices":[{"delta":{"content":"..."}}]}\n\n` … `data: [DONE]`).
//
// This lets the entire frontend (useSSEStream / AIChat) stay unchanged while
// each assistant can be switched between providers via the registry config.
//
// Groq and Mistral serve the OpenAI `/v1/chat/completions` dialect verbatim —
// same request body, same SSE frames, same tool-calling shape — so they share
// the OpenAI code path and need no stream transformation. Anthropic and Gemini
// each speak their own dialect and are translated back into OpenAI frames.

import {
  GeminiProviderError,
  geminiStreamChatCompletion,
  geminiStructuredCompletion,
} from "./geminiProvider.ts";
import { providerErrorSummary } from "./providerInput.ts";
import { parkedProviderReason } from "./providerState.ts";
import { answerIsInScript, type Script, textOf } from "./answerLanguage.ts";
import {
  chatUsage,
  embeddingUsage,
  geminiUsage,
  hasUsage,
  modelIdOf,
  type NormalizedUsage,
  streamUsageFrom,
  type UsageEvent,
  utf8Bytes,
} from "./metering.ts";
import { meterSseStream, type StreamUsageSeen } from "./streamUsage.ts";
import { emitUsage } from "./usageSink.ts";

export type AIProvider = "openai" | "anthropic" | "gemini" | "groq" | "cerebras" | "cloudflare" | "mistral" | "openrouter";

/**
 * Providers that serve nothing until the registry switches them on. A target
 * for one of these is used only when the installed registry view says its row
 * is active or degraded AND production-eligible (see orderTargets); with no
 * view installed, or a view that cannot say, it is never tried. They are never
 * named in the static chains: their targets come from the registry row.
 */
export const ACTIVATION_GATED: ReadonlySet<AIProvider> = new Set<AIProvider>(["openrouter"]);

/**
 * Models parked out of live routing, keyed `provider/model`, with the evidence.
 *
 * A provider is switched on and off by its `ph_providers` row; a row is per
 * provider, and the model catalog is OpenAI's discovery
 * record, not a routing input. So a single failing model of a provider that
 * otherwise works is parked here. A parked model stays in every chain that
 * names it — the chain is configuration, and reactivating it is deleting one
 * line here after a real generation passes in provider-smoke — but it is never
 * tried: `orderTargets` drops it, and a direct call to it is refused before any
 * request is sent.
 */
export const PAUSED_MODELS: ReadonlyMap<string, string> = new Map([
  ["gemini/gemini-flash-latest", "429 on vision and structured output, 503 on text (provider-smoke 2026-09-27); gemini-flash-lite-latest passes"],
  ["mistral/mistral-small-latest", "429 code 1300: not included in the account's plan (provider-smoke 2026-09-27)"],
  ["mistral/mistral-small-2506", "429 code 1300: not included in the account's plan (provider-smoke 2026-09-27)"],
  ["mistral/mistral-medium-latest", "429 code 1300: not included in the account's plan (provider-smoke 2026-09-27)"],
  ["mistral/mistral-large-latest", "403 code 1910: not included in the account's plan (provider-smoke 2026-09-27)"],
]);

/** Why this target is parked, or null when it may be routed to. */
export function pausedReason(target: { provider: AIProvider; model: string }): string | null {
  return PAUSED_MODELS.get(`${target.provider}/${target.model}`) ?? null;
}

const CREDENTIAL_ENV: Readonly<Record<AIProvider, string>> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
  groq: "GROQ_API_KEY",
  cerebras: "CEREBRAS_API_KEY",
  cloudflare: "CLOUDFLARE_AI_TOKEN",
  mistral: "MISTRAL_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

/**
 * Targets the operator has switched off at run time, without a code change:
 * the Edge secret AI_PROVIDERS_OFF, a comma list of `provider` or
 * `provider/model` (e.g. "openai,cerebras"). For a provider whose key is dead
 * (out of credit, rejected) so the chain does not pay a failed call before the
 * next one. Only chain ordering consults it, never a direct call, so moderation,
 * embeddings and the like are untouched. Unset, or unreadable, it does nothing.
 */
function switchedOff(t: { provider: AIProvider; model: string }): boolean {
  try {
    const raw = Deno.env.get("AI_PROVIDERS_OFF");
    if (!raw) return false;
    return raw.split(",").map((x) => x.trim().toLowerCase()).some((x) => x === t.provider || x === `${t.provider}/${t.model}`.toLowerCase());
  } catch {
    return false;
  }
}

/** providerHasCredential that cannot throw where `Deno` is absent (tests, tooling). */
function hasCredentialSafe(provider: AIProvider): boolean {
  try { return providerHasCredential(provider); } catch { return false; }
}

/** Whether this runtime holds the provider's credential. Never reads its value out. */
export function providerHasCredential(provider: AIProvider): boolean {
  // Workers AI is addressed by account, so the token alone reaches nothing.
  if (provider === "cloudflare" && !Deno.env.get("CLOUDFLARE_ACCOUNT_ID")?.trim()) return false;
  return !!Deno.env.get(CREDENTIAL_ENV[provider])?.trim();
}

/**
 * A direct call is held to the same rules as a chain: a parked model, a parked
 * provider, or a target the registry excludes (an activation-gated provider
 * not switched on) is refused before any request, whoever named it.
 */
function refuseUnroutable(target: { provider: AIProvider; model: string }, kind: AttemptKind): void {
  if (pausedReason(target) || parkedProviderReason(target.provider) || registryVerdictOf(target, kind) === "excluded") {
    throw new ProviderError(503, `${target.provider}/${target.model} is not available`);
  }
}

export interface ProviderChatParams {
  provider: AIProvider;
  model: string;
  system: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  maxTokens?: number;
  /** Set by the fallback loop so metering can group a chain's attempts. Callers leave it out. */
  meter?: MeterContext;
  /** The VX hold this call bills against (vx/meteredRequest.ts). Absent: shadow metering only. */
  reservationId?: string;
}

/**
 * The output budget a stream gets when its caller sets none — every provider.
 * A metered request is bounded by it (vx/billing.ts), so it lives in one place.
 */
export const STREAM_DEFAULT_MAX_TOKENS = 2048;

export interface ProviderTarget {
  provider: AIProvider;
  model: string;
}

export interface ProviderResult<T> extends ProviderTarget {
  result: T;
}

/** Thrown on an upstream provider error so callers can map status codes. */
export class ProviderError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "ProviderError";
  }
}

// ── OpenAI-compatible providers ─────────────────────────────────────────────
//
// Each entry differs only by endpoint and secret name. Adding another
// OpenAI-compatible vendor means adding a row here and a union member above.

interface OpenAICompatibleConfig {
  /** Human-readable name, used only in error logs. */
  label: string;
  /** Supabase Edge Function secret holding the key. Never inlined anywhere. */
  envKey: string;
  chatUrl: string;
  /** Extra request headers the vendor asks for. Never auth; never a secret. */
  headers?: Record<string, string>;
}

const OPENAI_COMPATIBLE: Record<"openai" | "groq" | "cerebras" | "cloudflare" | "mistral" | "openrouter", OpenAICompatibleConfig> = {
  openai: {
    label: "OpenAI",
    envKey: "OPENAI_API_KEY",
    chatUrl: "https://api.openai.com/v1/chat/completions",
  },
  groq: {
    label: "Groq",
    envKey: "GROQ_API_KEY",
    chatUrl: "https://api.groq.com/openai/v1/chat/completions",
  },
  // OpenAI's dialect verbatim; free tier. Served only when CEREBRAS_API_KEY is
  // set: orderTargets drops its targets from a chain otherwise.
  cerebras: {
    label: "Cerebras",
    envKey: "CEREBRAS_API_KEY",
    chatUrl: "https://api.cerebras.ai/v1/chat/completions",
  },
  // Workers AI: 10,000 Neurons a day free (about 150 short answers of
  // gpt-oss-120b), and Cloudflare does not train on what is sent. A backup
  // behind the other free providers, served only when both secrets are set.
  cloudflare: {
    label: "Cloudflare",
    envKey: "CLOUDFLARE_AI_TOKEN",
    get chatUrl() {
      return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(Deno.env.get("CLOUDFLARE_ACCOUNT_ID")?.trim() ?? "")}/ai/v1/chat/completions`;
    },
  },
  mistral: {
    label: "Mistral",
    envKey: "MISTRAL_API_KEY",
    chatUrl: "https://api.mistral.ai/v1/chat/completions",
  },
  // OpenAI's dialect verbatim. The two headers identify the app to OpenRouter
  // (its docs recommend them); neither is authentication. Activation-gated.
  openrouter: {
    label: "OpenRouter",
    envKey: "OPENROUTER_API_KEY",
    chatUrl: "https://openrouter.ai/api/v1/chat/completions",
    headers: { "HTTP-Referer": "https://visionex.app", "X-Title": "Visionex" },
  },
};

type OpenAICompatibleProvider = keyof typeof OPENAI_COMPATIBLE;

/**
 * OpenAI reasoning models this adapter serves, by exact model id.
 *
 * On Chat Completions OpenAI refuses `max_tokens` for its reasoning family
 * ("Use 'max_completion_tokens' instead"), and reasoning tokens are spent from
 * that same completion budget. Every model the adapter served before
 * gpt-5.6-luna was a non-reasoning model, so neither rule had come up.
 *
 * `effort: "none"` keeps each caller's existing budget (2048, 1500, 1200 …)
 * meaning visible output, which is what it was sized for — at the default
 * ("medium") a short budget can be spent thinking and return nothing.
 *
 * Exact ids, never a prefix: a model is added here deliberately, and nothing a
 * caller sends can match its way in. Only the `openai` provider reads it.
 *
 * Each effort is the lowest the model accepted on Chat Completions against our
 * key (openai-inventory.yml, 2026-09-28); gpt-6-astra refuses "none". Being
 * listed makes a model callable through this adapter, nothing more: no chain
 * names any of them but Luna. Deprecated (gpt-5, -mini, -nano, o3) and
 * Responses-only (-pro, -codex) models are left out on purpose.
 */
const OPENAI_REASONING_MODELS: Readonly<Record<string, { effort: "none" | "low" | "medium" | "high" }>> = {
  "gpt-5.6-luna": { effort: "none" },
  "gpt-5.6-terra": { effort: "none" },
  "gpt-5.6-sol": { effort: "none" },
  "gpt-6-luna": { effort: "none" },
  "gpt-6-sol": { effort: "none" },
  "gpt-6-astra": { effort: "low" },
  "gpt-5.5": { effort: "none" },
  "gpt-5.4": { effort: "none" },
  "gpt-5.4-mini": { effort: "none" },
  "gpt-5.4-nano": { effort: "none" },
  "gpt-5.2": { effort: "none" },
  "gpt-5.1": { effort: "none" },
};

/**
 * Groq's gpt-oss models reason before they answer, and `max_tokens` counts the
 * reasoning. Measured 2026-09-26 (provider-smoke.yml): asked for two sentences
 * with max_tokens 200 at the default effort, gpt-oss-20b returned HTTP 200 and
 * *no text* — every token went on reasoning. An empty stream is a success to
 * the fallback loop, so the user got silence. At effort "low" the same request
 * answered. Low effort, plus headroom for the reasoning on top of the caller's
 * budget for the answer.
 */
const GROQ_REASONING_MODELS: ReadonlySet<string> = new Set(["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);
export const GROQ_REASONING_HEADROOM = 512;
/** Cerebras serves gpt-oss-120b, which reasons before it answers like Groq's gpt-oss. */
const CEREBRAS_REASONING_MODELS: ReadonlySet<string> = new Set(["gpt-oss-120b"]);

/** The completion-budget fields a request carries, for this provider and model. */
export function completionBudget(provider: AIProvider, model: string, limit: number): Record<string, unknown> {
  const reasoning = provider === "openai" && Object.prototype.hasOwnProperty.call(OPENAI_REASONING_MODELS, model)
    ? OPENAI_REASONING_MODELS[model]
    : undefined;
  if (reasoning) return { max_completion_tokens: limit, reasoning_effort: reasoning.effort };
  if (provider === "groq" && GROQ_REASONING_MODELS.has(model)) {
    return { max_tokens: limit + GROQ_REASONING_HEADROOM, reasoning_effort: "low" };
  }
  if (provider === "cerebras" && CEREBRAS_REASONING_MODELS.has(model)) {
    return { max_completion_tokens: limit + GROQ_REASONING_HEADROOM, reasoning_effort: "low" };
  }
  if (provider === "cloudflare" && model === "@cf/openai/gpt-oss-120b") {
    return { max_tokens: limit + GROQ_REASONING_HEADROOM, reasoning_effort: "low" };
  }
  return { max_tokens: limit };
}

/**
 * Token counts from a Chat Completions `usage` object — numbers only, never
 * content. Undefined when the provider sent none, so a missing count is never
 * recorded as a zero.
 */
function usageOf(data: unknown): AttemptUsage | undefined {
  return chatUsage(data);
}

function openAICompatibleConfig(provider: AIProvider): OpenAICompatibleConfig {
  const cfg = OPENAI_COMPATIBLE[provider as OpenAICompatibleProvider];
  // Anthropic and Gemini are dispatched before reaching here. A miss means an
  // unrouted provider slipped through — fail loudly instead of on `undefined`.
  if (!cfg) throw new ProviderError(500, `Unsupported AI provider: ${provider}`);
  return cfg;
}

/** Read a provider's key or fail with the same 500 shape every caller maps. */
function requireKey(cfg: OpenAICompatibleConfig): string {
  const key = Deno.env.get(cfg.envKey);
  if (!key) throw new ProviderError(500, `${cfg.envKey} is not configured`);
  return key;
}

/** Gemini has its own error class; callers only ever map ProviderError. */
function asProviderError(e: unknown): never {
  if (e instanceof GeminiProviderError) throw new ProviderError(e.status, e.message);
  throw e;
}

/**
 * Stream a chat completion from the configured provider.
 * Returns a ReadableStream of OpenAI-compatible SSE bytes.
 */
export async function streamChatCompletion(
  params: ProviderChatParams,
): Promise<ReadableStream<Uint8Array>> {
  refuseUnroutable(params, "chat");
  const base = {
    operation: "stream", provider: params.provider, model: params.model, ...(params.meter ?? {}),
    ...(params.reservationId ? { reservation_id: params.reservationId } : {}),
  } as const;
  let opened: ReadableStream<Uint8Array>;
  try {
    opened = await openStream(params);
  } catch (error) {
    emitUsage({ ...base, outcome: "error", error_code: attemptErrorCode(error), usage_source: "missing" });
    throw error;
  }
  // Every stream — direct or one attempt of a chain — is metered as it passes,
  // and reported once when it ends (streamUsage.ts). Its usage-only chunk is
  // removed here, so no caller downstream ever sees one.
  return meterSseStream(opened, (seen) => emitUsage({ ...base, ...streamUsageEvent(params, seen) }));
}

function openStream(params: ProviderChatParams): Promise<ReadableStream<Uint8Array>> {
  if (params.provider === "anthropic") return streamAnthropic(params);
  if (params.provider === "gemini") {
    return geminiStreamChatCompletion({
      model: params.model,
      system: params.system,
      messages: params.messages,
      maxTokens: params.maxTokens ?? STREAM_DEFAULT_MAX_TOKENS,
    }).catch(asProviderError);
  }
  return streamOpenAICompatible(params);
}

/** What an ended stream used (metering.ts streamUsageFrom), given this request's prompt. */
function streamUsageEvent(
  params: ProviderChatParams,
  seen: StreamUsageSeen,
): Omit<UsageEvent, "operation" | "provider" | "model"> {
  const promptBytes = utf8Bytes(params.system) + params.messages.reduce((n, m) => n + utf8Bytes(m.content), 0);
  return streamUsageFrom(seen, promptBytes);
}

// ── Attempt recording (Phase 2K-4) ──────────────────────────────────────────
//
// The two fallback loops below report each provider attempt — every one that
// failed and the one that answered — to a recorder the entry point installs
// (`chatRecorder.ts`). Recording only: the loops try `targets` in exactly the
// order they are given, and nothing here reads the registry to choose one.
//
// An attempt carries the provider and model it was sent to, its position in
// the chain, whether it succeeded, how long it took, and on failure one code
// from ATTEMPT_ERROR_CODES. Never the prompt, the answer, the image, a secret
// or a provider's error text.
//
// `kind` is decided by the request: a structured request carrying an image is
// "vision"; everything else — including a text document sent down a
// vision-capable chain — is "chat". A stream is always "chat": its messages
// are text.
//
// Streaming: a stream attempt succeeds when the provider accepts the request
// (a 2xx response with a body). A stream that breaks after that is not
// visible at this layer, and is not recorded as a failure.

export type AttemptKind = "chat" | "vision";

export const ATTEMPT_ERROR_CODES = [
  "not_configured",
  "http_400", "http_401", "http_403", "http_404", "http_408", "http_413", "http_422", "http_429",
  "http_4xx", "http_5xx",
  "invalid_response", "timeout", "network", "unknown",
  // A stream the provider accepted that then broke, or ended with no text.
  "stream_interrupted", "empty_response",
  // An answer in a script other than the one the request asked for
  // (answerLanguage.ts). A content failure, not a provider fault: no cooldown.
  "wrong_language",
] as const;
export type AttemptErrorCode = typeof ATTEMPT_ERROR_CODES[number];

export interface ProviderAttempt {
  kind: AttemptKind;
  mode: "stream" | "structured";
  provider: AIProvider;
  model: string;
  /** 1 for the chain's first target, 2 for the first fallback, … */
  attempt: number;
  success: boolean;
  ms: number;
  error?: AttemptErrorCode;
  /** Token counts from the provider's response, when it sent them. */
  usage?: AttemptUsage;
}

/** Token counts only — never text, never a prompt. */
export interface AttemptUsage {
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  total_tokens?: number;
}

export type AttemptRecorder = (attempt: ProviderAttempt) => void;

/** Longer than any request an edge function can hold open. */
export const MAX_RECORDED_ATTEMPT_MS = 600_000;

let attemptRecorder: AttemptRecorder | null = null;

/** Installed once per function by `installChatAttemptRecording()`; null removes it. */
export function setProviderAttemptRecorder(recorder: AttemptRecorder | null): void {
  attemptRecorder = recorder;
}

// ── Usage metering ───────────────────────────────────────────────────────────
//
// Separate from the attempt recorder above, on purpose: that one feeds provider
// health (ph_logs, 30-day retention) and is installed where its read-back is
// wanted; this one reports what every provider call USED, for cost, and is
// installed in every function that reaches a model (`installUsageMetering`).
// It is emitted once per provider call, at the lowest layer, so a direct call
// and each attempt of a fallback chain are each reported exactly once.

// The sink itself lives in usageSink.ts, shared with meteredFetch.ts; it is
// re-exported here for the callers that install it through this module.
export { setUsageSink, type UsageSink } from "./usageSink.ts";

/** Which chain, and which attempt of it, a structured call belongs to. Internal. */
export interface MeterContext {
  chain_id: string;
  attempt: number;
}

const SPECIFIC_4XX = new Set([400, 401, 403, 404, 408, 413, 422, 429]);
const UNREADABLE_ANSWER = new Set([
  "No structured response from AI",
  "No structured response from Gemini",
  "Gemini returned non-JSON output despite responseSchema",
]);

/** The one code an attempt's error is recorded as. Reads the error's type and status, never records its text. */
export function attemptErrorCode(error: unknown): AttemptErrorCode {
  if (error instanceof ProviderError) {
    if (/ is not configured$/.test(error.message)) return "not_configured";
    // Gemini's two parse failures arrive with status 500; they are an answer we
    // could not read, not an outage, and must not cool Gemini down.
    if (UNREADABLE_ANSWER.has(error.message)) return "invalid_response";
    if (SPECIFIC_4XX.has(error.status)) return `http_${error.status}` as AttemptErrorCode;
    if (error.status >= 400 && error.status < 500) return "http_4xx";
    if (error.status >= 500 && error.status < 600) return "http_5xx";
    return "unknown";
  }
  if (error instanceof SyntaxError) return "invalid_response";
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "timeout";
  if (error instanceof Error && error.name === "StreamInterruptedError") return "stream_interrupted";
  if (error instanceof Error && error.name === "EmptyResponseError") return "empty_response";
  if (error instanceof TypeError) return "network";
  return "unknown";
}

function reportAttempt(attempt: ProviderAttempt): void {
  const recorder = attemptRecorder;
  if (!recorder) return;
  try {
    recorder(attempt);
  } catch {
    // Recording never reaches the request.
  }
}

function elapsedMs(start: number): number {
  return Math.min(MAX_RECORDED_ATTEMPT_MS, Math.max(0, Math.round(Date.now() - start)));
}

/**
 * One line per answered chain, in the function's own log: which model
 * answered, on which attempt, and whether that was a fallback. The failed
 * attempts before it are already logged as "unavailable; trying fallback" and
 * recorded with their error codes (reportAttempt). Provider and model ids
 * only — never a key, a prompt, a price or a cost.
 */
export function routeLogLine(kind: AttemptKind, mode: "stream" | "structured", target: ProviderTarget, attempt: number, ms: number): string {
  return `[ai-route] ${kind}/${mode} answered=${target.provider}/${target.model} attempt=${attempt} fallback=${attempt > 1} ms=${ms}`;
}

// ── Health-aware ordering ────────────────────────────────────────────────────
//
// A chain's order is quality policy (assistants.ts, generators.ts, …) and it
// stays the order of first choice. Two things may move a target *later* in
// its chain, so an unhealthy provider remains a last resort and an outage of
// the others does not leave a request with nothing to try. Only an explicit
// switch removes one: a row an admin set inactive or error, or an
// activation-gated provider (ACTIVATION_GATED) whose row is not switched on.
//
//   1. A short, per-isolate cooldown after a failure that will repeat if we
//      ask again at once: a 429, a 5xx, a timeout, a dropped connection, a
//      refused or missing key, a vanished model. Keyed by provider *and*
//      model — on 2026-09-26 Mistral answered ministral-14b and refused
//      mistral-small on the same key. It expires by itself, so a recovered
//      provider is first again within minutes, with no admin step. A request
//      that was itself malformed (400/413/422, unparseable answer) sets no
//      cooldown: the next request is a different request.
//
//   2. The registry (ph_providers), when an entry point installs a view:
//      a row whose health the recorded attempts have driven down is demoted;
//      a row an admin marked inactive or error is excluded; and the view
//      contributes the targets of switched-on gated providers (RegistryView).
//      See installChatAttemptRecording().
//
// This is the in-memory half of the health system, not a second one: the
// durable half is ph_providers, fed by the same attempts via the recorder.
// It exists because a registry read costs a round trip and a cooldown must
// act on the very next request.

/** How long a target sits at the back of its chain after each kind of failure. */
export const COOLDOWN_MS: Readonly<Partial<Record<AttemptErrorCode, number>>> = {
  http_429: 60_000,
  http_5xx: 30_000,
  http_408: 30_000,
  timeout: 30_000,
  network: 30_000,
  http_401: 300_000,
  http_403: 300_000,
  not_configured: 300_000,
  http_404: 300_000,
  stream_interrupted: 30_000,
};

const cooldownUntil = new Map<string, number>();
const targetKey = (t: ProviderTarget) => `${t.provider}/${t.model}`;

/** Tests only: forget every cooldown. */
export function resetProviderCooldowns(): void {
  cooldownUntil.clear();
}

function noteOutcome(target: ProviderTarget, error: AttemptErrorCode | undefined): void {
  const key = targetKey(target);
  if (!error) { cooldownUntil.delete(key); return; }
  const ms = COOLDOWN_MS[error];
  if (ms) cooldownUntil.set(key, Date.now() + ms);
}

/**
 * What the registry says about one target. Must not throw or block.
 *   "ready"    — use it in policy order.
 *   "demoted"  — unhealthy: try it after the healthy ones.
 *   "excluded" — an admin switched its row off (inactive/error), or it is an
 *                activation-gated provider whose row is not switched on. Never
 *                tried: an inactive provider receives no traffic at all.
 */
export type RegistryVerdict = "ready" | "demoted" | "excluded";

export interface RegistryView {
  verdict(target: ProviderTarget, kind: AttemptKind): RegistryVerdict;
  /**
   * Targets the registry itself contributes — activation-gated providers whose
   * rows are switched on, with the model an admin chose and verified for what
   * this request needs (tools for structured output). Appended after the
   * policy chain; empty until such a row exists.
   */
  extras(kind: AttemptKind, mode: "stream" | "structured"): ProviderTarget[];
  /**
   * Resolves once the view holds its first snapshot (or its bounded first read
   * gave up). A fresh function instance used to route its first request in
   * bare policy order because the read ran in the background — at low
   * traffic, most requests. Resolved at once after that.
   */
  ready?(): Promise<void>;
}
let registryView: RegistryView | null = null;

/** Waits for the view's first snapshot, when it has one to wait for. Never throws. */
async function registryReady(): Promise<void> {
  const view = registryView;
  if (!view?.ready) return;
  try { await view.ready(); } catch { /* a view that cannot load leaves policy order */ }
}

/** Installed once per function, beside the recorder; null removes it. */
export function setProviderRegistryView(view: RegistryView | null): void {
  registryView = view;
}

/** The registry's verdict on one target; gated providers are excluded unless it says otherwise. */
function registryVerdictOf(t: ProviderTarget, kind: AttemptKind): RegistryVerdict {
  let verdict: RegistryVerdict = ACTIVATION_GATED.has(t.provider) ? "excluded" : "ready";
  try {
    const said = registryView?.verdict(t, kind);
    if (said) verdict = said;
  } catch { /* a view that throws says nothing: gated stays excluded, the rest ready */ }
  if (ACTIVATION_GATED.has(t.provider) && !registryView) verdict = "excluded";
  return verdict;
}

/**
 * The chain in the order it will be tried: targets in good standing first, in
 * policy order; then the registry's own targets; then registry-demoted ones;
 * then cooling ones, soonest to recover first. Excluded targets — rows an
 * admin switched off, gated providers not switched on, PAUSED_MODELS and
 * PARKED_PROVIDERS (providerState.ts) — are dropped;
 * nothing else is.
 */
export function orderTargets(
  targets: ProviderTarget[],
  kind: AttemptKind,
  mode: "stream" | "structured" = "structured",
  now = Date.now(),
): ProviderTarget[] {
  const ready: ProviderTarget[] = [];
  const demoted: ProviderTarget[] = [];
  const cooling: Array<[ProviderTarget, number]> = [];
  let extras: ProviderTarget[] = [];
  try { extras = registryView?.extras(kind, mode) ?? []; } catch { extras = []; }
  const seen = new Set(targets.map(targetKey));
  // The registry's extras are free providers: they go before the first OpenAI
  // target (the paid last resort), or at the end when the chain has none.
  const added = extras.filter((t) => !seen.has(targetKey(t)));
  const firstOpenAI = targets.findIndex((t) => t.provider === "openai");
  const all = firstOpenAI === -1
    ? [...targets, ...added]
    : [...targets.slice(0, firstOpenAI), ...added, ...targets.slice(firstOpenAI)];
  for (const t of all) {
    if (pausedReason(t) || parkedProviderReason(t.provider) || switchedOff(t)) continue;
    // A provider with no key is not a failed attempt, it is no attempt.
    if ((t.provider === "cerebras" || t.provider === "cloudflare") && !hasCredentialSafe(t.provider)) continue;
    const verdict = registryVerdictOf(t, kind);
    if (verdict === "excluded") continue;
    const until = cooldownUntil.get(targetKey(t)) ?? 0;
    if (until > now) { cooling.push([t, until]); continue; }
    (verdict === "demoted" ? demoted : ready).push(t);
  }
  cooling.sort((a, b) => a[1] - b[1]);
  return [...ready, ...demoted, ...cooling.map(([t]) => t)];
}

/** Try providers in order until one accepts the streaming request. */
/** What a chain may be told about the answer it must give. */
/**
 * How long one structured attempt may take before the chain moves on. A model
 * that neither answers nor fails used to hold the whole chain: flash-lite hung
 * past 90 s on three plan requests in the live route contract probe, and with
 * no limit the user waited on it instead of on the next model. The slowest
 * healthy answers measured there (Luna, 13–19 s; Mistral, up to 23 s) fit well
 * inside this.
 */
export const STRUCTURED_ATTEMPT_TIMEOUT_MS = 45_000;

/** Whether a structured result omits a top-level field its schema requires. */
function lacksRequired(result: unknown, schema: Record<string, unknown>): boolean {
  const required = Array.isArray(schema.required) ? schema.required as unknown[] : [];
  if (required.length === 0) return false;
  if (!result || typeof result !== "object" || Array.isArray(result)) return true;
  const record = result as Record<string, unknown>;
  return required.some((key) => typeof key === "string" && (record[key] === undefined || record[key] === null));
}

/** Rejects with a TimeoutError (recorded as "timeout") if work is still pending after ms. */
function withAttemptTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error("The model did not answer in time");
      error.name = "TimeoutError";
      reject(error);
    }, ms);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

export interface AnswerExpectation {
  /**
   * The script the answer must be written in (answerLanguage.ts). An answer
   * in another script is a failed attempt, and the chain moves on.
   */
  expectScript?: Script | null;
  /**
   * Overrides the per-attempt bound for this request: STRUCTURED_ATTEMPT_TIMEOUT_MS
   * for a structured chain, STREAM_FIRST_TEXT_TIMEOUT_MS for a stream.
   */
  attemptTimeoutMs?: number;
}

export async function streamChatCompletionWithFallback(
  params: Omit<ProviderChatParams, "provider" | "model"> & { targets: ProviderTarget[] } & AnswerExpectation,
): Promise<ProviderResult<ReadableStream<Uint8Array>>> {
  if (params.targets.length === 0) throw new ProviderError(500, "No AI providers configured");

  const chainId = crypto.randomUUID();
  let lastError: unknown;
  await registryReady();
  for (const [index, target] of orderTargets(params.targets, "chat", "stream").entries()) {
    const start = Date.now();
    const base = { kind: "chat", mode: "stream", provider: target.provider, model: target.model, attempt: index + 1 } as const;
    try {
      // Until its first text, an attempt can still be abandoned for the next
      // target: a model that accepts and then says nothing (flash-lite did, for
      // 90 s and more, in the live route contract probe) no longer holds the
      // user. After the first text, bytes are the user's and nothing is retried.
      const limit = params.attemptTimeoutMs ?? STREAM_FIRST_TEXT_TIMEOUT_MS;
      const deadline = start + limit;
      const opened = await withAttemptTimeout(
        streamChatCompletion({ ...params, ...target, meter: { chain_id: chainId, attempt: index + 1 } }),
        limit,
      );
      const gated = await gateStream(opened, params.expectScript ?? null, deadline);
      if (!gated.ok) {
        noteOutcome(target, "wrong_language");
        reportAttempt({ ...base, success: false, ms: elapsedMs(start), error: "wrong_language" });
        lastError = new ProviderError(502, "The answer was not in the requested language");
        console.warn(`[ai-provider] ${target.provider}/${target.model} answered in the wrong language; trying fallback`);
        continue;
      }
      const accepted = gated.stream;
      const ms = elapsedMs(start);
      // Accepted is not delivered. The attempt is settled when the stream
      // ends: complete with text is a success; a body that breaks, or ends
      // without a word, is a failure — recorded, and held against the target's
      // health and cooldown like any other. Bytes already sent cannot be taken
      // back, so there is no fallback after this point; the next request is
      // what benefits.
      const result = observeStream(accepted, (error) => {
        noteOutcome(target, error);
        reportAttempt({ ...base, success: !error, ms, ...(error ? { error } : {}) });
      });
      console.info(routeLogLine("chat", "stream", target, index + 1, ms));
      return { ...target, result };
    } catch (error) {
      const code = attemptErrorCode(error);
      noteOutcome(target, code);
      reportAttempt({ ...base, success: false, ms: elapsedMs(start), error: code });
      lastError = error;
      console.warn(`[ai-provider] ${target.provider}/${target.model} unavailable; trying fallback`);
    }
  }

  if (lastError instanceof ProviderError) throw lastError;
  // Nothing tried at all: every target was excluded or parked. A controlled
  // "unavailable", not a failure of a provider that was never called.
  if (lastError === undefined) throw new ProviderError(503, "No AI provider is available right now");
  throw new ProviderError(500, "All AI providers failed");
}

/** Letters read from a stream before its language is judged. */
export const LANGUAGE_GATE_LETTERS = 40;

/** How long a stream attempt has to produce its first text before the chain moves on. */
export const STREAM_FIRST_TEXT_TIMEOUT_MS = 20_000;

/**
 * Holds a stream back until its first text — LANGUAGE_GATE_LETTERS letters when
 * a script is expected, one otherwise — or its end, and either refuses it
 * (wrong script: cancelled, so the chain can try the next target before a byte
 * reaches the user) or hands on the same bytes in order: the held ones, then
 * the rest. No text by `deadline` is a TimeoutError, and the stream is cancelled.
 */
async function gateStream(
  stream: ReadableStream<Uint8Array>,
  expected: Script | null,
  deadline: number,
): Promise<{ ok: boolean; stream: ReadableStream<Uint8Array> }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const held: Uint8Array[] = [];
  let pending = "", text = "", done = false;
  const letters = () => [...text].filter((ch) => /\p{L}/u.test(ch)).length;
  const wanted = expected ? LANGUAGE_GATE_LETTERS : 1;
  while (letters() < wanted) {
    let read: ReadableStreamReadResult<Uint8Array>;
    try {
      read = await withAttemptTimeout(reader.read(), Math.max(0, deadline - Date.now()));
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      if (error instanceof Error && error.name === "TimeoutError") throw error;
      // Broken before its first text: the same failure observeStream records
      // for a later break, but here the chain can still move on.
      const interrupted = new Error("The stream broke before its first text");
      interrupted.name = "StreamInterruptedError";
      throw interrupted;
    }
    const { value, done: ended } = read;
    if (ended) { done = true; break; }
    held.push(value);
    pending += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = pending.indexOf("\n")) !== -1) {
      const line = pending.slice(0, idx).trim();
      pending = pending.slice(idx + 1);
      if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
      try { text += JSON.parse(line.slice(5)).choices?.[0]?.delta?.content ?? ""; } catch { /* partial or keep-alive */ }
    }
  }
  // Ended without a word: nothing has reached the user yet, so this is still a
  // failed attempt the chain can move past, not an empty answer to hand on.
  if (done && letters() === 0 && text.trim() === "") {
    const empty = new Error("The stream ended before any text");
    empty.name = "EmptyResponseError";
    throw empty;
  }
  if (expected && !answerIsInScript(text, expected)) {
    await reader.cancel().catch(() => undefined);
    return { ok: false, stream };
  }
  return {
    ok: true,
    stream: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of held) controller.enqueue(chunk);
        if (done) controller.close();
      },
      async pull(controller) {
        const { value, done: ended } = await reader.read();
        if (ended) controller.close();
        else controller.enqueue(value);
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    }),
  };
}

/**
 * The same bytes, observed. `settle` runs exactly once: with no code when the
 * stream completes having carried text (or the reader cancels it — a client
 * that leaves is not the provider's failure), with "empty_response" when it
 * completes without any, and with "stream_interrupted" when reading it throws.
 */
export function observeStream(
  stream: ReadableStream<Uint8Array>,
  settle: (error: AttemptErrorCode | undefined) => void,
): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let tail = "";
  let sawText = false;
  let settled = false;
  const done = (error: AttemptErrorCode | undefined) => {
    if (settled) return;
    settled = true;
    try { settle(error); } catch { /* recording never reaches the stream */ }
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        done("stream_interrupted");
        controller.error(error);
        return;
      }
      if (chunk.done) {
        done(sawText ? undefined : "empty_response");
        controller.close();
        return;
      }
      if (!sawText) {
        // A frame may split across chunks; keep a short tail so a split
        // `"content":"x` is still seen.
        const text = tail + decoder.decode(chunk.value, { stream: true });
        sawText = /"content":\s*"(?:[^"\\]|\\.)/.test(text);
        tail = text.slice(-64);
      }
      controller.enqueue(chunk.value);
    },
    cancel(reason) {
      done(undefined);
      return reader.cancel(reason);
    },
  });
}

/**
 * Providers that send a stream's token counts only when asked
 * (stream_options.include_usage → a final `"choices": []` chunk, which
 * streamUsage.ts removes). Mistral is not asked: it puts usage in its last
 * chunk unprompted, and an option it does not document is a 422 risk on the
 * streaming path of every chain it is in.
 */
const STREAM_USAGE_ON_REQUEST: ReadonlySet<AIProvider> = new Set(["openai", "groq", "openrouter"]);

async function streamOpenAICompatible(
  p: ProviderChatParams,
): Promise<ReadableStream<Uint8Array>> {
  const cfg = openAICompatibleConfig(p.provider);
  const key = requireKey(cfg);

  const res = await fetch(cfg.chatUrl, {
    method: "POST",
    headers: {
      ...cfg.headers,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: p.model,
      messages: [{ role: "system", content: p.system }, ...p.messages],
      ...completionBudget(p.provider, p.model, p.maxTokens ?? STREAM_DEFAULT_MAX_TOKENS),
      stream: true,
      ...(STREAM_USAGE_ON_REQUEST.has(p.provider) ? { stream_options: { include_usage: true } } : {}),
    }),
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => "");
    console.error(`${cfg.label} API error:`, res.status, providerErrorSummary(errText));
    throw new ProviderError(res.status || 500, `${cfg.label} request failed`);
  }

  // Body is already in the OpenAI SSE shape — pass through.
  return res.body;
}

// ── Anthropic (Claude) ───────────────────────────────────────────────────────

async function streamAnthropic(p: ProviderChatParams): Promise<ReadableStream<Uint8Array>> {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new ProviderError(500, "ANTHROPIC_API_KEY is not configured");

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: p.model,
      max_tokens: p.maxTokens ?? STREAM_DEFAULT_MAX_TOKENS,
      // Anthropic takes the system prompt as a top-level field, not a message.
      system: p.system,
      messages: p.messages,
      stream: true,
    }),
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => "");
    console.error("Anthropic API error:", res.status, providerErrorSummary(errText));
    throw new ProviderError(res.status || 500, "Anthropic request failed");
  }

  return transformAnthropicToOpenAI(res.body);
}

/**
 * Convert an Anthropic Messages SSE stream into OpenAI-shaped SSE chunks.
 * Anthropic emits `content_block_delta` events with `delta.text`; we re-emit
 * each as an OpenAI `choices[].delta.content` chunk, then a final `[DONE]`.
 */
function transformAnthropicToOpenAI(
  src: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const reader = src.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
        return;
      }

      buffer += decoder.decode(value, { stream: true });

      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        let line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (!line.startsWith("data:")) continue;

        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        try {
          const evt = JSON.parse(payload);
          if (evt.type === "content_block_delta" && evt.delta?.type === "text_delta") {
            const chunk = { choices: [{ delta: { content: evt.delta.text } }] };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          }
        } catch {
          // Partial JSON across chunk boundary — wait for the rest.
          buffer = line + "\n" + buffer;
          break;
        }
      }
    },
    cancel() {
      reader.cancel();
    },
  });
}

// ── Structured (non-streaming) completions ──────────────────────────────────
//
// Forces the model to return an object matching `schema` via tool/function
// calling. Supports an optional image (vision). Works for OpenAI and Anthropic
// and returns the parsed object.

export interface StructuredParams {
  provider: AIProvider;
  model: string;
  system: string;
  userText: string;
  /** Optional image: a `data:<mime>;base64,…` URL or an https URL. */
  image?: string;
  /**
   * Optional PDF, as `data:application/pdf;base64,…`. OpenAI reads it as a
   * `file` part — the text and an image of every page, so a scan with no text
   * layer is read like a photograph. Gemini takes it as inline data. Any other
   * provider refuses it, and a chain moves on to one that can.
   */
  pdf?: string;
  /**
   * More pages after `image`, for a document shown as pictures. OpenAI-compatible
   * providers only: Gemini and Anthropic take one image here, refuse these, and a
   * chain moves on to a provider that can.
   */
  extraImages?: string[];
  /** JSON Schema for the result object. */
  schema: Record<string, unknown>;
  /** Tool/function name the model must call. */
  toolName: string;
  maxTokens?: number;
  /** Set by the fallback loop so metering can group a chain's attempts. Callers leave it out. */
  meter?: MeterContext;
  /** The VX hold this call bills against (vx/meteredRequest.ts). Absent: shadow metering only. */
  reservationId?: string;
}

export async function structuredCompletion(p: StructuredParams): Promise<unknown> {
  return (await structuredCompletionDetailed(p)).result;
}

type StructuredOutcome = { result: unknown; usage?: AttemptUsage; metered?: NormalizedUsage; resolvedModel?: string };

/**
 * The structured result, plus the provider's token usage where it reports one.
 * Every call — direct or one attempt of a chain — is reported to the usage
 * sink here, once: what it used, or that it failed.
 */
async function structuredCompletionDetailed(p: StructuredParams): Promise<StructuredOutcome> {
  refuseUnroutable(p, p.image || p.pdf ? "vision" : "chat");
  const base = {
    operation: "structured", provider: p.provider, model: p.model, ...(p.meter ?? {}),
    ...(p.reservationId ? { reservation_id: p.reservationId } : {}),
  } as const;
  try {
    const out = await structuredCompletionOnce(p);
    const usage = out.metered ?? out.usage;
    emitUsage({
      ...base,
      outcome: "ok",
      ...(out.resolvedModel ? { resolved_model: out.resolvedModel } : {}),
      ...(hasUsage(usage) ? { usage, usage_source: "reported" } : { usage_source: "missing" }),
    });
    return out;
  } catch (error) {
    // A refused or failed request: the provider billed nothing we can see.
    emitUsage({ ...base, outcome: "error", error_code: attemptErrorCode(error), usage_source: "missing" });
    throw error;
  }
}

async function structuredCompletionOnce(p: StructuredParams): Promise<StructuredOutcome> {
  if (p.extraImages?.length && (p.provider === "gemini" || p.provider === "anthropic")) {
    throw new ProviderError(400, `${p.provider} takes one image here`);
  }
  if (p.pdf && p.provider !== "openai" && p.provider !== "gemini") {
    throw new ProviderError(400, `${p.provider} does not read PDF files here`);
  }
  if (p.provider === "anthropic") return { result: await structuredAnthropic(p) };
  if (p.provider === "gemini") {
    const { data, usageMetadata, modelVersion } = await geminiStructuredCompletion({
      model: p.model,
      system: p.system,
      userText: p.userText,
      // Gemini takes a PDF as inline data, exactly as it takes an image.
      image: p.pdf ?? p.image,
      schema: p.schema,
      maxTokens: p.maxTokens,
    }).catch(asProviderError);
    return { result: data, metered: geminiUsage(usageMetadata), resolvedModel: modelIdOf(modelVersion) };
  }
  return structuredOpenAICompatible(p);
}

/** Try providers in order until one returns a valid structured result. */
export async function structuredCompletionWithFallback(
  params: Omit<StructuredParams, "provider" | "model"> & { targets: ProviderTarget[] } & AnswerExpectation,
): Promise<ProviderResult<unknown>> {
  if (params.targets.length === 0) throw new ProviderError(500, "No AI providers configured");

  const kind: AttemptKind = params.image || params.pdf ? "vision" : "chat";
  const chainId = crypto.randomUUID();
  let lastError: unknown;
  await registryReady();
  for (const [index, target] of orderTargets(params.targets, kind, "structured").entries()) {
    const start = Date.now();
    const base = { kind, mode: "structured", provider: target.provider, model: target.model, attempt: index + 1 } as const;
    try {
      const { result, usage } = await withAttemptTimeout(
        structuredCompletionDetailed({ ...params, ...target, meter: { chain_id: chainId, attempt: index + 1 } }),
        params.attemptTimeoutMs ?? STRUCTURED_ATTEMPT_TIMEOUT_MS,
      );
      // A result missing a field the schema requires is not a result: the
      // caller would render a plan with no title, or no sections. Recorded as
      // invalid_response (a content failure: no cooldown), and the chain moves on.
      if (lacksRequired(result, params.schema)) {
        noteOutcome(target, "invalid_response");
        reportAttempt({ ...base, success: false, ms: elapsedMs(start), error: "invalid_response", ...(usage ? { usage } : {}) });
        lastError = new ProviderError(502, "The answer was missing required fields");
        console.warn(`[ai-provider] ${target.provider}/${target.model} answered without a required field; trying fallback`);
        continue;
      }
      if (params.expectScript && !answerIsInScript(textOf(result), params.expectScript)) {
        noteOutcome(target, "wrong_language");
        reportAttempt({ ...base, success: false, ms: elapsedMs(start), error: "wrong_language", ...(usage ? { usage } : {}) });
        lastError = new ProviderError(502, "The answer was not in the requested language");
        console.warn(`[ai-provider] ${target.provider}/${target.model} answered in the wrong language; trying fallback`);
        continue;
      }
      noteOutcome(target, undefined);
      const ms = elapsedMs(start);
      reportAttempt({ ...base, success: true, ms, ...(usage ? { usage } : {}) });
      console.info(routeLogLine(kind, "structured", target, index + 1, ms));
      return { ...target, result };
    } catch (error) {
      const code = attemptErrorCode(error);
      noteOutcome(target, code);
      reportAttempt({ ...base, success: false, ms: elapsedMs(start), error: code });
      lastError = error;
      console.warn(`[ai-provider] ${target.provider}/${target.model} structured request failed; trying fallback`);
    }
  }

  if (lastError instanceof ProviderError) throw lastError;
  // Nothing tried at all: every target was excluded or parked. A controlled
  // "unavailable", not a failure of a provider that was never called.
  if (lastError === undefined) throw new ProviderError(503, "No AI provider is available right now");
  throw new ProviderError(500, "All AI providers failed");
}

async function structuredOpenAICompatible(p: StructuredParams): Promise<StructuredOutcome> {
  const cfg = openAICompatibleConfig(p.provider);
  const key = requireKey(cfg);

  const content: Array<Record<string, unknown>> = [{ type: "text", text: p.userText }];
  if (p.image) {
    content.push({ type: "image_url", image_url: { url: p.image, detail: "high" } });
  }
  for (const extra of p.extraImages ?? []) {
    content.push({ type: "image_url", image_url: { url: extra, detail: "high" } });
  }
  if (p.pdf) {
    // OpenAI's own file part: it extracts the text and renders every page, so
    // a scan with no text layer still reads. Groq and Mistral have no such part.
    if (p.provider !== "openai") throw new ProviderError(400, `${cfg.label} does not read PDF files here`);
    content.push({ type: "file", file: { filename: "document.pdf", file_data: p.pdf } });
  }

  const res = await fetch(cfg.chatUrl, {
    method: "POST",
    headers: { ...cfg.headers, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: p.model,
      messages: [
        { role: "system", content: p.system },
        { role: "user", content },
      ],
      tools: [{
        type: "function",
        function: { name: p.toolName, description: "Structured result", parameters: p.schema },
      }],
      tool_choice: { type: "function", function: { name: p.toolName } },
      ...completionBudget(p.provider, p.model, p.maxTokens ?? 1500),
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.error(`${cfg.label} structured error:`, res.status, providerErrorSummary(errText));
    throw new ProviderError(res.status || 500, `${cfg.label} request failed`);
  }

  const data = await res.json();
  const args = data.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
  if (!args) throw new ProviderError(500, "No structured response from AI");
  return { result: JSON.parse(args), usage: usageOf(data), resolvedModel: modelIdOf(data?.model) };
}

async function structuredAnthropic(p: StructuredParams): Promise<unknown> {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new ProviderError(500, "ANTHROPIC_API_KEY is not configured");

  const content: Array<Record<string, unknown>> = [];
  if (p.image) content.push(anthropicImageBlock(p.image));
  content.push({ type: "text", text: p.userText });

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: p.model,
      max_tokens: p.maxTokens ?? 1500,
      system: p.system,
      messages: [{ role: "user", content }],
      tools: [{ name: p.toolName, description: "Structured result", input_schema: p.schema }],
      tool_choice: { type: "tool", name: p.toolName },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.error("Anthropic structured error:", res.status, providerErrorSummary(errText));
    throw new ProviderError(res.status || 500, "Anthropic request failed");
  }

  const data = await res.json();
  const block = Array.isArray(data.content)
    ? data.content.find((b: { type?: string }) => b.type === "tool_use")
    : null;
  if (!block?.input) throw new ProviderError(500, "No structured response from AI");
  return block.input;
}

/** Build an Anthropic image content block from a data URL or https URL. */
function anthropicImageBlock(image: string): Record<string, unknown> {
  const m = image.match(/^data:(.+?);base64,(.*)$/s);
  if (m) {
    return { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } };
  }
  return { type: "image", source: { type: "url", url: image } };
}

// ── Embeddings (for RAG / semantic search) ──────────────────────────────────
//
// Embeddings always use OpenAI's text-embedding-3-small (1536 dims) regardless
// of chat provider. This is deliberate and NOT a provider that can be swapped
// for a cheaper one in isolation: every stored vector column is `vector(1536)`,
// so a model with a different dimensionality (mistral-embed is 1024) requires a
// migration plus a re-embed of all existing content before it can be used.

export const EMBEDDING_MODEL = "text-embedding-3-small";
export const EMBEDDING_DIM = 1536;

/** Create embeddings for one or more input strings. Returns one vector each. */
export async function createEmbedding(input: string[], options: { reservationId?: string } = {}): Promise<number[][]> {
  const key = Deno.env.get("OPENAI_API_KEY");
  if (!key) throw new ProviderError(500, "OPENAI_API_KEY is not configured");
  if (input.length === 0) return [];

  const base = {
    operation: "embedding", provider: "openai", model: EMBEDDING_MODEL,
    ...(options.reservationId ? { reservation_id: options.reservationId } : {}),
  } as const;
  const res = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: EMBEDDING_MODEL, input }),
  }).catch((error) => {
    emitUsage({ ...base, outcome: "error", error_code: attemptErrorCode(error), usage_source: "missing" });
    throw error;
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.error("OpenAI embeddings error:", res.status, providerErrorSummary(errText));
    const error = new ProviderError(res.status || 500, "Embedding request failed");
    emitUsage({ ...base, outcome: "error", error_code: attemptErrorCode(error), usage_source: "missing" });
    throw error;
  }

  const data = await res.json();
  const usage = embeddingUsage(data);
  const resolved = modelIdOf(data?.model);
  emitUsage({
    ...base,
    outcome: "ok",
    ...(resolved ? { resolved_model: resolved } : {}),
    ...(usage ? { usage, usage_source: "reported" } : { usage_source: "missing" }),
  });
  return (data.data as Array<{ embedding: number[] }>).map((d) => d.embedding);
}
