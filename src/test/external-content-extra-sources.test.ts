// The sources connected on 2026-12-29 (providers/openExtra.ts).
import { describe, expect, it } from "vitest";
import { extraSourceProviders } from "../../supabase/functions/_shared/externalContent/providers/openExtra.ts";
import type { SearchParams } from "../../supabase/functions/_shared/externalContent/types.ts";

const params: SearchParams = { query: "water", categories: [], language: "en", page: 1, limit: 5 };
const provider = (id: string) => extraSourceProviders.find((p) => p.id === id)!;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const run = async (id: string, ...bodies: unknown[]) => {
  const urls: string[] = [];
  const items = await provider(id).search(params, { env: () => undefined, fetch: async (url) => { urls.push(url); return json(bodies[urls.length - 1]); } });
  return { items, urls };
};

describe("a source that answers its search with ids only", () => {
  it("asks for the records and links each one", async () => {
    const { items, urls } = await run("pubmed",
      { esearchresult: { idlist: ["12"] } },
      { result: { uids: ["12"], "12": { uid: "12", title: "Water and health", authors: [{ name: "A B" }] } } });
    expect(urls[1]).toContain("esummary.fcgi");
    expect(items).toMatchObject([{ title: "Water and health", creator: "A B", externalUrl: "https://pubmed.ncbi.nlm.nih.gov/12/" }]);
  });

  it("makes no second request when nothing was found", async () => {
    const { items, urls } = await run("ncbi_bookshelf", { esearchresult: { idlist: [] } });
    expect(items).toEqual([]);
    expect(urls).toHaveLength(1);
  });
});

describe("the other new shapes", () => {
  it("reads a Swedish heritage record and links it over https", async () => {
    const { items } = await run("ksamsok", { result: { records: { record: [
      { "pres:item": { "pres:id": 7, "pres:itemLabel": "Vase", "pres:entityUri": "http://kulturarvsdata.se/raa/x/7" } },
    ] } } });
    expect(items).toMatchObject([{ title: "Vase", externalUrl: "https://kulturarvsdata.se/raa/x/7" }]);
  });

  it("drops a record with no title or no page of its own", async () => {
    const { items } = await run("data_lu", { data: [{ id: "1", title: "No page" }, { id: "2", page: "https://data.public.lu/x" }] });
    expect(items).toEqual([]);
  });
});
