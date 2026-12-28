import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HomeSearch } from "@/components/HomeSearch";
import en from "@/i18n/en";
import { previewExternalSearch, PREVIEW_LIMIT, PREVIEW_SOURCES } from "../../supabase/functions/_shared/externalContent/preview.ts";
import { CONTENT_PROVIDERS } from "../../supabase/functions/_shared/externalContent/registry.ts";

const state = vi.hoisted(() => ({ preview: vi.fn(), user: null as null | { id: string } }));
vi.mock("@/services/library/externalContent", () => ({ previewExternalContent: state.preview }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock("@/contexts/LanguageContext", () => ({
  useLanguage: () => ({ lang: "en", t: (key: string) => (en as Record<string, string>)[key] ?? key }),
}));

const ITEM = { id: "wikipedia:1", title: "Moon", description: "A satellite", url: "https://en.wikipedia.org/wiki/Moon", source: "Wikipedia", license: "CC BY-SA 4.0" };
const search = (words: string) => {
  render(<MemoryRouter><HomeSearch /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("What are you looking for?"), { target: { value: words } });
  fireEvent.submit(screen.getByRole("search"));
};

beforeEach(() => { state.preview.mockReset(); state.user = null; });

describe("home page search", () => {
  it("shows a visitor the results, announces them, and points to the plans", async () => {
    state.preview.mockResolvedValue({ items: [ITEM], found: 9 });
    search("moon");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Results shown: 1"));
    expect(state.preview).toHaveBeenCalledWith("moon", "en");
    expect(screen.getByRole("link", { name: "Moon" })).toHaveAttribute("href", ITEM.url);
    expect(screen.getByText("Wikipedia · CC BY-SA 4.0")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Search every source with a paid plan" })).toHaveAttribute("href", "/pricing");
  });

  it("sends a signed-in reader to the Library with the same words", async () => {
    state.user = { id: "u" };
    state.preview.mockResolvedValue({ items: [ITEM], found: 1 });
    search("full moon");
    expect(await screen.findByRole("link", { name: "See all results in the Library" })).toHaveAttribute("href", "/library/open-sources?q=full%20moon");
  });

  it("says when the daily limit is reached and when the search fails", async () => {
    state.preview.mockResolvedValue({ items: [], found: 0, limit: true });
    search("moon");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("today's search limit"));
    state.preview.mockRejectedValue(new Error("x"));
    fireEvent.submit(screen.getByRole("search"));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("unavailable"));
  });
});

describe("visitor preview on the server", () => {
  const offline = { fetch: async () => new Response("{}"), env: () => undefined };

  it("uses only connected, keyless sources", () => {
    for (const id of PREVIEW_SOURCES) {
      expect(CONTENT_PROVIDERS.find((p) => p.id === id)?.auth.kind, id).toBe("none");
    }
  });

  it("refuses an empty query and ignores anything but words and language", async () => {
    expect(await previewExternalSearch({ query: " " }, offline, { cache: null })).toBeNull();
    const asked: string[] = [];
    const result = await previewExternalSearch(
      { query: "moon", providers: ["youtube"], limit: 50 } as { query: string },
      { ...offline, fetch: async (url: string) => { asked.push(new URL(url).hostname); return new Response("{}"); } },
      { cache: null },
    );
    expect(result!.items.length).toBeLessThanOrEqual(PREVIEW_LIMIT);
    expect(asked.join(" ")).not.toMatch(/googleapis|youtube|dailymotion|commons\.wikimedia|archive\.org/);
  });
});
