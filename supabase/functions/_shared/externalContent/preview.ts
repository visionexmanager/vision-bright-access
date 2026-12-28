// The visitor preview of the external search (home page): a few results from
// textual and institutional sources, with no account. The caller chooses the
// words and the language and nothing else, so nobody can widen the source list,
// page through it, or reach a source that holds a key. No model is involved.

import { normalizeSearchInput, searchExternalContent, type AggregateOptions } from "./aggregate.ts";
import type { Fetch, GetEnv } from "./types.ts";

/** Reference, book and research sources: no open media uploads, since a visitor may be a child. */
export const PREVIEW_SOURCES = [
  "wikipedia", "wiktionary", "wikibooks", "wikisource", "open_library", "gutenberg",
  "openalex", "medlineplus", "nasa", "met_museum", "artic",
];

export const PREVIEW_LIMIT = 6;
/** A visitor waits less than a member: whatever has answered by then is shown. */
const PREVIEW_DEADLINE_MS = 5000;

export interface PreviewItem {
  id: string;
  title: string;
  description: string | null;
  url: string;
  source: string;
  license: string | null;
}

export interface PreviewResult {
  items: PreviewItem[];
  /** How many matches this preview found before cutting to the limit. */
  found: number;
}

export async function previewExternalSearch(
  request: { query?: unknown; language?: unknown },
  deps: { fetch: Fetch; env: GetEnv },
  options: AggregateOptions = {},
): Promise<PreviewResult | null> {
  const input = normalizeSearchInput({
    query: typeof request.query === "string" ? request.query : "",
    language: typeof request.language === "string" ? request.language : undefined,
    providers: PREVIEW_SOURCES,
    limit: 3,
  });
  if (!input) return null;
  const result = await searchExternalContent(input, deps, { deadlineMs: PREVIEW_DEADLINE_MS, ...options });
  // One from each source before a second from any, in the list's order (encyclopedia and dictionary first).
  const seen = new Map<string, number>();
  const ranked = result.items.map((item) => {
    const nth = seen.get(item.provider) ?? 0;
    seen.set(item.provider, nth + 1);
    return { item, rank: nth * PREVIEW_SOURCES.length + PREVIEW_SOURCES.indexOf(item.provider) };
  }).sort((a, b) => a.rank - b.rank).map((entry) => entry.item);
  return {
    found: result.items.length,
    items: ranked.slice(0, PREVIEW_LIMIT).map((item) => ({
      id: item.id,
      title: item.title,
      description: item.description ? item.description.slice(0, 200) : null,
      url: item.externalUrl,
      source: item.providerName,
      license: item.license?.name ?? null,
    })),
  };
}
