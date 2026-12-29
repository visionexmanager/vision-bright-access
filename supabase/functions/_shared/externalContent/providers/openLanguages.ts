/**
 * Sources per site language, connected on 2026-12-29. Every language gets the
 * Internet Archive's texts and recordings and Open Library's books in that
 * language, and some have a local wiki or database besides. topics.ts asks them
 * only for a reader of that language.
 */

import type { ContentProvider, SearchParams } from "../types.ts";
import { toProvider, type Source } from "./openMore.ts";

type Row = Record<string, unknown>;

const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);
const at = (value: unknown, ...path: Array<string | number>): unknown =>
  path.reduce<unknown>((node, key) => (node as Row | undefined)?.[key as string], value);
const q = (params: Record<string, string | number>) =>
  new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
const offset = (p: SearchParams) => (p.page - 1) * p.limit;
const first = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);

/** code, English name, the language's own name, Internet Archive spellings, Open Library code, a word for the health check. */
const LANGUAGES = [
  ["bn", "Bengali", "বাংলা", "ben OR Bengali", "ben", "ইতিহাস"],
  ["de", "German", "Deutsch", "ger OR deu OR German", "ger", "Geschichte"],
  ["es", "Spanish", "Español", "spa OR Spanish", "spa", "historia"],
  ["fa", "Persian", "فارسی", "per OR fas OR Persian", "per", "تاریخ"],
  ["fr", "French", "Français", "fre OR fra OR French", "fre", "histoire"],
  ["hi", "Hindi", "हिन्दी", "hin OR Hindi", "hin", "इतिहास"],
  ["id", "Indonesian", "Bahasa Indonesia", "ind OR Indonesian", "ind", "sejarah"],
  ["it", "Italian", "Italiano", "ita OR Italian", "ita", "storia"],
  ["ja", "Japanese", "日本語", "jpn OR Japanese", "jpn", "歴史"],
  ["ko", "Korean", "한국어", "kor OR Korean", "kor", "역사"],
  ["nl", "Dutch", "Nederlands", "dut OR nld OR Dutch", "dut", "geschiedenis"],
  ["pl", "Polish", "Polski", "pol OR Polish", "pol", "historia"],
  ["pt", "Portuguese", "Português", "por OR Portuguese", "por", "história"],
  ["ru", "Russian", "Русский", "rus OR Russian", "rus", "история"],
  ["tr", "Turkish", "Türkçe", "tur OR Turkish", "tur", "tarih"],
  ["ur", "Urdu", "اردو", "urd OR Urdu", "urd", "تاریخ"],
  ["vi", "Vietnamese", "Tiếng Việt", "vie OR Vietnamese", "vie", "lịch sử"],
  ["zh", "Chinese", "中文", "chi OR zho OR Chinese", "chi", "历史"],
] as const;

function archive(code: string, english: string, own: string, spellings: string, word: string, kind: "books" | "audio"): Source {
  const audio = kind === "audio";
  return {
    id: `${code}_archive_${kind}`, name: `${own} (${english} ${kind}, Internet Archive)`,
    homepage: "https://archive.org", docs: "https://archive.org/developers/",
    categories: audio ? ["audio"] : ["books", "documents"], contentType: audio ? "audio" : "book", healthQuery: word,
    licenseNote: "Items in the Internet Archive; each states its own rights.", rateLimit: "No published quota.",
    url: (p) => `https://archive.org/advancedsearch.php?${q({ q: `(${p.query.replace(/["():\\]/g, " ")}) AND language:(${spellings}) AND mediatype:${audio ? "audio" : "texts"}`, rows: p.limit, page: p.page, output: "json" })}&fl[]=identifier&fl[]=title&fl[]=creator`,
    hits: (d) => rows(at(d, "response", "docs")).map((r) => ({
      id: r.identifier, title: first(r.title), creator: first(r.creator), language: code,
      url: `https://archive.org/details/${encodeURIComponent(String(r.identifier))}`,
    })),
  };
}

function openLibraryIn(code: string, english: string, own: string, marc: string, word: string): Source {
  return {
    id: `${code}_open_library`, name: `${own} (${english} books, Open Library)`,
    homepage: "https://openlibrary.org", docs: "https://openlibrary.org/dev/docs/api/search",
    categories: ["books"], contentType: "book", healthQuery: word,
    licenseNote: "Catalogue records; a record is not a free copy of the book.", rateLimit: "No published quota.",
    url: (p) => `https://openlibrary.org/search.json?${q({ q: `${p.query} language:${marc}`, limit: p.limit, offset: offset(p), fields: "key,title,author_name" })}`,
    hits: (d) => rows(at(d, "docs")).map((r) => ({ id: r.key, title: r.title, creator: first(r.author_name), language: code, url: `https://openlibrary.org${String(r.key)}` })),
  };
}

function wiki(
  id: string, name: string, homepage: string, api: string, word: string,
  options: { within?: string; licence?: string } = {},
): Source {
  return {
    id, name, homepage, docs: api, categories: ["education"], contentType: "article", healthQuery: word,
    licenseNote: options.licence ?? "Wiki pages; each states its licence.", rateLimit: "No published quota.",
    url: (p) => `${api}?${q({ action: "query", list: "search", srsearch: options.within ? `${p.query} ${options.within}` : p.query, srlimit: p.limit, sroffset: offset(p), format: "json" })}`,
    hits: (d) => rows(at(d, "query", "search")).map((r) => ({ id: r.pageid, title: r.title, url: `${new URL(api).origin}/index.php?curid=${String(r.pageid)}`, description: r.snippet })),
  };
}

export const LANGUAGE_PROVIDER_SOURCES: readonly Source[] = [
  ...LANGUAGES.flatMap(([code, english, own, spellings, marc, word]) => [
    archive(code, english, own, spellings, word, "books"),
    archive(code, english, own, spellings, word, "audio"),
    openLibraryIn(code, english, own, marc, word),
  ]),
  wiki("fr_recettes", "Livre de cuisine (Wikilivres)", "https://fr.wikibooks.org/wiki/Livre_de_cuisine", "https://fr.wikibooks.org/w/api.php", "gâteau", { within: '"Livre de cuisine"', licence: "Recipes under CC BY-SA 4.0." }),
  wiki("es_recetas", "Recetas (Wikilibros)", "https://es.wikibooks.org", "https://es.wikibooks.org/w/api.php", "arroz", { within: '"Artes culinarias"', licence: "Recipes under CC BY-SA 4.0." }),
  wiki("ecured", "EcuRed", "https://www.ecured.cu", "https://www.ecured.cu/api.php", "Cuba"),
  wiki("zum_unterrichten", "ZUM-Unterrichten", "https://unterrichten.zum.de", "https://unterrichten.zum.de/api.php", "Wasser", { licence: "Teaching material under CC BY-SA 4.0." }),
  wiki("kochwiki", "Koch-Wiki", "https://www.kochwiki.org", "https://www.kochwiki.org/w/api.php", "Kuchen"),
  {
    id: "openlegaldata_de", name: "Open Legal Data (Germany)", homepage: "https://de.openlegaldata.io", docs: "https://de.openlegaldata.io/pages/api/",
    categories: ["documents", "data"], contentType: "document", healthQuery: "Miete",
    licenseNote: "German court decisions; official works.", rateLimit: "No published quota.",
    url: (p) => `https://de.openlegaldata.io/api/cases/search/?${q({ text: p.query, page: p.page })}`,
    hits: (d) => rows(at(d, "results")).slice(0, 12).map((r) => ({
      id: r.slug, title: [at(r, "court"), r.date].filter((v) => typeof v === "string").join(", ") || r.slug,
      url: r.slug ? `https://de.openlegaldata.io/case/${encodeURIComponent(String(r.slug))}/` : null, description: r.snippet,
    })),
  },
];

export const languageProviders: readonly ContentProvider[] = LANGUAGE_PROVIDER_SOURCES.map(toProvider);
