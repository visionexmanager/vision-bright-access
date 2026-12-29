/**
 * The keyless sources connected on 2026-12-29: research funding, health and
 * species reference, software registries, two wikis and more open data portals.
 * Each answered a live search that day. They use the openMore factory.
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
const list = (value: unknown, key: string): string => rows(value).map((r) => r[key]).filter(Boolean).join(", ");

const NCBI = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
const NCBI_RATE = "3 requests a second without a key.";
const ncbiSearch = (db: string, p: SearchParams) =>
  `${NCBI}/esearch.fcgi?${q({ db, term: p.query, retstart: offset(p), retmax: p.limit, retmode: "json", sort: "relevance", tool: "visionex-library" })}`;
const ncbiSummary = (db: string) => (d: unknown) => {
  const ids = at(d, "esearchresult", "idlist");
  return Array.isArray(ids) && ids.length ? `${NCBI}/esummary.fcgi?${q({ db, id: ids.join(","), retmode: "json", tool: "visionex-library" })}` : null;
};
const ncbiRecords = (d: unknown): Row[] => rows(at(d, "result", "uids")).map((id) => at(d, "result", String(id)) as Row).filter(Boolean);

/** A CKAN portal: one search address, and a dataset page named after the record. */
function ckan(id: string, name: string, homepage: string, api: string, page: string): Source {
  return {
    id, name, homepage, docs: "https://docs.ckan.org/en/latest/api/",
    categories: ["data"], contentType: "dataset", healthQuery: "water",
    licenseNote: "Open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `${api}/package_search?${q({ q: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "result", "results")).map((r) => ({
      id: r.id, title: r.title, url: `${page}/${String(r.name)}`, description: r.notes,
    })),
  };
}

/** An Opendatasoft catalogue: the words are one quoted full-text filter. */
function opendatasoft(id: string, name: string, homepage: string): Source {
  return {
    id, name, homepage, docs: "https://help.opendatasoft.com/apis/ods-explore-v2/",
    categories: ["data"], contentType: "dataset", healthQuery: "water",
    licenseNote: "Open data; each dataset states its licence.", rateLimit: "A daily quota per address.",
    url: (p) => `${homepage}/api/explore/v2.1/catalog/datasets?${q({ where: `"${p.query.replace(/["\\]/g, " ")}"`, limit: p.limit, offset: offset(p) })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.dataset_id, title: at(r, "metas", "default", "title"), url: `${homepage}/explore/dataset/${encodeURIComponent(String(r.dataset_id))}/`,
      description: at(r, "metas", "default", "description"), creator: at(r, "metas", "default", "publisher"),
    })),
  };
}

/** A software registry or catalogue: links to the project's own page. */
function registry(
  source: Pick<Source, "id" | "name" | "homepage" | "docs" | "healthQuery" | "url" | "hits"> & Partial<Source>,
): Source {
  return {
    categories: ["documents"], contentType: "document", rateLimit: "No published quota.",
    licenseNote: "Links to a package or app page; each project states its own licence.",
    ...source,
  };
}

export const EXTRA_SOURCES: readonly Source[] = [
  {
    id: "pubmed", name: "PubMed", homepage: "https://pubmed.ncbi.nlm.nih.gov", docs: "https://www.ncbi.nlm.nih.gov/books/NBK25501/",
    categories: ["documents"], contentType: "article", healthQuery: "diabetes",
    licenseNote: "Citations from the US National Library of Medicine; each article keeps its own rights.", rateLimit: NCBI_RATE,
    url: (p) => ncbiSearch("pubmed", p),
    then: ncbiSummary("pubmed"),
    hits: (d) => ncbiRecords(d).map((r) => ({
      id: r.uid, title: r.title, url: `https://pubmed.ncbi.nlm.nih.gov/${String(r.uid)}/`, description: r.fulljournalname, creator: list(r.authors, "name"),
    })),
  },
  {
    id: "ncbi_bookshelf", name: "NCBI Bookshelf", homepage: "https://www.ncbi.nlm.nih.gov/books/", docs: "https://www.ncbi.nlm.nih.gov/books/NBK25501/",
    categories: ["books", "education"], contentType: "book", healthQuery: "diabetes",
    licenseNote: "Health and science books hosted by the US National Library of Medicine; each keeps its own rights.", rateLimit: NCBI_RATE,
    url: (p) => ncbiSearch("books", p),
    then: ncbiSummary("books"),
    hits: (d) => ncbiRecords(d).map((r) => ({
      id: r.uid, title: r.title, url: r.rid ? `https://www.ncbi.nlm.nih.gov/books/${String(r.rid)}/` : null,
    })),
  },
  {
    id: "inspire_hep", name: "INSPIRE physics papers", homepage: "https://inspirehep.net", docs: "https://github.com/inspirehep/rest-api-doc",
    categories: ["documents"], contentType: "article", healthQuery: "higgs",
    licenseNote: "Physics literature records; metadata is CC0.", rateLimit: "15 requests in 5 seconds.",
    url: (p) => `https://inspirehep.net/api/literature?${q({ q: p.query, size: p.limit, page: p.page, fields: "titles,authors.full_name,earliest_date,abstracts" })}`,
    hits: (d) => rows(at(d, "hits", "hits")).map((r) => ({
      id: r.id, title: at(r, "metadata", "titles", 0, "title"), url: `https://inspirehep.net/literature/${String(r.id)}`,
      description: at(r, "metadata", "abstracts", 0, "value"), creator: list(at(r, "metadata", "authors"), "full_name"), published: at(r, "metadata", "earliest_date"),
    })),
  },
  {
    id: "openaire", name: "OpenAIRE research", homepage: "https://explore.openaire.eu", docs: "https://graph.openaire.eu/docs/apis/graph-api/",
    categories: ["documents", "data"], contentType: "document", healthQuery: "water",
    licenseNote: "Open research graph, CC BY; each work keeps its own rights.", rateLimit: "7,200 requests an hour.",
    url: (p) => `https://api.openaire.eu/graph/v2/researchProducts?${q({ search: p.query, page: p.page, pageSize: p.limit })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.id, title: r.mainTitle, url: at(r, "instances", 0, "urls", 0), description: at(r, "descriptions", 0),
      creator: list(r.authors, "fullName"), published: r.publicationDate,
    })),
  },
  {
    id: "econbiz", name: "EconBiz economics", homepage: "https://www.econbiz.de", docs: "https://api.econbiz.de/doc",
    categories: ["documents", "books"], contentType: "document", healthQuery: "water",
    licenseNote: "Economics and business literature from the ZBW library; links to the record.", rateLimit: "No published quota.",
    url: (p) => `https://api.econbiz.de/v1/search?${q({ q: p.query, size: p.limit, from: offset(p) })}`,
    hits: (d) => rows(at(d, "hits", "hits")).map((r) => ({
      id: r.id, title: r.title, url: `https://www.econbiz.de/Record/${String(r.id)}`, creator: Array.isArray(r.person) ? r.person.join(", ") : null,
    })),
  },
  {
    id: "nsf_awards", name: "NSF research awards", homepage: "https://www.nsf.gov/awardsearch/", docs: "https://resources.research.gov/common/webapi/awardapisearch-v1.htm",
    categories: ["documents", "data"], contentType: "document", healthQuery: "water",
    licenseNote: "US government data on funded research.", rateLimit: "No published quota.",
    url: (p) => `https://api.nsf.gov/services/v1/awards.json?${q({ keyword: p.query, rpp: p.limit, offset: offset(p) })}`,
    hits: (d) => rows(at(d, "response", "award")).map((r) => ({
      id: r.id, title: r.title, url: `https://www.nsf.gov/awardsearch/showAward?AWD_ID=${encodeURIComponent(String(r.id))}`,
      description: r.abstractText, creator: r.awardeeName,
    })),
  },
  {
    id: "nih_reporter", name: "NIH RePORTER projects", homepage: "https://reporter.nih.gov", docs: "https://api.reporter.nih.gov",
    categories: ["documents", "data"], contentType: "document", healthQuery: "diabetes",
    licenseNote: "US government data on funded health research.", rateLimit: "One request a second.", minIntervalMs: 1000,
    url: () => "https://api.reporter.nih.gov/v2/projects/search",
    body: (p) => ({ criteria: { advanced_text_search: { operator: "and", search_field: "all", search_text: p.query } }, limit: p.limit, offset: offset(p) }),
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: r.appl_id, title: r.project_title, url: r.project_detail_url, description: r.abstract_text, creator: r.contact_pi_name,
    })),
  },
  {
    id: "grants_gov", name: "Grants.gov funding", homepage: "https://www.grants.gov", docs: "https://www.grants.gov/api",
    categories: ["data", "education"], contentType: "document", healthQuery: "education",
    licenseNote: "Open and forecast US government funding opportunities.", rateLimit: "No published quota.",
    url: () => "https://api.grants.gov/v1/api/search2",
    body: (p) => ({ keyword: p.query, rows: p.limit, startRecordNum: offset(p) }),
    hits: (d) => rows(at(d, "data", "oppHits")).map((r) => ({
      id: r.id, title: r.title, url: `https://www.grants.gov/search-results-detail/${encodeURIComponent(String(r.id))}`,
      description: [r.agency, r.closeDate && `closes ${String(r.closeDate)}`].filter(Boolean).join(", "),
    })),
  },
  {
    id: "reactome", name: "Reactome pathways", homepage: "https://reactome.org", docs: "https://reactome.org/ContentService/",
    categories: ["education", "data"], contentType: "article", healthQuery: "insulin", onePage: true,
    licenseNote: "Biological pathways under CC BY 4.0.", rateLimit: "No published quota.",
    url: (p) => `https://reactome.org/ContentService/search/query?${q({ query: p.query, rows: p.limit })}`,
    hits: (d) => rows(at(d, "results")).flatMap((group) => rows(group.entries)).map((r) => ({
      id: r.stId, title: r.name, url: `https://reactome.org/content/detail/${String(r.stId)}`, description: r.summation,
      license: { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
    })),
  },
  {
    id: "mygene", name: "MyGene.info genes", homepage: "https://mygene.info", docs: "https://docs.mygene.info",
    categories: ["data"], contentType: "article", healthQuery: "insulin",
    licenseNote: "Gene records gathered from public databases; links to NCBI Gene.", rateLimit: "1,000 requests an hour.",
    url: (p) => `https://mygene.info/v3/query?${q({ q: p.query, size: p.limit, from: offset(p) })}`,
    hits: (d) => rows(at(d, "hits")).map((r) => ({
      id: r.entrezgene, title: r.name, url: r.entrezgene ? `https://www.ncbi.nlm.nih.gov/gene/${String(r.entrezgene)}` : null, description: r.symbol,
    })),
  },
  {
    id: "catalogue_of_life", name: "Catalogue of Life", homepage: "https://www.catalogueoflife.org", docs: "https://api.checklistbank.org",
    categories: ["data", "education"], contentType: "article", healthQuery: "cedrus",
    licenseNote: "Species checklist under CC BY 4.0.", rateLimit: "No published quota.",
    url: (p) => `https://api.checklistbank.org/dataset/3LR/nameusage/search?${q({ q: p.query, limit: p.limit, offset: offset(p) })}`,
    hits: (d) => rows(at(d, "result")).map((r) => ({
      id: r.id, title: at(r, "usage", "name", "scientificName"), url: `https://www.catalogueoflife.org/data/taxon/${encodeURIComponent(String(r.id))}`,
      description: [at(r, "usage", "name", "rank"), at(r, "usage", "status")].filter(Boolean).join(", "),
    })),
  },
  {
    id: "itis", name: "ITIS species names", homepage: "https://www.itis.gov", docs: "https://www.itis.gov/ws_description.html",
    categories: ["data", "education"], contentType: "article", healthQuery: "cedar", onePage: true,
    licenseNote: "US government taxonomy, public domain; searched by common name.", rateLimit: "No published quota.",
    url: (p) => `https://www.itis.gov/ITISWebService/jsonservice/searchByCommonName?${q({ srchKey: p.query })}`,
    hits: (d) => rows(at(d, "commonNames")).filter(Boolean).map((r) => ({
      id: r.tsn, title: r.commonName, description: r.language,
      url: `https://www.itis.gov/servlet/SingleRpt/SingleRpt?search_topic=TSN&search_value=${encodeURIComponent(String(r.tsn))}`,
    })),
  },
  {
    id: "dracor", name: "DraCor drama collections", homepage: "https://dracor.org", docs: "https://dracor.org/doc/api",
    categories: ["books", "education"], contentType: "dataset", healthQuery: "drama", matches: true,
    licenseNote: "Collections of plays for study; each states its rights.", rateLimit: "No published quota.",
    url: () => "https://dracor.org/api/v1/corpora",
    hits: (d) => rows(d).map((r) => ({ id: r.name, title: r.title, url: `https://dracor.org/${String(r.name)}`, description: r.description })),
  },
  {
    id: "ksamsok", name: "Swedish heritage (K-samsok)", homepage: "https://www.raa.se", docs: "https://www.raa.se/hitta-information/k-samsok/att-anvanda-k-samsok/",
    categories: ["images", "education"], contentType: "article", healthQuery: "viking",
    licenseNote: "Records from Swedish museums and archives; each record states its own rights.", rateLimit: "No published quota.",
    url: (p) => `https://kulturarvsdata.se/ksamsok/api?${q({ method: "search", query: `text="${p.query.replace(/["\\]/g, " ")}"`, hitsPerPage: p.limit, startRecord: offset(p) + 1, recordSchema: "presentation" })}`,
    hits: (d) => rows(at(d, "result", "records", "record")).map((r) => {
      const item = r["pres:item"] as Row | undefined;
      return {
        id: item?.["pres:id"], title: item?.["pres:itemLabel"], creator: item?.["pres:organization"],
        url: String(item?.["pres:entityUri"] ?? "").replace(/^http:/, "https:"),
      };
    }),
  },
  registry({
    id: "hex_pm", name: "Hex (Elixir and Erlang)", homepage: "https://hex.pm", docs: "https://hexdocs.pm/hexpm/api.html", healthQuery: "web",
    url: (p) => `https://hex.pm/api/packages?${q({ search: p.query, page: p.page })}`,
    hits: (d) => rows(d).map((r) => ({ id: r.name, title: r.name, url: r.html_url, description: at(r, "meta", "description") })),
  }),
  registry({
    id: "metacpan", name: "MetaCPAN (Perl)", homepage: "https://metacpan.org", docs: "https://github.com/metacpan/metacpan-api", healthQuery: "web",
    url: (p) => `https://fastapi.metacpan.org/v1/release/_search?${q({ q: p.query, size: p.limit, from: offset(p) })}`,
    hits: (d) => rows(at(d, "hits", "hits")).map((r) => {
      const release = String(at(r, "_source", "distribution") ?? "");
      return { id: r._id, title: release, url: release ? `https://metacpan.org/dist/${encodeURIComponent(release)}` : null, description: at(r, "_source", "abstract"), creator: at(r, "_source", "author") };
    }),
  }),
  registry({
    id: "pub_dev", name: "pub.dev (Dart and Flutter)", homepage: "https://pub.dev", docs: "https://pub.dev/help/api", healthQuery: "http",
    url: (p) => `https://pub.dev/api/search?${q({ q: p.query, page: p.page })}`,
    hits: (d) => rows(at(d, "packages")).map((r) => ({ id: r.package, title: r.package, url: `https://pub.dev/packages/${encodeURIComponent(String(r.package))}` })),
  }),
  registry({
    id: "cdnjs", name: "cdnjs web libraries", homepage: "https://cdnjs.com", docs: "https://cdnjs.com/api", healthQuery: "chart", onePage: true,
    url: (p) => `https://api.cdnjs.com/libraries?${q({ search: p.query, limit: p.limit, fields: "description" })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({ id: r.name, title: r.name, url: `https://cdnjs.com/libraries/${encodeURIComponent(String(r.name))}`, description: r.description })),
  }),
  registry({
    id: "open_vsx", name: "Open VSX extensions", homepage: "https://open-vsx.org", docs: "https://open-vsx.org/swagger-ui/index.html", healthQuery: "python",
    url: (p) => `https://open-vsx.org/api/-/search?${q({ query: p.query, size: p.limit, offset: offset(p) })}`,
    hits: (d) => rows(at(d, "extensions")).map((r) => ({
      id: `${String(r.namespace)}.${String(r.name)}`, title: r.displayName ?? r.name, description: r.description, creator: r.namespace,
      url: `https://open-vsx.org/extension/${encodeURIComponent(String(r.namespace))}/${encodeURIComponent(String(r.name))}`,
    })),
  }),
  registry({
    id: "firefox_addons", name: "Firefox add-ons", homepage: "https://addons.mozilla.org", docs: "https://mozilla.github.io/addons-server/topics/api/addons.html", healthQuery: "reader",
    url: (p) => `https://addons.mozilla.org/api/v5/addons/search/?${q({ q: p.query, page: p.page, page_size: p.limit, lang: "en-US" })}`,
    hits: (d) => rows(at(d, "results")).map((r) => {
      const text = (node: unknown) => (typeof node === "string" ? node : Object.values((node as Row) ?? {}).find((v) => typeof v === "string"));
      return { id: r.id, title: text(r.name), url: r.url, description: text(r.summary), thumbnail: r.icon_url, creator: list(r.authors, "name") };
    }),
  }),
  registry({
    id: "wordpress_plugins", name: "WordPress plugins", homepage: "https://wordpress.org/plugins/", docs: "https://codex.wordpress.org/WordPress.org_API", healthQuery: "accessibility",
    url: (p) => `https://api.wordpress.org/plugins/info/1.2/?${q({ action: "query_plugins", "request[search]": p.query, "request[page]": p.page, "request[per_page]": p.limit })}`,
    hits: (d) => rows(at(d, "plugins")).map((r) => ({ id: r.slug, title: r.name, url: `https://wordpress.org/plugins/${encodeURIComponent(String(r.slug))}/`, description: r.short_description })),
  }),
  registry({
    id: "flathub", name: "Flathub Linux apps", homepage: "https://flathub.org", docs: "https://flathub.org/api/v2/docs", healthQuery: "editor", onePage: true,
    url: () => "https://flathub.org/api/v2/search",
    body: (p) => ({ query: p.query }),
    hits: (d) => rows(at(d, "hits")).map((r) => ({ id: r.app_id, title: r.name, url: `https://flathub.org/apps/${encodeURIComponent(String(r.app_id))}`, description: r.summary, thumbnail: r.icon, creator: r.developer_name })),
  }),
  registry({
    id: "fdroid", name: "F-Droid Android apps", homepage: "https://f-droid.org", docs: "https://search.f-droid.org", healthQuery: "reader", onePage: true,
    url: (p) => `https://search.f-droid.org/api/search_apps?${q({ q: p.query })}`,
    hits: (d) => rows(at(d, "apps")).map((r) => ({ id: r.url, title: r.name, url: r.url, description: r.summary, thumbnail: r.icon })),
  }),
  registry({
    id: "arch_packages", name: "Arch Linux packages", homepage: "https://archlinux.org/packages/", docs: "https://wiki.archlinux.org/title/Official_repositories_web_interface", healthQuery: "editor", onePage: true,
    url: (p) => `https://archlinux.org/packages/search/json/?${q({ q: p.query })}`,
    hits: (d) => rows(at(d, "results")).map((r) => ({
      id: `${String(r.repo)}/${String(r.pkgname)}/${String(r.arch)}`, title: r.pkgname, description: r.pkgdesc,
      url: `https://archlinux.org/packages/${String(r.repo)}/${String(r.arch)}/${encodeURIComponent(String(r.pkgname))}/`,
    })),
  }),
  registry({
    id: "debian_sources", name: "Debian source packages", homepage: "https://sources.debian.org", docs: "https://sources.debian.org/doc/api/", healthQuery: "editor", onePage: true,
    url: (p) => `https://sources.debian.org/api/search/${encodeURIComponent(p.query)}/`,
    hits: (d) => [at(d, "results", "exact"), ...rows(at(d, "results", "other"))].filter(Boolean).map((r) => {
      const name = String(at(r, "name"));
      return { id: name, title: name, url: `https://sources.debian.org/src/${encodeURIComponent(name)}/` };
    }),
  }),
  registry({
    id: "ietf", name: "IETF internet standards (RFC)", homepage: "https://datatracker.ietf.org", docs: "https://datatracker.ietf.org/api/", healthQuery: "HTTP",
    licenseNote: "Published RFCs; freely readable under the IETF Trust's terms.",
    url: (p) => `https://datatracker.ietf.org/api/v1/doc/document/?${q({ type: "rfc", title__icontains: p.query, limit: p.limit, offset: offset(p), format: "json" })}`,
    hits: (d) => rows(at(d, "objects")).map((r) => ({ id: r.name, title: r.title, url: `https://www.rfc-editor.org/info/${String(r.name)}`, description: r.abstract })),
  }),
  ...([
    ["osm_wiki", "OpenStreetMap Wiki", "https://wiki.openstreetmap.org", "https://wiki.openstreetmap.org/w/api.php", "https://wiki.openstreetmap.org/w", "CC BY-SA 2.0", "water"],
    ["energypedia", "Energypedia", "https://energypedia.info", "https://energypedia.info/api.php", "https://energypedia.info", "CC BY-SA 3.0", "solar"],
  ] as const).map(([id, name, homepage, api, base, licence, healthQuery]): Source => ({
    id, name, homepage, docs: api, categories: ["education"], contentType: "article", healthQuery,
    licenseNote: `Wiki pages under ${licence}.`, rateLimit: "No published quota.",
    url: (p) => `${api}?${q({ action: "query", list: "search", srsearch: p.query, srlimit: p.limit, sroffset: offset(p), format: "json" })}`,
    hits: (d) => rows(at(d, "query", "search")).map((r) => ({ id: r.pageid, title: r.title, url: `${base}/index.php?curid=${String(r.pageid)}`, description: r.snippet })),
  })),
  ckan("data_gov_ua", "data.gov.ua Ukraine", "https://data.gov.ua", "https://data.gov.ua/api/3/action", "https://data.gov.ua/dataset"),
  ckan("data_gov_il", "data.gov.il Israel", "https://data.gov.il", "https://data.gov.il/api/3/action", "https://data.gov.il/dataset"),
  ckan("data_gov_lv", "data.gov.lv Latvia", "https://data.gov.lv", "https://data.gov.lv/dati/api/3/action", "https://data.gov.lv/dati/dataset"),
  ckan("podatki_si", "podatki.gov.si Slovenia", "https://podatki.gov.si", "https://podatki.gov.si/api/3/action", "https://podatki.gov.si/dataset"),
  ckan("open_africa", "openAFRICA", "https://open.africa", "https://open.africa/api/3/action", "https://open.africa/dataset"),
  ckan("data_nsw", "Data.NSW Australia", "https://data.nsw.gov.au", "https://data.nsw.gov.au/data/api/3/action", "https://data.nsw.gov.au/data/dataset"),
  ckan("data_qld", "Queensland open data", "https://www.data.qld.gov.au", "https://www.data.qld.gov.au/api/3/action", "https://www.data.qld.gov.au/dataset"),
  {
    id: "data_lu", name: "data.public.lu Luxembourg", homepage: "https://data.public.lu", docs: "https://data.public.lu/en/docapi/",
    categories: ["data"], contentType: "dataset", healthQuery: "water",
    licenseNote: "Luxembourg open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://data.public.lu/api/1/datasets/?${q({ q: p.query, page: p.page, page_size: p.limit })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({ id: r.id, title: r.title, url: r.page, description: r.description })),
  },
  opendatasoft("data_qa", "Qatar open data", "https://www.data.gov.qa"),
  opendatasoft("data_bh", "Bahrain open data", "https://www.data.gov.bh"),
  opendatasoft("opendatasoft_hub", "Opendatasoft open data hub", "https://data.opendatasoft.com"),
];

export const extraSourceProviders: readonly ContentProvider[] = EXTRA_SOURCES.map(toProvider);
