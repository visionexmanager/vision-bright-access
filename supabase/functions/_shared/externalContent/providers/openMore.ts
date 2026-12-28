/**
 * More keyless open sources: health, science, open repositories, open data,
 * children's stories and reference. One factory, one entry per source. Every
 * item links back to its source and carries only the licence the source states.
 */

import { clean, cleanOrNull, getJson, getText, httpsUrl, licenseFromUrl, makeItem, tagList } from "../http.ts";
import type { ContentCategory, ContentLicense, ContentProvider, ContentType, ExternalContentItem, SearchParams } from "../types.ts";

type Row = Record<string, unknown>;

/** What one result needs; the rest is filled by makeItem. */
interface Hit {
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

interface Source {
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
  hits: (data: unknown) => Hit[];
  /** Set for a source that answers in XML. */
  text?: boolean;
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

export function parseSource(source: Pick<Source, "id" | "name" | "contentType" | "hits">, data: unknown): ExternalContentItem[] {
  return source.hits(data).flatMap((hit) => {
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
];

export const openSourceProviders: readonly ContentProvider[] = OPEN_SOURCES.map((source) => ({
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
    const url = source.url(params);
    const init = source.body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(source.body(params)) }
      : undefined;
    return parseSource(source, source.text ? await getText(ctx, url) : await getJson(ctx, url, init));
  },
}));
