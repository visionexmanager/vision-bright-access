/**
 * health-check — AI Media Studio system diagnostics
 *
 * Tests every component of the generation pipeline and returns
 * detailed status for each. No auth required (read-only diagnostics).
 *
 * Returns:
 *   { ok, timestamp, components: { [name]: { ok, status, detail, state? } } }
 */

import { overpassViaProcessor, probeProcessor, processorAvailable, reverseViaProcessor } from "../_shared/whatsappProcessor.ts";
import { PAUSED_MODELS } from "../_shared/aiProvider.ts";
import { PARKED_PROVIDERS } from "../_shared/providerState.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { installUsageMetering } from "../_shared/usageMeter.ts";

installUsageMetering("health-check");

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

/**
 * What a provider or model can do right now, for the lines that describe one.
 * `status` stays the four-colour summary the diagnostics page reads; `state`
 * says why, so a parked provider is never mistaken for a healthy one.
 */
type ProviderState =
  | "operational"
  | "degraded"
  | "unavailable"
  | "paused"
  | "missing_credentials"
  | "funding_limitation"
  | "model_failure"
  | "unverified"
  | "verified";

interface ComponentStatus {
  ok:     boolean;
  status: "ok" | "warning" | "error" | "missing" | "paused";
  detail: string;
  state?: ProviderState;
}

async function checkEnvVar(name: string): Promise<ComponentStatus> {
  const val = Deno.env.get(name);
  if (!val) {
    return {
      ok:     false,
      status: "missing",
      detail: `Environment variable ${name} is not set in Supabase Edge Function secrets.`,
    };
  }
  return { ok: true, status: "ok", detail: `${name} is configured.` };
}

/** Postgres `undefined_table` and the PostgREST schema-cache equivalent. */
const MISSING_TABLE_CODES = new Set(["42P01", "PGRST205"]);

/** A model's latest live route contract verdict (ai_model_checks), or null. Never throws. */
async function latestLiveCheck(
  db: ReturnType<typeof createClient>,
  provider: string,
  model: string,
): Promise<{ passed: boolean; at: string } | null> {
  try {
    const { data } = await db.from("ai_model_checks").select("passed, checked_at")
      .eq("provider", provider).eq("model_id", model)
      .order("checked_at", { ascending: false }).limit(1);
    const row = Array.isArray(data) ? data[0] as { passed?: unknown; checked_at?: unknown } | undefined : undefined;
    return row && typeof row.passed === "boolean" && typeof row.checked_at === "string" ? { passed: row.passed, at: row.checked_at } : null;
  } catch {
    return null;
  }
}

async function checkTable(db: ReturnType<typeof createClient>, tableName: string): Promise<ComponentStatus> {
  try {
    // `select("*").limit(0)` asks for every column but no rows: it proves the
    // table is reachable without naming a column and without reading any data.
    //
    // Naming a column here would be wrong, not merely wasteful. Tables keyed
    // by `user_id` (credit_wallets, trial_status) have no `id` column, so
    // probing for one returns Postgres 42703 `undefined_column`, whose message
    // also contains the words "does not exist" — which used to be reported as
    // a missing table, telling admins to run migrations that had already run.
    //
    // `head: true` would be the obvious alternative and is a trap: PostgREST
    // answers a HEAD on a missing table with a 404 and an empty body, and
    // postgrest-js turns an empty 404 body into a 204 with no error at all —
    // so a genuinely missing table would report as healthy.
    const { error } = await (db as any).from(tableName).select("*").limit(0);
    if (error) {
      // Match on the error code, never on message text.
      const detail = MISSING_TABLE_CODES.has(error.code)
        ? `Table '${tableName}' does not exist. Run Supabase migrations.`
        : `Table '${tableName}' error: ${error.message}`;
      return { ok: false, status: "error", detail };
    }
    return { ok: true, status: "ok", detail: `Table '${tableName}' is accessible.` };
  } catch (e) {
    return { ok: false, status: "error", detail: `Exception checking '${tableName}': ${e}` };
  }
}

// ── Keyless map services ─────────────────────────────────────────────────────
//
// One coordinate in a city everybody's index knows, and one question of each
// service: can this runtime reach you, and did you answer with a place in it?
// A `200` is not enough on its own — a free client-side endpoint called from a
// datacenter answers `200` with a body politely explaining that it will not be
// doing this, and no place name anywhere inside it.

/** A public square in Amman. Nobody's coordinate, and mapped by all three. */
const MAP_PROBE = { lat: 31.9539, lon: 35.9106 };

/** OSM's usage policy asks for an identifiable caller with a contact URL. */
const MAP_USER_AGENT = "VisionexHealthCheck/1.0 (+https://visionex.app; support@visionex.app)";

/**
 * The question a service answers, and therefore who covers for it.
 *
 * Services in the same group are alternatives, so one of them refusing is a
 * warning rather than an outage — reporting it as an error would make every
 * routine wobble at a free provider turn this page red, and a page that is red
 * for something nobody needs to act on stops being read. What matters is
 * reported per group below: whether the question can still be answered at all.
 */
type MapGroup = "reverse" | "nearby" | "weather";

/** What each group means to somebody who has just shared their location. */
const MAP_GROUP_MEANING: Record<MapGroup, string> = {
  reverse: "A shared WhatsApp pin can be turned into a place name",
  nearby:  "\"What's near me\" can list the places around a pin",
  weather: "The weather can be answered for a pin or a named place",
};

interface MapService {
  key: string;
  group: MapGroup;
  label: string;
  url: string;
  /** The place name inside the answer, or null if the answer named nowhere. */
  read: (body: unknown) => string | null;
  /** What the WhatsApp assistant loses when this one is down. */
  role: string;
}

const MAP_SERVICES: MapService[] = [
  {
    key:   "bigdatacloud",
    group: "reverse",
    label: "BigDataCloud",
    url:   `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${MAP_PROBE.lat}&longitude=${MAP_PROBE.lon}&localityLanguage=en`,
    read:  (b) => (b as { city?: string; countryName?: string })?.city
      ?? (b as { countryName?: string })?.countryName ?? null,
    role:  "first choice for naming a shared pin, localised in all twenty languages",
  },
  {
    key:   "nominatim",
    group: "reverse",
    label: "Nominatim (OpenStreetMap)",
    url:   `https://nominatim.openstreetmap.org/reverse?lat=${MAP_PROBE.lat}&lon=${MAP_PROBE.lon}&format=jsonv2&zoom=14&addressdetails=1&accept-language=en`,
    read:  (b) => {
      const address = (b as { address?: Record<string, string> })?.address;
      return address?.city ?? address?.town ?? address?.country ?? null;
    },
    role:  "second opinion for naming a pin, and the fallback for place search",
  },
  {
    key:   "photon",
    group: "reverse",
    label: "Photon (Komoot)",
    url:   `https://photon.komoot.io/reverse?lat=${MAP_PROBE.lat}&lon=${MAP_PROBE.lon}&lang=en`,
    read:  (b) => {
      const props = (b as { features?: Array<{ properties?: Record<string, string> }> })
        ?.features?.[0]?.properties;
      return props?.city ?? props?.country ?? null;
    },
    role:  "last resort for naming a pin, on a different operator's infrastructure",
  },
  {
    key:   "overpass",
    group: "nearby",
    label: "Overpass (OpenStreetMap)",
    url:   "https://overpass-api.de/api/interpreter?data=" + encodeURIComponent(
      `[out:json][timeout:10];nwr(around:1200,${MAP_PROBE.lat},${MAP_PROBE.lon})["amenity"]["name"];out center 3;`,
    ),
    read:  (b) => {
      const first = (b as { elements?: Array<{ tags?: Record<string, string> }> })?.elements?.[0];
      return first?.tags?.name ?? null;
    },
    role:  "\"what's near me\" — a volunteer cluster, and the one most likely to be busy",
  },
  {
    key:   "photon_nearby",
    group: "nearby",
    label: "Photon nearby (Komoot)",
    url:   `https://photon.komoot.io/reverse?lat=${MAP_PROBE.lat}&lon=${MAP_PROBE.lon}&radius=1.2&limit=5&lang=en&osm_tag=amenity`,
    read:  (b) => (b as { features?: Array<{ properties?: Record<string, string> }> })
      ?.features?.[0]?.properties?.name ?? null,
    role:  "\"what's near me\" when Overpass is busy, from a prebuilt index",
  },
  {
    key:   "open_meteo",
    group: "weather",
    label: "Open-Meteo",
    url:   `https://api.open-meteo.com/v1/forecast?latitude=${MAP_PROBE.lat}&longitude=${MAP_PROBE.lon}&current=temperature_2m`,
    read:  (b) => {
      const t = (b as { current?: { temperature_2m?: number } })?.current?.temperature_2m;
      return typeof t === "number" ? `${t}°C` : null;
    },
    role:  "the weather answer for a shared pin and for any place the sender names",
  },
];

/** The catalog nodes a sender reaches the map with, and what each one is. */
const LOCATION_FEATURES: Record<string, string> = {
  "services.where":   "where am I",
  "services.nearby":  "what's near me",
  "services.weather": "the weather",
  "services.place":   "send me the location of X",
};

/**
 * Whether the map features are switched on.
 *
 * `whatsapp_features` holds `{ disabled: [...] }`, and a node named there makes
 * the webhook skip its branch without a word. A missing row means nothing is
 * disabled, which is the healthy default and not an error.
 */
async function checkLocationFeatures(
  db: ReturnType<typeof createClient>,
): Promise<ComponentStatus> {
  try {
    const { data, error } = await (db as any)
      .from("site_settings").select("value").eq("key", "whatsapp_features").maybeSingle();
    if (error) {
      return {
        ok:     false,
        status: "error",
        detail: `Could not read whatsapp_features (${error.code}). The webhook refuses every ` +
          "feature it cannot vouch for, so this also means the map features are off.",
      };
    }

    const listed = (data?.value as { disabled?: unknown })?.disabled;
    const disabled = Array.isArray(listed) ? listed.filter((id) => typeof id === "string") : [];
    const off = Object.keys(LOCATION_FEATURES).filter((id) => disabled.includes(id));
    if (off.length === 0) {
      return { ok: true, status: "ok", detail: "All four WhatsApp map features are enabled." };
    }
    return {
      ok:     false,
      status: "warning",
      detail: `Disabled in site_settings.whatsapp_features: ${
        off.map((id) => `${id} (${LOCATION_FEATURES[id]})`).join(", ")
      }. The webhook skips these branches, so the sender gets no answer at all.`,
    };
  } catch (e) {
    return { ok: false, status: "error", detail: `Exception reading whatsapp_features: ${e}` };
  }
}

/** Whether anything else answers this service's question. */
function hasBackup(service: MapService): boolean {
  return MAP_SERVICES.filter((other) => other.group === service.group).length > 1;
}

async function probeMapService(service: MapService): Promise<ComponentStatus> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6_000);
  try {
    const response = await fetch(service.url, {
      signal:  controller.signal,
      headers: { "User-Agent": MAP_USER_AGENT, Accept: "application/json" },
    });
    const severity = hasBackup(service) ? "warning" as const : "error" as const;
    if (!response.ok) {
      return {
        ok:     false,
        status: severity,
        detail: `${service.label} responded ${response.status} — ${service.role} is unavailable.`,
      };
    }
    const named = service.read(await response.json());
    if (!named) {
      return {
        ok:     false,
        status: severity,
        detail: `${service.label} answered 200 but named nothing — ${service.role} is unavailable. ` +
          "A free client-side endpoint refusing datacenter traffic looks exactly like this.",
      };
    }
    return { ok: true, status: "ok", detail: `${service.label} reachable and answering ("${named}").` };
  } catch (e) {
    const reason = e instanceof Error && e.name === "AbortError" ? "timed out" : "was unreachable";
    return {
      ok:     false,
      status: hasBackup(service) ? "warning" : "error",
      detail: `${service.label} ${reason} — ${service.role} is unavailable.`,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ── Live provider probes ─────────────────────────────────────────────────────
//
// checkOpenAI() below lists models. That proves the key exists and is not
// revoked — and nothing else. A key with a zero balance lists models happily
// and fails every generation with 429 `insufficient_quota`, which is exactly
// what happened in production: this endpoint reported `openai -> ok` while all
// 23 OpenAI-backed functions were dead. A check that cannot fail when the thing
// it checks is broken is worse than no check, because it is trusted.
//
// So: generate one token, for real, and report what the API says.
//
// Admin-only, because it costs money and this endpoint is public and
// unauthenticated. Anonymous callers keep the free listing check; letting them
// trigger paid calls would turn a diagnostics URL into a way to drain the
// budget.

interface ProbeTarget {
  /** Must match the model the platform actually calls, or the probe proves nothing. */
  model: string;
  envKey: string;
  url: string;
  headers: (key: string) => Record<string, string>;
  body: (model: string) => unknown;
}

const LIVE_PROBES: Record<string, ProbeTarget> = {
  openai: {
    model: "gpt-4o-mini",
    envKey: "OPENAI_API_KEY",
    url: "https://api.openai.com/v1/chat/completions",
    headers: (key) => ({ Authorization: `Bearer ${key}`, "Content-Type": "application/json" }),
    body: (model) => ({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 1 }),
  },
  groq: {
    model: "openai/gpt-oss-20b",
    envKey: "GROQ_API_KEY",
    url: "https://api.groq.com/openai/v1/chat/completions",
    headers: (key) => ({ Authorization: `Bearer ${key}`, "Content-Type": "application/json" }),
    body: (model) => ({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 1 }),
  },
  mistral: {
    model: "ministral-14b-latest",
    envKey: "MISTRAL_API_KEY",
    url: "https://api.mistral.ai/v1/chat/completions",
    headers: (key) => ({ Authorization: `Bearer ${key}`, "Content-Type": "application/json" }),
    body: (model) => ({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 1 }),
  },
  gemini: {
    // The Gemini model the chains can actually reach. gemini-flash-latest is
    // parked (PAUSED_MODELS in aiProvider.ts) and is listed as paused rather
    // than probed: probing a model known to be refusing only spends a request
    // to learn that again.
    model: "gemini-flash-lite-latest",
    envKey: "GEMINI_API_KEY",
    url: "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
    headers: (key) => ({ "x-goog-api-key": key, "Content-Type": "application/json" }),
    body: () => ({
      contents: [{ role: "user", parts: [{ text: "ping" }] }],
      generationConfig: { maxOutputTokens: 1 },
    }),
  },
};

/**
 * Distinguish "out of money" from "too many requests". Both arrive as 429 and
 * they need opposite responses: one needs a payment, the other needs patience.
 */
function classifyProviderFailure(status: number, body: string): ComponentStatus | null {
  const lower = body.toLowerCase();

  if (lower.includes("insufficient_quota") || lower.includes("no credits remaining")) {
    return { ok: false, status: "error", state: "funding_limitation", detail: "Out of credit — the key is valid but every generation is refused. Add credit or enable billing." };
  }
  if (status === 429) {
    return { ok: false, status: "warning", state: "degraded", detail: "Rate limited or over quota. Key works; requests are being throttled." };
  }
  if (status === 401 || status === 403) {
    return { ok: false, status: "error", state: "unavailable", detail: "Key is invalid, revoked, or lacks permission for this model." };
  }
  if (status === 404) {
    return { ok: false, status: "error", state: "model_failure", detail: "Model not available to this key. The configured model id is stale — update it." };
  }
  return null;
}

/** One real generation, capped at a single output token. */
async function probeGeneration(provider: string): Promise<ComponentStatus> {
  const target = LIVE_PROBES[provider];
  const apiKey = Deno.env.get(target.envKey);
  if (!apiKey) {
    return { ok: false, status: "missing", state: "missing_credentials", detail: `${target.envKey} not configured.` };
  }

  try {
    const res = await fetch(target.url.replace("{model}", target.model), {
      method: "POST",
      headers: target.headers(apiKey),
      body: JSON.stringify(target.body(target.model)),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const classified = classifyProviderFailure(res.status, body);
      if (classified) {
        return { ...classified, detail: `${provider} (${target.model}): ${classified.detail}` };
      }
      return { ok: false, status: "error", state: "unavailable", detail: `${provider} (${target.model}) returned HTTP ${res.status}.` };
    }

    return { ok: true, status: "ok", state: "operational", detail: `${provider} (${target.model}) generated successfully.` };
  } catch (e) {
    return { ok: false, status: "error", detail: `Cannot reach ${provider}: ${e}` };
  }
}

async function checkOpenAI(): Promise<ComponentStatus> {
  const apiKey = Deno.env.get("OPENAI_API_KEY");
  if (!apiKey) {
    return {
      ok:     false,
      status: "missing",
      detail: "OPENAI_API_KEY not configured. Speech generation and image generation will fail.",
    };
  }
  try {
    // Free listing call: proves the key exists, is not revoked, and the API is
    // reachable. It does NOT prove generation works — a key with no balance
    // lists models and then refuses every completion. That gap is covered by
    // the admin-only probe_generation() above; this check must not be read as
    // "OpenAI is working".
    const res = await fetch("https://api.openai.com/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (res.status === 401) {
      return {
        ok:     false,
        status: "error",
        detail: "OPENAI_API_KEY is invalid or revoked. Update the secret in Supabase dashboard.",
      };
    }
    if (res.status === 429) {
      return {
        ok:     false,
        status: "warning",
        detail: "OpenAI rate limited. Key is valid but requests are being throttled.",
      };
    }
    if (!res.ok) {
      return {
        ok:     false,
        status: "error",
        detail: `OpenAI returned HTTP ${res.status}. Check API status at status.openai.com.`,
      };
    }
    const data = await res.json();
    const hasTts  = (data.data ?? []).some((m: Record<string, string>) => m.id?.startsWith("tts"));
    // gpt-image-1 is what image generation and the image tools use; DALL·E is
    // retired on this key, and reporting it as missing read like a fault.
    const hasImage = (data.data ?? []).some((m: Record<string, string>) => m.id === "gpt-image-1");
    return {
      ok:     true,
      status: "ok",
      detail: `OpenAI key valid and API reachable (generation not verified here). TTS models: ${hasTts ? "✓" : "✗"}, gpt-image-1: ${hasImage ? "✓" : "✗"}`,
    };
  } catch (e) {
    return { ok: false, status: "error", detail: `Cannot reach api.openai.com: ${e}` };
  }
}

/**
 * Groq's key, the same free-listing check `checkOpenAI` runs — proves the key
 * exists, is not revoked, and the API is reachable, never that a real
 * transcription or completion will succeed. Groq now backs the shared STT
 * seam's first attempt (`_shared/voice/stt.ts`, used by WhatsApp voice notes
 * and `speech-transcribe`) as well as WhatsApp's classify/summary chat calls,
 * so a silently dead key here would degrade both quietly rather than failing
 * loudly at whichever caller happened to need it next.
 */
async function checkGroq(): Promise<ComponentStatus> {
  const apiKey = Deno.env.get("GROQ_API_KEY");
  if (!apiKey) {
    return {
      ok:     false,
      status: "missing",
      detail: "GROQ_API_KEY not configured. WhatsApp classification/summary and the Groq-first speech-to-text chain will fall back to OpenAI on every call.",
    };
  }
  try {
    const res = await fetch("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (res.status === 401) {
      return {
        ok:     false,
        status: "error",
        detail: "GROQ_API_KEY is invalid or revoked. Update the secret in Supabase dashboard.",
      };
    }
    if (res.status === 429) {
      return {
        ok:     false,
        status: "warning",
        detail: "Groq rate limited. Key is valid but requests are being throttled.",
      };
    }
    if (!res.ok) {
      return {
        ok:     false,
        status: "error",
        detail: `Groq returned HTTP ${res.status}. Check API status at groqstatus.com.`,
      };
    }
    return { ok: true, status: "ok", detail: "Groq key valid and API reachable (generation not verified here)." };
  } catch (e) {
    return { ok: false, status: "error", detail: `Cannot reach api.groq.com: ${e}` };
  }
}

async function checkLuma(): Promise<ComponentStatus> {
  const apiKey = Deno.env.get("LUMA_API_KEY");
  if (!apiKey) {
    // Luma is the only video provider since OpenAI removed Sora and its
    // Videos API on 2026-09-24, so without this key no video can be made.
    return {
      ok:     false,
      status: "missing",
      state:  "missing_credentials",
      detail: "LUMA_API_KEY not configured. Video generation (Video Studio and the owner's /video) is unavailable — OpenAI Sora was retired on 2026-09-24.",
    };
  }
  try {
    const res = await fetch("https://api.lumalabs.ai/dream-machine/v1/generations?limit=1", {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ok:     false,
        status: "error",
        detail: "LUMA_API_KEY is invalid or revoked. Video generation is unavailable.",
      };
    }
    if (!res.ok) {
      return {
        ok:     false,
        status: "warning",
        detail: `Luma returned HTTP ${res.status}. Key may be valid but API is degraded.`,
      };
    }
    return { ok: true, status: "ok", detail: "Luma Dream Machine API connected and key is valid." };
  } catch (e) {
    return { ok: false, status: "error", detail: `Cannot reach api.lumalabs.ai: ${e}` };
  }
}

async function checkElevenLabs(): Promise<ComponentStatus> {
  const apiKey = Deno.env.get("ELEVENLABS_API_KEY");
  if (!apiKey) {
    // Optional since 2026-09-25: voice-studio clones with Mistral (Voxtral)
    // when this key is absent, so only the absence of both is an outage.
    // Not "ok": ElevenLabs itself is parked (no credential), even though the
    // service it backed is covered.
    const hasMistral = !!Deno.env.get("MISTRAL_API_KEY");
    return {
      ok:     hasMistral,
      status: hasMistral ? "paused" : "warning",
      state:  "missing_credentials",
      detail: hasMistral
        ? "ELEVENLABS_API_KEY not configured. Voice cloning runs on Mistral Voxtral (MISTRAL_API_KEY)."
        : "Neither ELEVENLABS_API_KEY nor MISTRAL_API_KEY is configured. Voice cloning is unavailable.",
    };
  }
  try {
    const res = await fetch("https://api.elevenlabs.io/v1/user", {
      headers: { "xi-api-key": apiKey },
    });
    if (res.status === 401) {
      return {
        ok:     false,
        status: "error",
        detail: "ELEVENLABS_API_KEY is invalid. Voice cloning is unavailable until the key is replaced.",
      };
    }
    if (!res.ok) {
      return {
        ok:     false,
        status: "warning",
        detail: `ElevenLabs returned HTTP ${res.status}.`,
      };
    }
    const data = await res.json();
    const tier = data?.subscription?.tier ?? "unknown";
    return {
      ok:     true,
      status: "ok",
      detail: `ElevenLabs connected. Subscription tier: ${tier}.`,
    };
  } catch (e) {
    return { ok: false, status: "error", detail: `Cannot reach api.elevenlabs.io: ${e}` };
  }
}

/**
 * Every third-party secret the platform depends on, and what stops working
 * without it. Presence only — a value is never read, logged or returned.
 *
 * This inventory is admin-gated: anonymous callers get exactly the response
 * they got before, because "which integrations exist" is reconnaissance we
 * have no reason to publish.
 */
const PLATFORM_SECRETS: { name: string; impact: string }[] = [
  { name: "OPENAI_API_KEY",       impact: "Nearly every AI surface: chat, OCR, speech, images, text tools, Text-to-Video (Sora), Academy, Library and Kids assistants." },
  { name: "ANTHROPIC_API_KEY",    impact: "Any assistant configured with provider 'anthropic'. Those return 500 without it; OpenAI-backed assistants are unaffected." },
  { name: "GEMINI_API_KEY",       impact: "Opt-in Gemini assistants. Kept out of automatic routing until billing and model access pass a live generation probe." },
  { name: "GROQ_API_KEY",         impact: "Low-cost text fallback for Career Center assistants when OpenAI is unavailable." },
  { name: "MISTRAL_API_KEY",      impact: "Voice cloning (Voxtral) when ELEVENLABS_API_KEY is unset, and a low-cost text fallback for assistants." },
  { name: "ELEVENLABS_API_KEY",   impact: "Optional. ElevenLabs voice cloning and speech voices; without it voice cloning runs on Mistral." },
  { name: "LUMA_API_KEY",         impact: "The video provider (Luma Ray 2). Without it no video can be generated — OpenAI Sora was retired on 2026-09-24." },
  { name: "REPLICATE_API_TOKEN",  impact: "Image Tools (image-tools-generate): upscale, background removal, variations." },
  { name: "STRIPE_SECRET_KEY",    impact: "Bazaar checkout, Library checkout and Career billing." },
  { name: "STRIPE_WEBHOOK_SECRET", impact: "Bazaar payment confirmation. Orders stay unconfirmed without it." },
  { name: "STRIPE_WEBHOOK_SECRET_LIBRARY", impact: "Library purchase confirmation." },
  { name: "CAREER_STRIPE_WEBHOOK_SECRET",  impact: "Career Center subscription confirmation." },
  { name: "PAYPAL_CLIENT_ID",     impact: "Library PayPal checkout." },
  { name: "PAYPAL_CLIENT_SECRET", impact: "Library PayPal checkout." },
  { name: "PAYPAL_WEBHOOK_ID",    impact: "Library PayPal payment confirmation." },
  { name: "COINBASE_COMMERCE_API_KEY",      impact: "Library crypto checkout." },
  { name: "COINBASE_COMMERCE_WEBHOOK_SECRET", impact: "Library crypto payment confirmation." },
  { name: "RESEND_API_KEY",       impact: "All outbound email: contact form, seller notifications, newsletters, VX coin review." },
  { name: "RESEND_FROM",          impact: "Sender address for outbound email." },
  { name: "LIVEKIT_API_KEY",      impact: "Live voice rooms." },
  { name: "LIVEKIT_API_SECRET",   impact: "Live voice rooms." },
  { name: "LIVEKIT_URL",          impact: "Live voice rooms." },
  // WhatsApp Cloud API. The inventory previously listed only the two names the
  // Bazaar path read, so the four the webhook depends on could be missing in
  // production without any admin surface saying so — which is exactly what had
  // happened. All of them are listed now, and WHATSAPP_ACCESS_TOKEN is gone:
  // it was a second name for WHATSAPP_TOKEN and both send paths now read the
  // canonical one.
  { name: "WHATSAPP_TOKEN",           impact: "Sending any WhatsApp message: assistant replies and Bazaar seller notifications." },
  { name: "WHATSAPP_PHONE_NUMBER_ID", impact: "Sending any WhatsApp message. The Cloud API phone number id, not the phone number." },
  { name: "WHATSAPP_APP_SECRET",      impact: "Verifying X-Hub-Signature-256. Without it the webhook refuses every delivery with 503." },
  { name: "WHATSAPP_VERIFY_TOKEN",    impact: "Meta's one-time callback handshake. Without it the callback URL cannot be registered." },
  // The Messenger/Instagram counterpart. A separate secret on purpose: the two
  // inboxes are isolated, so rotating one cannot disturb the live WhatsApp
  // subscription.
  { name: "INSTAGRAM_WEBHOOK_VERIFY_TOKEN", impact: "Messenger and Instagram Direct webhook handshake. Without it those callback URLs cannot be registered." },
  { name: "FACEBOOK_MESSENGER_WEBHOOK_VERIFY_TOKEN", impact: "Facebook Messenger webhook handshake. Without it the Messenger callback URL cannot be registered." },
  { name: "FACEBOOK_PAGE_ACCESS_TOKEN", impact: "Sending Facebook Messenger replies as the Visionex Page. Without it, and without a stored OAuth grant, messages are recorded and never answered." },
  { name: "INSTAGRAM_ACCESS_TOKEN", impact: "Sending Instagram Direct replies for the Visionex-owned account. Without it, and without a stored OAuth grant, messages are recorded and never answered." },
  { name: "INSTAGRAM_APP_SECRET", impact: "Verifies X-Hub-Signature-256 on Instagram Direct deliveries. The Instagram app has its own secret, separate from META_APP_SECRET." },
  { name: "META_APP_ID",              impact: "Facebook and Instagram OAuth. Connections cannot be started without it." },
  { name: "META_APP_SECRET",          impact: "Facebook and Instagram OAuth token exchange." },
  // The rest of the social publishing credentials. They were missing from this
  // inventory, and the omission mattered more than the others on this list:
  // SOCIAL_TOKEN_ENCRYPTION_KEY is the one variable whose absence stops every
  // connection from being storable at all, and the only place that said so was
  // the connections screen itself — so the admin dashboard reported a healthy
  // system while the feature could not work, which is the exact reading this
  // inventory exists to prevent.
  //
  // THREADS_* are listed even though Threads is not configured yet: an
  // inventory of what the platform needs is more useful than an inventory of
  // what it happens to have, and "missing" is the correct, actionable answer.
  { name: "SOCIAL_TOKEN_ENCRYPTION_KEY", impact: "Encrypts every stored social token. Without it no account can be connected and nothing can publish." },
  { name: "SOCIAL_OAUTH_STATE_SECRET",   impact: "Seals the OAuth state. Optional — falls back to SOCIAL_TOKEN_ENCRYPTION_KEY, so 'missing' here is a hardening gap, not an outage." },
  { name: "THREADS_APP_ID",              impact: "Threads only. A separate Meta app from META_APP_ID, which does not work in its place." },
  { name: "THREADS_APP_SECRET",          impact: "Threads OAuth token exchange and long-lived token renewal." },
  { name: "CRON_SECRET",          impact: "Scheduled jobs: news generation, trial billing, library background jobs, social publishing." },
  { name: "LIBRARY_CERTIFICATE_SIGNING_SECRET", impact: "Signing Library completion certificates." },
  { name: "KIDS_CERTIFICATE_SIGNING_SECRET",    impact: "Signing VisionKids certificates." },
  { name: "SITE_URL",             impact: "Checkout return URLs. Redirects break without it." },
  { name: "ALLOWED_ORIGINS",      impact: "CORS allow-list for the LiveKit token endpoint." },
];

interface RegistryRow {
  slug: string;
  name: string;
  status: string;
  api_key_ref: string | null;
  config: Record<string, unknown> | null;
}

/** True only for a caller presenting a valid JWT whose user has the admin role. */
async function callerIsAdmin(
  req: Request,
  supabaseUrl: string,
  anonKey: string,
  serviceKey: string,
): Promise<boolean> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader || !supabaseUrl || !anonKey || !serviceKey) return false;

  // An anon-key bearer token is not a user session — ignore it.
  if (authHeader === `Bearer ${anonKey}`) return false;

  try {
    const asUser = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error } = await asUser.auth.getUser();
    if (error || !user) return false;

    const svc = createClient(supabaseUrl, serviceKey);
    const { data, error: roleErr } = await (svc as any).rpc("has_role", {
      _user_id: user.id,
      _role:    "admin",
    });
    return !roleErr && data === true;
  } catch {
    return false;
  }
}

async function checkStorage(db: ReturnType<typeof createClient>, bucketId: string): Promise<ComponentStatus> {
  try {
    const { data, error } = await (db as any).storage.from(bucketId).list("", { limit: 1 });
    if (error) {
      return {
        ok:     false,
        status: "error",
        detail: `Storage bucket '${bucketId}': ${error.message}. Run migrations to create buckets.`,
      };
    }
    return { ok: true, status: "ok", detail: `Storage bucket '${bucketId}' is accessible.` };
  } catch (e) {
    return { ok: false, status: "error", detail: `Storage check failed: ${e}` };
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey     = Deno.env.get("SUPABASE_ANON_KEY");

  const results: Record<string, ComponentStatus> = {};

  // ── Supabase environment ──────────────────────────────────────────────────────

  results.supabase_url = {
    ok:     !!supabaseUrl,
    status: supabaseUrl ? "ok" : "missing",
    detail: supabaseUrl ? `SUPABASE_URL configured.` : "SUPABASE_URL is not set in edge function environment.",
  };

  results.supabase_service_key = {
    ok:     !!serviceKey,
    status: serviceKey ? "ok" : "missing",
    detail: serviceKey ? "SUPABASE_SERVICE_ROLE_KEY configured." : "SUPABASE_SERVICE_ROLE_KEY is not set.",
  };

  results.supabase_anon_key = {
    ok:     !!anonKey,
    status: anonKey ? "ok" : "missing",
    detail: anonKey ? "SUPABASE_ANON_KEY configured." : "SUPABASE_ANON_KEY is not set.",
  };

  // ── AI Provider API keys ──────────────────────────────────────────────────────

  results.openai = await checkOpenAI();
  results.groq   = await checkGroq();
  results.luma   = await checkLuma();
  results.elevenlabs = await checkElevenLabs();

  // ── Database tables ───────────────────────────────────────────────────────────

  if (supabaseUrl && serviceKey) {
    const db = createClient(supabaseUrl, serviceKey) as ReturnType<typeof createClient>;

    const tables = [
      "ams_voices",
      "ams_speech_jobs",
      "ams_assets",
      "ams_projects",
      "vx_video_jobs",
      "vs_voice_profiles",
      "vs_training_jobs",
      "credit_wallets",
      "trial_status",
      "billing_plans",
      "ph_providers",
    ];

    for (const table of tables) {
      results[`db_${table}`] = await checkTable(db, table);
    }

    // ── Are the location features actually switched on? ─────────────────────────
    //
    // The other way "near me" can go quiet, and the one no provider probe would
    // ever show: `site_settings.whatsapp_features` can disable a catalog node,
    // and a disabled node makes the webhook skip the branch entirely. From the
    // sender's side that is indistinguishable from a lookup that failed.
    //
    // Only the four map features are named, and only as on or off. Their ids
    // are published in the catalog in this repository, so this reveals nothing
    // that reading the source would not — it just answers the question without
    // a database password.
    results.whatsapp_location_features = await checkLocationFeatures(db);

    // ── Storage buckets ─────────────────────────────────────────────────────────
    results.storage_speech  = await checkStorage(db, "speech-outputs");
    results.storage_video   = await checkStorage(db, "video-outputs");
    results.storage_voice   = await checkStorage(db, "voice-datasets");
    results.storage_images  = await checkStorage(db, "image-outputs");
  } else {
    results.database = {
      ok:     false,
      status: "error",
      detail: "Cannot check database: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing.",
    };
  }

  // ── Keyless map services ──────────────────────────────────────────────────────
  //
  // The WhatsApp assistant answers a shared pin with the name of the place, and
  // for a blind sender that pin is the cheapest input this product has: two
  // taps, no typing, no aiming a camera. It reached production naming places
  // through exactly one provider, and when that provider stopped answering from
  // this runtime the only evidence anywhere was the sentence the sender read.
  //
  // These probes exist so the next time it happens the answer is a URL rather
  // than a guess. They are anonymous because nothing here involves a key or a
  // secret — that is the whole point of the services chosen — and they run
  // together, so the block costs one round trip's worth of time.

  const mapProbes = await Promise.all(
    MAP_SERVICES.map((service) => probeMapService(service)),
  );
  MAP_SERVICES.forEach((service, i) => {
    results[`map_${service.key}`] = mapProbes[i];
  });

  // Overpass through Visionex's own server, which is how the assistant asks it:
  // overpass-api.de refuses this runtime's network with a 406.
  const relayElements = processorAvailable()
    ? await overpassViaProcessor(
      `[out:json][timeout:10];(nwr(around:1200,${MAP_PROBE.lat},${MAP_PROBE.lon})["amenity"]["name"];);out center 3;`,
    )
    : null;
  const relayName = relayElements?.find((element) => element.tags?.name)?.tags?.name ?? null;
  const relayProbe: ComponentStatus = !processorAvailable()
    ? { ok: false, status: "warning", detail: "Overpass relay is not configured (MEDIA_PROCESSOR_URL / MEDIA_PROCESSOR_TOKEN)." }
    : relayName
    ? { ok: true, status: "ok", detail: `Overpass via the Visionex server reachable and answering ("${relayName}").` }
    : { ok: false, status: "warning", detail: "Overpass via the Visionex server did not answer — the processor may need action=deploy." };
  results.map_overpass_relay = relayProbe;

  // The same for naming a pin: Nominatim and Photon refuse this runtime too.
  const reverseRelayed = processorAvailable()
    ? await reverseViaProcessor(MAP_PROBE.lat, MAP_PROBE.lon, "en")
    : null;
  const reverseRelayProbe: ComponentStatus = reverseRelayed
    ? { ok: true, status: "ok", detail: `Reverse lookup via the Visionex server answered (${reverseRelayed.provider}).` }
    : { ok: false, status: "warning", detail: "Reverse lookup via the Visionex server did not answer — the processor may need action=deploy." };
  results.map_reverse_relay = reverseRelayProbe;

  // The media processor itself, with the token the functions hold: what conversion of a picture, a recording or a
  // video (and OCR) depends on. A state and the target names it converts to; never the token or the address.
  const processor = await probeProcessor();
  results.media_processor = processor.state === "ok"
    ? {
      ok: true,
      status: processor.convert && processor.convert.video.includes("mp4") && processor.convert.audio.includes("mp3") && processor.convert.image.includes("jpg") ? "ok" : "warning",
      detail: processor.convert
        ? `Media processor answers and accepts our token. Converts: audio ${processor.convert.audio.join("/")}; video ${processor.convert.video.join("/")}; image ${processor.convert.image.join("/")}.`
        : "Media processor answers and accepts our token, but does not list its conversions (an older image).",
    }
    : processor.state === "not_configured"
    ? { ok: false, status: "warning", detail: "Media processor is not configured (MEDIA_PROCESSOR_URL / MEDIA_PROCESSOR_TOKEN): no file is converted, so a recording, a video or an oversize picture stays a link." }
    : processor.state === "unauthorised"
    ? { ok: false, status: "error", detail: `Media processor refused our token (HTTP ${processor.status}): it was started with a different PROCESSOR_TOKEN than the functions hold. Every conversion fails until it is redeployed (deploy-media-processor, action=deploy) or the secret is aligned.` }
    : processor.state === "bad_response"
    ? { ok: false, status: "warning", detail: `Media processor answered HTTP ${processor.status} to /capabilities: the route or an older image may be in the way.` }
    : { ok: false, status: "warning", detail: "Media processor did not answer: the service or its route is down." };

  // What the sender actually experiences, one line per question they can ask.
  // A question is answerable if any one service in its group answered, and
  // broken only if none did. These are the lines to read when somebody reports
  // that sharing their location, or asking what is near them, stopped working.
  for (const group of ["reverse", "nearby", "weather"] as MapGroup[]) {
    const inGroup = MAP_SERVICES
      .map((service, i) => ({ service: { label: service.label, group: service.group }, probe: mapProbes[i] }))
      .filter(({ service }) => service.group === group)
      .concat(group === "nearby" ? [{ service: { label: "Overpass via Visionex server", group }, probe: relayProbe }] : [])
      .concat(group === "reverse" ? [{ service: { label: "Reverse lookup via Visionex server", group }, probe: reverseRelayProbe }] : []);
    const up = inGroup.filter(({ probe }) => probe.ok).map(({ service }) => service.label);

    results[`map_${group}_lookup`] = up.length > 0
      ? {
        ok:     true,
        status: up.length === inGroup.length ? "ok" : "warning",
        detail: `${MAP_GROUP_MEANING[group]}. Answering: ${up.join(", ")}.`,
      }
      : {
        ok:     false,
        status: "error",
        detail: `${MAP_GROUP_MEANING[group]} — not right now. Nothing in this group is ` +
          `answering from this runtime: ${inGroup.map(({ service }) => service.label).join(", ")}.`,
      };
  }

  // ── Secret inventory (admins only) ────────────────────────────────────────────
  //
  // Answers "does every service that needs an API key actually have one?" without
  // ever exposing a value. Anonymous callers get the same response as before.

  const isAdmin = await callerIsAdmin(req, supabaseUrl ?? "", anonKey ?? "", serviceKey ?? "");
  if (isAdmin) {
    for (const secret of PLATFORM_SECRETS) {
      const configured = !!Deno.env.get(secret.name);
      results[`secret_${secret.name}`] = {
        ok:     configured,
        status: configured ? "ok" : "missing",
        detail: configured
          ? `${secret.name} is configured.`
          : `${secret.name} is NOT configured — ${secret.impact}`,
      };
    }

    // Live generation probes. Admin-only and one output token each, so the
    // whole block costs a fraction of a cent and cannot be triggered by an
    // anonymous caller. Run together: four sequential round trips would add
    // seconds to a diagnostics request for no reason.
    const probed = Object.keys(LIVE_PROBES);
    const probeResults = await Promise.all(probed.map((p) => probeGeneration(p)));
    probed.forEach((provider, i) => {
      results[`provider_live_${provider}`] = probeResults[i];
    });

    // Parked providers: never selected, whatever secret is present
    // (providerState.ts). A key is not a production approval, so none is probed.
    for (const [provider, reason] of PARKED_PROVIDERS) {
      results[`provider_parked_${provider}`] = {
        ok:     false,
        status: "paused",
        state:  "paused",
        detail: `${provider} is parked out of live routing: ${reason}.`,
      };
    }

    // Live routes that are not probed from here: each would spend money on
    // every diagnostics view. The daily live route contract generates with
    // them instead, and records a verdict in ai_model_checks — read here, so
    // "verified" means a real generation passed, not a model listing.
    const checks = supabaseUrl && serviceKey ? createClient(supabaseUrl, serviceKey) as ReturnType<typeof createClient> : null;
    for (const [key, provider, model, what, fallback] of [
      ["openai_image", "openai", "gpt-image-1", "image generation and editing", "gpt-image-1 has no live check recorded."],
      ["openai_realtime", "openai", "gpt-realtime-2", "live voice session", "gpt-realtime-2 has no live check recorded."],
      ["mistral_tts", "mistral", "voxtral-mini-tts-2603", "speech", "Mistral Voxtral speech has never had a real generation test; it speaks only Mistral-cloned voices."],
    ] as const) {
      const check = checks ? await latestLiveCheck(checks, provider, model) : null;
      const fresh = !!check && Date.now() - Date.parse(check.at) < 14 * 24 * 60 * 60 * 1000;
      results[`unverified_${key}`] = check && fresh && check.passed
        ? { ok: true, status: "ok", state: "verified", detail: `${model} (${what}) passed the live route contract on ${check.at.slice(0, 10)}.` }
        : {
          ok: true, status: "warning", state: "unverified",
          detail: check
            ? `${model} (${what}): latest live check ${check.passed ? "passed" : "failed"} on ${check.at.slice(0, 10)}${fresh ? "" : ", more than 14 days ago"}.`
            : fallback,
        };
    }

    // Parked models: never probed, never routed (aiProvider.ts PAUSED_MODELS).
    for (const [target, reason] of PAUSED_MODELS) {
      results[`model_paused_${target.replace(/[^a-z0-9]+/gi, "_")}`] = {
        ok:     false,
        status: "paused",
        state:  "model_failure",
        detail: `${target} is parked out of live routing: ${reason}.`,
      };
    }

    // The registry's own verdict. A row switched off is parked; a row still
    // marked active whose secret is missing can route nothing, and says so
    // rather than reading as healthy.
    if (supabaseUrl && serviceKey) {
      try {
        const registry = createClient(supabaseUrl, serviceKey);
        const { data: rows } = await (registry as any)
          .from("ph_providers")
          .select("slug, name, status, api_key_ref, config");
        for (const row of (Array.isArray(rows) ? rows : []) as RegistryRow[]) {
          const blocker = typeof row.config?.blocker === "string" ? row.config.blocker.slice(0, 200) : "";
          if (row.status === "inactive" || row.status === "error") {
            results[`registry_${row.slug}`] = {
              ok:     false,
              status: "paused",
              state:  row.config?.blocker_kind === "account" ? "funding_limitation" : "paused",
              detail: `${row.name} is ${row.status} in the provider registry and receives no traffic` +
                (blocker ? ` — ${blocker}.` : "."),
            };
          } else if (row.api_key_ref && !Deno.env.get(row.api_key_ref)) {
            results[`registry_${row.slug}`] = {
              ok:     false,
              status: "missing",
              state:  "missing_credentials",
              detail: `${row.name} is ${row.status} in the provider registry, but ${row.api_key_ref} is not configured, so nothing can be routed to it.`,
            };
          }
        }
      } catch {
        results.registry_read = { ok: false, status: "warning", detail: "The provider registry could not be read." };
      }
    }
  }

  // ── Summary ───────────────────────────────────────────────────────────────────

  const allOk    = Object.values(results).every((r) => r.ok);
  const errors   = Object.entries(results).filter(([, r]) => r.status === "error").map(([k]) => k);
  const warnings = Object.entries(results).filter(([, r]) => r.status === "warning").map(([k]) => k);
  const missing  = Object.entries(results).filter(([, r]) => r.status === "missing").map(([k]) => k);

  return json({
    ok:        allOk,
    timestamp: new Date().toISOString(),
    // Tells the caller whether the secret inventory above was included, so an
    // absent secret_* section reads as "not an admin" rather than "all fine".
    secret_audit_included: isAdmin,
    summary: {
      total:    Object.keys(results).length,
      passing:  Object.values(results).filter((r) => r.ok).length,
      errors:   errors.length,
      warnings: warnings.length,
      missing:  missing.length,
      error_keys:   errors,
      warning_keys: warnings,
      missing_keys: missing,
    },
    components: results,
  });
});
