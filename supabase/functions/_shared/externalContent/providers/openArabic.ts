/**
 * Arabic, education and food sources connected on 2026-12-29. Each answered a
 * live search that day. They use the openMore factory and give links only.
 */

import type { ContentProvider, SearchParams } from "../types.ts";
import { searchLanguage, toProvider, type Source } from "./openMore.ts";

type Row = Record<string, unknown>;

const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);
const at = (value: unknown, ...path: Array<string | number>): unknown =>
  path.reduce<unknown>((node, key) => (node as Row | undefined)?.[key as string], value);
const q = (params: Record<string, string | number>) =>
  new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
const offset = (p: SearchParams) => (p.page - 1) * p.limit;
const first = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);
/** A source that holds Arabic only is not asked for words in another script. */
const arabicWords = (p: SearchParams) => /[\u0600-\u06ff]/.test(p.query);

const CCBYSA = { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" };

/** A slice of the Internet Archive: the reader's words inside a fixed filter. */
function archive(
  source: Pick<Source, "id" | "name" | "categories" | "contentType" | "healthQuery" | "when"> & { filter: string },
): Source {
  const { filter, ...rest } = source;
  return {
    ...rest, homepage: "https://archive.org", docs: "https://archive.org/developers/",
    licenseNote: "Items in the Internet Archive; each states its own rights.", rateLimit: "No published quota.",
    url: (p) => `https://archive.org/advancedsearch.php?${q({ q: `(${p.query.replace(/["():\\]/g, " ")}) AND ${filter}`, rows: p.limit, page: p.page, output: "json" })}&fl[]=identifier&fl[]=title&fl[]=creator`,
    hits: (d) => rows(at(d, "response", "docs")).map((r) => ({
      id: r.identifier, title: first(r.title), creator: first(r.creator), url: `https://archive.org/details/${encodeURIComponent(String(r.identifier))}`,
    })),
  };
}

export const ARABIC_EDUCATION_FOOD_SOURCES: readonly Source[] = [
  archive({ id: "arabic_archive_books", name: "Arabic books (Internet Archive)", categories: ["books", "documents"], contentType: "book", healthQuery: "الطبخ", when: arabicWords, filter: "language:(ara OR Arabic) AND mediatype:texts" }),
  archive({ id: "arabic_archive_audio", name: "Arabic audio (Internet Archive)", categories: ["audio"], contentType: "audio", healthQuery: "محاضرة", when: arabicWords, filter: "language:(ara OR Arabic) AND mediatype:audio" }),
  archive({ id: "archive_cookbooks", name: "Cookery books (Internet Archive)", categories: ["books"], contentType: "book", healthQuery: "bread", filter: "subject:(cooking OR cookery) AND mediatype:texts" }),
  {
    id: "open_library_arabic", name: "Arabic books (Open Library)", homepage: "https://openlibrary.org", docs: "https://openlibrary.org/dev/docs/api/search",
    categories: ["books"], contentType: "book", healthQuery: "تاريخ", when: arabicWords,
    licenseNote: "Catalogue records; a record is not a free copy of the book.", rateLimit: "No published quota.",
    url: (p) => `https://openlibrary.org/search.json?${q({ q: `${p.query} language:ara`, limit: p.limit, offset: offset(p), fields: "key,title,author_name" })}`,
    hits: (d) => rows(at(d, "docs")).map((r) => ({ id: r.key, title: r.title, creator: first(r.author_name), url: `https://openlibrary.org${String(r.key)}` })),
  },
  {
    id: "marefa", name: "المعرفة (Marefa)", homepage: "https://www.marefa.org", docs: "https://www.marefa.org/api.php",
    categories: ["education"], contentType: "article", healthQuery: "لبنان", when: arabicWords,
    licenseNote: "Arabic encyclopedia; pages under CC BY-SA unless the page says otherwise.", rateLimit: "No published quota.",
    url: (p) => `https://www.marefa.org/api.php?${q({ action: "query", list: "search", srsearch: p.query, srlimit: p.limit, sroffset: offset(p), format: "json" })}`,
    hits: (d) => rows(at(d, "query", "search")).map((r) => ({ id: r.pageid, title: r.title, url: `https://www.marefa.org/index.php?curid=${String(r.pageid)}`, description: r.snippet })),
  },
  {
    id: "arabic_cookbook", name: "كتاب الطبخ (ويكي الكتب)", homepage: "https://ar.wikibooks.org/wiki/كتاب_الطبخ", docs: "https://ar.wikibooks.org/w/api.php",
    categories: ["education"], contentType: "article", healthQuery: "دجاج", when: arabicWords,
    licenseNote: "Recipes under CC BY-SA 4.0.", rateLimit: "Wikimedia asks for a descriptive User-Agent and serial requests.",
    url: (p) => `https://ar.wikibooks.org/w/api.php?${q({ action: "query", list: "search", srsearch: `${p.query} "كتاب الطبخ"`, srlimit: p.limit, sroffset: offset(p), format: "json" })}`,
    hits: (d) => rows(at(d, "query", "search")).map((r) => ({ id: r.pageid, title: r.title, url: `https://ar.wikibooks.org/?curid=${String(r.pageid)}`, description: r.snippet, license: CCBYSA })),
  },
  {
    id: "wikibooks_cookbook", name: "Wikibooks Cookbook", homepage: "https://en.wikibooks.org/wiki/Cookbook:Table_of_Contents", docs: "https://en.wikibooks.org/w/api.php",
    categories: ["education"], contentType: "article", healthQuery: "bread",
    licenseNote: "Recipes under CC BY-SA 4.0.", rateLimit: "Wikimedia asks for a descriptive User-Agent and serial requests.",
    // Namespace 102 is the Cookbook.
    url: (p) => `https://en.wikibooks.org/w/api.php?${q({ action: "query", list: "search", srsearch: p.query, srnamespace: 102, srlimit: p.limit, sroffset: offset(p), format: "json" })}`,
    hits: (d) => rows(at(d, "query", "search")).map((r) => ({ id: r.pageid, title: String(r.title ?? "").replace(/^Cookbook:/, ""), url: `https://en.wikibooks.org/?curid=${String(r.pageid)}`, description: r.snippet, license: CCBYSA })),
  },
  {
    id: "open_food_facts", name: "Open Food Facts", homepage: "https://world.openfoodfacts.org", docs: "https://search.openfoodfacts.org/docs",
    categories: ["data"], contentType: "article", healthQuery: "hummus",
    licenseNote: "Food product data under the Open Database Licence.", rateLimit: "10 searches a minute.", minIntervalMs: 6000,
    url: (p) => `https://search.openfoodfacts.org/search?${q({ q: p.query, page: p.page, page_size: p.limit, fields: "code,product_name,brands" })}`,
    hits: (d) => rows(at(d, "hits")).map((r) => ({
      id: r.code, title: r.product_name, url: `https://world.openfoodfacts.org/product/${encodeURIComponent(String(r.code))}`,
      creator: Array.isArray(r.brands) ? r.brands.join(", ") : r.brands,
    })),
  },
  {
    id: "world_bank_arabic", name: "وثائق البنك الدولي", homepage: "https://documents.worldbank.org", docs: "https://documents.worldbank.org/en/publication/documents-reports/api",
    categories: ["documents"], contentType: "document", healthQuery: "التعليم", when: arabicWords,
    licenseNote: "World Bank reports in Arabic; most are CC BY 3.0 IGO, each states its own.", rateLimit: "No published quota.",
    url: (p) => `https://search.worldbank.org/api/v2/wds?${q({ format: "json", qterm: p.query, lang_exact: "Arabic", rows: p.limit, os: offset(p), fl: "display_title,url" })}`,
    hits: (d) => Object.values((at(d, "documents") as Record<string, Row>) ?? {}).map((r) => ({
      id: r.id, title: r.display_title, url: String(r.url ?? r.pdfurl ?? "").replace(/^http:/, "https:"),
    })),
  },
  {
    id: "phet", name: "PhET simulations", homepage: "https://phet.colorado.edu", docs: "https://phet.colorado.edu/en/licensing",
    categories: ["education"], contentType: "article", healthQuery: "energy", matches: true,
    licenseNote: "Interactive science and maths simulations, CC BY 4.0, University of Colorado Boulder.", rateLimit: "No published quota.",
    url: (p) => `https://phet.colorado.edu/services/metadata/1.3/simulations?${q({ format: "json", type: "html", locale: searchLanguage(p), summary: "" })}`,
    hits: (d, p) => rows(at(d, "projects")).flatMap((project) => rows(project.simulations)).map((r) => {
      const locale = searchLanguage(p);
      const name = String(r.name);
      return {
        id: name, title: at(r, "localizedSimulations", locale, "title"), url: `https://phet.colorado.edu/${locale}/simulation/${encodeURIComponent(name)}`,
        tags: name.split("-"), language: locale, license: { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
      };
    }),
  },
  {
    id: "libretexts", name: "LibreTexts textbooks", homepage: "https://libretexts.org", docs: "https://commons.libretexts.org",
    categories: ["books", "education"], contentType: "book", healthQuery: "biology",
    licenseNote: "Open textbooks; each states its own licence.", rateLimit: "No published quota.",
    url: (p) => `https://commons.libretexts.org/api/v1/commons/catalog?${q({ search: p.query, activePage: p.page, limit: p.limit })}`,
    hits: (d) => rows(at(d, "books")).map((r) => ({ id: r.bookID, title: r.title, creator: r.author, url: at(r, "links", "online"), thumbnail: r.thumbnail })),
  },
];

export const arabicEducationFoodProviders: readonly ContentProvider[] = ARABIC_EDUCATION_FOOD_SOURCES.map(toProvider);
