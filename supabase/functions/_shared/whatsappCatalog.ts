// What Visionex offers on WhatsApp, as data.
//
// One tree, declared once. The navigation engine reads it, the menus render
// from it, and the tests walk it — so adding a feature is an entry in the array
// below plus, if it needs one, a handler in the webhook's handler map. Nothing
// in the engine names a feature, which is the property that lets the next
// developer add, reorder or disable one without touching the engine at all.
//
// Two kinds of node:
//
//   menu   - has children, and its number opens them
//   action - a leaf. Either it carries `phrase`, the words it stands in for,
//            which are handed to the conversational pipeline that already
//            answers them; or it names a `handler` the webhook implements.
//
// The `phrase` mechanism is deliberate and is the reason this engine did not
// need to reimplement anything. "3" and «الطقس» arrive at exactly the same
// code, so a menu row cannot drift away from what typing the request does, and
// a feature that works in conversation works from the menu for free.
//
// Pure and provider-free: no `Deno`, no fetch, no database. Every rule here is
// exercised by the Vitest suite directly.

import { NODE_TEXT } from "./whatsappCatalogLocales.ts";
import { PARITY_NODES } from "./whatsappParityNodes.ts";
import type { SupportedLanguage } from "./whatsappLanguages.ts";

/**
 * The language a menu is rendered in.
 *
 * Every language the site speaks, not two. It was `"ar" | "en"` while the only
 * way to reach this menu was to type at it in one of those; a sender now picks
 * their language from a list before they ever see a feature, and a menu that
 * could not answer in the language they just chose would make the choice a lie.
 */
export type Language = SupportedLanguage;

/**
 * One user-visible string, in as many languages as it has been written in.
 *
 * English is the only one required. That is not a preference — it is the
 * fallback, and making it structural means a label can never resolve to
 * `undefined` and be sent as the word "undefined" to somebody who cannot see
 * that it is wrong. Arabic is required too, because every string in this
 * repository already had it and losing one would be a regression.
 *
 * A language a string has not been written in yet reads in English. Visibly
 * incomplete beats invisibly broken, and the suite reports which are which.
 */
export type Localized =
  & { en: string; ar: string }
  & Partial<Record<SupportedLanguage, string>>;

/** One string, in the sender's language, or in English when it has no other. */
export const localized = (value: Localized, language: Language): string =>
  value[language] ?? value.en;

/**
 * What a feature needs from the environment to be usable.
 *
 * Declared rather than checked inline so a missing key turns into "not
 * available right now" in the sender's language, instead of a feature that
 * accepts a tap and then fails somewhere downstream.
 */
export type Capability = "ai" | "vision" | "speech_to_text" | "text_to_speech" | "location" | "bazaar";

/** The message kinds a feature can act on while it is the current one. */
export type MessageKind = "text" | "image" | "audio" | "document" | "video" | "location" | "interactive";

/** Handlers the engine can name; the webhook maps each id to an implementation. */
export type HandlerId =
  | "ai_ask"          // the assistant: the next message is a question
  | "ai_voice"        // the assistant: the next voice note is a question
  | "ai_new"          // the assistant: close this thread and open another
  | "voice_settings"  // explain and set how replies are delivered
  | "human"           // hand over to a person
  | "help"            // the navigation commands
  | "language_menu"   // offer the language list again
  | "prompt"          // built, and waiting for the file or photo it acts on
  | "info"            // answers with what this is and where the rest of it lives
  | "services"        // the Service Center: browse the hubs, or say what you need
  | "games"           // the Arcade: browse the categories, or name a game
  | "montage"         // the montage studio: a recitation and music, step by step
  | "audiobook"       // a file or a text read aloud as one MP3
  | "coming_soon";    // declared, announced, not built yet

export interface CatalogNode {
  /** Stable id. Persisted in the session, so renaming one is a migration. */
  id: string;
  /** Parent id; `null` only for the root. */
  parent: string | null;
  /** Position under the parent. The number the sender types is derived, never stored. */
  order: number;
  kind: "menu" | "action";
  /** Off means announced as unavailable rather than hidden — see `hidden`. */
  enabled: boolean;
  /** Kept out of the menu entirely. Used for the root and for internal nodes. */
  hidden?: boolean;
  title: Localized;
  description: Localized;
  /** An emoji is decoration only: every title reads correctly without it. */
  emoji?: string;
  requires?: readonly Capability[];
  /** Action only: the words this stands in for, given to the existing pipeline. */
  phrase?: Localized;
  /**
   * Words that name this feature outright, beyond its `phrase`.
   *
   * Whole-message matches only, and the router folds case, punctuation and the
   * diacritics an Arabic keyboard adds. This is not the feature's parser — the
   * weather still reads "what's the weather in Amman tomorrow" itself. What
   * these buy is a *name*: an id for the words, so a switched-off feature can
   * be refused rather than quietly answered by the assistant instead.
   */
  aliases?:
    & { readonly ar: readonly string[]; readonly en: readonly string[] }
    & Partial<Record<SupportedLanguage, readonly string[]>>;
  /** Action only: a handler the webhook implements. */
  handler?: HandlerId;
  /** Which message kinds this feature acts on once it is current. */
  accepts?: readonly MessageKind[];
  /** Shown when the feature becomes current, before anything is sent. */
  intro?: Localized;
}

export const ROOT_ID = "main";

/**
 * The tree.
 *
 * Order within a parent is the order of the numbers a sender types, and it is
 * `order` that decides it, not array position — reordering is editing one
 * number. Ten top-level entries is the ceiling Meta's interactive list allows
 * and about the ceiling a person can hold in their head at once.
 */
const BASE_CATALOG: readonly CatalogNode[] = [
  {
    id: ROOT_ID,
    parent: null,
    order: 0,
    kind: "menu",
    enabled: true,
    hidden: true,
    title: { ar: "قائمة Visionex", en: "Visionex menu" },
    description: { ar: "الخدمات المتاحة", en: "Everything Visionex can do here" },
  },

  // ── Main menu ───────────────────────────────────────────────────────────
  {
    id: "assistant",
    parent: ROOT_ID,
    order: 1,
    kind: "menu",
    enabled: true,
    emoji: "🤖",
    title: { ar: "المساعد الذكي", en: "AI Assistant" },
    description: { ar: "اسأل أي سؤال، كتابةً أو صوتاً", en: "Ask anything, typed or spoken" },
    aliases: { ar: ["المساعد", "الذكاء الاصطناعي"], en: ["ai", "assistant", "ai assistant"] },
    requires: ["ai"],
  },
  {
    id: "assistant.ask",
    parent: "assistant",
    order: 1,
    kind: "action",
    enabled: true,
    title: { ar: "اسأل المساعد", en: "Ask AI" },
    description: { ar: "اكتب سؤالك وأجيبك", en: "Type your question" },
    handler: "ai_ask",
    requires: ["ai"],
    accepts: ["text", "audio"],
    intro: {
      ar: "تفضل، اكتب سؤالك. أنا أتذكر سياق حديثنا، و«رجوع» يعيدك للقائمة.",
      en: "Go ahead — send me your question. I'll keep the thread in mind, and *Back* returns you to the menu.",
    },
  },
  {
    id: "assistant.voice",
    parent: "assistant",
    order: 2,
    kind: "action",
    enabled: true,
    title: { ar: "سؤال صوتي", en: "Voice question" },
    description: { ar: "أرسل سؤالك برسالة صوتية", en: "Send your question as a voice note" },
    handler: "ai_voice",
    requires: ["ai", "speech_to_text"],
    accepts: ["audio", "text"],
    intro: {
      ar: "أرسل سؤالك برسالة صوتية وسأسمعه وأجيبك. «رجوع» يعيدك للقائمة.",
      en: "Send your question as a voice note and I'll listen and answer. *Back* returns you to the menu.",
    },
  },
  {
    id: "assistant.new",
    parent: "assistant",
    order: 3,
    kind: "action",
    enabled: true,
    title: { ar: "محادثة جديدة", en: "New conversation" },
    description: { ar: "ابدأ من صفحة بيضاء", en: "Start a fresh thread" },
    handler: "ai_new",
    requires: ["ai"],
    accepts: ["text"],
  },
  // ── The groups ──────────────────────────────────────────────────────────
  //
  // Added when the top level hit Meta's ten-row ceiling with no room for an
  // eleventh: the songs feature had to be buried inside Services, three menus
  // away from the radio it belongs beside. Grouping is what buys the headroom
  // back, and the groups are the site's own — Listen, VXBazaar, Explore — so
  // somebody who knows visionex.app knows this menu.
  //
  // ── How the nine are ordered ────────────────────────────────────────────
  //
  // By what a sender arrives wanting, not by what the code grew in. The
  // assistant first because most people open this to ask something; then the
  // two groups that answer "here is a thing, tell me about it" — a photo, then
  // a file; then where you are and what the weather is doing, which is the most
  // asked-for single fact; then the market, then listening, then learning.
  // Support and Settings sit at the bottom, where every interface on a phone
  // puts them, so the rows above are the ones that move.
  //
  // No id here was renamed to fit: a node id is persisted in sessions and named
  // in the production feature flags, so only `parent` and `order` moved. That is
  // why `ocr.document` lives under Files and `services.convert` beside it —
  // reading the id tells you where a feature was born, not where it belongs, and
  // a stored path that no longer matches the tree is discarded by
  // `readSession`, which drops the sender back to a real menu.
  {
    id: "listen",
    parent: ROOT_ID,
    order: 5,
    kind: "menu",
    enabled: true,
    emoji: "🎬",
    // Renamed when television arrived under it. "Listen" was accurate while it
    // held a radio and a song; a screen reader now reads the row that contains
    // VisionTV, and it has to say so.
    title: { ar: "الترفيه", en: "Entertainment" },
    description: { ar: "التلفزيون والراديو والأغاني والألعاب", en: "TV, radio, songs and games" },
  },
  {
    id: "bazaar",
    parent: ROOT_ID,
    order: 8,
    kind: "menu",
    enabled: true,
    emoji: "🛍️",
    // The site calls it VXBazaar everywhere, including in Arabic. Here it
    // cannot: an Arabic menu carries no Latin beyond «Visionex» and «PDF»,
    // because a screen reader set to Arabic spells the rest out letter by
    // letter. The brand survives in the eighteen languages whose script is
    // Latin already.
    title: { ar: "السوق والخدمات", en: "Shop & services" },
    description: { ar: "تسوّق وبِع واطلب خدمات Visionex", en: "Shop, sell and request Visionex services" },
    // No aliases on any of the three groups. «السوق» and "shop" are the words
    // `services.bazaar` already answers to, and a word that resolves to two
    // nodes resolves to whichever the sort happened to put first.
  },
  {
    id: "explore",
    parent: ROOT_ID,
    order: 3,
    kind: "menu",
    enabled: true,
    // Not the compass 🧭 this and Services both used to carry. Two rows with
    // one icon is two rows that look like each other in a list somebody is
    // scanning, and the icon is the fastest thing on the row to read.
    emoji: "📚",
    title: { ar: "التعلّم", en: "Learning" },
    // Describes the kind of thing inside, never names a row: a description that
    // names VisionKids would still say so while the VisionKids flag is off.
    description: { ar: "الدورات وقصص الأطفال", en: "Courses and children's stories" },
  },
  {
    id: "headlines",
    parent: ROOT_ID,
    order: 4,
    kind: "menu",
    enabled: true,
    emoji: "📰",
    // The news used to share "Learn & explore" with the Academy, the games and
    // the service centre. What is happening today, and training with a coach,
    // are the two things here that are about today rather than about learning.
    title: { ar: "الأخبار والرياضة", en: "News & sports" },
    description: { ar: "آخر الأخبار، والتدريب مع مدرب", en: "The latest news, and training with a coach" },
  },
  {
    id: "ocr",
    parent: ROOT_ID,
    order: 2,
    kind: "menu",
    enabled: true,
    emoji: "📷",
    // "OCR" is gone from the English title. This file's own rule is that a title
    // is never an abbreviation, because a screen reader says it as three
    // letters rather than as a feature — and the other eighteen languages had
    // never used it. Everything here now acts on a picture; the documents that
    // used to sit at the bottom of this menu have their own group.
    title: { ar: "الصور والملفات", en: "Photos & files" },
    description: { ar: "اقرأ أو صِف أو ترجم صورة أو ملفاً", en: "Read, describe or translate a photo or file" },
    requires: ["vision"],
  },
  {
    id: "academy",
    parent: "explore",
    order: 1,
    kind: "action",
    // Switched on with IVX: the node used to say "coming soon" because there
    // was nothing behind it. There is now — adaptive practice that shares one
    // student's progress with the website.
    enabled: true,
    emoji: "🎓",
    title: { ar: "أكاديمية IVX", en: "IVX Academy" },
    description: { ar: "تعلّم يتكيّف معك", en: "Learning that adapts to you" },
    aliases: {
      ar: ["أكاديمية", "اكاديمية", "تعلم", "تعلّم", "دراسة", "IVX"],
      en: ["academy", "learn", "study", "practice", "ivx"],
    },
    phrase: { ar: "تعلّم", en: "learn" },
    accepts: ["text"],
  },
  {
    id: "kids",
    parent: "explore",
    order: 2,
    kind: "action",
    // Was declared and not built, and answered a tap with an apology. The
    // stories were there the whole time: this reads `kids_stories`, the table
    // /kids reads on the site, with the same `published` filter.
    enabled: true,
    emoji: "🧸",
    title: { ar: "عالم الأطفال", en: "VisionKids" },
    // The games are not promised any more. They are things you look at and
    // point at, and a chat window cannot carry one — the stories can be read
    // here, or heard, which is the half of VisionKids this channel can deliver
    // properly rather than the half it can only advertise.
    description: { ar: "قصص للأطفال، تُقرأ أو تُسمع", en: "Children's stories, read or heard" },
    aliases: {
      ar: ["قصص", "قصة", "قصص أطفال", "قصص الأطفال", "عالم الأطفال"],
      en: ["kids", "visionkids", "stories", "story", "kids stories"],
    },
    phrase: { ar: "قصص أطفال", en: "kids stories" },
    accepts: ["text"],
  },
  {
    // Switched on when the WhatsApp side was built. It reads the same
    // `news_articles` rows the website's own /news page reads, so there is one
    // feed and one place it is published from — see `whatsappNews.ts`.
    id: "news",
    parent: "headlines",
    order: 1,
    kind: "action",
    enabled: true,
    emoji: "📰",
    title: { ar: "الأخبار", en: "News" },
    description: { ar: "آخر الأخبار", en: "The latest headlines" },
    // The only node whose words are written in all twenty languages, and the
    // reason is `whatsappNews.ts`: asking for the news is one word, and one
    // word is exactly what language detection cannot read. A lone "noticias"
    // carries no Spanish function word and no ñ, so it is detected as English
    // and, before this list existed, was answered by the assistant instead of
    // by the feature the sender had just named. Every other node is reached by
    // a sentence, which detection does read.
    //
    // Written pre-folded where a keyboard has a choice — Arabic without hamza,
    // Persian with and without the ZWNJ — because `normaliseAlias` folds the
    // message but cannot guess which spelling was meant.
    aliases: {
      ar: ["اخبار", "الاخبار", "اخر الاخبار", "اخبار اليوم", "الاخبار اليوم", "جديد الاخبار"],
      en: ["news", "the news", "latest news", "headlines"],
      ur: ["خبریں", "تازہ خبریں", "تازہ ترین خبریں", "خبرنامہ"],
      hi: ["समाचार", "ताजा समाचार", "खबर", "न्यूज़"],
      id: ["berita", "berita terbaru", "kabar terbaru"],
      ja: ["ニュース", "最新ニュース", "最新のニュース"],
      it: ["notizie", "le notizie", "ultime notizie"],
      ko: ["뉴스", "최신 뉴스", "최신 소식"],
      nl: ["nieuws", "het nieuws", "laatste nieuws"],
      pl: ["wiadomości", "najnowsze wiadomości", "aktualności"],
      vi: ["tin tức", "tin mới", "tin mới nhất"],
      bn: ["খবর", "সংবাদ", "সর্বশেষ খবর"],
      fa: ["اخبار", "خبرها", "آخرین اخبار", "تازه‌ترین خبرها", "تازه ترین خبرها"],
      es: ["noticias", "las noticias", "últimas noticias"],
      de: ["nachrichten", "aktuelle nachrichten", "neuigkeiten"],
      pt: ["notícias", "as notícias", "últimas notícias"],
      zh: ["新闻", "最新新闻", "最新消息", "新聞"],
      tr: ["haberler", "son haberler"],
      fr: ["actualités", "les actualités", "nouvelles", "dernières nouvelles"],
      ru: ["новости", "последние новости", "свежие новости"],
    },
    phrase: { ar: "الأخبار", en: "news" },
    accepts: ["text"],
  },
  {
    id: "sports",
    parent: "headlines",
    order: 2,
    // Was "Scores and fixtures", declared and not built — and it was never
    // going to be built as written. Live results need a paid feed, and this
    // channel's rule is that a service it depends on takes no key.
    //
    // What Visionex actually has under the word "sports" is a coach:
    // `svc-sports-coach` in the Service Center, at /services/sports-coach.
    // So the row is that, and it says what the coaching is, what it costs to
    // find out more, and how to reach a person to arrange it — which is how
    // that service is booked on the site too.
    kind: "action",
    enabled: true,
    emoji: "⚽",
    title: { ar: "الرياضة واللياقة", en: "Sports & fitness" },
    description: { ar: "تدريب رياضي مع مدرب من Visionex", en: "Coaching with a Visionex trainer" },
    aliases: {
      ar: ["الرياضة", "رياضة", "اللياقة", "لياقة", "مدرب رياضي"],
      en: ["sports", "sport", "fitness", "gym", "workout", "coach"],
    },
    handler: "info",
    accepts: ["text"],
    intro: {
      ar:
        "مدرب الرياضة واللياقة من Visionex: تقييم لياقتك مع مدرّب معتمد، وبرنامج شهري بجلسات أسبوعية، وخطة تغذية ومتابعة للتقدّم.\n\nالباقات والأسعار: https://visionex.app/services/sports-coach\n\nوإذا أردت الحجز أو سؤالاً عن التفاصيل، اطلب مني «موظف» وأحوّلك لشخص من الفريق.",
      en:
        "Visionex has a Sports & Fitness Coach: a fitness assessment with a certified coach, a monthly programme with weekly sessions, and a nutrition plan with progress tracking.\n\nPackages and prices: https://visionex.app/services/sports-coach\n\nTo book one, or to ask about the details, say \"a person\" and I'll hand you to the team.",
    },
  },
  {
    // The Service Center, which this channel has never had a door to.
    //
    // Thirty services and twenty-five hands-on experiences are sold on
    // visionex.app, and until now a sender could reach five of them here — the
    // Academy, the two file tools, the radio and, because somebody wrote it out
    // by hand, the sports coach. The rest existed and were unreachable.
    //
    // It is one node rather than thirty because thirty is not a menu: Meta
    // allows ten rows in a list, so the tree could never hold them, and a
    // catalog entry per service would be a second copy of a catalogue that
    // already has a single source of truth. `whatsappServices.ts` reads that
    // source instead — the same snapshot the site's own semantic search reads —
    // so a service added on the site is offered here without this file
    // changing at all.
    //
    // Under Learn & explore rather than at the top because the main menu is
    // full: ten of ten rows, and an eleventh is not truncated, it rejects the
    // whole message.
    id: "explore.services",
    parent: "bazaar",
    order: 4,
    kind: "action",
    enabled: true,
    emoji: "✨",
    title: { ar: "خدمات Visionex", en: "Visionex services" },
    description: { ar: "استشارات وخدمات من الموقع", en: "Advisors and services from the site" },
    aliases: {
      ar: ["خدمات", "الخدمات", "خدمات visionex", "مركز الخدمات", "استشارة", "استشارات"],
      en: ["services", "service centre", "service center", "advisors", "consulting"],
      ur: ["خدمات", "سروسز"],
      hi: ["सेवाएँ", "सेवाएं", "सर्विस"],
      id: ["layanan", "jasa"],
      ja: ["サービス", "サービス一覧"],
      it: ["servizi"],
      ko: ["서비스"],
      nl: ["diensten"],
      pl: ["usługi"],
      vi: ["dịch vụ"],
      bn: ["সেবা", "সেবাসমূহ"],
      fa: ["خدمات", "سرویس‌ها", "سرویس ها"],
      es: ["servicios"],
      de: ["dienste", "dienstleistungen"],
      pt: ["serviços"],
      zh: ["服务", "服務"],
      tr: ["hizmetler"],
      fr: ["services"],
      ru: ["услуги"],
    },
    handler: "services",
    accepts: ["text"],
  },
  {
    // Visionex Arcade, which this channel has never had a door to either.
    //
    // A hundred and sixteen games, a hundred and thirteen of them built to be
    // played without sight. That is most of what the Arcade *is*, and until now
    // a blind sender had no way to learn any of it existed.
    //
    // One node rather than thirty-one, for the reason the Service Center is one
    // node rather than fifty-five: Meta allows ten rows in a list, so the tree
    // could never hold the categories, and a catalog entry per game would be a
    // second copy of a catalogue that already has a single source of truth.
    // `whatsappGames.ts` reads the snapshot derived from it instead.
    id: "explore.games",
    parent: "listen",
    order: 4,
    kind: "action",
    enabled: true,
    emoji: "🎮",
    title: { ar: "الألعاب", en: "Games" },
    description: { ar: "ألعاب Visionex، أكثرها بلا نظر", en: "Arcade games, most playable unsighted" },
    aliases: {
      ar: ["العاب", "ألعاب", "الالعاب", "الألعاب", "لعبة", "العب", "ارکيد"],
      en: ["games", "game", "arcade", "play", "play a game"],
      ur: ["کھیل", "گیمز"],
      hi: ["खेल", "गेम", "गेम्स"],
      id: ["permainan", "game", "gim"],
      ja: ["ゲーム", "ゲーム一覧"],
      it: ["giochi", "gioco"],
      ko: ["게임", "게임 목록"],
      nl: ["spellen", "spel"],
      pl: ["gry", "gra"],
      vi: ["trò chơi", "game"],
      bn: ["খেলা", "গেম"],
      fa: ["بازی", "بازی‌ها", "بازی ها"],
      es: ["juegos", "juego"],
      de: ["spiele", "spiel"],
      pt: ["jogos", "jogo"],
      zh: ["游戏", "遊戲"],
      tr: ["oyunlar", "oyun"],
      fr: ["jeux", "jeu"],
      ru: ["игры", "игра"],
    },
    handler: "games",
    accepts: ["text"],
  },
  {
    id: "services",
    parent: ROOT_ID,
    order: 7,
    kind: "menu",
    enabled: true,
    emoji: "🌤️",
    // Named for what is in it. "Visionex Services" was the name of whatever had
    // not been grouped yet, and one by one the bazaar, the radio, the songs,
    // the converter and the plan all left it. What stayed is four ways of
    // asking about a place, so it says that.
    title: { ar: "الطقس والأماكن", en: "Weather & places" },
    description: { ar: "الطقس، أين أنت، وما حولك", en: "Weather, where you are, what is nearby" },
  },
  {
    id: "health",
    parent: ROOT_ID,
    order: 6,
    kind: "menu",
    enabled: true,
    emoji: "🩺",
    title: { ar: "الصحة", en: "Health" },
    description: { ar: "طوارئ ورعاية قريبة منك", en: "Emergency and care near you" },
    // The tenth top-level row, which is Meta's ceiling exactly. Anything after
    // this one has to go inside a group — see `offeredChildrenOf`, which is
    // what stops an eleventh row being sent and silently dropped.
  },
  {
    id: "health.emergency",
    parent: "health",
    order: 1,
    kind: "action",
    enabled: true,
    emoji: "🚨",
    title: { ar: "طوارئ", en: "Emergency" },
    description: { ar: "أقرب مستشفى إليك، الآن", en: "The nearest hospital to you, now" },
    aliases: {
      ar: ["طوارئ", "الطوارئ", "إسعاف", "اسعاف"],
      en: ["emergency", "ambulance", "urgent care"],
    },
    phrase: { ar: "طوارئ", en: "emergency" },
    requires: ["location"],
    accepts: ["text", "location"],
  },

  {
    id: "health.medicine",
    parent: "health",
    order: 2,
    kind: "action",
    enabled: true,
    emoji: "💊",
    title: { ar: "معلومات دواء", en: "Medicine information" },
    description: { ar: "الاستعمالات والجرعة والتحذيرات", en: "Uses, dose and warnings" },
    aliases: {
      ar: ["دواء", "الدواء", "معلومات دواء"],
      en: ["medicine", "medication", "drug", "medicine information"],
    },
    phrase: { ar: "دواء", en: "medicine" },
    accepts: ["text"],
    intro: {
      ar:
        "اكتب: دواء، ثم اسم الدواء — مثل «دواء بنادول».\n\nسأعطيك ما تقوله النشرة المعتمدة: الاستعمالات والجرعة والتحذيرات ومتى تتوقف وتسأل طبيباً. وهي معلومات، لا وصفة.",
      en:
        "Write: medicine, then its name — like \"medicine Panadol\".\n\nI'll give you what the approved label says: what it is for, the directions, the warnings and when to stop and ask a doctor. Information, not a prescription.",
    },
  },

  {
    id: "health.report",
    parent: "health",
    order: 3,
    kind: "action",
    enabled: true,
    emoji: "🧾",
    title: { ar: "اشرح تقريراً طبياً", en: "Explain a report" },
    description: { ar: "ماذا تعني كلمات تقريرك", en: "What the words in your report mean" },
    // `prompt`: built, and waiting for the thing it works on. The intro is the
    // whole interface, and the sentence about the scan is in it rather than
    // only in the model's instruction — somebody who is about to photograph an
    // X-ray should read it before they take the picture, not after.
    handler: "prompt",
    accepts: ["document", "image", "text"],
    intro: {
      ar:
        "أرسل التقرير — ملف PDF أو Word، أو صورة واضحة للورقة — واكتب معه «اشرح التقرير».\n\nسأشرح ما تعنيه الكلمات والاختصارات والقياسات فيه، وأقترح أسئلة تسألها لطبيبك.\n\nولن أشخّص: ماذا تعني النتائج لك أنت، وهل هي خطيرة، وما الخطوة التالية — هذا لطبيب فحصك. وصورة الأشعة نفسها لا أفسّرها؛ أرسل التقرير المكتوب الذي كتبه أخصائي الأشعة.",
      en:
        "Send the report — a PDF or Word file, or a clear photo of the page — and write \"explain this report\" with it.\n\nI'll explain what the words, abbreviations and measurements mean, and suggest questions to ask your doctor.\n\nI will not diagnose: what the findings mean for you, whether they are serious and what comes next are for a doctor who has examined you. And I do not interpret the scan image itself — send the radiologist's written report instead.",
    },
  },

  {
    id: "support",
    parent: ROOT_ID,
    order: 9,
    kind: "menu",
    enabled: true,
    emoji: "🆘",
    title: { ar: "الدعم", en: "Support" },
    description: { ar: "موظف بشري وكيفية الاستخدام", en: "A person, and how to get around" },
  },
  {
    id: "more",
    parent: ROOT_ID,
    order: 10,
    kind: "menu",
    enabled: true,
    emoji: "⚙️",
    // "More" is where a menu puts what it has not decided about. Everything in
    // it turned out to be one thing — how this assistant is set up for you —
    // and "My plan" was the odd row out under Services for the same reason.
    title: { ar: "الإعدادات", en: "Settings" },
    description: { ar: "الصوت واللغة وباقتك", en: "Voice, language and your plan" },
  },

  // ── Photos, and the files that are not photos ───────────────────────────
  {
    id: "ocr.read",
    parent: "ocr",
    order: 1,
    kind: "action",
    enabled: true,
    title: { ar: "اقرأ لي", en: "Read the text" },
    description: { ar: "أقرأ النص المكتوب كما هو", en: "Exactly as written" },
    aliases: { ar: ["اقرا لي", "اقرأ لي"], en: ["read", "read text"] },
    phrase: { ar: "اقرأ", en: "read this" },
    accepts: ["image", "text"],
  },
  {
    id: "ocr.describe",
    parent: "ocr",
    order: 2,
    kind: "action",
    enabled: true,
    title: { ar: "صف لي الصورة", en: "Describe the photo" },
    description: { ar: "أصف ما أمامك", en: "What is in front of you" },
    aliases: { ar: ["صف", "وصف"], en: ["describe", "describe photo"] },
    phrase: { ar: "صف لي", en: "describe this" },
    accepts: ["image", "text"],
  },
  {
    id: "ocr.find",
    parent: "ocr",
    order: 3,
    kind: "action",
    enabled: true,
    title: { ar: "ابحث عن غرض", en: "Find a thing" },
    description: { ar: "أدلّك على غرض داخل الصورة", en: "Locate something in the photo" },
    aliases: { ar: ["وين غرضي", "دور على"], en: ["find", "find object"] },
    phrase: { ar: "وين غرضي", en: "find my keys" },
    accepts: ["image", "text"],
  },
  {
    id: "ocr.product",
    parent: "ocr",
    order: 4,
    kind: "action",
    enabled: true,
    title: { ar: "تعريف منتج", en: "Identify a product" },
    description: { ar: "الاسم والصلاحية والمكوّنات", en: "Name, expiry and ingredients" },
    aliases: { ar: ["المنتج", "باركود"], en: ["product", "barcode"] },
    phrase: { ar: "منتج", en: "product label" },
    accepts: ["image", "text"],
  },
  {
    id: "ocr.translate",
    parent: "ocr",
    order: 5,
    kind: "action",
    enabled: true,
    title: { ar: "ترجم", en: "Translate" },
    description: { ar: "صورة أو نص ترسله", en: "A photo, or text you send" },
    aliases: { ar: ["ترجمة", "ترجملي"], en: ["translation", "translate this"] },
    phrase: { ar: "ترجم", en: "translate" },
    accepts: ["image", "text"],
  },
  {
    id: "ocr.document",
    parent: "ocr",
    order: 6,
    kind: "action",
    enabled: true,
    title: { ar: "اقرأ مستنداً", en: "Read a document" },
    description: { ar: "PDF أو وورد: ألخّصه أو أترجمه", en: "PDF or Word: summarise or translate" },
    // Was `coming_soon`, and had been since before the webhook could read a
    // document. It has read PDFs, Word files and slide decks for some time —
    // and translates one when the caption asks — so the row that announces
    // that is the last place still saying otherwise.
    handler: "prompt",
    accepts: ["document", "text"],
    intro: {
      ar: "أرسل ملف PDF أو Word أو عرضاً تقديمياً وسألخّصه لك أو أجيبك عمّا فيه. واكتب مع الملف «ترجمه إلى الفرنسية» وسأترجمه كاملاً.",
      en: "Send a PDF, a Word file or a slide deck and I'll summarise it or answer questions about it. Write \"translate it to French\" with the file and I'll translate the whole thing.",
    },
  },

  // ── Services ────────────────────────────────────────────────────────────
  {
    id: "services.weather",
    parent: "services",
    order: 1,
    kind: "action",
    enabled: true,
    title: { ar: "الطقس", en: "Weather" },
    description: { ar: "طقس مكانك أو أي مدينة", en: "Where you are, or any city" },
    aliases: { ar: ["الجو", "طقس"], en: ["weather", "forecast"] },
    phrase: { ar: "الطقس", en: "weather" },
    accepts: ["text", "location"],
  },
  {
    id: "services.where",
    parent: "services",
    order: 2,
    kind: "action",
    enabled: true,
    title: { ar: "أين أنا", en: "Where am I" },
    description: { ar: "عنوان مكانك الحالي", en: "Your current place" },
    aliases: { ar: ["اين انا", "وين انا", "موقعي"], en: ["where am i", "my location"] },
    phrase: { ar: "وين أنا", en: "where am I" },
    requires: ["location"],
    accepts: ["text", "location"],
  },
  {
    id: "services.place",
    parent: "services",
    order: 3,
    kind: "action",
    enabled: true,
    title: { ar: "موقع مكان", en: "Find a place" },
    description: { ar: "أرسل لي موقع بنك أو شركة", en: "A bank, a shop, a company" },
    aliases: {
      ar: ["موقع", "لوكيشن", "عنوان", "ابعتلي موقع"],
      en: ["location of", "address of", "find a place"],
    },
    phrase: { ar: "ابعتلي موقع بنك الأردن", en: "send me the location of Arab Bank" },
    // No pin required: this one answers from a name, which is what makes it
    // the location question somebody can ask before they have shared anything.
    accepts: ["text"],
  },
  {
    id: "services.convert",
    parent: "ocr",
    order: 7,
    kind: "action",
    enabled: true,
    title: { ar: "تحويل ملف", en: "Convert a file" },
    // Pictures convert too, and have since the image route shipped. The row
    // said audio or video because that is what existed when it was written.
    description: { ar: "صوت أو فيديو أو صورة أو PDF أو وورد، لصيغة أخرى", en: "Audio, video, picture, PDF or Word, to another format" },
    aliases: {
      ar: ["حوّل", "حول ملف", "تحويل"],
      en: ["convert", "convert file", "change format"],
    },
    phrase: { ar: "حوّل ملف", en: "convert a file" },
    // The file is the input and it arrives as its own message, so tapping this
    // row asks for one. Sending a file with a format named skips the row
    // entirely, which is the path most people will actually take — this exists
    // so the capability can be found by somebody who does not know it is there.
    accepts: ["text"],
  },
  {
    id: "ocr.word",
    parent: "ocr",
    order: 8,
    kind: "action",
    enabled: true,
    title: { ar: "ملف وورد", en: "Word document" },
    description: { ar: "اطلب أي نص وتصلك الإجابة كملف وورد", en: "Ask for any text and get it back as a Word file" },
    aliases: { ar: ["مستند وورد", "وورد"], en: ["word file", "docx"] },
    phrase: { ar: "ملف وورد", en: "word document" },
    // The request and the wish for a file arrive in one sentence — «سيرة ذاتية
    // لمهندس مدني كملف وورد» — and the assistant's answer is sent as a .docx
    // (whatsappWordDocument.ts). This row is how somebody finds that out: the
    // intro says what to write, and nothing is armed.
    handler: "prompt",
    accepts: ["text"],
    intro: {
      ar: "اكتب ما تريده في المستند وأضف «كملف وورد»، مثلاً: «سيرة ذاتية لمهندس مدني كملف وورد». سأكتبه وأرسله لك ملفاً تفتحه في Word.",
      en: "Write what the document should contain and add \"as a Word file\", for example: \"a CV for a civil engineer as a Word file\". I'll write it and send it to you as a file you can open in Word.",
    },
  },
  {
    id: "services.nearby",
    parent: "services",
    order: 4,
    kind: "action",
    enabled: true,
    title: { ar: "ما حولي", en: "Near me" },
    description: { ar: "أقرب صيدلية أو مطعم أو موقف", en: "Closest pharmacy, café or stop" },
    aliases: { ar: ["حولي", "شو حواليي", "ما حولي"], en: ["near me", "nearby"] },
    phrase: { ar: "شو حولي", en: "what is near me" },
    requires: ["location"],
    accepts: ["text", "location"],
  },
  {
    // Files a request to the travel desk; nothing is booked or charged. The
    // webhook reads the words itself (whatsappTravel.ts), so the aliases below
    // only give the feature a name a switched-off flag can refuse.
    id: "services.travel",
    parent: "bazaar",
    order: 7,
    kind: "action",
    enabled: true,
    title: { ar: "طلب سفر", en: "Travel request" },
    description: { ar: "طيران أو فندق أو سيارة عبر مكتب السفر", en: "A flight, a hotel or a car through our travel desk" },
    aliases: {
      ar: ["طلب سفر", "مكتب السفر", "حجز سفر"],
      en: ["travel request", "travel desk", "book travel"],
    },
    phrase: { ar: "حجز طيران", en: "book a flight" },
    accepts: ["text"],
  },
  {
    // Orders from Amazon, AliExpress, eBay and the like: do it yourself (links
    // are sent) or have the team order it, new or used. Words are read in
    // whatsappTravel.ts.
    id: "services.shop",
    parent: "bazaar",
    order: 6,
    kind: "action",
    enabled: true,
    title: { ar: "اطلب من متاجر عالمية", en: "Order from global stores" },
    description: { ar: "أمازون وعلي إكسبرس وإيباي وغيرها", en: "Amazon, AliExpress, eBay and more" },
    aliases: {
      ar: ["متاجر عالميه", "اطلب من امازون", "طلب منتج"],
      en: ["global stores", "order from amazon", "order a product"],
    },
    phrase: { ar: "اطلب من أمازون", en: "order from amazon" },
    accepts: ["text"],
  },
  {
    id: "services.plan",
    parent: "more",
    order: 3,
    kind: "action",
    enabled: true,
    title: { ar: "باقتي", en: "My plan" },
    description: { ar: "رصيد اليوم وما تبقّى", en: "Today's allowance and what's left" },
    aliases: {
      ar: ["باقتي", "اشتراكي", "رصيدي", "كم باقي"],
      en: ["my plan", "my subscription", "usage", "allowance"],
    },
    phrase: { ar: "باقتي", en: "my plan" },
    accepts: ["text"],
  },
  {
    id: "services.bazaar",
    parent: "bazaar",
    order: 1,
    kind: "action",
    enabled: true,
    title: { ar: "طلب منتج", en: "Find a product" },
    description: { ar: "أبحث لك في سوق Visionex", en: "Search the Visionex bazaar" },
    aliases: { ar: ["البازار", "المتجر"], en: ["bazaar", "the shop"] },
    phrase: { ar: "السوق", en: "the bazaar" },
    requires: ["bazaar"],
    accepts: ["text"],
  },
  {
    id: "services.media",
    parent: "listen",
    order: 5,
    kind: "action",
    enabled: true,
    title: { ar: "فيديو وبودكاست", en: "Videos & podcasts" },
    description: { ar: "فيديوهات وبودكاست وكتب صوتية من مصادر مفتوحة", en: "Videos, podcasts and audiobooks from open sources" },
    aliases: { ar: ["فيديو", "بودكاست", "كتاب صوتي"], en: ["video", "podcast", "audiobook"] },
    // Tapped, the phrase is the word alone, which is answered by asking what to find.
    phrase: { ar: "فيديو", en: "video" },
    accepts: ["text"],
  },
  {
    id: "services.books",
    parent: "bazaar",
    order: 5,
    kind: "action",
    enabled: true,
    title: { ar: "طلب كتاب", en: "Find a book" },
    description: { ar: "من مكتبة Visionex أو من مصادر خارجية", en: "From the Visionex library or outside sources" },
    aliases: { ar: ["كتاب", "كتب", "رواية"], en: ["book", "books", "novel"] },
    // Tapped, the phrase is the book word alone, which is answered by asking
    // for the title.
    phrase: { ar: "كتاب", en: "book" },
    accepts: ["text"],
  },
  {
    id: "services.sell",
    parent: "bazaar",
    order: 2,
    kind: "action",
    enabled: true,
    title: { ar: "أريد أن أبيع", en: "I want to sell" },
    description: { ar: "كيف تفتح متجرك", en: "How to open a shop" },
    aliases: { ar: ["ابيع", "بدي ابيع"], en: ["sell", "i want to sell"] },
    phrase: { ar: "أبيع", en: "I want to sell" },
    accepts: ["text"],
  },
  {
    // Appended at the end rather than placed next to the bazaar, because the
    // order of these rows is something a screen-reader user learns by position.
    // The right place for a new row is after the ones people have memorised.
    id: "services.orders",
    parent: "bazaar",
    order: 3,
    kind: "action",
    enabled: true,
    title: { ar: "طلباتي", en: "My orders" },
    description: { ar: "حالة طلبك من سوق Visionex", en: "Where your bazaar order is" },
    aliases: { ar: ["طلبي", "طلباتي", "حاله الطلب"], en: ["my orders", "order status", "track my order"] },
    phrase: { ar: "طلباتي", en: "my orders" },
    requires: ["bazaar"],
    accepts: ["text"],
  },
  {
    // Keyless by construction: a table read, no provider, no key. That is not
    // incidental — a WhatsApp feature here has to work without one, and a test
    // enforces it.
    id: "services.radio",
    parent: "listen",
    order: 1,
    kind: "action",
    enabled: true,
    title: { ar: "استمع للراديو", en: "Listen to radio" },
    description: { ar: "محطات من كل العالم", en: "Stations from around the world" },
    aliases: { ar: ["راديو", "إذاعة", "أغاني", "اغاني"], en: ["radio", "music", "songs"] },
    phrase: { ar: "موسيقى", en: "music" },
    accepts: ["text"],
  },
  {
    // A recitation laid over music, returned as audio or as a video. Under
    // Listen because the file menu is full: Meta allows ten rows, and its eight
    // children plus Back and Main menu are all ten. The steps themselves are in
    // `whatsappMontage.ts`; the render is ffmpeg on our own server.
    id: "listen.montage",
    parent: "listen",
    order: 6,
    kind: "action",
    enabled: true,
    title: { ar: "استوديو المونتاج", en: "Montage studio" },
    description: { ar: "دمج صوت وموسيقى وصور وفيديوهات", en: "Merge voice, music, photos and videos" },
    aliases: {
      ar: ["مونتاج", "المونتاج", "اعمل مونتاج", "مونتاج صوتي"],
      en: ["montage", "make a montage", "montage studio"],
    },
    handler: "montage",
    accepts: ["text"],
  },
  {
    // A file or a text read aloud on Visionex's own server. No provider, no key.
    id: "listen.audiobook",
    parent: "listen",
    order: 7,
    kind: "action",
    enabled: true,
    // "Audiobook" on its own is the library's word, for books already recorded.
    title: { ar: "اصنع رواية صوتية", en: "Make an audiobook" },
    description: { ar: "حوّل ملفًا أو نصًا إلى MP3 تسمعه", en: "Turn a file or a text into an MP3" },
    aliases: {
      ar: ["رواية صوتية", "الرواية الصوتية", "حول الملف لصوت"],
      en: ["read my file aloud", "text to mp3"],
    },
    handler: "audiobook",
    accepts: ["text"],
  },
  {
    // VisionTV, which the site has had since the TV service migration and this
    // channel has never offered — the sibling row to the radio, reading the
    // sibling view.
    //
    // Under Listen rather than anywhere else because that menu is already
    // "media Visionex plays for you", and splitting television off into its own
    // root row would cost a main-menu slot the tree does not have. The menu is
    // renamed for it: what it holds is now watching as well as listening, and a
    // row called "Listen" containing television is a row that lies to a screen
    // reader.
    //
    // Keyless by construction, like the radio: a view read, no provider, no
    // key. A test enforces that.
    id: "listen.tv",
    parent: "listen",
    order: 3,
    kind: "action",
    enabled: true,
    title: { ar: "شاهد التلفزيون", en: "Watch TV" },
    description: { ar: "قنوات مباشرة من كل العالم", en: "Live channels from around the world" },
    aliases: {
      ar: ["تلفزيون", "التلفزيون", "تلفاز", "قنوات", "القنوات", "بث مباشر"],
      en: ["tv", "television", "channels", "live tv", "watch tv"],
      ur: ["ٹی وی", "چینلز"],
      hi: ["टीवी", "चैनल"],
      id: ["tv", "televisi", "saluran"],
      ja: ["テレビ", "チャンネル"],
      it: ["tv", "televisione", "canali"],
      ko: ["티비", "텔레비전", "채널"],
      nl: ["tv", "televisie", "zenders"],
      pl: ["telewizja", "kanały"],
      vi: ["tivi", "truyền hình", "kênh"],
      bn: ["টিভি", "চ্যানেল"],
      fa: ["تلویزیون", "کانال‌ها", "کانال ها"],
      es: ["tv", "televisión", "canales"],
      de: ["tv", "fernsehen", "sender"],
      pt: ["tv", "televisão", "canais"],
      zh: ["电视", "電視", "频道"],
      tr: ["televizyon", "kanallar"],
      fr: ["tv", "télévision", "chaînes"],
      ru: ["телевидение", "телеканалы", "каналы"],
    },
    phrase: { ar: "تلفزيون", en: "tv" },
    accepts: ["text"],
  },
  {
    // The other half of listening, and deliberately a separate row: the radio
    // answers "play me something", this answers "play me *this*". Keyless too —
    // see `whatsappSongs.ts` for which two catalogues, and why a commercial
    // recording is never the thing that gets sent.
    //
    // Its aliases are the singular word for one song in each language, never
    // the plural: «أغاني» and "music" belong to the radio row above, and a
    // sender who says either wants a station, not a search box.
    id: "services.songs",
    parent: "listen",
    order: 2,
    kind: "action",
    enabled: true,
    title: { ar: "الأغاني", en: "Songs" },
    description: { ar: "أغنية بالاسم، أرسلها لك", en: "Name a song and I'll send it" },
    aliases: {
      ar: ["اغنية", "أغنية", "بدي اغنية"],
      en: ["song", "a song", "play a song"],
      ur: ["گانا"],
      hi: ["गाना", "गीत"],
      id: ["lagu"],
      ja: ["曲"],
      it: ["canzone"],
      ko: ["노래"],
      nl: ["liedje", "nummer"],
      pl: ["piosenka"],
      vi: ["bài hát"],
      bn: ["গান"],
      fa: ["آهنگ", "ترانه"],
      es: ["canción", "cancion"],
      de: ["lied"],
      pt: ["música", "musica"],
      zh: ["歌曲", "歌"],
      tr: ["şarkı", "sarki"],
      fr: ["chanson"],
      ru: ["песня"],
    },
    phrase: { ar: "أغنية", en: "song" },
    accepts: ["text"],
  },

  // ── Support ─────────────────────────────────────────────────────────────
  {
    id: "support.human",
    parent: "support",
    order: 1,
    kind: "action",
    enabled: true,
    title: { ar: "موظف بشري", en: "Talk to a person" },
    description: { ar: "أحوّلك لشخص من الفريق", en: "Hand you to the team" },
    aliases: { ar: ["موظف", "موظف بشري", "بدي حدا"], en: ["human", "agent", "person"] },
    phrase: { ar: "بدي أحكي مع موظف", en: "I want to speak to a person" },
    accepts: ["text"],
  },
  {
    id: "support.help",
    parent: "support",
    order: 2,
    kind: "action",
    enabled: true,
    title: { ar: "كيف أتنقل", en: "How to get around" },
    description: { ar: "كيف يعمل هذا المساعد", en: "How this assistant works" },
    handler: "help",
    accepts: ["text"],
  },

  // ── Settings ────────────────────────────────────────────────────────────
  {
    id: "more.voice",
    parent: "more",
    order: 1,
    kind: "action",
    enabled: true,
    title: { ar: "الردود الصوتية", en: "Voice replies" },
    description: { ar: "أرد بنفس طريقتك", en: "I answer the way you ask" },
    handler: "voice_settings",
    accepts: ["text"],
  },
  {
    id: "more.language",
    parent: "more",
    order: 2,
    kind: "action",
    enabled: true,
    title: { ar: "اللغة", en: "Language" },
    description: { ar: "غيّر اللغة التي أرد بها", en: "Change the language I answer in" },
    aliases: { ar: ["اللغة", "غير اللغة"], en: ["language", "change language"] },
    handler: "language_menu",
    accepts: ["text"],
  },
  // `more.help` used to sit here: the same title, the same description and the
  // same `help` handler as `support.help`, two rows apart at the bottom of the
  // menu. One feature listed twice is a menu that has stopped being a map of
  // what the assistant does — and for somebody listening to the rows rather
  // than reading them, it is the same sentence twice with no way to tell why.
  // It lives under Support, which is where somebody looking for help goes.
];

// ── The tree, in every language ───────────────────────────────────────────
//
// A node above declares English and Arabic inline, which is what somebody
// adding a feature has to write and all they have to write. The other eighteen
// languages live in `whatsappCatalogLocales.ts`, keyed by node id, and are
// folded in here — once, at module load, so every reader downstream sees one
// tree and there is no second place a label can be looked up from.
//
// Merged rather than replaced: a language missing from the table keeps whatever
// the node declared, and `localized` falls back to English past that. Adding a
// feature therefore never breaks a build, and adding a translation is a data
// edit that touches no code at all.

export const CATALOG: readonly CatalogNode[] = [...BASE_CATALOG, ...PARITY_NODES].map((node) => {
  const text = NODE_TEXT[node.id];
  if (!text) return node;
  return {
    ...node,
    title: { ...node.title, ...text.title },
    description: { ...node.description, ...text.description },
  };
});

// ── Lookups ───────────────────────────────────────────────────────────────

const BY_ID = new Map(CATALOG.map((node) => [node.id, node]));

export const nodeById = (id: string | null | undefined): CatalogNode | null =>
  (id ? BY_ID.get(id) ?? null : null);

/** The children of a node, in menu order, excluding hidden ones. */
export function childrenOf(id: string): CatalogNode[] {
  return CATALOG
    .filter((node) => node.parent === id && !node.hidden)
    .sort((a, b) => a.order - b.order);
}

/**
 * The children a sender is *shown*.
 *
 * Everything `childrenOf` returns, minus whatever a live feature flag has
 * switched off. A flag is turned at three in the morning because a provider is
 * down, and a row that answers a tap with "that isn't available" is a row that
 * wasted somebody's time — for a screen-reader user, one more thing to listen
 * past on every menu until the flag comes back off.
 *
 * A node whose `enabled` is false in the catalog is a different thing and stays
 * visible. That is a feature Visionex has announced and not built yet, and
 * removing Academy and VisionKids from the menu would tell the audience waiting
 * for them that they had been cancelled. They are shown, and opening one says
 * so in the sender's own language.
 *
 * Deliberately *not* what `childAt` counts against. A number is a legacy
 * command now, and a number that meant News last week has to still mean News
 * this week — even while News is flagged off, in which case it is refused
 * rather than silently redirected to whatever moved up into its place.
 */
export function visibleChildrenOf(id: string, disabled: readonly string[] = []): CatalogNode[] {
  if (disabled.length === 0) return childrenOf(id);
  return childrenOf(id).filter((child) => !isFlaggedOff(child, disabled));
}

/**
 * How many of a menu's ten rows are spent on the way out.
 *
 * At the top there is nowhere to go. Everywhere else both Back and Main menu
 * are offered — including one level down, where they lead to the same place:
 * somebody who cannot see the screen should not have to work out that on this
 * particular menu the two coincide.
 *
 * The rule lives here, next to the ten, because two things need it:
 * `whatsappInteractive.ts` builds the rows, and `offeredChildrenOf` below
 * decides what a tap may execute — and those two answers must be the same
 * answer. The main menu takes no controls at all, which is why this stays 0 at
 * the top rather than reserving room there — it has been at the ten-row ceiling
 * before, and reserving two would have cost it two features.
 */
export function controlRowCount(nodeId: string): number {
  return pathTo(nodeId).length <= 1 ? 0 : 2;
}

/**
 * The children a menu actually puts in front of somebody.
 *
 * `visibleChildrenOf` minus whatever does not fit: Meta allows ten rows in a
 * list *in total*, controls included, and an eleventh is not truncated — the
 * whole message is rejected. So a menu with too many children shows the first
 * few and the rest are unreachable.
 *
 * That is what makes this the security-relevant answer rather than a rendering
 * detail. A row nobody can be shown is a row nobody can have tapped, so an id
 * naming one did not come from a message this channel sent. The router refuses
 * it here, at the same function the menu is built from, which is the only way
 * the two can be guaranteed to agree.
 *
 * Today no menu is over its ceiling — the main menu is at nine of ten and every
 * submenu is well under. This is the guard for the eleventh row somebody adds.
 */
export function offeredChildrenOf(id: string, disabled: readonly string[] = []): CatalogNode[] {
  const room = LIST_LIMITS.rows - controlRowCount(id);
  return visibleChildrenOf(id, disabled).slice(0, Math.max(room, 0));
}

/**
 * Whether this node is a row this channel is structurally capable of showing.
 *
 * The root is not: it is hidden and has no parent to be listed under. A hidden
 * node is not. A node past its parent's ten-row ceiling is not — this channel
 * has never rendered it, so nobody can have tapped it.
 *
 * ── Why the live flags are deliberately not consulted ───────────────────────
 *
 * A flagged-off feature *is* a real row that people have really seen, and it
 * has a much better answer than "that option has moved": `isAvailable` refuses
 * it and the sender is told the service is closed, in their own language. So
 * the flag stays where it was, at the gate, and this asks the narrower question
 * — could this row ever have been on a menu at all?
 *
 * Asking it with no flags applied is also the stricter reading. A flag frees a
 * slot, so a row that does not fit today might fit while something above it is
 * switched off; refusing on the unflagged layout means a flag can never widen
 * what a stale id may execute.
 */
export function isOffered(node: CatalogNode | null | undefined): boolean {
  if (!node || node.hidden || !node.parent) return false;
  return offeredChildrenOf(node.parent, []).some((child) => child.id === node.id);
}

/** Whether a live flag has switched this node, or anything above it, off. */
export function isFlaggedOff(node: CatalogNode | null | undefined, disabled: readonly string[]): boolean {
  let cursor: CatalogNode | null = node ?? null;
  while (cursor) {
    if (disabled.includes(cursor.id)) return true;
    cursor = nodeById(cursor.parent);
  }
  return false;
}

/**
 * The child a typed number selects.
 *
 * Position in the rendered menu, not `order`, so a gap left by a removed entry
 * never leaves a hole in the numbering the sender is reading.
 */
export function childAt(parentId: string, choice: number): CatalogNode | null {
  const children = childrenOf(parentId);
  if (choice < 1 || choice > children.length) return null;
  return children[choice - 1];
}

/** The number a node is shown as under its parent, or 0 if it is not shown. */
export function numberOf(node: CatalogNode): number {
  if (!node.parent) return 0;
  return childrenOf(node.parent).findIndex((child) => child.id === node.id) + 1;
}

/**
 * Every word that names a node, its `phrase` first.
 *
 * The canonical phrase is an alias by definition — it is what the menu row
 * stands in for — so it never has to be written twice.
 */
export function aliasesOf(node: CatalogNode, language: Language): string[] {
  const phrase = node.phrase ? [localized(node.phrase, language)] : [];
  // English when this language has no list of its own — the same fallback
  // `localized` makes one line above, and for the same reason.
  //
  // It used to be `[...node.aliases[language]]`, which for any of the eighteen
  // languages that are not Arabic or English spread `undefined` and threw
  // `TypeError: node.aliases[language] is not iterable`. Every typed message
  // reaches the router, so a Turkish or Urdu sender met that error instead of
  // an answer — on every message, not only in the menu. The suite now resolves
  // an alias in all twenty languages so this cannot come back.
  const extra = node.aliases?.[language] ?? node.aliases?.en ?? [];
  return [...phrase, ...extra].filter((word) => word.trim().length > 0);
}

/** Root-first path to a node: ["main", "ocr", "ocr.read"]. */
export function pathTo(id: string): string[] {
  const path: string[] = [];
  let cursor = nodeById(id);
  while (cursor) {
    path.unshift(cursor.id);
    cursor = nodeById(cursor.parent);
  }
  return path;
}

/** Every capability any enabled node needs. Used to check the environment once. */
export function requiredCapabilities(): Capability[] {
  const all = new Set<Capability>();
  for (const node of CATALOG) {
    if (!node.enabled) continue;
    for (const capability of node.requires ?? []) all.add(capability);
  }
  return [...all];
}

// ── Turning a feature off without a deploy ────────────────────────────────
//
// `enabled` in the catalog is the compile-time answer: a feature nobody has
// built yet. This is the runtime one, read from `site_settings` — the table
// Visionex already keeps its configuration in, and the same one the owner's
// phone number comes from. Editing a row there takes a feature off every menu
// on the next message, which is what you want at three in the morning when a
// provider is down and the alternative is a deploy.
//
//   key:   whatsapp_features
//   value: { "disabled": ["news", "services.bazaar"] }
//
// Ids, not numbers: a number is a position and positions move, so a row that
// disabled "3" would disable something else the moment the menu was reordered.

/** Read the disabled list out of whatever the settings row holds. */
export function parseDisabledFeatures(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const disabled = (value as { disabled?: unknown }).disabled;
  if (!Array.isArray(disabled)) return [];
  // Only ids this build actually has: a stale id names nothing and would
  // otherwise sit in the list looking like it was doing something.
  return disabled.filter((id): id is string => typeof id === "string" && !!nodeById(id));
}

/**
 * Whether a node can be opened right now.
 *
 * Both answers have to agree. A parent that is off takes its children with it —
 * otherwise a disabled menu would still be reachable by anything that knows a
 * child's id, which is exactly the bypass the flag is there to prevent.
 */
export function isAvailable(
  node: CatalogNode | null | undefined,
  disabled: readonly string[] = [],
): boolean {
  let cursor: CatalogNode | null = node ?? null;
  while (cursor) {
    if (!cursor.enabled || disabled.includes(cursor.id)) return false;
    cursor = nodeById(cursor.parent);
  }
  return true;
}

// ── What Meta will accept ─────────────────────────────────────────────────
//
// The limits live here, next to the labels they constrain, so the test that
// walks every title and description can check them against the catalog without
// importing the sender. Building the messages themselves is
// `whatsappInteractive.ts`: this file is data and lookups, and a file that both
// declares the menu and knows how to post it to Meta is two files.

/** Meta's hard limits on an interactive message. Breaking one rejects the send. */
export const LIST_LIMITS = {
  /** Rows in a list, in total, across every section. Not per section. */
  rows: 10,
  /** Reply buttons on a button message. */
  buttons: 3,
  rowTitle: 24,
  rowDescription: 72,
  buttonTitle: 20,
  button: 20,
  header: 60,
  body: 1_024,
  footer: 60,
} as const;
