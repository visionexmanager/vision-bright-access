import { describe, expect, it } from "vitest";
import { normalizeSearchInput, selectProviders } from "../../supabase/functions/_shared/externalContent/aggregate.ts";
import { CONTENT_PROVIDERS } from "../../supabase/functions/_shared/externalContent/registry.ts";
import { CORE_SOURCES, LANGUAGE_SOURCES, SEARCH_TOPICS, TOPIC_SOURCES } from "../../supabase/functions/_shared/externalContent/topics.ts";

const known = new Set(CONTENT_PROVIDERS.map((p) => p.id));
const lists = [CORE_SOURCES, ...Object.values(TOPIC_SOURCES), ...Object.values(LANGUAGE_SOURCES)];
const everyKey = () => "key";
/** A search asks at most this many sources, so each gets to answer before the deadline. */
const MOST = 40;

describe("external search topics", () => {
  it("names only sources that exist", () => {
    for (const list of lists) for (const id of list) expect(known.has(id), id).toBe(true);
  });

  it("leaves no connected source unreachable", () => {
    const listed = new Set(lists.flat());
    expect(CONTENT_PROVIDERS.filter((p) => !p.optIn && !listed.has(p.id)).map((p) => p.id)).toEqual([]);
  });

  it("asks a number of sources that can answer in time", () => {
    for (const language of ["en", "ar", "bn", "de", "es", "fa", "fr", "hi", "id", "it", "ja", "ko", "nl", "pl", "pt", "ru", "tr", "ur", "vi", "zh"]) {
      for (const topic of [undefined, ...SEARCH_TOPICS]) {
        const chosen = selectProviders(normalizeSearchInput({ query: "water", language, topic })!, everyKey);
        expect(chosen.length, `${topic} ${language}`).toBeGreaterThan(0);
        expect(chosen.length, `${topic} ${language}`).toBeLessThanOrEqual(MOST);
      }
    }
  });

  it("asks the topic's sources, and a named source whatever the topic", () => {
    const repair = selectProviders(normalizeSearchInput({ query: "fridge", topic: "repair" })!, everyKey).map((p) => p.id);
    expect(repair).toContain("diy_stackexchange");
    expect(repair).not.toContain("met_museum");
    const named = selectProviders(normalizeSearchInput({ query: "fridge", topic: "repair", providers: ["met_museum"] })!, everyKey);
    expect(named.map((p) => p.id)).toEqual(["met_museum"]);
  });

  it("ignores a topic it does not know", () => {
    expect(normalizeSearchInput({ query: "water", topic: "nonsense" })!.topic).toBeUndefined();
  });
});
