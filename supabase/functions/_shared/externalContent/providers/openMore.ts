/**
 * More keyless open sources: health, science, open repositories, open data,
 * children's stories and reference. One factory, one entry per source. Every
 * item links back to its source and carries only the licence the source states.
 */

import { clean, cleanOrNull, getJson, getText, httpsUrl, licenseFromUrl, makeItem, tagList } from "../http.ts";
import type { ContentCategory, ContentLicense, ContentProvider, ContentType, ExternalContentItem, SearchParams } from "../types.ts";

type Row = Record<string, unknown>;

/** What one result needs; the rest is filled by makeItem. */
export interface Hit {
  id: unknown;
  title: unknown;
  url: unknown;
  description?: unknown;
  creator?: unknown;
  published?: unknown;
  thumbnail?: unknown;
  language?: string | null;
  license?: ContentLicense | null;
  attribution?: string | null;
  tags?: unknown;
}

export interface Source {
  id: string;
  name: string;
  homepage: string;
  docs: string;
  categories: readonly ContentCategory[];
  contentType: ContentType;
  licenseNote: string;
  rateLimit: string;
  healthQuery: string;
  minIntervalMs?: number;
  url: (p: SearchParams) => string;
  /** Set for a source whose search is a JSON POST. */
  body?: (p: SearchParams) => Record<string, unknown>;
  hits: (data: unknown, p: SearchParams) => Hit[];
  /** Set for a source whose search answers only with ids: the address of their records. */
  then?: (data: unknown) => string | null;
  /** Set for a source that only some searches should reach. */
  when?: (p: SearchParams) => boolean;
  /** Set for a source that answers in XML. */
  text?: boolean;
  /** Set for a source that only lists everything: results are filtered by the words. */
  matches?: boolean;
  /** Set for a source whose search cannot be paged. */
  onePage?: boolean;
}

const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);
const at = (value: unknown, ...path: Array<string | number>): unknown =>
  path.reduce<unknown>((node, key) => (node as Row | undefined)?.[key as string], value);
const q = (params: Record<string, string | number>) =>
  new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
const offset = (p: SearchParams) => (p.page - 1) * p.limit;
const words = (value: unknown): string => (Array.isArray(value) ? value.join(", ") : String(value ?? ""));

const CC0: ContentLicense = { name: "CC0", url: "https://creativecommons.org/publicdomain/zero/1.0/" };
const CCBY: ContentLicense = { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" };
const PD: ContentLicense = { name: "Public domain", url: null };

export function parseSource(
  source: Pick<Source, "id" | "name" | "contentType" | "hits">,
  data: unknown,
  params: SearchParams = { query: "", categories: [], language: "en", page: 1, limit: 12 },
): ExternalContentItem[] {
  return source.hits(data, params).flatMap((hit) => {
    const id = clean(String(hit.id ?? ""), 200);
    const title = clean(hit.title, 200);
    const url = httpsUrl(hit.url);
    if (!id || !title || !url) return [];
    return [makeItem(source.name, {
      provider: source.id,
      providerItemId: id,
      title,
      description: cleanOrNull(hit.description, 400),
      contentType: source.contentType,
      externalUrl: url,
      thumbnailUrl: httpsUrl(hit.thumbnail),
      creator: cleanOrNull(hit.creator, 160),
      language: hit.language ?? null,
      license: hit.license ?? null,
      attribution: hit.attribution ?? (hit.license ? `${source.name}, ${hit.license.name}` : null),
      tags: tagList(hit.tags, 6),
      publishedAt: typeof hit.published === "string" ? hit.published.slice(0, 10) : null,
    })];
  });
}

const stackExchange = (site: string, p: SearchParams) =>
  `https://api.stackexchange.com/2.3/search/advanced?${q({ q: p.query, site, order: "desc", sort: "relevance", page: p.page, pagesize: p.limit })}`;
const stackHits = (d: unknown): Hit[] => rows(at(d, "items")).map((r) => ({
  id: r.question_id, title: String(r.title ?? "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"), url: r.link,
  creator: at(r, "owner", "display_name"), tags: r.tags, license: { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" },
}));

const mediaWiki = (api: string, p: SearchParams) =>
  `${api}?${q({ action: "query", list: "search", srsearch: p.query, srlimit: p.limit, sroffset: offset(p), format: "json" })}`;
// /?curid= is the one page address every MediaWiki install answers, whatever its URL layout.
const mediaWikiHits = (home: string, d: unknown): Hit[] => rows(at(d, "query", "search")).map((r) => ({
  id: r.pageid, title: r.title, url: `${home}/index.php?curid=${String(r.pageid)}`, description: r.snippet,
}));

const ARABIC_SCRIPT = /[\u0600-\u06ff]/;
const NON_LATIN = new Set(["ar", "fa", "ur", "hi", "bn", "ja", "ko", "zh", "ru"]);

/** The language to search in: the words' script wins over the interface language. */
export function searchLanguage(p: Pick<SearchParams, "query" | "language">): string {
  const lang = p.language.toLowerCase().slice(0, 2);
  if (ARABIC_SCRIPT.test(p.query)) return lang === "fa" || lang === "ur" ? lang : "ar";
  // eslint-disable-next-line no-control-regex
  return NON_LATIN.has(lang) && /^[\x00-\x7f]+$/.test(p.query) ? "en" : lang;
}
const pick = (map: Record<string, string>, p: SearchParams, fallback: string) => map[searchLanguage(p)] ?? fallback;

const TATOEBA_LANGUAGES: Record<string, string> = {
  ar: "ara", bn: "ben", de: "deu", en: "eng", es: "spa", fa: "pes", fr: "fra", hi: "hin", id: "ind", it: "ita",
  ja: "jpn", ko: "kor", nl: "nld", pl: "pol", pt: "por", ru: "rus", tr: "tur", ur: "urd", vi: "vie", zh: "cmn",
};
// MP3Quran's Urdu list answers in Uyghur, so Urdu readers get the Arabic one.
const MP3QURAN_LANGUAGES: Record<string, string> = {
  ar: "ar", bn: "bn", de: "de", en: "eng", es: "es", fa: "fa", fr: "fr", hi: "hi", id: "id", pt: "pt", ru: "ru", tr: "tr", zh: "cn",
};
/** Global Voices editions; the English one has no language prefix. */
const GLOBAL_VOICES: Record<string, string> = {
  ar: "ar.", bn: "bn.", de: "de.", es: "es.", fa: "fa.", fr: "fr.", hi: "hi.", id: "id.", it: "it.", ko: "ko.",
  nl: "nl.", pl: "pl.", pt: "pt.", ru: "ru.", tr: "tr.", ur: "ur.", zh: "zhs.",
};
const same = (codes: string) => Object.fromEntries(codes.split(" ").map((c) => [c, c]));
const VIKIDIA_LANGUAGES = same("ar de en es fr it pt ru");
const WIKINEWS_LANGUAGES = same("ar de en es fa fr it ja ko nl pl pt ru tr zh");
const MDN_LOCALES: Record<string, string> = { es: "es", fr: "fr", ja: "ja", ko: "ko", pt: "pt-BR", ru: "ru", zh: "zh-CN" };
const entities = (value: unknown) => String(value ?? "").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

export const OPEN_SOURCES: readonly Source[] = [
  {
    id: "wikidata", name: "Wikidata", homepage: "https://www.wikidata.org", docs: "https://www.wikidata.org/w/api.php",
    categories: ["data"], contentType: "article", healthQuery: "Beirut",
    licenseNote: "All structured data is CC0.", rateLimit: "Wikimedia asks for a descriptive User-Agent and serial requests.",
    url: (p) => `https://www.wikidata.org/w/api.php?${q({ action: "wbsearchentities", format: "json", type: "item", language: p.language, uselang: p.language, search: p.query, limit: p.limit, continue: offset(p) })}`,
    hits: (d) => rows(at(d, "search")).map((r) => ({ id: r.id, title: r.label, url: r.concepturi ? String(r.concepturi).replace("http:", "https:") : null, description: r.description, license: CC0 })),
  },
  {
    id: "medlineplus", name: "MedlinePlus", homepage: "https://medlineplus.gov", docs: "https://medlineplus.gov/about/developers/webservices/",
    categories: ["education", "documents"], contentType: "article", healthQuery: "diabetes",
    licenseNote: "Health topic summaries from the US National Library of Medicine; credit MedlinePlus.", rateLimit: "85 requests a minute per address.",
    text: true,
    url: (p) => `https://wsearch.nlm.nih.gov/ws/query?${q({ db: p.language === "es" ? "healthTopicsSpanish" : "healthTopics", term: p.query, retstart: offset(p), retmax: p.limit })}`,
    hits: (d) => String(d).split("<document ").slice(1).map((doc) => {
      const url = doc.match(/url="([^"]+)"/)?.[1];
      const field = (name: string) => (doc.match(new RegExp(`<content name="${name}">([\\s\\S]*?)</content>`))?.[1] ?? "")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      return { id: url, title: field("title"), url, description: field("FullSummary"), attribution: "MedlinePlus, US National Library of Medicine" };
    }),
  },
  {
    id: "openfda", name: "openFDA drug labels", homepage: "https://open.fda.gov", docs: "https://open.fda.gov/apis/drug/label/",
    categories: ["data", "documents"], contentType: "document", healthQuery: "aspirin",
    licenseNote: "US government data, public domain (CC0). Not medical advice.", rateLimit: "240 a minute, 1,000 a day without a key.",
    url: (p) => `https://api.fda.gov/drug/label.json?${q({ search: `openfda.generic_name:"${p.query.replace(/"/g, "")}"`, skip: offset(p), limit: p.limit })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.set_id, title: words(at(r, "openfda", "brand_name")) || words(at(r, "openfda", "generic_name")),
      url: `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${encodeURIComponent(String(r.set_id))}`,
      description: words(r.purpose) || words(r.indications_and_usage), creator: words(at(r, "openfda", "manufacturer_name")), license: CC0,
    })),
  },
  {
    id: "clinicaltrials", name: "ClinicalTrials.gov", homepage: "https://clinicaltrials.gov", docs: "https://clinicaltrials.gov/data-api/api",
    categories: ["documents", "data"], contentType: "document", healthQuery: "diabetes",
    licenseNote: "US government registry; credit ClinicalTrials.gov.", rateLimit: "About 50 requests a minute.",
    // The API pages by token, so only the first page is offered.
    url: (p) => `https://clinicaltrials.gov/api/v2/studies?${q({ "query.term": p.query, pageSize: p.page === 1 ? p.limit : 1 })}`,
    hits: (d) => rows(at(d, "studies")).map((r) => {
      const id = at(r, "protocolSection", "identificationModule", "nctId");
      return {
        id, title: at(r, "protocolSection", "identificationModule", "briefTitle"), url: `https://clinicaltrials.gov/study/${String(id)}`,
        description: at(r, "protocolSection", "descriptionModule", "briefSummary"), attribution: "ClinicalTrials.gov",
      };
    }),
  },
  {
    id: "plos", name: "PLOS", homepage: "https://plos.org", docs: "https://api.plos.org/solr/search-fields/",
    categories: ["documents"], contentType: "article", healthQuery: "water",
    licenseNote: "Open-access journal articles under CC BY 4.0.", rateLimit: "10 requests a minute.", minIntervalMs: 6000,
    url: (p) => `https://api.plos.org/search?${q({ q: p.query, fl: "id,title_display,author_display,publication_date,abstract", fq: "doc_type:full", start: offset(p), rows: p.limit, wt: "json" })}`,
    hits: (d) => rows(at(d, "response", "docs")).map((r) => ({
      id: r.id, title: r.title_display, url: `https://doi.org/${String(r.id)}`, description: words(r.abstract),
      creator: words(r.author_display), published: r.publication_date, license: CCBY,
    })),
  },
  {
    id: "zenodo", name: "Zenodo", homepage: "https://zenodo.org", docs: "https://developers.zenodo.org",
    categories: ["documents", "data"], contentType: "document", healthQuery: "climate",
    licenseNote: "Open research deposits; each record states its own licence.", rateLimit: "30 requests a minute without a token.",
    url: (p) => `https://zenodo.org/api/records?${q({ q: p.query, size: p.limit, page: p.page })}`,
    hits: (d) => rows(at(d, "hits", "hits")).map((r) => {
      const licence = at(r, "metadata", "license", "id");
      return {
        id: r.id, title: r.title, url: at(r, "links", "self_html"), description: at(r, "metadata", "description"),
        creator: rows(at(r, "metadata", "creators")).map((c) => c.name).join(", "), published: at(r, "metadata", "publication_date"),
        license: licence ? { name: String(licence).toUpperCase().replace(/-/g, " "), url: null } : null,
      };
    }),
  },
  {
    id: "figshare", name: "figshare", homepage: "https://figshare.com", docs: "https://docs.figshare.com",
    categories: ["documents", "data"], contentType: "document", healthQuery: "climate",
    licenseNote: "Public research outputs; the licence is on each item's page.", rateLimit: "No fixed quota.",
    // Its search is a POST; the GET list ignores the words.
    url: () => "https://api.figshare.com/v2/articles/search",
    body: (p) => ({ search_for: p.query, page: p.page, page_size: p.limit }),
    hits: (d) => rows(d).map((r) => ({ id: r.id, title: r.title, url: r.url_public_html, published: r.published_date, thumbnail: r.thumb })),
  },
  {
    id: "hal", name: "HAL open archive", homepage: "https://hal.science", docs: "https://api.archives-ouvertes.fr/docs/search",
    categories: ["documents"], contentType: "article", healthQuery: "climate",
    licenseNote: "French national open archive; each deposit states its own licence.", rateLimit: "No fixed quota.",
    url: (p) => `https://api.archives-ouvertes.fr/search/?${q({ q: p.query, start: offset(p), rows: p.limit, wt: "json", fl: "halId_s,title_s,uri_s,authFullName_s,producedDate_s,licence_s,abstract_s" })}`,
    hits: (d) => rows(at(d, "response", "docs")).map((r) => ({
      id: r.halId_s, title: words(r.title_s), url: r.uri_s, description: words(r.abstract_s), creator: words(r.authFullName_s),
      published: r.producedDate_s, license: licenseFromUrl(r.licence_s),
    })),
  },
  {
    id: "cern_open_data", name: "CERN Open Data", homepage: "https://opendata.cern.ch", docs: "https://opendata.cern.ch/docs",
    categories: ["data", "education"], contentType: "dataset", healthQuery: "higgs",
    licenseNote: "Particle-physics datasets and teaching material, mostly CC0.", rateLimit: "No fixed quota.",
    url: (p) => `https://opendata.cern.ch/api/records/?${q({ q: p.query, page: p.page, size: p.limit })}`,
    hits: (d) => rows(at(d, "hits", "hits")).map((r) => ({
      id: at(r, "metadata", "recid"), title: at(r, "metadata", "title"), url: `https://opendata.cern.ch/record/${String(at(r, "metadata", "recid"))}`,
      description: at(r, "metadata", "abstract", "description"), license: at(r, "metadata", "license", "attribution") === "CC0-1.0" ? CC0 : null,
    })),
  },
  {
    id: "data_europa", name: "data.europa.eu", homepage: "https://data.europa.eu", docs: "https://data.europa.eu/api/hub/search/",
    categories: ["data"], contentType: "dataset", healthQuery: "education",
    licenseNote: "European open-data portal; each dataset states its own licence.", rateLimit: "No fixed quota.",
    url: (p) => `https://data.europa.eu/api/hub/search/search?${q({ q: p.query, filters: "dataset", page: p.page - 1, limit: p.limit })}`,
    hits: (d) => rows(at(d, "result", "results")).map((r) => {
      const text = (node: unknown) => at(node, "en") ?? Object.values((node as Row) ?? {})[0];
      return {
        id: r.id, title: text(r.title), url: `https://data.europa.eu/data/datasets/${encodeURIComponent(String(r.id))}?locale=en`,
        description: text(r.description), creator: at(r, "publisher", "name"),
      };
    }),
  },
  {
    id: "stack_overflow", name: "Stack Overflow", homepage: "https://stackoverflow.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "screen reader",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key.",
    url: (p) => `https://api.stackexchange.com/2.3/search/advanced?${q({ q: p.query, site: "stackoverflow", order: "desc", sort: "relevance", page: p.page, pagesize: p.limit })}`,
    hits: (d) => rows(at(d, "items")).map((r) => ({
      id: r.question_id, title: String(r.title ?? "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"), url: r.link,
      creator: at(r, "owner", "display_name"), tags: r.tags, license: { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" },
    })),
  },
  {
    id: "ror", name: "Research Organization Registry", homepage: "https://ror.org", docs: "https://ror.readme.io",
    categories: ["data", "education"], contentType: "article", healthQuery: "Beirut",
    licenseNote: "Registry of universities and research bodies, CC0.", rateLimit: "2,000 requests in five minutes.",
    url: (p) => `https://api.ror.org/v2/organizations?${q({ query: p.query, page: p.page })}`,
    hits: (d) => rows(at(d, "items")).slice(0, 12).map((r) => ({
      id: String(r.id).split("/").pop(), title: (rows(r.names).find((n) => (n.types as string[] | undefined)?.includes("ror_display")) ?? rows(r.names)[0])?.value,
      url: rows(r.links).find((l) => l.type === "website")?.value ?? r.id,
      description: [at(r, "locations", 0, "geonames_details", "name"), at(r, "locations", 0, "geonames_details", "country_name")].filter(Boolean).join(", "), license: CC0,
    })),
  },
  {
    id: "storyweaver", name: "StoryWeaver", homepage: "https://storyweaver.org.in", docs: "https://storyweaver.org.in/en/open-content",
    categories: ["books", "education"], contentType: "book", healthQuery: "cat",
    licenseNote: "Illustrated children's stories by Pratham Books and partners, CC BY 4.0.", rateLimit: "No published quota.",
    url: (p) => `https://storyweaver.org.in/api/v1/books-search?${q({ query: p.query, page: p.page, per_page: p.limit })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({
      id: r.id, title: r.title, url: `https://storyweaver.org.in/en/stories/${String(r.slug)}`, description: r.description,
      creator: rows(r.authors).map((a) => a.name).join(", "), thumbnail: at(r, "coverImage", "sizes", 0, "url"), license: CCBY,
      tags: [r.language],
    })),
  },
  {
    id: "gbif", name: "GBIF", homepage: "https://www.gbif.org", docs: "https://techdocs.gbif.org/en/openapi/",
    categories: ["data", "education"], contentType: "article", healthQuery: "cedar",
    licenseNote: "Species names and descriptions from the GBIF backbone, CC BY 4.0.", rateLimit: "No fixed quota.",
    url: (p) => `https://api.gbif.org/v1/species/search?${q({ q: p.query, datasetKey: "d7dddbf4-2cf0-4f39-9b2a-bb099caae36c", offset: offset(p), limit: p.limit })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.key, title: r.scientificName, url: `https://www.gbif.org/species/${String(r.key)}`,
      description: [r.rank, r.kingdom, r.family].filter(Boolean).join(", "), license: CCBY,
    })),
  },
  // Reference, language, science, history, culture and code (probed 2026-12-28).
  {
    id: "vam", name: "Victoria and Albert Museum", homepage: "https://www.vam.ac.uk", docs: "https://developers.vam.ac.uk",
    categories: ["images"], contentType: "article", healthQuery: "cat",
    licenseNote: "Collection records link to the museum's page; reuse of its images follows the museum's own terms.", rateLimit: "No published quota.",
    url: (p) => `https://api.vam.ac.uk/v2/objects/search?${q({ q: p.query, page: p.page, page_size: p.limit })}`,
    hits: (d) => rows(at(d, "records")).map((r) => ({
      id: r.systemNumber, title: r._primaryTitle || r.objectType, url: `https://collections.vam.ac.uk/item/${String(r.systemNumber)}/`,
      description: [r.objectType, r._primaryPlace, r._primaryDate].filter(Boolean).join(", "), creator: at(r, "_primaryMaker", "name"),
    })),
  },
  {
    id: "datamuse", name: "Datamuse", homepage: "https://www.datamuse.com", docs: "https://www.datamuse.com/api/",
    categories: ["education"], contentType: "article", healthQuery: "happy",
    licenseNote: "Related English words and short definitions from Datamuse; each word links to Wiktionary.", rateLimit: "100,000 requests a day without a key.",
    onePage: true,
    url: (p) => `https://api.datamuse.com/words?${q({ ml: p.query, md: "d", max: p.limit })}`,
    hits: (d) => rows(d).map((r) => ({
      id: r.word, title: r.word, url: `https://en.wiktionary.org/wiki/${encodeURIComponent(String(r.word))}`,
      description: String((r.defs as string[] | undefined)?.[0] ?? "").replace(/^\w+\t/, ""), language: "en",
    })),
  },
  {
    id: "tatoeba", name: "Tatoeba", homepage: "https://tatoeba.org", docs: "https://api.tatoeba.org/unstable",
    categories: ["education"], contentType: "article", healthQuery: "hello",
    licenseNote: "Example sentences for language learners; each states its own licence, mostly CC BY 2.0 FR.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://api.tatoeba.org/v1/sentences?${q({ q: p.query, lang: pick(TATOEBA_LANGUAGES, p, "eng"), sort: "relevance", limit: p.limit })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({
      id: r.id, title: r.text, url: `https://tatoeba.org/en/sentences/show/${String(r.id)}`, creator: r.owner,
      license: r.license ? { name: String(r.license), url: null } : null,
    })),
  },
  {
    id: "nominatim", name: "OpenStreetMap places", homepage: "https://www.openstreetmap.org", docs: "https://nominatim.org/release-docs/latest/api/Search/",
    categories: ["data"], contentType: "article", healthQuery: "Sidon", minIntervalMs: 1100,
    licenseNote: "Data (c) OpenStreetMap contributors, ODbL 1.0.", rateLimit: "One request a second.",
    onePage: true,
    url: (p) => `https://nominatim.openstreetmap.org/search?${q({ q: p.query, format: "jsonv2", "accept-language": p.language, limit: p.limit })}`,
    hits: (d) => rows(d).map((r) => ({
      id: `${String(r.osm_type)}/${String(r.osm_id)}`, title: r.name || r.display_name,
      url: `https://www.openstreetmap.org/${String(r.osm_type)}/${String(r.osm_id)}`, description: r.display_name,
      license: { name: "ODbL 1.0", url: "https://opendatacommons.org/licenses/odbl/1-0/" }, attribution: "(c) OpenStreetMap contributors",
    })),
  },
  {
    id: "oeis", name: "Online Encyclopedia of Integer Sequences", homepage: "https://oeis.org", docs: "https://oeis.org/wiki/Welcome",
    categories: ["education", "data"], contentType: "article", healthQuery: "fibonacci",
    licenseNote: "OEIS entries under CC BY-SA 4.0.", rateLimit: "No published quota.",
    url: (p) => `https://oeis.org/search?${q({ q: p.query, fmt: "json", start: offset(p) })}`,
    hits: (d) => rows(d).slice(0, 10).map((r) => {
      const id = `A${String(r.number).padStart(6, "0")}`;
      return { id, title: `${id}: ${String(r.name)}`, url: `https://oeis.org/${id}`, description: r.data, license: { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" } };
    }),
  },
  {
    id: "zbmath", name: "zbMATH Open", homepage: "https://zbmath.org", docs: "https://api.zbmath.org/v1/",
    categories: ["documents", "education"], contentType: "article", healthQuery: "prime",
    licenseNote: "Mathematics literature index; zbMATH Open data under CC BY-SA 4.0.", rateLimit: "No published quota.",
    url: (p) => `https://api.zbmath.org/v1/document/_search?${q({ search_string: p.query, page: p.page - 1, results_per_page: p.limit })}`,
    hits: (d) => rows(at(d, "result")).map((r) => ({
      id: r.id, title: at(r, "title", "title"), url: `https://zbmath.org/${String(r.identifier ?? r.id)}`,
      creator: rows(at(r, "contributors", "authors")).map((a) => a.name).join("; "), published: String(r.year ?? ""),
    })),
  },
  {
    id: "pubchem", name: "PubChem", homepage: "https://pubchem.ncbi.nlm.nih.gov", docs: "https://pubchem.ncbi.nlm.nih.gov/docs/pug-rest",
    categories: ["data", "education"], contentType: "article", healthQuery: "aspirin",
    licenseNote: "Chemical records from the US National Library of Medicine; search by compound name.", rateLimit: "Five requests a second.",
    url: (p) => `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/${encodeURIComponent(p.query)}/property/Title,MolecularFormula,IUPACName/JSON`,
    hits: (d) => rows(at(d, "PropertyTable", "Properties")).slice(0, 5).map((r) => ({
      id: r.CID, title: r.Title, url: `https://pubchem.ncbi.nlm.nih.gov/compound/${String(r.CID)}`,
      description: [r.MolecularFormula, r.IUPACName].filter(Boolean).join(", "), attribution: "PubChem",
    })),
  },
  {
    id: "uniprot", name: "UniProt", homepage: "https://www.uniprot.org", docs: "https://www.uniprot.org/help/api",
    categories: ["data", "education"], contentType: "article", healthQuery: "insulin",
    licenseNote: "Protein knowledge base under CC BY 4.0.", rateLimit: "No fixed quota.",
    onePage: true,
    url: (p) => `https://rest.uniprot.org/uniprotkb/search?${q({ query: p.query, format: "json", size: p.limit, fields: "accession,protein_name,organism_name" })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.primaryAccession, title: at(r, "proteinDescription", "recommendedName", "fullName", "value") || r.primaryAccession,
      url: `https://www.uniprot.org/uniprotkb/${String(r.primaryAccession)}`, description: at(r, "organism", "scientificName"), license: CCBY,
    })),
  },
  {
    id: "eric", name: "ERIC", homepage: "https://eric.ed.gov", docs: "https://eric.ed.gov/?api",
    categories: ["education", "documents"], contentType: "document", healthQuery: "braille",
    licenseNote: "US Department of Education research index; credit ERIC.", rateLimit: "No published quota.",
    url: (p) => `https://api.ies.ed.gov/eric/?${q({ search: p.query, format: "json", start: offset(p), rows: p.limit })}`,
    hits: (d) => rows(at(d, "response", "docs")).map((r) => ({
      id: r.id, title: r.title, url: `https://eric.ed.gov/?id=${String(r.id)}`, description: r.description,
      creator: words(r.author), published: String(r.publicationdateyear ?? ""), attribution: "ERIC",
    })),
  },
  {
    id: "worldbank", name: "World Bank documents", homepage: "https://documents.worldbank.org", docs: "https://documents.worldbank.org/en/publication/documents-reports/api",
    categories: ["documents", "data"], contentType: "document", healthQuery: "Lebanon",
    licenseNote: "Reports published by the World Bank; reuse follows the licence on each document.", rateLimit: "No published quota.",
    url: (p) => `https://search.worldbank.org/api/v3/wds?${q({ format: "json", qterm: p.query, rows: p.limit, os: offset(p) })}`,
    hits: (d) => Object.values((at(d, "documents") as Record<string, Row>) ?? {}).map((r) => ({
      id: r.id, title: r.display_title, url: String(r.url ?? "").replace("http:", "https:"), description: at(r, "abstracts", "cdata!"),
      published: r.docdt,
    })),
  },
  {
    id: "nobel", name: "Nobel Prize", homepage: "https://www.nobelprize.org", docs: "https://www.nobelprize.org/about/developer-zone-2/",
    categories: ["education", "data"], contentType: "article", healthQuery: "curie",
    licenseNote: "Laureates from the Nobel Prize open data, CC0; search by name.", rateLimit: "No published quota.",
    url: (p) => `https://api.nobelprize.org/2.1/laureates?${q({ name: p.query, offset: offset(p), limit: p.limit })}`,
    hits: (d) => rows(at(d, "laureates")).map((r) => ({
      id: r.id, title: at(r, "knownName", "en") || at(r, "orgName", "en"), url: `https://www.nobelprize.org/laureate/${String(r.id)}`,
      description: rows(r.nobelPrizes).map((n) => `${String(at(n, "category", "en"))} ${String(n.awardYear)}`).join(", "), license: CC0,
    })),
  },
  {
    id: "tvmaze", name: "TVmaze", homepage: "https://www.tvmaze.com", docs: "https://www.tvmaze.com/api",
    categories: ["video"], contentType: "article", healthQuery: "planet",
    licenseNote: "Television programme information under CC BY-SA 4.0; not the programmes themselves.", rateLimit: "20 requests in 10 seconds.",
    onePage: true,
    url: (p) => `https://api.tvmaze.com/search/shows?${q({ q: p.query })}`,
    hits: (d) => rows(d).map((r) => ({
      id: at(r, "show", "id"), title: at(r, "show", "name"), url: at(r, "show", "url"), description: at(r, "show", "summary"),
      published: at(r, "show", "premiered"), thumbnail: at(r, "show", "image", "medium"), license: { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" },
    })),
  },
  {
    id: "spaceflight_news", name: "Spaceflight News", homepage: "https://spaceflightnewsapi.net", docs: "https://api.spaceflightnewsapi.net/v4/docs/",
    categories: ["education"], contentType: "article", healthQuery: "mars",
    licenseNote: "Headlines that link to the publisher's own article.", rateLimit: "No fixed quota.",
    url: (p) => `https://api.spaceflightnewsapi.net/v4/articles/?${q({ search: p.query, limit: p.limit, offset: offset(p) })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.id, title: r.title, url: r.url, description: r.summary, creator: r.news_site, published: r.published_at, thumbnail: r.image_url,
    })),
  },
  {
    id: "worms", name: "World Register of Marine Species", homepage: "https://www.marinespecies.org", docs: "https://www.marinespecies.org/rest/",
    categories: ["data", "education"], contentType: "article", healthQuery: "Delphinus",
    licenseNote: "Marine species names under CC BY 4.0; search by scientific name.", rateLimit: "No published quota.",
    url: (p) => `https://www.marinespecies.org/rest/AphiaRecordsByName/${encodeURIComponent(p.query)}?${q({ like: "true", marine_only: "true", offset: offset(p) + 1 })}`,
    hits: (d) => rows(d).slice(0, 12).map((r) => ({
      id: r.AphiaID, title: r.scientificname, url: r.url, description: [r.rank, r.kingdom, r.family].filter(Boolean).join(", "), license: CCBY,
    })),
  },
  {
    id: "who_gho", name: "WHO health indicators", homepage: "https://www.who.int/data/gho", docs: "https://www.who.int/data/gho/info/gho-odata-api",
    categories: ["data"], contentType: "dataset", healthQuery: "malaria",
    licenseNote: "Indicator names from the WHO Global Health Observatory; credit WHO.", rateLimit: "No published quota.",
    url: (p) => `https://ghoapi.azureedge.net/api/Indicator?${q({ $filter: `contains(IndicatorName,'${p.query.replace(/'/g, "''")}')`, $top: p.limit, $skip: offset(p) })}`,
    hits: (d) => rows(at(d, "value")).map((r) => ({
      id: r.IndicatorCode, title: r.IndicatorName, url: `https://ghoapi.azureedge.net/api/${encodeURIComponent(String(r.IndicatorCode))}`, attribution: "World Health Organization",
    })),
  },
  {
    id: "federal_register", name: "US Federal Register", homepage: "https://www.federalregister.gov", docs: "https://www.federalregister.gov/developers/documentation/api/v1",
    categories: ["documents"], contentType: "document", healthQuery: "disability",
    licenseNote: "United States government documents, public domain.", rateLimit: "No published quota.",
    url: (p) => `https://www.federalregister.gov/api/v1/documents.json?${q({ "conditions[term]": p.query, per_page: p.limit, page: p.page })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.document_number, title: r.title, url: r.html_url, description: r.abstract, published: r.publication_date, license: PD,
    })),
  },
  {
    id: "npm", name: "npm packages", homepage: "https://www.npmjs.com", docs: "https://github.com/npm/registry/blob/main/docs/REGISTRY-API.md",
    categories: ["education", "data"], contentType: "article", healthQuery: "accessibility",
    licenseNote: "Open-source JavaScript packages; each states its own licence.", rateLimit: "No published quota.",
    url: (p) => `https://registry.npmjs.org/-/v1/search?${q({ text: p.query, size: p.limit, from: offset(p) })}`,
    hits: (d) => rows(at(d, "objects")).map((r) => ({
      id: at(r, "package", "name"), title: at(r, "package", "name"), url: at(r, "package", "links", "npm"),
      description: at(r, "package", "description"), published: at(r, "package", "date"),
    })),
  },
  {
    id: "crates", name: "crates.io", homepage: "https://crates.io", docs: "https://crates.io/data-access",
    categories: ["education", "data"], contentType: "article", healthQuery: "accessibility", minIntervalMs: 1100,
    licenseNote: "Open-source Rust packages; each states its own licence.", rateLimit: "One request a second.",
    url: (p) => `https://crates.io/api/v1/crates?${q({ q: p.query, page: p.page, per_page: p.limit })}`,
    hits: (d) => rows(at(d, "crates")).map((r) => ({
      id: r.id, title: r.name, url: `https://crates.io/crates/${encodeURIComponent(String(r.name))}`, description: r.description, published: r.updated_at,
    })),
  },
  {
    id: "gitlab", name: "GitLab projects", homepage: "https://gitlab.com", docs: "https://docs.gitlab.com/ee/api/projects.html",
    categories: ["education", "data"], contentType: "article", healthQuery: "accessibility",
    licenseNote: "Public source-code projects; each states its own licence.", rateLimit: "Per-address limit without a token.",
    url: (p) => `https://gitlab.com/api/v4/projects?${q({ search: p.query, per_page: p.limit, page: p.page, order_by: "star_count" })}`,
    hits: (d) => rows(d).map((r) => ({
      id: r.id, title: r.name_with_namespace, url: r.web_url, description: r.description, published: r.last_activity_at,
    })),
  },
  {
    id: "hacker_news", name: "Hacker News", homepage: "https://news.ycombinator.com", docs: "https://hn.algolia.com/api",
    categories: ["education"], contentType: "article", healthQuery: "accessibility",
    licenseNote: "Story headlines that link to the discussion.", rateLimit: "10,000 requests an hour.",
    url: (p) => `https://hn.algolia.com/api/v1/search?${q({ query: p.query, tags: "story", page: p.page - 1, hitsPerPage: p.limit })}`,
    hits: (d) => rows(at(d, "hits")).map((r) => ({
      id: r.objectID, title: r.title, url: `https://news.ycombinator.com/item?id=${String(r.objectID)}`, creator: r.author, published: r.created_at,
    })),
  },
  {
    id: "quran", name: "Quran.com", homepage: "https://quran.com", docs: "https://api-docs.quran.com",
    categories: ["books", "education"], contentType: "book", healthQuery: "الرحمة",
    licenseNote: "Verses of the Quran with a link to Quran.com.", rateLimit: "No published quota.",
    url: (p) => `https://api.quran.com/api/v4/search?${q({ q: p.query, size: p.limit, page: p.page })}`,
    hits: (d) => rows(at(d, "search", "results")).map((r) => ({
      id: r.verse_key, title: r.text, url: `https://quran.com/${String(r.verse_key).replace(":", "/")}`, description: String(r.verse_key),
    })),
  },
  {
    id: "gpodder", name: "gpodder.net podcasts", homepage: "https://gpodder.net", docs: "https://gpoddernet.readthedocs.io/en/latest/api/",
    categories: ["audio"], contentType: "podcast", healthQuery: "science",
    licenseNote: "Podcast directory; every programme stays the property of its publisher.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://gpodder.net/search.json?${q({ q: p.query })}`,
    hits: (d) => rows(d).slice(0, 12).map((r) => ({
      id: r.url, title: r.title, url: r.website || r.url, description: r.description, creator: r.author, thumbnail: r.logo_url,
    })),
  },
  {
    id: "freetogame", name: "FreeToGame", homepage: "https://www.freetogame.com", docs: "https://www.freetogame.com/api-doc",
    categories: ["data"], contentType: "article", healthQuery: "war",
    licenseNote: "Free-to-play games, with a link back to FreeToGame.", rateLimit: "Ten requests a second.",
    // The API has no text search: the list is small, so it is filtered here.
    url: () => "https://www.freetogame.com/api/games",
    hits: (d) => rows(d).map((r) => ({
      id: r.id, title: r.title, url: r.freetogame_profile_url, description: r.short_description, creator: r.publisher,
      published: r.release_date, thumbnail: r.thumbnail, tags: [r.genre, r.platform], attribution: "FreeToGame.com",
    })),
    matches: true,
  },
  {
    id: "open5e", name: "Open5e tabletop rules", homepage: "https://open5e.com", docs: "https://api.open5e.com",
    categories: ["education", "data"], contentType: "article", healthQuery: "dragon",
    licenseNote: "Open tabletop role-playing rules under the Open Game License or CC BY 4.0.", rateLimit: "No published quota.",
    url: (p) => `https://api.open5e.com/v1/monsters/?${q({ search: p.query, page: p.page, limit: p.limit })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.slug, title: r.name, url: `https://open5e.com/monsters/${String(r.slug)}`, description: [r.size, r.type, r.alignment].filter(Boolean).join(", "), creator: r.document__title,
    })),
  },
  {
    id: "pleiades", name: "Pleiades ancient places", homepage: "https://pleiades.stoa.org", docs: "https://pleiades.stoa.org/help/api",
    categories: ["education", "data"], contentType: "article", healthQuery: "Tyre",
    licenseNote: "Gazetteer of ancient places under CC BY 3.0.", rateLimit: "No published quota.",
    text: true,
    url: (p) => `https://pleiades.stoa.org/search_rss?${q({ SearchableText: p.query, portal_type: "Place", b_start: offset(p) })}`,
    hits: (d) => String(d).split(/<item[\s>]/).slice(1).map((item) => {
      const tag = (name: string) => item.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1]?.trim();
      return { id: tag("link"), title: tag("title"), url: tag("link"), description: tag("description"), license: { name: "CC BY 3.0", url: "https://creativecommons.org/licenses/by/3.0/" } };
    }),
  },
  {
    id: "nb_no", name: "National Library of Norway", homepage: "https://www.nb.no", docs: "https://api.nb.no/catalog/v1/swagger-ui/index.html",
    categories: ["books", "documents"], contentType: "document", healthQuery: "Beirut",
    licenseNote: "Catalogue records; access to each work is stated on its page.", rateLimit: "No published quota.",
    url: (p) => `https://api.nb.no/catalog/v1/items?${q({ q: p.query, page: p.page - 1, size: p.limit })}`,
    hits: (d) => rows(at(d, "_embedded", "items")).map((r) => ({
      id: r.id, title: at(r, "metadata", "title"), url: `https://www.nb.no/items/${String(r.id)}`,
      creator: words(at(r, "metadata", "creators")), published: String(at(r, "metadata", "originInfo", "issued") ?? ""),
    })),
  },
  {
    id: "libris", name: "LIBRIS Sweden", homepage: "https://libris.kb.se", docs: "https://libris.kb.se/help/xsearch_eng.jsp",
    categories: ["books"], contentType: "book", healthQuery: "Beirut",
    licenseNote: "Catalogue records of Swedish libraries, CC0.", rateLimit: "No published quota.",
    url: (p) => `https://libris.kb.se/xsearch?${q({ query: p.query, format: "json", start: offset(p) + 1, n: p.limit })}`,
    hits: (d) => rows(at(d, "xsearch", "list")).map((r) => ({
      id: r.identifier, title: words(r.title), url: String(r.identifier ?? "").replace("http:", "https:"), creator: words(r.creator), published: words(r.date), license: CC0,
    })),
  },
  {
    id: "dnb", name: "German National Library", homepage: "https://www.dnb.de", docs: "https://www.dnb.de/sru",
    categories: ["books","documents"], contentType: "book", healthQuery: "braille",
    licenseNote: "Catalogue records of the Deutsche Nationalbibliothek, CC0.", rateLimit: "No published quota.",
    text: true,
    url: (p) => `https://services.dnb.de/sru/dnb?${q({ version: "1.1", operation: "searchRetrieve", query: p.query, recordSchema: "oai_dc", startRecord: offset(p) + 1, maximumRecords: p.limit })}`,
    hits: (d) => String(d).split("<record>").slice(1).map((record) => {
      const field = (name: string) => record.match(new RegExp(`<dc:${name}[^>]*>([\\s\\S]*?)</dc:${name}>`))?.[1];
      const id = record.match(/xsi:type="(?:dnb:)?IDN">([^<]+)</)?.[1] ?? record.match(/<dc:identifier[^>]*IDN[^>]*>([^<]+)</)?.[1];
      return { id, title: field("title"), url: id ? `https://d-nb.info/${id}` : null, creator: field("creator"), published: field("date"), license: CC0 };
    }),
  },
  {
    id: "chembl", name: "ChEMBL", homepage: "https://www.ebi.ac.uk/chembl/", docs: "https://chembl.gitbook.io/chembl-interface-documentation/web-services",
    categories: ["data","education"], contentType: "article", healthQuery: "aspirin",
    licenseNote: "Drug-like molecules, CC BY-SA 3.0.", rateLimit: "No published quota.",
    url: (p) => `https://www.ebi.ac.uk/chembl/api/data/molecule/search?${q({ q: p.query, format: "json", limit: p.limit, offset: offset(p) })}`,
    hits: (d) => rows(at(d, "molecules")).map((r) => ({
      id: r.molecule_chembl_id, title: r.pref_name || r.molecule_chembl_id, url: `https://www.ebi.ac.uk/chembl/explore/compound/${String(r.molecule_chembl_id)}`,
      description: r.molecule_type, license: { name: "CC BY-SA 3.0", url: "https://creativecommons.org/licenses/by-sa/3.0/" },
    })),
  },
  {
    id: "data_gov_uk", name: "data.gov.uk", homepage: "https://data.gov.uk", docs: "https://guidance.data.gov.uk",
    categories: ["data"], contentType: "dataset", healthQuery: "disability",
    licenseNote: "United Kingdom open data; each dataset states its licence, mostly Open Government Licence.", rateLimit: "No published quota.",
    url: (p) => `https://ckan.publishing.service.gov.uk/api/3/action/package_search?${q({ q: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "result", "results")).map((r) => ({
      id: r.id, title: r.title, url: `https://www.data.gov.uk/dataset/${String(r.id)}/${String(r.name)}`, description: r.notes, creator: at(r, "organization", "title"),
    })),
  },
  {
    id: "data_gouv_fr", name: "data.gouv.fr", homepage: "https://www.data.gouv.fr", docs: "https://doc.data.gouv.fr/api/",
    categories: ["data"], contentType: "dataset", healthQuery: "sante",
    licenseNote: "French open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://www.data.gouv.fr/api/1/datasets/?${q({ q: p.query, page: p.page, page_size: p.limit })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({ id: r.id, title: r.title, url: r.page, description: r.description, creator: at(r, "organization", "name") })),
  },
  {
    id: "hugging_face", name: "Hugging Face models", homepage: "https://huggingface.co", docs: "https://huggingface.co/docs/hub/api",
    categories: ["data","education"], contentType: "article", healthQuery: "arabic",
    licenseNote: "Public machine-learning models; each states its own licence.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://huggingface.co/api/models?${q({ search: p.query, limit: p.limit })}`,
    hits: (d) => rows(d).map((r) => ({ id: r.id, title: r.id, url: `https://huggingface.co/${String(r.id)}`, description: r.pipeline_tag, published: r.createdAt })),
  },
  {
    id: "nasa_ntrs", name: "NASA technical reports", homepage: "https://ntrs.nasa.gov", docs: "https://ntrs.nasa.gov/api/openapi/",
    categories: ["documents","education"], contentType: "document", healthQuery: "mars",
    licenseNote: "NASA technical reports; each record states its copyright.", rateLimit: "No published quota.",
    url: (p) => `https://ntrs.nasa.gov/api/citations/search?${q({ q: p.query, "page.size": p.limit, "page.from": offset(p) })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.id, title: r.title, url: `https://ntrs.nasa.gov/citations/${String(r.id)}`, description: r.abstract, published: r.distributionDate,
    })),
  },
  {
    id: "osti", name: "US Department of Energy research", homepage: "https://www.osti.gov", docs: "https://www.osti.gov/api/v1/docs",
    categories: ["documents"], contentType: "document", healthQuery: "solar",
    licenseNote: "United States Department of Energy research records.", rateLimit: "No published quota.",
    url: (p) => `https://www.osti.gov/api/v1/records?${q({ q: p.query, rows: p.limit, page: p.page })}`,
    hits: (d) => rows(d).map((r) => ({
      id: r.osti_id, title: r.title, url: `https://www.osti.gov/biblio/${String(r.osti_id)}`, description: r.description, creator: words(r.authors), published: r.publication_date,
    })),
  },
  {
    id: "usgs_publications", name: "US Geological Survey publications", homepage: "https://pubs.usgs.gov", docs: "https://pubs.usgs.gov/documentation/web_service_documentation",
    categories: ["documents","education"], contentType: "document", healthQuery: "earthquake",
    licenseNote: "United States government publications about the earth.", rateLimit: "No published quota.",
    url: (p) => `https://pubs.usgs.gov/pubs-services/publication?${q({ q: p.query, page_size: p.limit, page_number: p.page })}`,
    hits: (d) => rows(at(d, "records")).map((r) => ({
      id: r.indexId, title: r.title, url: `https://pubs.usgs.gov/publication/${String(r.indexId)}`, description: r.docAbstract, published: String(r.publicationYear ?? ""),
    })),
  },
  {
    id: "packagist", name: "Packagist", homepage: "https://packagist.org", docs: "https://packagist.org/apidoc",
    categories: ["education","data"], contentType: "article", healthQuery: "accessibility",
    licenseNote: "Open-source PHP packages; each states its own licence.", rateLimit: "No published quota.",
    url: (p) => `https://packagist.org/search.json?${q({ q: p.query, per_page: p.limit, page: p.page })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({ id: r.name, title: r.name, url: r.url, description: r.description })),
  },
  {
    id: "rubygems", name: "RubyGems", homepage: "https://rubygems.org", docs: "https://guides.rubygems.org/rubygems-org-api/",
    categories: ["education","data"], contentType: "article", healthQuery: "accessibility",
    licenseNote: "Open-source Ruby packages; each states its own licence.", rateLimit: "No published quota.",
    url: (p) => `https://rubygems.org/api/v1/search.json?${q({ query: p.query, page: p.page })}`,
    hits: (d) => rows(d).map((r) => ({ id: r.name, title: r.name, url: r.project_uri, description: r.info, creator: r.authors })),
  },
  {
    id: "nuget", name: "NuGet", homepage: "https://www.nuget.org", docs: "https://learn.microsoft.com/nuget/api/search-query-service-resource",
    categories: ["education","data"], contentType: "article", healthQuery: "accessibility",
    licenseNote: ".NET packages; each states its own licence.", rateLimit: "No published quota.",
    url: (p) => `https://azuresearch-usnc.nuget.org/query?${q({ q: p.query, take: p.limit, skip: offset(p) })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({ id: r.id, title: r.id, url: `https://www.nuget.org/packages/${String(r.id)}`, description: r.description, creator: words(r.authors) })),
  },
  {
    id: "math_stackexchange", name: "Mathematics Stack Exchange", homepage: "https://math.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "prime",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared with Stack Overflow.",
    url: (p) => stackExchange("math", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "history_stackexchange", name: "History Stack Exchange", homepage: "https://history.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "Phoenicia",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared with Stack Overflow.",
    url: (p) => stackExchange("history", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "free_dictionary", name: "Free Dictionary", homepage: "https://freedictionaryapi.com", docs: "https://freedictionaryapi.com",
    categories: ["education"], contentType: "article", healthQuery: "book",
    licenseNote: "Dictionary entries in many languages, from Wiktionary, CC BY-SA 4.0.", rateLimit: "1,000 requests an hour.",
    onePage: true,
    url: (p) => `https://freedictionaryapi.com/api/v1/entries/${searchLanguage(p)}/${encodeURIComponent(p.query)}`,
    hits: (d) => rows(at(d, "entries")).map((r, i) => {
      const word = String(at(d, "word") ?? "");
      return {
        id: `${word}-${i}`, title: `${word} (${String(r.partOfSpeech ?? "")})`, url: `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}`,
        description: rows(r.senses).map((sense) => sense.definition).slice(0, 3).join("; "), license: { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" },
      };
    }),
  },
  {
    id: "poetrydb", name: "PoetryDB", homepage: "https://poetrydb.org", docs: "https://github.com/thundercomb/poetrydb",
    categories: ["books","education"], contentType: "book", healthQuery: "love",
    licenseNote: "Classic English poetry in the public domain.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://poetrydb.org/title/${encodeURIComponent(p.query)}/title,author,lines`,
    hits: (d) => rows(d).map((r) => ({
      id: `${String(r.author)}: ${String(r.title)}`, title: r.title, creator: r.author, description: (r.lines as string[] | undefined)?.slice(0, 4).join(" / "),
      url: `https://poetrydb.org/author,title/${encodeURIComponent(String(r.author))};${encodeURIComponent(String(r.title))}`, license: PD,
    })),
  },
  {
    id: "imslp", name: "IMSLP sheet music", homepage: "https://imslp.org", docs: "https://imslp.org/wiki/IMSLP:API",
    categories: ["documents","education"], contentType: "document", healthQuery: "Bach",
    licenseNote: "Sheet music library; the copyright status of each score is on its page.", rateLimit: "No published quota.",
    url: (p) => `https://imslp.org/api.php?${q({ action: "query", list: "search", srsearch: p.query, srlimit: p.limit, sroffset: offset(p), format: "json" })}`,
    hits: (d) => rows(at(d, "query", "search")).map((r) => ({
      id: r.title, title: r.title, url: `https://imslp.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, "_"))}`, description: r.snippet,
    })),
  },
  {
    id: "archwiki", name: "ArchWiki", homepage: "https://wiki.archlinux.org", docs: "https://wiki.archlinux.org/api.php",
    categories: ["education"], contentType: "article", healthQuery: "audio",
    licenseNote: "Computer guides under the GNU Free Documentation License.", rateLimit: "No published quota.",
    url: (p) => `https://wiki.archlinux.org/api.php?${q({ action: "query", list: "search", srsearch: p.query, srlimit: p.limit, sroffset: offset(p), format: "json" })}`,
    hits: (d) => rows(at(d, "query", "search")).map((r) => ({
      id: r.pageid, title: r.title, url: `https://wiki.archlinux.org/title/${encodeURIComponent(String(r.title).replace(/ /g, "_"))}`, description: r.snippet,
    })),
  },
  {
    id: "mdn", name: "MDN Web Docs", homepage: "https://developer.mozilla.org", docs: "https://developer.mozilla.org",
    categories: ["education"], contentType: "article", healthQuery: "aria",
    licenseNote: "Web development documentation by Mozilla and contributors, CC BY-SA 2.5.", rateLimit: "No published quota.",
    url: (p) => `https://developer.mozilla.org/api/v1/search?${q({ q: p.query, locale: pick(MDN_LOCALES, p, "en-US"), page: p.page, size: p.limit })}`,
    hits: (d) => rows(at(d, "documents")).map((r) => ({
      id: r.slug, title: r.title, url: `https://developer.mozilla.org${String(r.mdn_url)}`, description: r.summary,
      license: { name: "CC BY-SA 2.5", url: "https://creativecommons.org/licenses/by-sa/2.5/" },
    })),
  },
  {
    id: "pdbe", name: "Protein Data Bank in Europe", homepage: "https://www.ebi.ac.uk/pdbe/", docs: "https://www.ebi.ac.uk/pdbe/api/doc/search.html",
    categories: ["data","education"], contentType: "article", healthQuery: "insulin",
    licenseNote: "Three-dimensional structures of molecules, CC0.", rateLimit: "No published quota.",
    url: (p) => `https://www.ebi.ac.uk/pdbe/search/pdb/select?${q({ q: p.query, wt: "json", rows: p.limit, start: offset(p), fl: "pdb_id,title", group: "true", "group.field": "pdb_id", "group.main": "true" })}`,
    hits: (d) => rows(at(d, "response", "docs")).map((r) => ({ id: r.pdb_id, title: r.title, url: `https://www.ebi.ac.uk/pdbe/entry/pdb/${String(r.pdb_id)}`, license: CC0 })),
  },
  {
    id: "ols", name: "Ontology Lookup Service", homepage: "https://www.ebi.ac.uk/ols4/", docs: "https://www.ebi.ac.uk/ols4/help",
    categories: ["data","education"], contentType: "article", healthQuery: "diabetes",
    licenseNote: "Definitions of scientific and medical terms; each ontology states its own licence.", rateLimit: "No published quota.",
    url: (p) => `https://www.ebi.ac.uk/ols4/api/search?${q({ q: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "response", "docs")).map((r) => ({
      id: r.iri, title: r.label, url: `https://www.ebi.ac.uk/ols4/search?${q({ q: String(r.label), ontology: String(r.ontology_name) })}`, description: words(r.description), tags: [r.ontology_name],
    })),
  },
  {
    id: "viaf", name: "Virtual International Authority File", homepage: "https://viaf.org", docs: "https://viaf.org",
    categories: ["data","books"], contentType: "article", healthQuery: "Gibran",
    licenseNote: "Names of authors as recorded by national libraries, ODbL.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://viaf.org/viaf/AutoSuggest?${q({ query: p.query })}`,
    hits: (d) => rows(at(d, "result")).map((r) => ({ id: r.viafid, title: r.displayForm, url: `https://viaf.org/viaf/${String(r.viafid)}`, description: r.nametype })),
  },
  {
    id: "digitalnz", name: "DigitalNZ", homepage: "https://digitalnz.org", docs: "https://digitalnz.org/developers",
    categories: ["images","documents"], contentType: "document", healthQuery: "cat",
    licenseNote: "New Zealand collections; each item states its own rights.", rateLimit: "No published quota.",
    url: (p) => `https://api.digitalnz.org/records.json?${q({ text: p.query, page: p.page, per_page: p.limit })}`,
    hits: (d) => rows(at(d, "search", "results")).map((r) => ({
      id: r.id, title: r.title, url: String(r.source_url || r.landing_url || `https://digitalnz.org/records/${String(r.id)}`).replace("http:", "https:"),
      description: r.description, thumbnail: r.thumbnail_url,
    })),
  },
  {
    id: "fyyd", name: "fyyd podcasts", homepage: "https://fyyd.de", docs: "https://github.com/eazyliving/fyyd-api",
    categories: ["audio"], contentType: "podcast", healthQuery: "science",
    licenseNote: "Podcast directory; every programme stays the property of its publisher.", rateLimit: "No published quota.",
    url: (p) => `https://api.fyyd.de/0.2/search/podcast?${q({ title: p.query, count: p.limit, page: p.page - 1 })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({
      id: r.id, title: r.title, url: r.htmlURL || r.xmlURL, description: r.description, creator: r.author, thumbnail: r.imgURL,
    })),
  },
  {
    id: "iconify", name: "Iconify icons", homepage: "https://iconify.design", docs: "https://iconify.design/docs/api/",
    categories: ["images"], contentType: "image", healthQuery: "map",
    licenseNote: "Open-source icons; each icon set states its own licence.", rateLimit: "No published quota.",
    url: (p) => `https://api.iconify.design/search?${q({ query: p.query, limit: Math.max(32, p.limit), start: offset(p) })}`,
    hits: (d) => ((at(d, "icons") as string[] | undefined) ?? []).map((name) => ({
      id: name, title: name.replace(":", " / "), url: `https://icon-sets.iconify.design/${name.replace(":", "/")}/`,
      thumbnail: `https://api.iconify.design/${name.replace(":", "/")}.svg`,
    })),
  },
  {
    id: "cheapshark", name: "CheapShark game prices", homepage: "https://www.cheapshark.com", docs: "https://apidocs.cheapshark.com",
    categories: ["data"], contentType: "article", healthQuery: "chess",
    licenseNote: "Current prices of computer games, with a link through CheapShark to the shop.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://www.cheapshark.com/api/1.0/games?${q({ title: p.query, limit: p.limit })}`,
    hits: (d) => rows(d).map((r) => ({
      id: r.gameID, title: r.external, url: `https://www.cheapshark.com/redirect?dealID=${String(r.cheapestDealID)}`,
      description: `From $${String(r.cheapest)}`, thumbnail: r.thumb,
    })),
  },
  {
    id: "english_learners", name: "English Language Learners Stack Exchange", homepage: "https://ell.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "past tense",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared with Stack Overflow.",
    url: (p) => stackExchange("ell", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "physics_stackexchange", name: "Physics Stack Exchange", homepage: "https://physics.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "gravity",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared with Stack Overflow.",
    url: (p) => stackExchange("physics", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "geography_stackexchange", name: "Geographic Information Systems Stack Exchange", homepage: "https://gis.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "map",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared with Stack Overflow.",
    url: (p) => stackExchange("gis", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "media_ccc", name: "media.ccc.de talks", homepage: "https://media.ccc.de", docs: "https://api.media.ccc.de",
    categories: ["video","education"], contentType: "video", healthQuery: "linux",
    licenseNote: "Recorded conference talks; each states its licence, mostly Creative Commons.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://api.media.ccc.de/public/events/search?${q({ q: p.query })}`,
    hits: (d) => rows(at(d, "events")).map((r) => ({
      id: r.guid, title: r.title, url: r.frontend_link, description: r.description, creator: words(r.persons), published: r.date,
      thumbnail: r.thumb_url, language: String(r.original_language ?? ""),
    })),
  },
  {
    id: "mixcloud", name: "Mixcloud", homepage: "https://www.mixcloud.com", docs: "https://www.mixcloud.com/developers/",
    categories: ["audio"], contentType: "audio", healthQuery: "jazz",
    licenseNote: "Radio shows and mixes played on Mixcloud; they stay the property of their authors.", rateLimit: "No published quota.",
    url: (p) => `https://api.mixcloud.com/search/?${q({ q: p.query, type: "cloudcast", limit: p.limit, offset: offset(p) })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({
      id: r.key, title: r.name, url: r.url, creator: at(r, "user", "name"), published: r.created_time, thumbnail: at(r, "pictures", "medium"),
    })),
  },
  {
    id: "audius", name: "Audius", homepage: "https://audius.co", docs: "https://docs.audius.org",
    categories: ["audio"], contentType: "audio", healthQuery: "jazz",
    licenseNote: "Music published by its artists on Audius; rights stay with them.", rateLimit: "No published quota.",
    url: (p) => `https://api.audius.co/v1/tracks/search?${q({ query: p.query, app_name: "visionex", limit: p.limit, offset: offset(p) })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({
      id: r.id, title: r.title, url: `https://audius.co${String(r.permalink)}`, creator: at(r, "user", "name"), published: r.release_date,
      thumbnail: at(r, "artwork", "480x480"), tags: [r.genre],
    })),
  },
  {
    id: "mp3quran_reciters", name: "MP3Quran reciters", homepage: "https://mp3quran.net", docs: "https://mp3quran.net/eng/api",
    categories: ["audio"], contentType: "audio", healthQuery: "الأخضر",
    licenseNote: "Quran recitations; the link plays Al-Fatiha by that reciter. Search by the reciter's Arabic name.", rateLimit: "No published quota.",
    matches: true,
    url: (p) => `https://mp3quran.net/api/v3/reciters?language=${pick(MP3QURAN_LANGUAGES, p, "ar")}`,
    hits: (d) => rows(at(d, "reciters")).map((r) => {
      const moshaf = rows(r.moshaf)[0];
      return { id: r.id, title: r.name, url: moshaf ? `${String(moshaf.server)}001.mp3` : null, description: moshaf?.name };
    }),
  },
  {
    id: "mp3quran_radios", name: "MP3Quran radios", homepage: "https://mp3quran.net", docs: "https://mp3quran.net/eng/api",
    categories: ["audio"], contentType: "audio", healthQuery: "إبراهيم",
    licenseNote: "Live Quran radio streams. Search by the station's Arabic name.", rateLimit: "No published quota.",
    matches: true,
    url: (p) => `https://mp3quran.net/api/v3/radios?language=${pick(MP3QURAN_LANGUAGES, p, "ar")}`,
    hits: (d) => rows(at(d, "radios")).map((r) => ({ id: r.id, title: r.name, url: r.url })),
  },
  {
    id: "open_textbooks", name: "Open Textbook Library", homepage: "https://open.umn.edu/opentextbooks", docs: "https://open.umn.edu/opentextbooks",
    categories: ["books","education"], contentType: "book", healthQuery: "algebra",
    licenseNote: "University textbooks under open licences; each states its own.", rateLimit: "No published quota.",
    url: (p) => `https://open.umn.edu/opentextbooks/textbooks.json?${q({ q: p.query, page: p.page })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({
      id: r.id, title: r.title, url: r.url, description: r.description, published: String(r.copyright_year ?? ""),
      license: r.license ? { name: String(r.license), url: null } : null,
    })),
  },
  {
    id: "tvmaze_people", name: "TVmaze people", homepage: "https://www.tvmaze.com", docs: "https://www.tvmaze.com/api",
    categories: ["video"], contentType: "article", healthQuery: "fairuz",
    licenseNote: "People of television, CC BY-SA 4.0.", rateLimit: "20 requests in 10 seconds.",
    onePage: true,
    url: (p) => `https://api.tvmaze.com/search/people?${q({ q: p.query })}`,
    hits: (d) => rows(d).map((r) => ({
      id: at(r, "person", "id"), title: at(r, "person", "name"), url: at(r, "person", "url"), description: at(r, "person", "country", "name"),
      thumbnail: at(r, "person", "image", "medium"),
    })),
  },
  {
    id: "minneapolis_art", name: "Minneapolis Institute of Art", homepage: "https://collections.artsmia.org", docs: "https://github.com/artsmia/collection-elasticsearch",
    categories: ["images"], contentType: "article", healthQuery: "cat",
    licenseNote: "Collection records; reuse of each image follows the museum's statement on its page.", rateLimit: "No published quota.",
    url: (p) => `https://search.artsmia.org/${encodeURIComponent(p.query)}?${q({ size: p.limit, from: offset(p) })}`,
    hits: (d) => rows(at(d, "hits", "hits")).map((r) => ({
      id: at(r, "_source", "id"), title: at(r, "_source", "title"), url: `https://collections.artsmia.org/art/${String(at(r, "_source", "id") ?? "").split("/").pop()}`,
      description: at(r, "_source", "medium"), creator: at(r, "_source", "artist"), published: at(r, "_source", "dated"),
    })),
  },
  {
    id: "whitney", name: "Whitney Museum", homepage: "https://whitney.org", docs: "https://whitney.org/about/website/api",
    categories: ["images"], contentType: "article", healthQuery: "cat",
    licenseNote: "Records of American art; reuse of images follows the museum's terms.", rateLimit: "No published quota.",
    url: (p) => `https://whitney.org/api/artworks?${q({ "q[title_cont]": p.query, "page[number]": p.page, "page[size]": p.limit })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({
      id: r.id, title: at(r, "attributes", "title"), url: `https://whitney.org/collection/works/${String(r.id)}`,
      creator: at(r, "attributes", "display_artist_text"), published: at(r, "attributes", "display_date"), description: at(r, "attributes", "medium"),
    })),
  },
  {
    id: "nhm_london", name: "Natural History Museum data", homepage: "https://data.nhm.ac.uk", docs: "https://data.nhm.ac.uk/about/download",
    categories: ["data","education"], contentType: "dataset", healthQuery: "insects",
    licenseNote: "Scientific datasets of the Natural History Museum, London; each states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://data.nhm.ac.uk/api/3/action/package_search?${q({ q: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "result", "results")).map((r) => ({
      id: r.id, title: r.title, url: `https://data.nhm.ac.uk/dataset/${String(r.name)}`, description: r.notes, creator: r.author,
    })),
  },
  {
    id: "musicbrainz", name: "MusicBrainz", homepage: "https://musicbrainz.org", docs: "https://musicbrainz.org/doc/MusicBrainz_API",
    categories: ["audio","data"], contentType: "article", healthQuery: "Fairuz",
    licenseNote: "Open music encyclopedia; core data is CC0.", rateLimit: "One request a second.",
    minIntervalMs: 1100,
    url: (p) => `https://musicbrainz.org/ws/2/artist/?${q({ query: p.query, fmt: "json", limit: p.limit, offset: offset(p) })}`,
    hits: (d) => rows(at(d, "artists")).map((r) => ({
      id: r.id, title: r.name, url: `https://musicbrainz.org/artist/${String(r.id)}`, description: [r.type, r.country, r.disambiguation].filter(Boolean).join(", "), license: CC0,
    })),
  },
  {
    id: "vikidia", name: "Vikidia children's encyclopedia", homepage: "https://en.vikidia.org", docs: "https://en.vikidia.org/w/api.php",
    categories: ["education"], contentType: "article", healthQuery: "moon",
    licenseNote: "Encyclopedia written for children, CC BY-SA 3.0.", rateLimit: "No published quota.",
    url: (p) => mediaWiki(`https://${pick(VIKIDIA_LANGUAGES, p, "en")}.vikidia.org/w/api.php`, p),
    hits: (d, p) => mediaWikiHits(`https://${pick(VIKIDIA_LANGUAGES, p, "en")}.vikidia.org`, d),
  },
  {
    id: "simple_wikipedia", name: "Simple English Wikipedia", homepage: "https://simple.wikipedia.org", docs: "https://simple.wikipedia.org/w/api.php",
    categories: ["education"], contentType: "article", healthQuery: "moon",
    licenseNote: "Wikipedia in easy English, CC BY-SA 4.0.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://simple.wikipedia.org/w/api.php", p),
    hits: (d) => mediaWikiHits("https://simple.wikipedia.org", d),
  },
  {
    id: "wikispecies", name: "Wikispecies", homepage: "https://species.wikimedia.org", docs: "https://species.wikimedia.org/w/api.php",
    categories: ["education","data"], contentType: "article", healthQuery: "Cedrus",
    licenseNote: "Directory of living species, CC BY-SA 4.0.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://species.wikimedia.org/w/api.php", p),
    hits: (d) => mediaWikiHits("https://species.wikimedia.org", d),
  },
  {
    id: "wikinews", name: "Wikinews", homepage: "https://en.wikinews.org", docs: "https://en.wikinews.org/w/api.php",
    categories: ["education"], contentType: "article", healthQuery: "moon",
    licenseNote: "News articles written by volunteers, CC BY.", rateLimit: "No published quota.",
    url: (p) => mediaWiki(`https://${pick(WIKINEWS_LANGUAGES, p, "en")}.wikinews.org/w/api.php`, p),
    hits: (d, p) => mediaWikiHits(`https://${pick(WIKINEWS_LANGUAGES, p, "en")}.wikinews.org`, d),
  },
  {
    id: "appropedia", name: "Appropedia", homepage: "https://www.appropedia.org", docs: "https://www.appropedia.org/w/api.php",
    categories: ["education"], contentType: "article", healthQuery: "water",
    licenseNote: "Practical knowledge on sustainable living, CC BY-SA 4.0.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://www.appropedia.org/w/api.php", p),
    hits: (d) => mediaWikiHits("https://www.appropedia.org", d),
  },
  {
    id: "rosetta_code", name: "Rosetta Code", homepage: "https://rosettacode.org", docs: "https://rosettacode.org/w/api.php",
    categories: ["education"], contentType: "article", healthQuery: "sort",
    licenseNote: "The same programming tasks solved in many languages, GFDL.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://rosettacode.org/w/api.php", p),
    hits: (d) => mediaWikiHits("https://rosettacode.org", d),
  },
  {
    id: "strategy_wiki", name: "StrategyWiki game guides", homepage: "https://strategywiki.org", docs: "https://strategywiki.org/w/api.php",
    categories: ["education"], contentType: "article", healthQuery: "chess",
    licenseNote: "Video game guides, CC BY-SA 4.0.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://strategywiki.org/w/api.php", p),
    hits: (d) => mediaWikiHits("https://strategywiki.org", d),
  },
  {
    id: "openwetware", name: "OpenWetWare", homepage: "https://openwetware.org", docs: "https://openwetware.org/mediawiki/api.php",
    categories: ["education"], contentType: "article", healthQuery: "dna",
    licenseNote: "Biology laboratory notes and protocols, CC BY-SA 3.0.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://openwetware.org/mediawiki/api.php", p),
    hits: (d) => mediaWikiHits("https://openwetware.org/mediawiki", d),
  },
  {
    id: "global_voices", name: "Global Voices", homepage: "https://globalvoices.org", docs: "https://globalvoices.org/about/",
    categories: ["documents","education"], contentType: "article", healthQuery: "water",
    licenseNote: "Citizen journalism from around the world in many languages, CC BY 3.0.", rateLimit: "No published quota.",
    url: (p) => `https://${GLOBAL_VOICES[searchLanguage(p)] ?? ""}globalvoices.org/wp-json/wp/v2/posts?${q({ search: p.query, per_page: p.limit, page: p.page, _fields: "id,title,link,date,excerpt" })}`,
    hits: (d, p) => rows(d).map((r) => ({
      id: `${searchLanguage(p)}-${String(r.id)}`, title: entities(at(r, "title", "rendered")), url: r.link, description: entities(at(r, "excerpt", "rendered")),
      published: r.date, language: GLOBAL_VOICES[searchLanguage(p)] ? searchLanguage(p) : "en",
      license: { name: "CC BY 3.0", url: "https://creativecommons.org/licenses/by/3.0/" }, attribution: "Global Voices, CC BY 3.0",
    })),
  },
  {
    id: "klexikon", name: "Klexikon children's encyclopedia", homepage: "https://klexikon.zum.de", docs: "https://klexikon.zum.de/api.php",
    categories: ["education"], contentType: "article", healthQuery: "Mond",
    licenseNote: "German encyclopedia written for children, CC BY-SA 4.0.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://klexikon.zum.de/api.php", p),
    hits: (d) => mediaWikiHits("https://klexikon.zum.de", d),
  },
  {
    id: "ganjoor", name: "Ganjoor Persian poetry", homepage: "https://ganjoor.net", docs: "https://api.ganjoor.net",
    categories: ["books","education"], contentType: "book", healthQuery: "عشق",
    licenseNote: "Classical Persian poetry in the public domain.", rateLimit: "No published quota.",
    url: (p) => `https://api.ganjoor.net/api/ganjoor/poems/search?${q({ term: p.query, PageNumber: p.page, PageSize: p.limit })}`,
    hits: (d) => rows(d).map((r) => ({
      id: r.id, title: r.fullTitle, url: `https://ganjoor.net${String(r.fullUrl)}`, description: r.plainText, language: "fa", license: PD,
    })),
  },
  {
    id: "ctext", name: "Chinese Text Project", homepage: "https://ctext.org", docs: "https://ctext.org/tools/api",
    categories: ["books","education"], contentType: "book", healthQuery: "論語",
    licenseNote: "Classical Chinese books; search by title.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://api.ctext.org/searchtexts?${q({ title: p.query })}`,
    hits: (d) => rows(at(d, "books")).map((r) => ({
      id: r.urn, title: r.title, url: `https://ctext.org/${String(r.urn).replace("ctp:", "")}`, language: "zh",
    })),
  },
  {
    id: "bdtd", name: "Brazilian theses and dissertations", homepage: "https://bdtd.ibict.br", docs: "https://bdtd.ibict.br/vufind/api/v1/",
    categories: ["documents"], contentType: "document", healthQuery: "agua",
    licenseNote: "Theses of Brazilian universities; each states its own licence.", rateLimit: "No published quota.",
    url: (p) => `https://bdtd.ibict.br/vufind/api/v1/search?${q({ lookfor: p.query, limit: p.limit, page: p.page })}`,
    hits: (d) => rows(at(d, "records")).map((r) => ({
      id: r.id, title: r.title, url: rows(r.urls)[0]?.url, creator: Object.keys((at(r, "authors", "primary") as Row) ?? {}).join(", "), language: "pt",
    })),
  },
  {
    id: "theses_fr", name: "French doctoral theses", homepage: "https://theses.fr", docs: "https://theses.fr",
    categories: ["documents"], contentType: "document", healthQuery: "eau",
    licenseNote: "Records of French doctoral theses, Licence Ouverte.", rateLimit: "No published quota.",
    url: (p) => `https://theses.fr/api/v1/theses/recherche/?${q({ q: p.query, debut: offset(p), nombre: p.limit })}`,
    hits: (d) => rows(at(d, "theses")).map((r) => ({
      id: r.id, title: r.titrePrincipal, url: `https://theses.fr/${String(r.id)}`,
      creator: rows(r.auteurs).map((a) => `${String(a.prenom ?? "")} ${String(a.nom ?? "")}`).join(", "), language: "fr",
    })),
  },
  {
    id: "govdata_de", name: "GovData Germany", homepage: "https://www.govdata.de", docs: "https://www.govdata.de",
    categories: ["data"], contentType: "dataset", healthQuery: "wasser",
    licenseNote: "German open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://ckan.govdata.de/api/3/action/package_search?${q({ q: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "result", "results")).map((r) => ({
      id: r.id, title: r.title, url: `https://www.govdata.de/suche/daten/${String(r.name ?? r.id)}`, description: r.notes, creator: at(r, "organization", "title"), language: "de",
    })),
  },
  {
    id: "dati_gov_it", name: "dati.gov.it Italy", homepage: "https://www.dati.gov.it", docs: "https://www.dati.gov.it",
    categories: ["data"], contentType: "dataset", healthQuery: "acqua",
    licenseNote: "Italian open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://www.dati.gov.it/opendata/api/3/action/package_search?${q({ q: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "result", "results")).map((r) => ({
      id: r.id, title: r.title, url: `https://www.dati.gov.it/view-dataset/dataset?id=${String(r.name ?? r.id)}`, description: r.notes, creator: at(r, "organization", "title"), language: "it",
    })),
  },
  {
    id: "data_overheid_nl", name: "data.overheid.nl Netherlands", homepage: "https://data.overheid.nl", docs: "https://data.overheid.nl",
    categories: ["data"], contentType: "dataset", healthQuery: "water",
    licenseNote: "Dutch open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://data.overheid.nl/data/api/3/action/package_search?${q({ q: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "result", "results")).map((r) => ({
      id: r.id, title: r.title, url: `https://data.overheid.nl/dataset/${String(r.name ?? r.id)}`, description: r.notes, creator: at(r, "organization", "title"), language: "nl",
    })),
  },
  {
    id: "data_go_jp", name: "e-Gov data Japan", homepage: "https://data.e-gov.go.jp", docs: "https://data.e-gov.go.jp",
    categories: ["data"], contentType: "dataset", healthQuery: "水",
    licenseNote: "Japanese government open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://data.e-gov.go.jp/data/api/action/package_search?${q({ q: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "result", "results")).map((r) => ({
      id: r.id, title: r.title, url: `https://data.e-gov.go.jp/data/dataset/${String(r.name ?? r.id)}`, description: r.notes, creator: at(r, "organization", "title"), language: "ja",
    })),
  },
  {
    id: "dane_gov_pl", name: "dane.gov.pl Poland", homepage: "https://dane.gov.pl", docs: "https://api.dane.gov.pl/doc",
    categories: ["data"], contentType: "dataset", healthQuery: "woda",
    licenseNote: "Polish open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://api.dane.gov.pl/1.4/datasets?${q({ q: p.query, page: p.page, per_page: p.limit })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({
      id: r.id, title: at(r, "attributes", "title"), url: `https://dane.gov.pl/pl/dataset/${String(r.id)}`, description: at(r, "attributes", "notes"), language: "pl",
    })),
  },
  {
    id: "superuser_stackexchange", name: "Super User", homepage: "https://superuser.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "windows",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared by every Stack Exchange source.",
    url: (p) => stackExchange("superuser", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "askubuntu_stackexchange", name: "Ask Ubuntu", homepage: "https://askubuntu.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "audio",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared by every Stack Exchange source.",
    url: (p) => stackExchange("askubuntu", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "apple_stackexchange", name: "Ask Different (Apple)", homepage: "https://apple.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "VoiceOver",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared by every Stack Exchange source.",
    url: (p) => stackExchange("apple", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "android_stackexchange", name: "Android Enthusiasts", homepage: "https://android.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "battery",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared by every Stack Exchange source.",
    url: (p) => stackExchange("android", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "security_stackexchange", name: "Information Security Stack Exchange", homepage: "https://security.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "password",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared by every Stack Exchange source.",
    url: (p) => stackExchange("security", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "ai_stackexchange", name: "Artificial Intelligence Stack Exchange", homepage: "https://ai.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "neural network",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared by every Stack Exchange source.",
    url: (p) => stackExchange("ai", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "diy_stackexchange", name: "Home Improvement Stack Exchange", homepage: "https://diy.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "switch",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared by every Stack Exchange source.",
    url: (p) => stackExchange("diy", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "electronics_stackexchange", name: "Electrical Engineering Stack Exchange", homepage: "https://electronics.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "battery",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared by every Stack Exchange source.",
    url: (p) => stackExchange("electronics", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "mechanics_stackexchange", name: "Motor Vehicle Maintenance Stack Exchange", homepage: "https://mechanics.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "brake",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared by every Stack Exchange source.",
    url: (p) => stackExchange("mechanics", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "cooking_stackexchange", name: "Seasoned Advice (cooking)", homepage: "https://cooking.stackexchange.com", docs: "https://api.stackexchange.com/docs",
    categories: ["education"], contentType: "article", healthQuery: "rice",
    licenseNote: "Questions and answers under CC BY-SA 4.0; credit the author and link the question.", rateLimit: "300 requests a day without a key, shared by every Stack Exchange source.",
    url: (p) => stackExchange("cooking", p),
    hits: (d) => stackHits(d),
  },
  {
    id: "gentoo_wiki", name: "Gentoo Wiki", homepage: "https://wiki.gentoo.org", docs: "https://wiki.gentoo.org/api.php",
    categories: ["education"], contentType: "article", healthQuery: "audio",
    licenseNote: "Linux guides, CC BY-SA 4.0.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://wiki.gentoo.org/api.php", p),
    hits: (d) => mediaWikiHits("https://wiki.gentoo.org", d),
  },
  {
    id: "nixos_wiki", name: "NixOS Wiki", homepage: "https://wiki.nixos.org", docs: "https://wiki.nixos.org/w/api.php",
    categories: ["education"], contentType: "article", healthQuery: "audio",
    licenseNote: "Linux guides, MIT licence.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://wiki.nixos.org/w/api.php", p),
    hits: (d) => rows(at(d, "query", "search")).map((r) => ({
      id: r.pageid, title: r.title, url: `https://wiki.nixos.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, "_"))}`, description: r.snippet,
    })),
  },
  {
    id: "freecad_wiki", name: "FreeCAD Wiki", homepage: "https://wiki.freecad.org", docs: "https://wiki.freecad.org/api.php",
    categories: ["education"], contentType: "article", healthQuery: "part",
    licenseNote: "Design software documentation, CC BY 3.0.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://wiki.freecad.org/api.php", p),
    hits: (d) => rows(at(d, "query", "search")).map((r) => ({
      id: r.pageid, title: r.title, url: `https://wiki.freecad.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, "_"))}`, description: r.snippet,
    })),
  },
  {
    id: "wikem", name: "WikEM emergency medicine", homepage: "https://wikem.org", docs: "https://wikem.org/w/api.php",
    categories: ["education"], contentType: "article", healthQuery: "asthma",
    licenseNote: "Emergency medicine reference for clinicians, CC BY-SA 3.0; not personal medical advice.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://wikem.org/w/api.php", p),
    hits: (d) => rows(at(d, "query", "search")).map((r) => ({
      id: r.pageid, title: r.title, url: `https://wikem.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, "_"))}`, description: r.snippet,
    })),
  },
  {
    id: "bharatpedia", name: "Bharatpedia (Hindi)", homepage: "https://hi.bharatpedia.org", docs: "https://hi.bharatpedia.org/w/api.php",
    categories: ["education"], contentType: "article", healthQuery: "भारत",
    licenseNote: "Hindi encyclopedia, CC BY-SA 4.0.", rateLimit: "No published quota.",
    url: (p) => mediaWiki("https://hi.bharatpedia.org/w/api.php", p),
    hits: (d) => rows(at(d, "query", "search")).map((r) => ({
      id: r.pageid, title: r.title, url: `https://hi.bharatpedia.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, "_"))}`, description: r.snippet,
    })),
  },
  {
    id: "nvd", name: "National Vulnerability Database", homepage: "https://nvd.nist.gov", docs: "https://nvd.nist.gov/developers/vulnerabilities",
    categories: ["data"], contentType: "article", healthQuery: "OpenSSL",
    licenseNote: "Security flaws in software, from the US government.", rateLimit: "Five requests in 30 seconds without a key.",
    minIntervalMs: 7000,
    url: (p) => `https://services.nvd.nist.gov/rest/json/cves/2.0?${q({ keywordSearch: p.query, resultsPerPage: p.limit, startIndex: offset(p) })}`,
    hits: (d) => rows(at(d, "vulnerabilities")).map((r) => ({
      id: at(r, "cve", "id"), title: at(r, "cve", "id"), url: `https://nvd.nist.gov/vuln/detail/${String(at(r, "cve", "id"))}`,
      description: at(r, "cve", "descriptions", 0, "value"), published: at(r, "cve", "published"), license: PD,
    })),
  },
  {
    id: "aur", name: "Arch User Repository", homepage: "https://aur.archlinux.org", docs: "https://wiki.archlinux.org/title/Aurweb_RPC_interface",
    categories: ["data"], contentType: "article", healthQuery: "accessibility",
    licenseNote: "Community Linux software; each package states its licence.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://aur.archlinux.org/rpc/v5/search/${encodeURIComponent(p.query)}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.Name, title: r.Name, url: `https://aur.archlinux.org/packages/${encodeURIComponent(String(r.Name))}`, description: r.Description, creator: r.Maintainer,
    })),
  },
  {
    id: "hugging_face_datasets", name: "Hugging Face datasets", homepage: "https://huggingface.co/datasets", docs: "https://huggingface.co/docs/hub/api",
    categories: ["data"], contentType: "dataset", healthQuery: "arabic",
    licenseNote: "Public datasets for machine learning; each states its own licence.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://huggingface.co/api/datasets?${q({ search: p.query, limit: p.limit })}`,
    hits: (d) => rows(d).map((r) => ({ id: r.id, title: r.id, url: `https://huggingface.co/datasets/${String(r.id)}`, description: r.description, published: r.createdAt })),
  },
  {
    id: "hugging_face_papers", name: "Hugging Face papers", homepage: "https://huggingface.co/papers", docs: "https://huggingface.co/docs/hub/api",
    categories: ["documents"], contentType: "article", healthQuery: "speech",
    licenseNote: "Artificial intelligence research papers; each keeps its authors' licence.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://huggingface.co/api/papers/search?${q({ q: p.query })}`,
    hits: (d) => rows(d).map((r) => ({
      id: at(r, "paper", "id"), title: at(r, "paper", "title"), url: `https://huggingface.co/papers/${String(at(r, "paper", "id"))}`,
      description: at(r, "paper", "summary"), published: at(r, "paper", "publishedAt"),
    })),
  },
  {
    id: "papers_with_code", name: "Papers with Code", homepage: "https://paperswithcode.co", docs: "https://paperswithcode.co",
    categories: ["documents"], contentType: "article", healthQuery: "speech",
    licenseNote: "Research papers with their source code; each keeps its authors' licence.", rateLimit: "No published quota.",
    url: (p) => `https://paperswithcode.co/api/v1/papers/search?${q({ q: p.query, page: p.page })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.id, title: r.title, url: r.url_abs, creator: words(r.authors), published: r.published,
    })),
  },
  {
    id: "notice_facile", name: "Notice-Facile manuals", homepage: "https://www.notice-facile.com", docs: "https://www.notice-facile.com",
    categories: ["documents"], contentType: "document", healthQuery: "bosch",
    licenseNote: "Links to user manuals of appliances; each manual belongs to its maker.", rateLimit: "No published quota.",
    onePage: true,
    url: (p) => `https://www.notice-facile.com/api/v1/search.php?${q({ q: p.query })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.id, title: r.title, url: r.url, description: [r.brand, r.category].filter(Boolean).join(", "),
    })),
  },
  {
    id: "dailymed", name: "DailyMed medicine leaflets", homepage: "https://dailymed.nlm.nih.gov", docs: "https://dailymed.nlm.nih.gov/dailymed/app-support-web-services.cfm",
    categories: ["documents"], contentType: "document", healthQuery: "aspirin",
    licenseNote: "Official United States medicine leaflets; search by medicine name.", rateLimit: "No published quota.",
    url: (p) => `https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json?${q({ drug_name: p.query, pagesize: p.limit, page: p.page })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({
      id: r.setid, title: r.title, url: `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${String(r.setid)}`, published: r.published_date, license: PD,
    })),
  },
  {
    id: "eol", name: "Encyclopedia of Life", homepage: "https://eol.org", docs: "https://eol.org/docs/what-is-eol/data-services",
    categories: ["education"], contentType: "article", healthQuery: "cedar",
    licenseNote: "Pages about living species; each text and picture states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://eol.org/api/search/1.0.json?${q({ q: p.query, page: p.page })}`,
    hits: (d) => rows(at(d, "results")).slice(0, 12).map((r) => ({ id: r.id, title: r.title, url: r.link, description: r.content })),
  },
  {
    id: "data_gov_ie", name: "data.gov.ie Ireland", homepage: "https://data.gov.ie", docs: "https://data.gov.ie",
    categories: ["data"], contentType: "dataset", healthQuery: "water",
    licenseNote: "Irish open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://data.gov.ie/api/3/action/package_search?${q({ q: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "result", "results")).map((r) => ({
      id: r.id, title: r.title, url: `https://data.gov.ie/dataset/${String(r.name)}`, description: r.notes,
    })),
  },
  {
    id: "opendata_swiss", name: "opendata.swiss", homepage: "https://opendata.swiss", docs: "https://opendata.swiss",
    categories: ["data"], contentType: "dataset", healthQuery: "water",
    licenseNote: "Swiss open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://opendata.swiss/api/3/action/package_search?${q({ q: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "result", "results")).map((r) => {
      const text = (node: unknown) => (typeof node === "string" ? node : Object.values((node as Row) ?? {}).find(Boolean));
      return { id: r.id, title: text(r.title), url: `https://opendata.swiss/en/dataset/${String(r.name)}`, description: text(r.description) };
    }),
  },
];

export const toProvider = (source: Source): ContentProvider => ({
  id: source.id,
  name: source.name,
  homepage: source.homepage,
  docs: source.docs,
  categories: source.categories,
  auth: { kind: "none" },
  capabilities: { search: true, preview: false, embed: false, download: false },
  licenseNote: source.licenseNote,
  rateLimit: source.rateLimit,
  minIntervalMs: source.minIntervalMs,
  healthQuery: source.healthQuery,
  async search(params, ctx) {
    if (source.onePage && params.page > 1) return [];
    if (source.when && !source.when(params)) return [];
    const url = source.url(params);
    const init = source.body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(source.body(params)) }
      : undefined;
    let data: unknown = source.text ? await getText(ctx, url) : await getJson(ctx, url, init);
    if (source.then) {
      const next = source.then(data);
      if (!next) return [];
      data = await getJson(ctx, next);
    }
    const items = parseSource(source, data, params);
    if (!source.matches) return items.slice(0, params.limit);
    const needle = params.query.trim().toLowerCase();
    return items
      .filter((item) => `${item.title} ${item.description ?? ""} ${item.tags.join(" ")}`.toLowerCase().includes(needle))
      .slice(offset(params), offset(params) + params.limit);
  },
});

export const openSourceProviders: readonly ContentProvider[] = OPEN_SOURCES.map(toProvider);
