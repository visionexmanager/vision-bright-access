// The services a sender without a paid plan may still use, each a counted
// number of times a day (Beirut days, `free_service_take`).
//
// Nothing here may reach a model or a paid provider: stored news in the
// translations it already has, keyless weather/rates/song sources, and our own
// radio, television and marketplace tables. A turn is counted only when a
// result was produced; anything else gives it back.

import type { Language } from "./whatsappCatalog.ts";
import { PRICING_URL } from "./subscriptionGate.ts";
import { LIST_LIMITS } from "./whatsappCatalog.ts";
import type { Tappable } from "./whatsappInteractive.ts";
import { freeServiceSay } from "./whatsappFreeServiceStrings.ts";
import { NEWS_EXCLUDED_CATEGORY, NEWS_LIST_SIZE, newsBulletin, parseNewsAsk, readArticles } from "./whatsappNews.ts";
import { formatWeather, parseWeatherRequest, placeNotFoundNotice, type WeatherRequest } from "./whatsappWeather.ts";
import { fetchWeather, geocodePlace } from "./whatsappGeo.ts";
import { geocodeKey, weatherKey } from "./whatsappGeoCache.ts";
import { fetchRates, formatBoard, formatConversion, parseLiveRequest } from "./whatsappSiteLive.ts";
import { formatStations, parseRadioRequest, readStations, stationTerms } from "./whatsappRadio.ts";
import { carriesStream, channelTerms, formatChannels, parseTvRequest, readChannels } from "./whatsappTv.ts";
import { formatLinkOnly, formatPreview, parseSongRequest, searchSongs, type Song } from "./whatsappSongs.ts";
import { type BazaarListing, browseNotice, formatListings, noListingsNotice, parseBazaarRequest } from "./whatsappBazaar.ts";

export const FREE_SERVICES = ["news", "weather", "rates", "radio", "tv", "songs", "bazaar"] as const;
export type FreeService = (typeof FREE_SERVICES)[number];

/** Times a day. The bazaar is open; its number only stops a loop of two bots. */
export const FREE_LIMITS: Record<FreeService, number> = {
  news: 1, weather: 1, rates: 1, radio: 3, tv: 3, songs: 1, bazaar: 30,
};

/** Times a day the list itself can be asked for. */
export const MENU_LIMIT = 10;
/** Looking at plans and asking for the payment chat: a loop guard, not a quota. */
export const SUBSCRIBE_LIMIT = 20;

export type FreeServiceAsk =
  | "menu"
  | "plans"
  | { plan: string; method?: "omt" | "whish" | "card" }
  | { service: FreeService; argument: string };

/** A tapped plan. Subscribing is manual: the tap answers with a chat to the owner. */
export const PLAN_ID_PREFIX = "free.plan.";
export const PAY_ID_PREFIX = "free.pay.";

export const FREE_ID_PREFIX = "free.";

const startsWithName = (text: string, name: string, language: string): string | null => {
  if (!text.toLowerCase().startsWith(name.toLowerCase())) return null;
  const rest = text.slice(name.length);
  if (rest && !["ja", "zh"].includes(language) && !/^[\s:،,\-]/.test(rest)) return null;
  return rest.replace(/^[\s:：،,\-]+/, "").trim();
};

/** A tapped row, a service's own name ("Weather Beirut"), or words the assistant already understands. */
export function parseFreeServiceAsk(
  text: string | null | undefined,
  language: string,
  selection?: string | null,
): FreeServiceAsk | null {
  if (selection) {
    if (selection === FREE_ID_PREFIX + "subscribe") return "plans";
    if (selection.startsWith(PLAN_ID_PREFIX)) return { plan: selection.slice(PLAN_ID_PREFIX.length) };
    const pay = /^free\.pay\.([a-z_]+)\.(omt|whish|card)$/.exec(selection);
    if (pay) return { plan: pay[1], method: pay[2] as "omt" | "whish" | "card" };
    const service = FREE_SERVICES.find((s) => selection === FREE_ID_PREFIX + s);
    return service ? { service, argument: "" } : null;
  }
  const raw = (text ?? "").trim();
  if (!raw || raw.length > 120) return null;
  if (["menu", "قائمة", "القائمة", freeServiceSay("button", language).toLowerCase()].includes(raw.toLowerCase())) {
    return "menu";
  }
  if (["subscribe", "اشتراك", freeServiceSay("subscribe", language).toLowerCase()].includes(raw.toLowerCase())) {
    return "plans";
  }
  for (const service of FREE_SERVICES) {
    const argument = startsWithName(raw, freeServiceSay(service, language), language);
    if (argument !== null) return { service, argument };
  }

  if (parseWeatherRequest(raw)) return { service: "weather", argument: raw };
  if (parseLiveRequest(raw)) return { service: "rates", argument: raw };
  if (parseNewsAsk(raw)) return { service: "news", argument: raw };
  if (parseSongRequest(raw)?.query) return { service: "songs", argument: raw };
  if (parseTvRequest(raw)) return { service: "tv", argument: raw };
  if (parseRadioRequest(raw)?.confident) return { service: "radio", argument: raw };
  const bazaar = parseBazaarRequest(raw);
  if (bazaar?.confident && bazaar.intent !== "sell") return { service: "bazaar", argument: raw };
  return null;
}

/** The free services as a tappable list, each with today's state in words. */
export function freeServiceMenu(
  language: string,
  used: Partial<Record<FreeService, number>>,
  intro?: string,
): Tappable {
  const rows = FREE_SERVICES.map((service) => {
    const state = service === "bazaar"
      ? "open"
      : (used[service] ?? 0) >= FREE_LIMITS[service] ? "used" : "available";
    const left = FREE_LIMITS[service] > 1 && state === "available"
      ? ` (${FREE_LIMITS[service] - (used[service] ?? 0)})`
      : "";
    return {
      id: FREE_ID_PREFIX + service,
      title: freeServiceSay(service, language).slice(0, LIST_LIMITS.rowTitle),
      description: freeServiceSay(state, language) + left,
    };
  });
  rows.push({
    id: FREE_ID_PREFIX + "subscribe",
    title: freeServiceSay("subscribe", language),
    description: freeServiceSay("choosePlan", language).slice(0, LIST_LIMITS.rowDescription),
  });
  const title = freeServiceSay("title", language);
  const button = freeServiceSay("button", language).slice(0, LIST_LIMITS.button);
  const body = intro ?? freeServiceSay("hint", language);
  return {
    interactive: {
      type: "list",
      header: { type: "text", text: title.slice(0, LIST_LIMITS.header) },
      body: { text: body.slice(0, 1024) },
      action: { button, sections: [{ title: button, rows }] },
    },
    text: [body, "", `*${title}*`, ...rows.map((r) => `• ${r.title}: ${r.description}`)].join("\n"),
  };
}

// deno-lint-ignore no-explicit-any
type Db = any;

export interface FreeServiceDeps {
  db: Db;
  subject: string;
  language: Language;
  say(body: string): Promise<void>;
  sendMenu(menu: Tappable): Promise<void>;
  /** The daily advice allowance: every reply that is not a result spends one. */
  adviceAllowed(): Promise<boolean>;
  cached<T>(key: string, kind: "geocode" | "weather", fetcher: () => Promise<T | null>): Promise<T | null>;
  localPlace(name: string): Promise<{ latitude: number; longitude: number; name: string } | null>;
  sendSongPreview(url: string): Promise<void>;
  /** Tell the owner a new order is waiting (its own claim: told once). */
  orderFiled(reference: string): Promise<void>;
  signupOffer(): string;
}

type Result =
  | { ok: true; text: string; after?: () => Promise<void> }
  /** No result: the turn is given back and this is said instead. */
  | { ok: false; text: string };

async function run(deps: FreeServiceDeps, service: FreeService, argument: string): Promise<Result> {
  const { db, language } = deps;
  const failed: Result = { ok: false, text: freeServiceSay("failed", language) };
  // A typed phrase ("weather Beirut") carries its own words; after a number
  // the argument is just the city, the song or the search.
  switch (service) {
    case "news": {
      let query = db.from("news_articles")
        .select("id, title, description, category, published_at, translations")
        .eq("published", true)
        .neq("category", NEWS_EXCLUDED_CATEGORY);
      const category = parseNewsAsk(argument)?.category;
      if (category) query = query.eq("category", category);
      const { data, error } = await query
        .order("published_at", { ascending: false, nullsFirst: false })
        .limit(NEWS_LIST_SIZE);
      const articles = error ? [] : readArticles(data);
      if (articles.length === 0) return failed;
      return { ok: true, text: newsBulletin({ articles, language, heading: freeServiceSay("news", language) }) };
    }
    case "weather": {
      const request: WeatherRequest = parseWeatherRequest(argument) ?? { place: argument, forecast: false } as WeatherRequest;
      const place = request.place?.trim();
      if (!place) return { ok: false, text: freeServiceSay("needCity", language).replaceAll("{name}", freeServiceSay("weather", language)) };
      const found = await deps.cached(
        geocodeKey(place, language),
        "geocode",
        async () => (await deps.localPlace(place)) ?? geocodePlace(place, language),
      );
      if (!found) return { ok: false, text: placeNotFoundNotice(language, place) };
      const reading = await deps.cached(
        weatherKey(found.latitude, found.longitude, Date.now()),
        "weather",
        () => fetchWeather(found.latitude, found.longitude),
      );
      if (!reading) return failed;
      return {
        ok: true,
        text: formatWeather({
          language,
          placeName: found.name,
          current: reading.current,
          daily: reading.daily,
          includeForecast: request.forecast,
        }),
      };
    }
    case "rates": {
      const request = parseLiveRequest(argument);
      const data = await fetchRates();
      if (!data) return failed;
      const text = request?.kind === "convert"
        ? formatConversion({ ...request, language }, data)
        : formatBoard(language, data);
      return text ? { ok: true, text } : failed;
    }
    case "radio": {
      const terms = parseRadioRequest(argument)?.terms ?? stationTerms(argument);
      let query = db.from("radio_stations_public").select("name, name_ar, language, country, bitrate, is_featured");
      if (terms.length > 0) {
        query = query.or(
          terms.flatMap((t) => [`name.ilike.%${t}%`, `name_ar.ilike.%${t}%`, `country.ilike.%${t}%`, `language.ilike.%${t}%`])
            .join(","),
        );
      }
      const { data, error } = await query
        .order("is_featured", { ascending: false }).order("sort_order", { ascending: true }).limit(25);
      if (error) return failed;
      const stations = readStations(data);
      const text = formatStations({ language, stations });
      return stations.length > 0 ? { ok: true, text } : { ok: false, text };
    }
    case "tv": {
      const terms = parseTvRequest(argument)?.terms ?? channelTerms(argument);
      let query = db.from("tv_channels_public")
        .select("id, name, name_ar, description, description_ar, language, country, quality, is_featured");
      if (terms.length > 0) {
        query = query.or(
          terms.flatMap((t) => [`name.ilike.%${t}%`, `name_ar.ilike.%${t}%`, `country.ilike.%${t}%`, `language.ilike.%${t}%`])
            .join(","),
        );
      }
      const { data, error } = await query
        .order("is_featured", { ascending: false }).order("sort_order", { ascending: true }).limit(25);
      if (error) return failed;
      const channels = readChannels(Array.isArray(data) ? data.filter((row) => !carriesStream(row)) : data);
      const text = formatChannels({ language, channels });
      return channels.length > 0 ? { ok: true, text } : { ok: false, text };
    }
    case "songs": {
      const parsed = parseSongRequest(argument);
      const wanted = (parsed ? parsed.query : argument).trim();
      if (!wanted) return { ok: false, text: freeServiceSay("needSong", language).replaceAll("{name}", freeServiceSay("songs", language)) };
      const song: Song | undefined = (await searchSongs(wanted))[0];
      if (!song) return failed;
      const preview = song.previewUrl;
      return preview
        ? { ok: true, text: formatPreview({ song, language }), after: () => deps.sendSongPreview(preview) }
        : { ok: true, text: formatLinkOnly({ song, language }) };
    }
    case "bazaar": {
      const request = parseBazaarRequest(argument);
      const terms = request?.terms.length ? request.terms : argument.split(/\s+/)
        .map((t) => t.replace(/[^\p{L}\p{N}]/gu, "")).filter((t) => t.length >= 3).slice(0, 3);
      if (terms.length === 0) {
        const { count, error } = await db.from("bazaar_products")
          .select("id, bazaar_shops!inner(id)", { count: "exact", head: true })
          .eq("bazaar_shops.is_active", true);
        return error ? failed : { ok: true, text: browseNotice(language, count ?? 0) };
      }
      const { data, error } = await db.from("bazaar_products")
        .select("name, description, price, in_stock, bazaar_shops!inner(name, is_active)")
        .or(terms.flatMap((t: string) => [`name.ilike.%${t}%`, `description.ilike.%${t}%`]).join(","))
        .eq("bazaar_shops.is_active", true)
        .limit(5);
      if (error) return failed;
      const listings: BazaarListing[] = ((data ?? []) as Array<{
        name: string; description: string | null; price: number; in_stock: boolean | null;
        bazaar_shops: { name: string | null } | { name: string | null }[] | null;
      }>).map((row) => ({
        name: row.name,
        description: row.description,
        price: Number(row.price),
        inStock: row.in_stock !== false,
        shopName: (Array.isArray(row.bazaar_shops) ? row.bazaar_shops[0] : row.bazaar_shops)?.name ?? null,
      }));
      return {
        ok: true,
        text: listings.length ? formatListings({ language, listings, terms }) : noListingsNotice(language, terms),
      };
    }
  }
}

async function usage(deps: FreeServiceDeps): Promise<Partial<Record<FreeService, number>>> {
  const { data } = await deps.db.rpc("free_service_used", { _subject: deps.subject });
  return (data ?? {}) as Partial<Record<FreeService, number>>;
}

/** Advice to subscribe, carrying the list with today's state when it fits in one message. */
export async function sendAdviceWithMenu(deps: FreeServiceDeps, advice: string): Promise<void> {
  if (advice.length > 1024) return await deps.say(advice);
  await deps.sendMenu(freeServiceMenu(deps.language, await usage(deps), advice));
}

/** The plans on sale, as a list; the price is read from the same table the site reads. */
async function sendPlans(deps: FreeServiceDeps): Promise<void> {
  const { data, error } = await deps.db.from("billing_plans")
    .select("id, name, price_monthly_usd")
    .eq("is_active", true).gt("price_monthly_usd", 0).order("sort_order", { ascending: true });
  const plans = (error ? [] : data ?? []) as { id: string; name: string; price_monthly_usd: number }[];
  if (plans.length === 0) return await deps.say(`${freeServiceSay("failed", deps.language)} ${PRICING_URL}`);
  const rows = plans.slice(0, LIST_LIMITS.rows).map((plan) => ({
    id: PLAN_ID_PREFIX + plan.id,
    title: plan.name.slice(0, LIST_LIMITS.rowTitle),
    description: `${Number(plan.price_monthly_usd)} ${freeServiceSay("perMonth", deps.language)}`,
  }));
  const label = freeServiceSay("subscribe", deps.language);
  const body = freeServiceSay("choosePlan", deps.language);
  await deps.sendMenu({
    interactive: {
      type: "list",
      header: { type: "text", text: label },
      body: { text: body },
      action: { button: label, sections: [{ title: label, rows }] },
    },
    text: [body, ...rows.map((r) => `• ${r.title}: ${r.description}`), PRICING_URL].join("\n"),
  });
}

/** How the plan will be paid: three buttons, Meta's limit. */
async function sendMethods(deps: FreeServiceDeps, planId: string): Promise<void> {
  const body = freeServiceSay("payHow", deps.language);
  const buttons = (["omt", "whish", "card"] as const).map((method) => ({
    type: "reply" as const,
    reply: {
      id: `${PAY_ID_PREFIX}${planId}.${method}`,
      title: method === "card" ? freeServiceSay("card", deps.language) : method === "omt" ? "OMT" : "Whish",
    },
  }));
  await deps.sendMenu({
    interactive: { type: "button", body: { text: body }, action: { buttons } },
    text: `${body} ${PRICING_URL}`,
  });
}

/**
 * Files the order for a linked account and hands the buyer a chat with the
 * owner. The link names the order and the plan, never the sender.
 */
async function fileOrder(deps: FreeServiceDeps, planId: string, method: string): Promise<void> {
  const unavailable = `${freeServiceSay("failed", deps.language)} ${PRICING_URL}`;
  const { data, error } = await deps.db.rpc("create_chat_subscription_order", {
    _wa_phone: deps.subject,
    _plan_id: planId,
    _method: method,
  });
  const result = data as { status?: string; reference?: string } | null;
  if (!error && result?.status === "no_account") {
    return await deps.say(`${freeServiceSay("needAccount", deps.language)}\n\n${deps.signupOffer()}`);
  }
  if (error || result?.status !== "ok" || !result.reference) return await deps.say(unavailable);
  await deps.orderFiled(result.reference);

  const [{ data: plan }, { data: setting }] = await Promise.all([
    deps.db.from("billing_plans").select("name").eq("id", planId).maybeSingle(),
    deps.db.from("site_settings").select("value").eq("key", "subscription_payment_whatsapp").maybeSingle(),
  ]);
  const number = String(setting?.value ?? "").replace(/\D/g, "");
  const name = plan?.name ?? planId;
  const message = `Visionex ${result.reference}: ${name} (${method})`;
  await deps.say(
    freeServiceSay("pay", deps.language)
      .replace("{ref}", result.reference)
      .replace("{plan}", name)
      .replace("{link}", number.length >= 8 ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : PRICING_URL),
  );
}

/** Whether the message was a free-service turn (answered, or deliberately not). */
export async function runFreeServiceTurn(
  deps: FreeServiceDeps,
  text: string | null | undefined,
  selection?: string | null,
): Promise<boolean> {
  const ask = parseFreeServiceAsk(text, deps.language, selection);
  if (!ask) return false;
  const fill = (key: "usedUp" | "more") =>
    freeServiceSay(key, deps.language)
      .replace("{url}", PRICING_URL)
      .replace("{button}", freeServiceSay("button", deps.language));
  const take = (service: string, limit: number) =>
    deps.db.rpc("free_service_take", { _subject: deps.subject, _service: service, _limit: limit });

  if (ask === "menu") {
    // Its own allowance, so the list stays reachable after the advice is spent.
    if ((await take("menu", MENU_LIMIT)).data === "ok") {
      await deps.sendMenu(freeServiceMenu(deps.language, await usage(deps)));
    }
    return true;
  }

  if (ask === "plans" || "plan" in ask) {
    if ((await take("subscribe", SUBSCRIBE_LIMIT)).data === "ok") {
      if (ask === "plans") await sendPlans(deps);
      else if (!ask.method) await sendMethods(deps, ask.plan);
      else await fileOrder(deps, ask.plan, ask.method);
    }
    return true;
  }

  const taken = await take(ask.service, FREE_LIMITS[ask.service]);
  // A counter that could not be asked gives nothing away.
  if (taken.error) return true;
  if (taken.data !== "ok") {
    if (taken.data === "used_first" && await deps.adviceAllowed()) {
      await deps.say(`${fill("usedUp")}\n\n${fill("more")}`);
    }
    return true;
  }

  let result: Result;
  try {
    result = await run(deps, ask.service, ask.argument);
  } catch {
    result = { ok: false, text: freeServiceSay("failed", deps.language) };
  }
  if (!result.ok) {
    await deps.db.rpc("free_service_release", { _subject: deps.subject, _service: ask.service });
    if (await deps.adviceAllowed()) await deps.say(result.text);
    return true;
  }
  await deps.say(`${result.text}\n\n${fill("more")}`);
  await result.after?.();
  return true;
}
