// "Find me sources about ...": links from the open sources, in the chat.
//
// The file flows ask only the sources that can hand over a file of the kind
// wanted. Every other connected source answers with a link, and this is how a
// chat reaches them: the words choose a topic, the topic chooses the sources.
// No model is involved and the answer is titles, source names and addresses,
// so there is no sentence to translate.

import { normalizeSearchInput, searchExternalContent } from "./externalContent/aggregate.ts";
import type { AggregateResult, Fetch, GetEnv } from "./externalContent/types.ts";
import type { SearchTopic } from "./externalContent/topics.ts";

const MESSAGE_MAX_CHARS = 140;
const MAX_LINKS = 5;

/** Words that put a search in a topic: English and Arabic, the two most used here. Order matters: the narrower first. */
const TOPIC_WORDS: ReadonlyArray<readonly [SearchTopic, string, string]> = [
  ["ai", "ai|artificial intelligence|machine learning|neural network|llm", "ذكاء اصطناعي|الذكاء الاصطناعي|تعلم الآلة"],
  ["repair", "repair|fix|fridge|washer|washing machine|boiler|engine|car|wiring|manual", "تصليح|صيانة|غسالة|براد|ثلاجة|مكيف|موتور|سيارة|كهربا"],
  ["food", "food|recipe|recipes|cooking|cook|meal|kitchen|bread|chicken", "أكل|طبخ|طبخة|وصفة|وصفات|طعام|مأكولات|خبز|حلويات|دجاج"],
  ["health", "health|medicine|drug|disease|diabetes|cancer|symptom|symptoms|treatment|doctor|pain|pregnancy", "صحة|دوا|دواء|أدوية|مرض|امراض|أمراض|سكري|سرطان|علاج|أعراض|دكتور|طبيب|وجع|حمل"],
  ["computers", "computer|software|programming|code|linux|windows|android|app|apps|python|javascript|server", "كمبيوتر|حاسوب|برمجة|برنامج|برامج|تطبيق|تطبيقات|لينكس|أندرويد"],
  ["data", "data|statistics|dataset|datasets|grant|grants|funding|scholarship|scholarships", "بيانات|إحصاء|احصاءات|إحصاءات|منحة|منح|تمويل"],
  ["games", "game|games|gaming", "لعبة|ألعاب|العاب"],
  ["languages", "language|languages|grammar|word|words|dictionary|translation", "لغة|لغات|قواعد|كلمة|قاموس|معنى"],
  ["arts", "art|painting|museum|sculpture|heritage", "فن|فنون|رسم|لوحة|متحف|تراث"],
  ["books", "book|books|novel|poem|poetry|story|stories|literature|lesson|lessons|education|school|course", "كتاب|كتب|رواية|شعر|قصيدة|قصة|قصص|أدب|دروس|درس|تعليم|مدرسة|منهج|دورة"],
  ["media", "music|song|songs|podcast|radio|film|films|series", "موسيقى|أغنية|اغاني|أغاني|راديو|بودكاست|فيلم|أفلام|مسلسل"],
  ["science", "science|physics|chemistry|biology|space|research|math|animal|plant", "علوم|علم|فيزياء|كيمياء|أحياء|فضاء|رياضيات|حيوان|نبات|أبحاث"],
];

const escape = (words: string) => words.split("|").map((w) => w.replace(/[.*+?^${}()[\]\\]/g, "\\$&")).join("|");

const TOPIC_PATTERNS = TOPIC_WORDS.map(([topic, latin, arabic]) => ({
  topic,
  // An Arabic word arrives with its article and a joined preposition: «بالصحة», «للسيارة».
  pattern: new RegExp(`(?<![\\p{L}\\p{N}])(?:(?:${escape(latin)})|(?:[وفبك]?(?:ال|لل)?|ل)(?:${escape(arabic)}))(?![\\p{L}\\p{N}])`, "iu"),
}));

export function detectTopic(query: string): SearchTopic | undefined {
  const text = query.normalize("NFC");
  return TOPIC_PATTERNS.find((t) => t.pattern.test(text))?.topic;
}

// "sources about X", "references on X", «مصادر عن X», «روابط حول X». A topic
// word has to follow: "what are your sources?" is a question, not a search.
const ASK = "sources?|references?|resources?|links|مصادر|مراجع|روابط|quellen|fuentes|sources|références|fontes|fonti|bronnen|źródła|источники|kaynaklar|منابع|ذرائع";
const ABOUT = "about|on|for|regarding|عن|حول|بخصوص|على|über|sobre|sur|su|over|o|по|о|hakkında|درباره|کے بارے میں";
const SOURCES = new RegExp(`(?<![\\p{L}\\p{N}])(?:ال)?(?:${ASK})\\s+(?:(?:موثوقة|مفيدة|مجانية|good|free|open)\\s+)?(?:${ABOUT})\\s+(.+)$`, "iu");
const EDGE = /^[\s:：,.!?؟،"'«»]+|[\s:：,.!?؟،"'«»]+$/gu;

export function parseSourcesRequest(text: string | null | undefined): { query: string } | null {
  const message = (text ?? "").normalize("NFC").trim();
  if (!message || message.length > MESSAGE_MAX_CHARS || message.startsWith("/")) return null;
  const query = SOURCES.exec(message)?.[1]?.replace(EDGE, "") ?? "";
  return query.length >= 2 && query.length <= 80 ? { query } : null;
}

export interface SourceLink {
  title: string;
  url: string;
  source: string;
}

export interface SourceSearchDeps {
  fetch: Fetch;
  env: GetEnv;
  translate?: (text: string) => Promise<string | null>;
  search?: (input: NonNullable<ReturnType<typeof normalizeSearchInput>>) => Promise<AggregateResult>;
}

const NON_LATIN = /(?!\p{Script=Latin})\p{L}/u;

export async function findSourceLinks(params: { query: string; language: string }, deps: SourceSearchDeps): Promise<SourceLink[]> {
  const topic = detectTopic(params.query);
  const run = async (query: string): Promise<SourceLink[]> => {
    const input = normalizeSearchInput({ query, topic, language: params.language, limit: 4 });
    if (!input) return [];
    try {
      const found = await (deps.search ?? ((i) => searchExternalContent(i, { fetch: deps.fetch, env: deps.env }, { deadlineMs: 6_000 })))(input);
      return found.items.filter((i) => /^https:\/\//i.test(i.externalUrl)).slice(0, MAX_LINKS)
        .map((i) => ({ title: i.title, url: i.externalUrl, source: i.providerName }));
    } catch {
      return [];
    }
  };
  if (!deps.translate || !NON_LATIN.test(params.query)) return run(params.query);
  // Most catalogues are searched in English, and the sources in the reader's
  // language only understand the reader's words: ask both ways.
  const english = await deps.translate(params.query).catch(() => null);
  const [own, translated] = await Promise.all([
    run(params.query),
    english && !NON_LATIN.test(english) ? run(english.slice(0, 80)) : Promise.resolve([] as SourceLink[]),
  ]);
  const inOwnScript = own.filter((l) => NON_LATIN.test(l.title));
  const merged = [...inOwnScript.slice(0, 3), ...translated, ...inOwnScript.slice(3), ...own];
  return [...new Map(merged.map((l) => [l.url, l])).values()].slice(0, MAX_LINKS);
}

export const formatSourceLinks = (links: readonly SourceLink[]): string =>
  links.map((l) => `${l.title} — ${l.source}\n${l.url}`).join("\n\n");
