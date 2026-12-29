// "Sources about ...": what counts as the request, which topic it searches, and the answer.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { detectTopic, findSourceLinks, formatSourceLinks, parseSourcesRequest } from "../../supabase/functions/_shared/whatsappSourceSearch.ts";

const item = (title: string, url: string) => ({ title, externalUrl: url, providerName: "PubMed" });
const found = (items: unknown[]) => ({ items, providers: [], duplicates: 0 }) as never;

describe("the request", () => {
  it.each([
    ["مصادر عن السكري", "السكري"],
    ["ابعتلي مصادر موثوقة عن تصليح الغسالة", "تصليح الغسالة"],
    ["روابط حول الطبخ", "الطبخ"],
    ["sources about solar energy", "solar energy"],
    ["give me references on diabetes?", "diabetes"],
  ])("reads %s", (message, query) => {
    expect(parseSourcesRequest(message)).toEqual({ query });
  });

  it.each(["what are your sources?", "مرحبا كيفك", "send me a photo of a fox", "/sources about x"])("leaves %s alone", (message) => {
    expect(parseSourcesRequest(message)).toBeNull();
  });
});

describe("the topic", () => {
  it.each([["السكري", "health"], ["للسيارة", "repair"], ["washing machine", "repair"], ["linux server", "computers"], ["وصفة كبة", "food"]])("%s is %s", (query, topic) => {
    expect(detectTopic(query)).toBe(topic);
  });

  it("is not guessed from part of a word", () => {
    expect(detectTopic("paint")).toBeUndefined();
    expect(detectTopic("Lebanon")).toBeUndefined();
  });
});

describe("the answer", () => {
  it("searches the topic with the translated words and names each source", async () => {
    const search = vi.fn(async () => found([item("Diabetes", "https://example.org/a"), item("Plain http", "http://example.org/b")]));
    const links = await findSourceLinks({ query: "السكري", language: "ar" }, { fetch, env: () => undefined, search, translate: async () => "diabetes" });
    expect(search.mock.calls.map((c) => (c as unknown[])[0])).toMatchObject([{ query: "السكري", topic: "health" }, { query: "diabetes", topic: "health" }]);
    expect(formatSourceLinks(links)).toBe("Diabetes — PubMed\nhttps://example.org/a");
  });

  it("falls back to the sender's own words", async () => {
    const search = vi.fn(async (input: { query: string }) => found(input.query === "السكري" ? [item("س", "https://example.org/c")] : []));
    const links = await findSourceLinks({ query: "السكري", language: "ar" }, { fetch, env: () => undefined, search, translate: async () => "diabetes" });
    expect(links).toHaveLength(1);
  });

  it("puts the results in the reader's script first", async () => {
    const search = vi.fn(async (input: { query: string }) => found(input.query === "السكري"
      ? [item("مرض السكري", "https://example.org/ar")] : [item("Diabetes", "https://example.org/en")]));
    const links = await findSourceLinks({ query: "السكري", language: "ar" }, { fetch, env: () => undefined, search, translate: async () => "diabetes" });
    expect(links.map((l) => l.url)).toEqual(["https://example.org/ar", "https://example.org/en"]);
  });

  it("is wired into both chat webhooks", () => {
    for (const name of ["whatsapp-webhook", "meta-messaging-webhook"]) {
      expect(readFileSync(`supabase/functions/${name}/index.ts`, "utf8")).toContain("parseSourcesRequest(");
    }
  });
});
