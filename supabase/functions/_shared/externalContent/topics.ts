/**
 * Which sources a search asks.
 *
 * Every source at once does not work: on 2026-12-28 a general search over 133
 * sources heard from 61 of them before the deadline and 67 timed out. So a
 * search asks either the broad core set, or the sources of one chosen topic.
 */
export const SEARCH_TOPICS = [
  "books", "languages", "media", "arts", "science", "computers", "ai", "repair", "food", "health", "data", "games",
] as const;
export type SearchTopic = (typeof SEARCH_TOPICS)[number];

const ids = (list: string): readonly string[] => list.trim().split(/\s+/);

/** Asked when the reader picks no topic: broad sources that answer quickly. */
export const CORE_SOURCES = ids(`
  wikipedia wiktionary wikibooks wikisource wikiversity wikiquote wikivoyage wikidata wikimedia_commons openverse
  internet_archive open_library gutenberg openalex doaj nasa met_museum artic radio_browser apple_podcasts dailymotion
  medlineplus open_feeds global_voices free_dictionary pexels pixabay unsplash flickr vimeo jamendo freesound europeana google_books
`);

/** Added to a general search for a reader of that language. */
export const LANGUAGE_SOURCES: Record<string, readonly string[]> = {
  ar: ids("quran mp3quran_reciters marefa arabic_archive_books open_library_arabic world_bank_arabic wikisource"),
  bn: ids("bn_archive_books bn_archive_audio bn_open_library banglapedia wikisource"),
  de: ids("de_archive_books de_archive_audio de_open_library klexikon zum_unterrichten openlegaldata_de wikisource"),
  es: ids("es_archive_books es_archive_audio es_open_library ecured wikisource vikidia datos_gob_es"),
  fa: ids("fa_archive_books fa_archive_audio fa_open_library ganjoor wikisource"),
  fr: ids("fr_archive_books fr_archive_audio fr_open_library vikidia fr_recettes wikisource data_gouv_fr"),
  hi: ids("hi_archive_books hi_archive_audio hi_open_library bharatpedia wikisource"),
  id: ids("id_archive_books id_archive_audio id_open_library wikisource"),
  it: ids("it_archive_books it_archive_audio it_open_library wikisource vikidia dati_gov_it sbn_opac"),
  ja: ids("ja_archive_books ja_archive_audio ja_open_library wikisource cinii data_go_jp"),
  ko: ids("ko_archive_books ko_archive_audio ko_open_library wikisource"),
  nl: ids("nl_archive_books nl_archive_audio nl_open_library wikisource tweede_kamer data_overheid_nl"),
  pl: ids("pl_archive_books pl_archive_audio pl_open_library wikisource dane_gov_pl sejm_eli"),
  pt: ids("pt_archive_books pt_archive_audio pt_open_library wikisource vikidia camara_br ibge_news"),
  ru: ids("ru_archive_books ru_archive_audio ru_open_library wikisource vikidia"),
  tr: ids("tr_archive_books tr_archive_audio tr_open_library wikisource trdizin izmir_open_data konya_open_data"),
  ur: ids("ur_archive_books ur_archive_audio ur_open_library wikisource opendata_pakistan"),
  vi: ids("vi_archive_books vi_archive_audio vi_open_library wikisource open_development_mekong"),
  zh: ids("zh_archive_books zh_archive_audio zh_open_library ctext wikisource"),
};

export const TOPIC_SOURCES: Record<SearchTopic, readonly string[]> = {
  books: ids(`
    open_library gutenberg standard_ebooks openstax open_textbooks wikibooks wikisource storyweaver google_books nb_no
    libris dnb poetrydb ganjoor ctext quran imslp viaf internet_archive ncbi_bookshelf dracor econbiz arabic_archive_books open_library_arabic libretexts phet marefa
  `),
  languages: ids(`
    wiktionary free_dictionary datamuse tatoeba english_learners vikidia klexikon simple_wikipedia wikipedia wikiquote
    global_voices wikinews marefa bharatpedia ganjoor ctext quran wikidata
  `),
  media: ids(`
    internet_archive dailymotion sepiasearch media_ccc tvmaze tvmaze_people youtube vimeo apple_podcasts gpodder fyyd
    podcast_index radio_browser mixcloud audius ccmixter jamendo freesound musicbrainz mp3quran_reciters mp3quran_radios
    wikimedia_commons openverse arabic_archive_audio
  `),
  arts: ids(`
    met_museum artic cleveland_museum rijksmuseum vam minneapolis_art whitney smithsonian europeana dpla digitalnz
    wellcome wikimedia_commons openverse flickr unsplash pexels pixabay iconify imslp ksamsok
  `),
  science: ids(`
    openalex arxiv europe_pmc crossref doaj plos zenodo figshare hal core cern_open_data nasa nasa_ntrs osti
    usgs_publications zbmath oeis pubchem chembl uniprot pdbe ols gbif inaturalist worms wikispecies eol pleiades
    nhm_london spaceflight_news inspire_hep openaire catalogue_of_life itis phet math_stackexchange physics_stackexchange geography_stackexchange history_stackexchange nobel
  `),
  computers: ids(`
    stack_overflow superuser_stackexchange askubuntu_stackexchange apple_stackexchange android_stackexchange
    security_stackexchange nvd archwiki gentoo_wiki nixos_wiki mdn rosetta_code npm crates rubygems nuget packagist aur
    gitlab hacker_news openwetware hex_pm metacpan pub_dev cdnjs open_vsx firefox_addons wordpress_plugins flathub
    fdroid arch_packages debian_sources ietf osm_wiki
  `),
  ai: ids(`
    ai_stackexchange hugging_face hugging_face_datasets hugging_face_papers papers_with_code arxiv openalex zenodo
    stack_overflow hacker_news gitlab
  `),
  repair: ids(`
    diy_stackexchange electronics_stackexchange mechanics_stackexchange notice_facile freecad_wiki appropedia
    internet_archive wikibooks energypedia
  `),
  food: ids(`
    kochwiki fr_recettes es_recetas
    cooking_stackexchange wikibooks wikipedia europe_pmc openfda wikimedia_commons wikibooks_cookbook arabic_cookbook
    archive_cookbooks open_food_facts
  `),
  health: ids(`
    medlineplus openfda dailymed clinicaltrials europe_pmc wikem who_gho ols eric wellcome pubmed nih_reporter reactome
    mygene
  `),
  data: ids(`
    hdx open_canada data_europa data_gov_uk data_gouv_fr govdata_de dati_gov_it data_overheid_nl data_go_jp dane_gov_pl datos_gob_es dados_gov_pt
    data_gov_ie opendata_swiss data_gov_ua data_gov_il data_gov_lv podatki_si open_africa data_nsw data_qld data_lu
    data_qa data_bh opendatasoft_hub grants_gov nsf_awards worldbank who_gho zenodo figshare ror nominatim federal_register eric bdtd
    theses_fr world_bank_arabic
  `),
  games: ids(`freetogame cheapshark open5e strategy_wiki`),
};
