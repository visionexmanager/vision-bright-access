import { SERVICE_CATALOG } from "./catalog";

/**
 * Retrieval records derived from the service catalogue.
 *
 * The catalogue stays the single source of truth — the approved decision was
 * to index it, not duplicate it into a table. The semantic indexer is a Deno
 * edge function that cannot import from `src/`, so this shape is snapshotted
 * to JSON by `scripts/generate-services-index.ts` and read from there.
 */
export interface IndexedService {
  id: string;
  title_en: string;
  title_ar: string;
  /**
   * The one-line pitch, kept as its own field rather than only inside `text`.
   *
   * `text` is a retrieval string — every field concatenated so either language
   * finds the service — and it is unreadable as a sentence. The WhatsApp
   * service directory shows a sender the tagline under the title, so it needs
   * the line itself, not the haystack it was folded into.
   */
  tagline_en: string;
  tagline_ar: string;
  hub: string;
  kind: string;
  path: string;
  difficulty: string;
  vx: number | null;
  text: string;
}

/** One retrieval string per service covering both languages, so either finds it. */
export function buildServicesIndex(): IndexedService[] {
  return SERVICE_CATALOG.map((entry) => ({
    id: entry.slug,
    title_en: entry.title.en,
    title_ar: entry.title.ar,
    tagline_en: entry.tagline?.en ?? "",
    tagline_ar: entry.tagline?.ar ?? "",
    hub: entry.hub,
    kind: entry.kind,
    path: entry.to,
    difficulty: entry.difficulty,
    vx: entry.vx ?? null,
    text: [
      entry.title.en,
      entry.title.ar,
      entry.hub,
      entry.kind,
      entry.tagline?.en,
      entry.tagline?.ar,
      ...(entry.keywords?.en ?? []),
      ...(entry.keywords?.ar ?? []),
      ...(entry.intents ?? []),
    ]
      .filter(Boolean)
      .join(". "),
  }));
}

export const SERVICES_INDEX_PATH = "supabase/functions/_shared/data/servicesCatalog.json";

/** The languages the catalogue itself is not written in. */
export const SERVICE_LOCALES = [
  "bn", "de", "es", "fa", "fr", "hi", "id", "it", "ja", "ko", "nl", "pl", "pt", "ru", "tr", "ur", "vi", "zh",
] as const;

/** language → service slug → [title, tagline]. */
export type ServiceLocales = Record<string, Record<string, [string, string]>>;

/**
 * Every service's name and pitch in the other languages, taken from the site's
 * own dictionaries the way its pages find them: the key whose English sentence
 * is the catalogue's. One translation, read by the website and by WhatsApp.
 */
export function buildServiceLocales(dictionaries: Record<string, Record<string, string>>): ServiceLocales {
  const english = dictionaries.en;
  const keys = new Map<string, string[]>();
  for (const [key, sentence] of Object.entries(english)) keys.set(sentence, [...(keys.get(sentence) ?? []), key]);
  return Object.fromEntries(SERVICE_LOCALES.map((language) => {
    const said = (sentence: string) => {
      const found = (keys.get(sentence) ?? []).map((key) => dictionaries[language][key]).filter(Boolean);
      return found.find((value) => value !== sentence) ?? found[0] ?? "";
    };
    return [language, Object.fromEntries(SERVICE_CATALOG.map((entry) =>
      [entry.slug, [said(entry.title.en), said(entry.tagline?.en ?? "")] as [string, string]]))];
  }));
}

export const SERVICE_LOCALES_PATH = "supabase/functions/_shared/data/servicesLocales.json";
