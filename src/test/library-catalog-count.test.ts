import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchCatalogCount } from "@/services/library/catalog";

const selected = vi.hoisted(() => [] as string[]);

vi.mock("@/integrations/supabase/client", () => {
  const query = {
    select(columns: string) {
      selected.push(columns);
      return query;
    },
    eq: () => query,
    then: (resolve: (value: { count: number; error: null }) => unknown) => resolve({ count: 35, error: null }),
  };
  return { supabase: { from: () => query } };
});

describe("fetchCatalogCount", () => {
  beforeEach(() => {
    selected.length = 0;
  });

  // A trailing comma made PostgREST answer 400, so the Books Explorer showed
  // one page and no pagination.
  it("asks for a well-formed column list when no filter embeds a table", async () => {
    await expect(fetchCatalogCount()).resolves.toBe(35);
    expect(selected).toEqual(["id"]);
  });

  it("keeps the embed a filter needs", async () => {
    await fetchCatalogCount({ categorySlug: "novels" });
    expect(selected).toEqual(["id, library_categories!inner(slug)"]);
  });
});
