// "What is this place called", relayed from this server.
//
// Nominatim and Photon answer 403 to Supabase's Edge Function network, so a
// shared pin could not be named. So the assistant asks from here.
//
// Not an open proxy: the caller sends two numbers and a language code, and the
// addresses are built here from a fixed list.
//
// BigDataCloud is left out on purpose: its free endpoint is for calls made by
// the person's own device, not by a server.
//
// Zero dependencies, like the rest of this service.

export const REVERSE_TIMEOUT_MS = 5_000;
export const MAX_REVERSE_RESPONSE_BYTES = 256 * 1024;
const USER_AGENT = "VisionexAssistant/1.0 (+https://visionex.app; support@visionex.app)";

/** The four languages Photon localises. */
const PHOTON_LANGUAGES = new Set(["de", "en", "fr", "it"]);

/** A reason when the request is not one the assistant would send. */
export function checkReverseRequest(body) {
  const { latitude, longitude, language } = body ?? {};
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90) return "bad_coordinate";
  if (!Number.isFinite(longitude) || Math.abs(longitude) > 180) return "bad_coordinate";
  if (typeof language !== "string" || !/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(language)) return "bad_language";
  return null;
}

function providers({ latitude, longitude, language }) {
  const lang = PHOTON_LANGUAGES.has(language) ? language : "en";
  return [
    {
      provider: "nominatim",
      url: `https://nominatim.openstreetmap.org/reverse?lat=${latitude}&lon=${longitude}` +
        `&format=jsonv2&zoom=14&addressdetails=1&accept-language=${encodeURIComponent(language)}`,
      usable: (body) => Boolean(body?.address),
    },
    {
      provider: "photon",
      url: `https://photon.komoot.io/reverse?lat=${latitude}&lon=${longitude}&lang=${lang}`,
      usable: (body) => Boolean(body?.features?.[0]?.properties),
    },
  ];
}

/** Ask each provider in turn. `null` when none answered with a place. */
export async function relayReverse(request, { fetchImpl = fetch } = {}) {
  for (const { provider, url, usable } of providers(request)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REVERSE_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, {
        signal: controller.signal,
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      });
      if (!response.ok) continue;
      const text = await response.text();
      if (text.length > MAX_REVERSE_RESPONSE_BYTES) continue;
      const body = JSON.parse(text);
      if (usable(body)) return { provider, body };
    } catch {
      // The next provider, or null.
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
