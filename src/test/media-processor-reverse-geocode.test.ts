// Naming a pin through Visionex's own server.
//
// Nominatim and Photon answer 403 to Supabase's network, so a shared location
// could not be named. The relay must take two numbers and a language and
// nothing that would let a caller choose where it sends a request.

import { afterEach, describe, expect, it, vi } from "vitest";

import { checkReverseRequest, relayReverse } from "../../services/media-processor/src/reverse-geocode.mjs";
import { reverseGeocode } from "../../supabase/functions/_shared/whatsappGeo.ts";
import { reverseViaProcessor } from "../../supabase/functions/_shared/whatsappProcessor.ts";

const AMMAN = { latitude: 31.9539, longitude: 35.9106 };
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;
const refused = () => ({ ok: false, status: 403, json: async () => ({}), text: async () => "" }) as unknown as Response;
const env = (name: string) => ({ MEDIA_PROCESSOR_URL: "https://box.example/internal/media", MEDIA_PROCESSOR_TOKEN: "t" })[name];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the relay", () => {
  it("accepts a pin and a language, and refuses anything else", () => {
    expect(checkReverseRequest({ ...AMMAN, language: "ar" })).toBeNull();
    expect(checkReverseRequest({ latitude: 91, longitude: 0, language: "ar" })).toBe("bad_coordinate");
    expect(checkReverseRequest({ latitude: "1", longitude: 0, language: "ar" })).toBe("bad_coordinate");
    expect(checkReverseRequest({ ...AMMAN, language: "ar&url=x" })).toBe("bad_language");
    expect(checkReverseRequest(null)).toBe("bad_coordinate");
  });

  it("moves on to Photon when Nominatim refuses", async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      url.includes("nominatim") ? refused() : ok({ features: [{ properties: { city: "Amman" } }] }));
    const answer = await relayReverse({ ...AMMAN, language: "ar" }, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(answer?.provider).toBe("photon");
  });
});

describe("naming a pin with the relay", () => {
  it("uses the relayed answer without asking anybody directly", async () => {
    const direct = vi.fn(async () => refused());
    vi.stubGlobal("fetch", direct);
    const fetchImpl = vi.fn(async () =>
      ok({ ok: true, provider: "nominatim", body: { address: { suburb: "زهران", city: "عمان", country: "الأردن" } } }));
    const place = await reverseGeocode(AMMAN.latitude, AMMAN.longitude, "ar", {
      relay: (lat, lon, language) => reverseViaProcessor(lat, lon, language, { read: env, fetchImpl: fetchImpl as unknown as typeof fetch }),
    });
    expect(place?.city).toBe("عمان");
    expect(direct).not.toHaveBeenCalled();
  });

  it("falls back to the direct services when the relay has nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const direct = vi.fn(async () => ok({ city: "Amman", countryName: "Jordan" }));
    vi.stubGlobal("fetch", direct);
    const place = await reverseGeocode(AMMAN.latitude, AMMAN.longitude, "en", { relay: async () => null });
    expect(place?.city).toBe("Amman");
    expect(direct).toHaveBeenCalledOnce();
  });
});
