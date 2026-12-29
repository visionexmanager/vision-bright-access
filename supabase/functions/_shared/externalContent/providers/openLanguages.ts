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

function ckanPortal(id: string, name: string, homepage: string, api: string, language: string, word: string): Source {
  return {
    id, name, homepage, docs: "https://docs.ckan.org/en/latest/api/",
    categories: ["data"], contentType: "dataset", healthQuery: word,
    licenseNote: "Open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `${api}/api/3/action/package_search?${q({ q: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "result", "results")).map((r) => ({
      id: r.id, title: r.title, language, description: r.notes,
      url: `${api}/dataset/${encodeURIComponent(String(r.name))}`,
    })),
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
  wiki("banglapedia", "বাংলাপিডিয়া (Banglapedia)", "https://bn.banglapedia.org", "https://bn.banglapedia.org/api.php", "ঢাকা"),
  {
    id: "cinii", name: "CiNii Research", homepage: "https://cir.nii.ac.jp", docs: "https://support.nii.ac.jp/en/cir/r_opensearch",
    categories: ["documents"], contentType: "document", healthQuery: "歴史",
    licenseNote: "Japanese research records; each work states its own rights.", rateLimit: "No published quota.",
    url: (p) => `https://cir.nii.ac.jp/opensearch/all?${q({ format: "json", q: p.query, count: p.limit, start: offset(p) + 1 })}`,
    hits: (d) => rows(at(d, "items")).map((r) => ({ id: at(r, "link", "@id"), title: r.title, creator: first(r["dc:creator"]), url: at(r, "link", "@id") })),
  },
  {
    id: "tweede_kamer", name: "Tweede Kamer (Netherlands)", homepage: "https://opendata.tweedekamer.nl", docs: "https://opendata.tweedekamer.nl/documentatie/odata-api",
    categories: ["documents"], contentType: "document", healthQuery: "water",
    licenseNote: "Dutch parliamentary documents, open data.", rateLimit: "No published quota.",
    url: (p) => `https://gegevensmagazijn.tweedekamer.nl/OData/v4/2.0/Document?${q({ $filter: `contains(Onderwerp,'${p.query.replace(/'/g, "''")}') and Verwijderd eq false`, $top: p.limit, $skip: offset(p) })}`,
    hits: (d) => rows(at(d, "value")).map((r) => ({
      id: r.DocumentNummer, title: r.Onderwerp, language: "nl",
      url: `https://www.tweedekamer.nl/kamerstukken/detail?id=${encodeURIComponent(String(r.DocumentNummer))}&did=${encodeURIComponent(String(r.DocumentNummer))}`,
    })),
  },
  {
    id: "camara_br", name: "Câmara dos Deputados (Brazil)", homepage: "https://dadosabertos.camara.leg.br", docs: "https://dadosabertos.camara.leg.br/swagger/api.html",
    categories: ["documents"], contentType: "document", healthQuery: "água",
    licenseNote: "Brazilian bills, open data.", rateLimit: "No published quota.",
    url: (p) => `https://dadosabertos.camara.leg.br/api/v2/proposicoes?${q({ keywords: p.query, itens: p.limit, pagina: p.page })}`,
    hits: (d) => rows(at(d, "dados")).map((r) => ({
      id: r.id, title: `${String(r.siglaTipo)} ${String(r.numero)}/${String(r.ano)}`, description: r.ementa, language: "pt",
      url: `https://www.camara.leg.br/propostas-legislativas/${encodeURIComponent(String(r.id))}`,
    })),
  },
  {
    id: "ibge_news", name: "Agência IBGE Notícias", homepage: "https://agenciadenoticias.ibge.gov.br", docs: "https://servicodados.ibge.gov.br/api/docs/noticias?versao=3",
    categories: ["documents"], contentType: "article", healthQuery: "água",
    licenseNote: "Brazil's statistics institute; news and releases.", rateLimit: "No published quota.",
    url: (p) => `https://servicodados.ibge.gov.br/api/v3/noticias?${q({ busca: p.query, qtd: p.limit, page: p.page })}`,
    hits: (d) => rows(at(d, "items")).map((r) => ({ id: r.id, title: r.titulo, description: r.introducao, url: String(r.link ?? "").replace(/^http:/, "https:"), language: "pt" })),
  },
  {
    id: "dados_gov_pt", name: "dados.gov.pt (Portugal)", homepage: "https://dados.gov.pt", docs: "https://dados.gov.pt/pt/docapi/",
    categories: ["data"], contentType: "dataset", healthQuery: "água",
    licenseNote: "Open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://dados.gov.pt/api/1/datasets/?${q({ q: p.query, page_size: p.limit, page: p.page })}`,
    hits: (d) => rows(at(d, "data")).map((r) => ({ id: r.id, title: r.title, url: r.page, description: r.description, language: "pt" })),
  },
  {
    id: "datos_gob_es", name: "datos.gob.es (Spain)", homepage: "https://datos.gob.es", docs: "https://datos.gob.es/es/apidata",
    categories: ["data"], contentType: "dataset", healthQuery: "agua",
    licenseNote: "Open data; each dataset states its licence.", rateLimit: "No published quota.",
    url: (p) => `https://datos.gob.es/apidata/catalog/dataset/title/${encodeURIComponent(p.query)}?${q({ _pageSize: p.limit, _page: p.page - 1 })}`,
    hits: (d) => rows(at(d, "result", "items")).map((r) => {
      const titles = Array.isArray(r.title) ? (r.title as unknown[]) : [r.title];
      const title = titles.find((t) => (t as Row | undefined)?._lang === "es") ?? titles[0];
      return { id: r._about, title: typeof title === "string" ? title : (title as Row | undefined)?._value, url: String(r._about ?? "").replace(/^http:/, "https:"), language: "es" };
    }),
  },
  ckanPortal("izmir_open_data", "İzmir Açık Veri (Türkiye)", "https://acikveri.bizizmir.com", "https://acikveri.bizizmir.com", "tr", "su"),
  ckanPortal("konya_open_data", "Konya Açık Veri (Türkiye)", "https://acikveri.konya.bel.tr", "https://acikveri.konya.bel.tr", "tr", "su"),
  ckanPortal("open_development_mekong", "Open Development Mekong", "https://data.opendevelopmentmekong.net", "https://data.opendevelopmentmekong.net", "vi", "water"),
  ckanPortal("opendata_pakistan", "Open Data Pakistan", "https://opendata.com.pk", "https://opendata.com.pk", "ur", "education"),
  {
    id: "trdizin", name: "TR Dizin (Türkiye)", homepage: "https://search.trdizin.gov.tr", docs: "https://search.trdizin.gov.tr",
    categories: ["documents"], contentType: "document", healthQuery: "tarih",
    licenseNote: "Turkish academic index run by TÜBİTAK; each article states its own rights.", rateLimit: "No published quota.",
    url: (p) => `https://search.trdizin.gov.tr/api/defaultSearch/publication/?${q({ q: p.query, order: "relevance-DESC", page: p.page, limit: p.limit })}`,
    // It answers ten records whatever the limit.
    hits: (d, p) => rows(at(d, "hits", "hits")).slice(0, p.limit).map((r) => ({
      id: r._id, title: at(r, "_source", "abstracts", 0, "title"), description: at(r, "_source", "abstracts", 0, "abstract"),
      creator: at(r, "_source", "authors", 0, "inPublicationName"), url: `https://search.trdizin.gov.tr/tr/yayin/detay/${encodeURIComponent(String(r._id))}`,
    })),
  },
  {
    id: "sejm_eli", name: "Akty prawne (Sejm)", homepage: "https://api.sejm.gov.pl", docs: "https://api.sejm.gov.pl/eli_pl.html",
    categories: ["documents"], contentType: "document", healthQuery: "woda",
    licenseNote: "Polish legal acts; official texts.", rateLimit: "No published quota.",
    url: (p) => `https://api.sejm.gov.pl/eli/acts/search?${q({ title: p.query, limit: p.limit, offset: offset(p) })}`,
    hits: (d) => rows(at(d, "items")).map((r) => ({ id: r.ELI ?? r.address, title: r.title, language: "pl", url: `https://api.sejm.gov.pl/eli/acts/${String(r.ELI ?? "")}` })),
  },
  {
    id: "sbn_opac", name: "OPAC SBN (Italia)", homepage: "https://opac.sbn.it", docs: "https://opac.sbn.it",
    categories: ["books"], contentType: "book", healthQuery: "storia",
    licenseNote: "Italy's national library catalogue; a record is not a copy of the book.", rateLimit: "No published quota.",
    url: (p) => `https://opac.sbn.it/opacmobilegw/search.json?${q({ any: p.query, rows: p.limit, start: offset(p) })}`,
    hits: (d) => rows(at(d, "briefRecords")).map((r) => {
      const code = String(r.codiceIdentificativo ?? "");
      return {
        id: code, title: r.titolo, creator: r.autorePrincipale, language: "it",
        url: code ? `https://opac.sbn.it/bid/${code.replace(/^IT\\ICCU\\/, "").replace(/\\/g, "")}` : null,
      };
    }),
  },
];

export const languageProviders: readonly ContentProvider[] = LANGUAGE_PROVIDER_SOURCES.map(toProvider);
