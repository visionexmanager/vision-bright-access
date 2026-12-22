import { describe, expect, it } from "vitest";
import {
  FREE_LIMITS,
  FREE_SERVICES,
  freeServiceMenu,
  type FreeServiceDeps,
  parseFreeServiceAsk,
  runFreeServiceTurn,
} from "../../supabase/functions/_shared/whatsappFreeServices";
import { FREE_SERVICE_KEYS, FREE_SERVICE_TEXT, freeServiceSay } from "../../supabase/functions/_shared/whatsappFreeServiceStrings";
import { SUPPORTED_LANGUAGES } from "../../supabase/functions/_shared/whatsappLanguages";

function setup(take: string, rows: unknown[] = []) {
  const said: string[] = [];
  const rpcs: string[] = [];
  const query = {
    select: () => query, eq: () => query, neq: () => query, or: () => query, order: () => query,
    limit: () => Promise.resolve({ data: rows, error: null }),
  };
  const deps: FreeServiceDeps = {
    db: {
      from: () => query,
      rpc: async (fn: string) => {
        rpcs.push(fn);
        return { data: fn === "free_service_take" ? take : {}, error: null };
      },
    },
    subject: "96100000000",
    language: "en",
    say: async (body) => void said.push(body),
    adviceAllowed: async () => true,
    cached: async (_k, _kind, fetcher) => fetcher(),
    localPlace: async () => null,
    sendMenu: async () => {},
    sendSongPreview: async () => {},
    orderFiled: async () => {},
    signupOffer: () => "SIGNUP",
  };
  return { deps, said, rpcs };
}

const article = { id: "1", title: "A headline", description: "Text", category: "tech", published_at: "2026-12-01", translations: {} };

describe("free services for a sender without a paid plan", () => {
  it("reads a tapped row, a service's name, or a menu word", () => {
    expect(parseFreeServiceAsk(null, "en", "free.weather")).toEqual({ service: "weather", argument: "" });
    expect(parseFreeServiceAsk("Weather Beirut", "en")).toEqual({ service: "weather", argument: "Beirut" });
    expect(parseFreeServiceAsk("الأغاني فيروز", "ar")).toEqual({ service: "songs", argument: "فيروز" });
    expect(parseFreeServiceAsk("free services", "en")).toBe("menu");
    expect(parseFreeServiceAsk("what is the capital of Jordan?", "en")).toBeNull();
    expect(parseFreeServiceAsk("Newsletter please", "en")).toBeNull();
    expect(parseFreeServiceAsk(null, "en", "menu.main")).toBeNull();
  });

  it("gives news once, radio and TV three times, the bazaar openly", () => {
    expect(FREE_LIMITS).toMatchObject({ news: 1, weather: 1, rates: 1, songs: 1, radio: 3, tv: 3 });
    expect(FREE_LIMITS.bazaar).toBeGreaterThan(10);
  });

  it("lists every service with its state in words", () => {
    const menu = freeServiceMenu("en", { news: 1, radio: 1 });
    expect(menu.text).toContain("News: used today");
    expect(menu.text).toContain("Radio: available (2)");
    expect(menu.text).toContain("Marketplace: open");
    for (const language of SUPPORTED_LANGUAGES) {
      expect(freeServiceSay("button", language).length, language).toBeLessThanOrEqual(20);
      for (const service of FREE_SERVICES) expect(freeServiceSay(service, language).length).toBeLessThanOrEqual(24);
    }
  });

  it("asks how to pay, then files the order and links the owner's chat", async () => {
    expect(parseFreeServiceAsk(null, "en", "free.subscribe")).toBe("plans");
    expect(parseFreeServiceAsk(null, "en", "free.plan.pro")).toEqual({ plan: "pro" });
    expect(parseFreeServiceAsk(null, "en", "free.pay.pro.omt")).toEqual({ plan: "pro", method: "omt" });
    const { deps, said } = setup("ok");
    const filed: string[] = [];
    deps.orderFiled = async (reference) => void filed.push(reference);
    deps.db.rpc = async (fn: string) => ({
      data: fn === "create_chat_subscription_order" ? { status: "ok", reference: "VX-AB12CD" } : "ok",
      error: null,
    });
    deps.db.from = (table: string) => {
      const row = table === "billing_plans" ? { name: "Pro" } : { value: "+96170000001" };
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row }) };
      return q;
    };
    await runFreeServiceTurn(deps, null, "free.pay.pro.omt");
    expect(filed).toEqual(["VX-AB12CD"]);
    expect(said[0]).toContain("https://wa.me/96170000001?text=Visionex%20VX-AB12CD");
    expect(said[0]).not.toContain(deps.subject);
  });

  it("files nothing for a number with no account, and offers one", async () => {
    const { deps, said } = setup("ok");
    deps.db.rpc = async (fn: string) => ({
      data: fn === "create_chat_subscription_order" ? { status: "no_account" } : "ok",
      error: null,
    });
    await runFreeServiceTurn(deps, null, "free.pay.pro.card");
    expect(said[0]).toContain("SIGNUP");
  });

  it("answers a result and keeps the turn", async () => {
    const { deps, said, rpcs } = setup("ok", [article]);
    expect(await runFreeServiceTurn(deps, "news")).toBe(true);
    expect(said[0]).toContain("A headline");
    expect(rpcs).toEqual(["free_service_take"]);
  });

  it("gives the turn back when there is no result", async () => {
    const { deps, said, rpcs } = setup("ok", []);
    await runFreeServiceTurn(deps, "news");
    expect(rpcs).toContain("free_service_release");
    expect(said).toHaveLength(1);
  });

  it("says it is used up once, then nothing", async () => {
    const first = setup("used_first");
    await runFreeServiceTurn(first.deps, "news");
    expect(first.said[0]).toContain("visionex.app/pricing");
    const later = setup("used_silent");
    expect(await runFreeServiceTurn(later.deps, "news")).toBe(true);
    expect(later.said).toEqual([]);
  });

  it("has every line in every language", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      expect(FREE_SERVICE_TEXT[language], language).toHaveLength(FREE_SERVICE_KEYS.length);
      expect(FREE_SERVICE_TEXT[language].every(Boolean), language).toBe(true);
    }
  });

  it("reaches no model or paid provider", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("supabase/functions/_shared/whatsappFreeServices.ts", "utf8");
    expect(source).not.toMatch(/aiProvider|chainProvider|openai|elevenlabs|withTranslations|synthes|sourcing/i);
  });
});
