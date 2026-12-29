/**
 * The one list of external content providers. Adding a provider means writing
 * its adapter and adding it here; the search, the item resolver, the provider
 * list and the admin health check all read this array.
 *
 * Order matters twice: it is the tie-break when two providers return the same
 * work (the earlier one is kept), and the order results are interleaved in.
 */

import { artic, clevelandMuseum, metMuseum } from "./providers/museums.ts";
import { ccmixter, inaturalist, sepiasearch, wellcome } from "./providers/open.ts";
import { core, dpla, europeana, flickr, freesound, googleBooks, jamendo, pexels, pixabay, podcastIndex, smithsonian, unsplash, vimeo, youtube } from "./providers/keyed.ts";
import { applePodcasts, dailymotion, radioBrowser } from "./providers/media.ts";
import { arxiv, openAlex } from "./providers/scholarly.ts";
import { openLibrary, openStax } from "./providers/books.ts";
import { gutenberg, standardEbooks } from "./providers/opds.ts";
import { crossref, doaj, europePmc } from "./providers/science.ts";
import { openFeeds } from "./providers/feeds.ts";
import { rijksmuseum } from "./providers/rijksmuseum.ts";
import { humanitarianDataExchange, openCanada } from "./providers/data.ts";
import { internetArchive, nasa } from "./providers/archives.ts";
import { openverse } from "./providers/openverse.ts";
import { wikibooks, wikimediaCommons, wikipedia, wikiquote, wikisource, wikiversity, wikivoyage, wiktionary } from "./providers/wikimedia.ts";
import { openSourceProviders } from "./providers/openMore.ts";
import { extraSourceProviders } from "./providers/openExtra.ts";
import type { ContentProvider, GetEnv, ProviderStatus, ProviderSummary, UnsupportedProvider } from "./types.ts";

export const CONTENT_PROVIDERS: readonly ContentProvider[] = [
  // Keyless — answer today.
  wikimediaCommons,
  openverse,
  nasa,
  internetArchive,
  metMuseum,
  artic,
  clevelandMuseum,
  rijksmuseum,
  wellcome,
  inaturalist,
  ccmixter,
  sepiasearch,
  openLibrary,
  gutenberg,
  standardEbooks,
  openStax,
  wikibooks,
  wikisource,
  wikiversity,
  wikipedia,
  openAlex,
  arxiv,
  europePmc,
  crossref,
  doaj,
  openFeeds,
  dailymotion,
  applePodcasts,
  radioBrowser,
  humanitarianDataExchange,
  openCanada,
  wikiquote,
  wiktionary,
  wikivoyage,
  ...openSourceProviders,
  ...extraSourceProviders,
  // Need a server secret — dormant until it is set.
  youtube,
  vimeo,
  unsplash,
  pexels,
  pixabay,
  flickr,
  freesound,
  jamendo,
  europeana,
  dpla,
  smithsonian,
  googleBooks,
  podcastIndex,
  core,
];

/**
 * Sources that were examined and deliberately not connected. Each reason is
 * what was found, with the date where it was measured.
 */
export const UNSUPPORTED_PROVIDERS: readonly UnsupportedProvider[] = [
  { id: "doab", name: "Directory of Open Access Books", homepage: "https://www.doabooks.org", categories: ["books", "education"], status: "unsupported",
    reason: "Its search API (directory.doabooks.org/rest) answers HTTP 403 \"address is not allowed to access this API\" from the Edge Functions, from GitHub Actions and from an ordinary workstation alike, measured on 2026-10-12; OAPEN has the same gate. Only the OAI-PMH harvest endpoint answers, and it cannot search. The record parser is kept in providers/books.ts, so if access is granted this becomes an adapter again." },
  { id: "library_of_congress", name: "Library of Congress", homepage: "https://www.loc.gov", categories: ["images", "books", "audio", "video"], status: "unsupported",
    reason: "The loc.gov JSON API answered with a Cloudflare bot challenge (HTTP 403) on 2026-09-29. Getting past a bot challenge is not something the Library will do." },
  { id: "data_gov", name: "Data.gov", homepage: "https://data.gov", categories: ["data"], status: "unsupported",
    reason: "The CKAN endpoint catalog.data.gov/api/3 returned 404 on 2026-09-29, and no replacement search API is documented yet. Two other CKAN portals (HDX, Open Canada) are connected instead." },
  { id: "librivox", name: "LibriVox", homepage: "https://librivox.org", categories: ["audio", "books"], status: "unsupported",
    reason: "Its API took 21.5 s to answer one title search on 2026-09-29 and did not answer within 25 s on 2026-09-30, far too slow for live search. Every LibriVox recording is also on the Internet Archive (collection librivoxaudio), and that search finds them." },
  { id: "khan_academy", name: "Khan Academy", homepage: "https://www.khanacademy.org", categories: ["education", "video"], status: "unsupported",
    reason: "Its public API was retired in 2020. Its videos can be found through YouTube once a YouTube key is set." },
  { id: "mit_ocw", name: "MIT OpenCourseWare", homepage: "https://ocw.mit.edu", categories: ["education"], status: "unsupported",
    reason: "There is no public search API. The content is CC BY-NC-SA and can be linked by hand." },
  { id: "oer_commons", name: "OER Commons", homepage: "https://oercommons.org", categories: ["education"], status: "unsupported",
    reason: "API tokens are issued only by request to OER Commons (docs.oercommons.org/api). Without a token the search response shape cannot be verified, so no adapter is guessed. If a token is granted, this becomes an adapter." },
  { id: "ted", name: "TED", homepage: "https://www.ted.com", categories: ["video", "education"], status: "unsupported",
    reason: "The public TED API was discontinued. TED talks are reachable through YouTube once a YouTube key is set." },
  { id: "spotify", name: "Spotify", homepage: "https://open.spotify.com", categories: ["audio"], status: "unsupported",
    reason: "Audio is DRM-protected, and 30-second previews were withdrawn from new apps in November 2024. A search would only return links out." },
  { id: "soundcloud", name: "SoundCloud", homepage: "https://soundcloud.com", categories: ["audio"], status: "unsupported",
    reason: "Registering an API app requires a paid SoundCloud Artist Pro account, and streams need OAuth. Openverse already serves Creative Commons audio from Jamendo and Freesound." },
  { id: "bing_google_images", name: "Bing / Google image search", homepage: "https://www.bing.com/images", categories: ["images"], status: "unsupported",
    reason: "Microsoft retired the Bing Search APIs in August 2025, and scraping Google Images breaks its terms. Results would also carry no licence." },
  { id: "commercial_stock", name: "Getty Images / Shutterstock / Adobe Stock", homepage: "https://www.gettyimages.com", categories: ["images", "video"], status: "unsupported",
    reason: "These are paid commercial licences under partner contracts. Nothing is free to show without buying a licence." },
  { id: "drm_stores", name: "Audible / Kindle / Apple Books", homepage: "https://www.audible.com", categories: ["books", "audio"], status: "unsupported",
    reason: "The content is DRM-protected and sold. There is no API that permits showing it in another library." },
  { id: "shadow_libraries", name: "LibGen / Z-Library / Sci-Hub / Anna's Archive", homepage: "https://en.wikipedia.org/wiki/Shadow_library", categories: ["books", "documents"], status: "unsupported",
    reason: "They distribute copyrighted works without permission. The Library will never link to them." },
  { id: "hathitrust", name: "HathiTrust", homepage: "https://www.hathitrust.org", categories: ["books"], status: "unsupported",
    reason: "Its catalogue search answered with HTTP 403 to a server request on 2026-09-30, and its full-text search is an interactive site. Getting past that is not something the Library will do." },
  { id: "semantic_scholar", name: "Semantic Scholar", homepage: "https://www.semanticscholar.org", categories: ["documents"], status: "unsupported",
    reason: "The keyless pool is shared and answered HTTP 429 on 2026-09-30. A dedicated key is granted by request; OpenAlex, Crossref, arXiv and Europe PMC cover the same papers without one." },
  { id: "biodiversity_heritage_library", name: "Biodiversity Heritage Library", homepage: "https://www.biodiversitylibrary.org", categories: ["books", "images"], status: "unsupported",
    reason: "Every call needs an API key (HTTP 401 without one on 2026-09-30). The response shape cannot be verified without a key, so no adapter is guessed. Once a key is granted, this becomes an adapter." },
  { id: "wikinews_feed", name: "Wikinews", homepage: "https://www.wikinews.org", categories: ["news"], status: "unsupported",
    reason: "The Special:NewsFeed address answered HTTP 404 on 2026-09-30. NASA, UN News and WHO publish working RSS feeds and are connected instead." },
  { id: "dblp", name: "dblp", homepage: "https://dblp.org", categories: ["documents"], status: "unsupported",
    reason: "Its search API answered with a bot check instead of results on 2026-12-28." },
  { id: "open_context", name: "Open Context", homepage: "https://opencontext.org", categories: ["data"], status: "unsupported",
    reason: "Its search answered with a bot check instead of results on 2026-12-28." },
  { id: "finna", name: "Finna", homepage: "https://finna.fi", categories: ["images","books"], status: "unsupported",
    reason: "Its API answered with a bot challenge (HTTP 403) on 2026-12-28." },
  { id: "science_museum", name: "Science Museum Group", homepage: "https://collection.sciencemuseumgroup.org.uk", categories: ["images"], status: "unsupported",
    reason: "Its collection search answered HTTP 403 on 2026-12-28." },
  { id: "courtlistener", name: "CourtListener", homepage: "https://www.courtlistener.com", categories: ["documents"], status: "unsupported",
    reason: "Search needs an account token (HTTP 401 without one, 2026-12-28)." },
  { id: "themealdb", name: "TheMealDB and TheCocktailDB", homepage: "https://www.themealdb.com", categories: ["data"], status: "unsupported",
    reason: "The free key is for development and teaching; a public site needs a paid supporter key." },
  { id: "open_food_facts", name: "Open Food Facts", homepage: "https://world.openfoodfacts.org", categories: ["data"], status: "unsupported",
    reason: "Its search answered HTTP 503, asking for an account, on 2026-12-28." },
  { id: "rest_countries", name: "REST Countries", homepage: "https://restcountries.com", categories: ["data"], status: "unsupported",
    reason: "The free version was retired; it answered a deprecation notice on 2026-12-28." },
  { id: "deezer", name: "Deezer", homepage: "https://www.deezer.com", categories: ["audio"], status: "unsupported",
    reason: "Its API terms allow non-commercial use only." },
  { id: "imdb", name: "IMDb", homepage: "https://www.imdb.com", categories: ["video"], status: "unsupported",
    reason: "There is no free public API; the suggestion address is undocumented and its terms forbid automated use." },
  { id: "wikiart", name: "WikiArt", homepage: "https://www.wikiart.org", categories: ["images"], status: "unsupported",
    reason: "Its API is for non-commercial use." },
  { id: "proofwiki", name: "ProofWiki", homepage: "https://proofwiki.org", categories: ["education"], status: "unsupported",
    reason: "Answered with a bot challenge (HTTP 403) on 2026-12-28." },
  { id: "walters", name: "Walters Art Museum", homepage: "https://thewalters.org", categories: ["images"], status: "unsupported",
    reason: "Its API answered with a bot challenge (HTTP 403) on 2026-12-28." },
  { id: "gallica", name: "Gallica", homepage: "https://gallica.bnf.fr", categories: ["books","images"], status: "unsupported",
    reason: "Its search answered HTTP 403 on 2026-12-28." },
  { id: "xeno_canto", name: "Xeno-canto", homepage: "https://xeno-canto.org", categories: ["audio"], status: "unsupported",
    reason: "Needs a free account key (HTTP 401 without one, 2026-12-28)." },
  { id: "discogs", name: "Discogs", homepage: "https://www.discogs.com", categories: ["audio"], status: "unsupported",
    reason: "Search needs an account token (HTTP 401 without one, 2026-12-28)." },
  { id: "dvids", name: "DVIDS", homepage: "https://www.dvidshub.net", categories: ["video","images"], status: "unsupported",
    reason: "Needs a free account key (HTTP 403 without one, 2026-12-28)." },
  { id: "cyberleninka", name: "CyberLeninka", homepage: "https://cyberleninka.ru", categories: ["documents"], status: "unsupported",
    reason: "Its search address is the site's own and undocumented." },
  { id: "scielo", name: "SciELO search", homepage: "https://search.scielo.org", categories: ["documents"], status: "unsupported",
    reason: "Answered HTTP 403 to an automated search on 2026-12-28; SciELO articles are found through DOAJ." },
  { id: "ndl_japan", name: "National Diet Library of Japan", homepage: "https://ndlsearch.ndl.go.jp", categories: ["books"], status: "unsupported",
    reason: "Its search answered HTTP 503 twice on 2026-12-28." },
  { id: "ifixit", name: "iFixit repair guides", homepage: "https://www.ifixit.com", categories: ["documents"], status: "unsupported",
    reason: "Its guides are CC BY-NC-SA and its API is for non-commercial use; a commercial site needs iFixit's written permission." },
  { id: "repair_wiki", name: "Repair Wiki", homepage: "https://repair.wiki", categories: ["documents"], status: "unsupported",
    reason: "Its API answered with a bot challenge (HTTP 403) on 2026-12-28." },
  { id: "applevis", name: "AppleVis", homepage: "https://www.applevis.com", categories: ["education"], status: "unsupported",
    reason: "Its search answered with a bot challenge (HTTP 403) on 2026-12-28." },
  { id: "kavita_kosh", name: "Kavita Kosh", homepage: "https://kavitakosh.org", categories: ["books"], status: "unsupported",
    reason: "Its API answered with a bot challenge (HTTP 403) on 2026-12-28." },
  { id: "datacite", name: "DataCite", homepage: "https://datacite.org", categories: ["data","documents"], status: "unsupported",
    reason: "Its search did not answer within 15 s in two of three tries on 2026-12-28, too slow for live search." },
];

export function providerById(id: string): ContentProvider | undefined {
  return CONTENT_PROVIDERS.find((p) => p.id === id);
}

export function missingEnv(provider: ContentProvider, env: GetEnv): string[] {
  if (provider.auth.kind !== "api_key") return [];
  return provider.auth.env.filter((name) => !env(name)?.trim());
}

export function providerStatus(provider: ContentProvider, env: GetEnv): ProviderStatus {
  if (provider.deferredByOwner) return "deferred_by_owner";
  return missingEnv(provider, env).length === 0 ? "ready" : "configuration_required";
}

/** Everything the web app may know about each provider: facts and state, never a value. */
export function summarizeProviders(env: GetEnv): ProviderSummary[] {
  return CONTENT_PROVIDERS.map(({ search: _search, getItem: _getItem, ...descriptor }) => {
    const provider = providerById(descriptor.id)!;
    return { ...descriptor, status: providerStatus(provider, env), missingEnv: missingEnv(provider, env) };
  });
}
