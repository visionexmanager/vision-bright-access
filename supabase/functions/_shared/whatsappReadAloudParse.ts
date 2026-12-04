// "Read it to me": turning a written answer into a voice note on request.
//
// ── The gap this closes ─────────────────────────────────────────────────────
//
// The assistant has always been able to speak. A voice note in gets a voice
// note out (`replyMedium`), and `wantsSpokenReply` lets a typed message say
// "answer me out loud". Both decide the medium of the answer to the message
// being read. Neither can answer "now say that again, as audio", which is the
// request a person makes the moment a story, a recipe or an article arrives as
// text and they cannot, or would rather not, read it.
//
// That message has no new question in it. It points at the previous answer, and
// nothing pointed there: it fell through to the language model, which has no
// speech tool and — truthfully, from where it sits — said it could not make
// audio. The owner met exactly that: a written story, then three attempts to
// hear it, each answered "I cannot send audio" or misread as a barcode, a photo
// to read, or a search for a recording of the words "convert text".
//
// So this is a parser for that one request, and the pure decisions around it:
// which earlier answer is meant, how much of it fits, and whether the next
// message is the text to be read. Pure on purpose: the webhook reads rows and
// sends; the suite replays whole conversations without a database or a Meta
// account.
//
// This file is the parser alone and imports nothing, so the request parsers that
// must refuse to treat it as a search (`whatsappImageRequest.ts`) can use it
// without pulling in the speech stack. The decisions that need that stack are in
// `whatsappReadAloud.ts`.
//
// Arabic and English, as every parser on this channel. Arabic never gets `\b`
// (JavaScript word boundaries only know Latin letters), so boundaries here are
// lookarounds over the Arabic block instead — the same trap
// `whatsappVisionModes.ts` documents.

/** What the sender asked for. */
export type ReadAloudRequest =
  /** "Read it to me": the most recent answer, spoken. */
  | { kind: "previous" }
  /** "Read aloud: …": the words that came with the request, spoken. */
  | { kind: "inline"; text: string }
  /** "Convert text to speech", with no text and nothing to point at yet. */
  | { kind: "ask" };

/**
 * Voice notes one read-aloud may become.
 *
 * Ordinary answers are one note (`MAX_SPOKEN_PARTS`) because they are written
 * to fit it. Reading something out is the opposite: the person chose a text
 * that is long, and a story cut after 900 characters is not the story. Three
 * notes is 2,700 characters — a children's story, a long recipe — and it is
 * still a bounded bill for something the sender asked for in words.
 */
export const READ_ALOUD_PARTS = 3;

/** Longest message that can be a command rather than somebody talking. */
export const READ_ALOUD_COMMAND_MAX_CHARS = 120;
/** Longest text accepted after "read aloud:" — the same ceiling as the notes. */
export const READ_ALOUD_INLINE_MAX_CHARS = 900 * READ_ALOUD_PARTS;

/** How long a "send me the text" prompt stays open. */
export const READ_ALOUD_ASK_WINDOW_MS = 15 * 60 * 1000;

// ── Matching ────────────────────────────────────────────────────────────────

/** Anything that is an Arabic letter. Lookarounds over it stand in for `\b`. */
const AR = "\\u0621-\\u064A";
const NOT_AR_BEFORE = `(?<![${AR}])`;
const NOT_AR_AFTER = `(?![${AR}])`;

/**
 * «صوت» as people type it: with or without a one-letter prefix (بصوت, كصوت,
 * لصوت, الصوت), with a doubled first letter (صصوت — the owner's own typo,
 * which is exactly what a person on a phone keyboard produces), and as «صوتي»
 * or «صوتية» (a voice note).
 */
const VOICE_AR = `(?:[بكلو]|ال|لل)?ص{1,3}و{1,2}ت(?:ي(?:ة)?)?${NOT_AR_AFTER}`;

/**
 * What the sender is pointing back at, in Arabic.
 *
 * A pronoun glued to the verb (حولها, ارسلها) or a definite noun for something
 * the assistant wrote. Deliberately without «النص» and «نص»: «حوّل النص إلى
 * صوت» and «أريد تحويل نص إلى صوت» are as likely to be about a text that has not
 * been sent yet, and guessing wrong reads the wrong thing aloud.
 */
const REFERENT_NOUNS_AR =
  "(?:قصة|قصه|حكاية|حكايه|رد|جواب|إجابة|اجابة|رسالة|رسالتك|مقال|خبر|موضوع|مكتوب(?:ة)?|سابق(?:ة)?|أخير(?:ة)?|اخير(?:ة)?|كلام|شرح|وصفة|قصيدة|ملخص|ترجمة)";
const REFERENT_NOUN_AR = `ال${REFERENT_NOUNS_AR}${NOT_AR_AFTER}`;

/** Convert / turn-into verbs, with the pronoun suffix captured separately. */
const CONVERT_AR =
  `${NOT_AR_BEFORE}(?:حوّ?ل|تحويل|خلّ?ي?|اجعل|سجّ?ل|اعمل|اعملي|اصنع)(ها|ه|ي|هم)?${NOT_AR_AFTER}`;

const CONVERT_TO_VOICE_AR = new RegExp(
  `${CONVERT_AR}([^]{0,40}?)(?:إلى|الى|لـ?|ل|إلي|الي|ب|كـ?)?\\s*${VOICE_AR}`,
  "u",
);

/** Phrases that mean "read what you wrote" with the referent built in. */
const READ_PREVIOUS_AR: readonly RegExp[] = [
  // اقرأها / اقراها / اقرأه / اقرأها لي — the pronoun is the referent.
  new RegExp(`${NOT_AR_BEFORE}(?:ا|إ)?قر(?:أ|ا)(?:ها|ه|هم)(?:\\s*لي)?${NOT_AR_AFTER}`, "u"),
  // اقرأ لي القصة / اقرأ القصة / اقرأ لي الرد
  new RegExp(`${NOT_AR_BEFORE}(?:ا|إ)?قر(?:أ|ا)(?:\\s*لي)?\\s*${REFERENT_NOUN_AR}`, "u"),
  // اسمعني القصة / اسمعني اياها / سمعني الرد
  new RegExp(`${NOT_AR_BEFORE}(?:أ|ا)?س(?:م|مّ)عني\\s*(?:إياها|اياها|إياه|اياه|${REFERENT_NOUN_AR})`, "u"),
  // أريد أن أسمعها / ابغى اسمعها / أريد سماعها
  new RegExp(`${NOT_AR_BEFORE}(?:أ|ا)?(?:سمعها|سمعه|سماعها|سماعه)${NOT_AR_AFTER}`, "u"),
  // ارسلها صوت / ابعتها بصوت / ارسل لي القصة صوتية
  new RegExp(`${NOT_AR_BEFORE}(?:أ|ا)?(?:رسل|بعت|بعث)(?:ها|ه)\\s*(?:لي\\s*)?${VOICE_AR}`, "u"),
  new RegExp(`${NOT_AR_BEFORE}(?:أ|ا)?(?:رسل|بعت|بعث)(?:\\s*لي)?\\s*${REFERENT_NOUN_AR}\\s*${VOICE_AR}`, "u"),
  // نسخة صوتية منها / النسخة الصوتية
  new RegExp(`${NOT_AR_BEFORE}(?:ال)?نسخ[ةه]\\s*(?:ال)?صوتي(?:ة|ه)?${NOT_AR_AFTER}`, "u"),
  // قراءة القصة بصوت
  new RegExp(`قراءة\\s*${REFERENT_NOUN_AR}`, "u"),
];

/** «نص إلى صوت», «تحويل النص إلى كلام»: speech wanted, nothing to speak yet. */
const ASK_AR: readonly RegExp[] = [
  new RegExp(`${NOT_AR_BEFORE}(?:ال)?نص\\s*(?:إلى|الى|ل|لـ)\\s*(?:ال)?(?:كلام|${VOICE_AR})`, "u"),
  new RegExp(`${NOT_AR_BEFORE}(?:تحويل|حوّ?ل)\\s*(?:ال)?نص(?:وص)?\\s*(?:إلى|الى|ل|لـ|ب)\\s*(?:ال)?(?:كلام|${VOICE_AR})`, "u"),
  new RegExp(`${NOT_AR_BEFORE}(?:قراءة|قرائة)\\s*(?:ال)?نص(?:وص)?${NOT_AR_AFTER}`, "u"),
];

const READ_PREVIOUS_EN: readonly RegExp[] = [
  // read it aloud / read that to me / read it out loud / say it out loud
  /\b(?:read|say|speak)\s+(?:it|that|this|them|the\s+(?:story|answer|reply|message|text|recipe|article))\s+(?:aloud|out\s*loud|to\s+me|for\s+me)\b/i,
  /\b(?:read|say)\s+(?:the|that|this|it)\s+(?:last|previous)\b/i,
  // read the story / read me the story
  /\bread\s+(?:me\s+)?the\s+(?:story|answer|reply|recipe|article)\b/i,
  // make it a voice note / turn it into audio / convert the story to voice
  /\b(?:make|turn|convert|change|put|record|send|give|have)\s+(?:me\s+)?(?:it|that|this|them|the\s+(?:\w+\s+){0,2}(?:story|answer|reply|message|text|recipe|article))\s*(?:be\s+)?(?:in|in\s*to|into|to|as|a|an)?\s*(?:a\s+|an\s+)?(?:voice|audio|speech|spoken|sound)\b/i,
  /\b(?:send|give|record)\s+(?:it|that|this|them)\s+(?:as|in|by|via|with)\s+(?:a\s+|an\s+)?(?:voice|audio)\b/i,
  // the voice / audio version
  /\b(?:the\s+)?(?:voice|audio|spoken)\s+version\b/i,
  // I want to hear it
  /\b(?:i\s+(?:want|wanna|would\s+like|'d\s+like)\s+to\s+hear|let\s+me\s+hear|play)\s+(?:it|that|this|the\s+(?:story|answer|reply))\b/i,
];

const ASK_EN: readonly RegExp[] = [
  /\btext[\s-]?to[\s-]?(?:speech|voice|audio)\b/i,
  /\btts\b/i,
  /\b(?:convert|turn|change|make)\s+(?:a\s+|some\s+|my\s+|the\s+)?text\s+(?:in)?to\s+(?:speech|voice|audio|sound)\b/i,
  /\bread\s+(?:a\s+|some\s+|my\s+)?text\s+(?:aloud|out\s*loud)\b/i,
];

/** "Read aloud: …" and «اقرأ: …». The words after the colon are the material. */
const INLINE_RE = new RegExp(
  [
    `^\\s*(?:please\\s+)?(?:read(?:\\s+(?:this|it|the|my))?(?:\\s+text)?\\s+(?:aloud|out\\s*loud)|speak|say)\\s*[:：]\\s*([^]+)$`,
    `^\\s*(?:${NOT_AR_BEFORE}(?:ا|إ)?قر(?:أ|ا)(?:\\s*لي)?(?:\\s*بصوت(?:\\s*(?:عالٍ|عالي|عال))?)?|${NOT_AR_BEFORE}(?:اسمعني|سمعني))\\s*[:：]\\s*([^]+)$`,
  ].join("|"),
  "iu",
);

// ── The voice and the music, named in words ─────────────────────────────────

export interface ReadingChoices {
  voice?: "kareem" | "clartts" | "natural";
  music?: "none" | "calm" | "emotional";
}

const NO_MUSIC = /(?:بدون|بلا|من غير)\s*(?:ال)?موسيق|\b(?:without|no)\s+music\b/iu;
const CALM = /هاد[يئ]|خفيف|رايق|\b(?:calm|soft|gentle|quiet|light)\b/iu;
// The word «صوت» is required: «العلاج الطبيعي» is a subject, not a voice. Alone,
// as the answer to «which voice», the word is enough.
const NATURAL = /صوت\s+(?:ال)?(?:طبيعي|نسائي|بنت|صبية|امرأة|مرأة|أنثى|انثى)(?!\p{L})|^\s*(?:ال)?(?:طبيعي|نسائي)\s*$|\b(?:natural|female)\s+voice\b|^\s*(?:natural|female)\s*$/iu;
const EMOTIONAL = /مؤثر[ةه]?(?!ات)|حزين|عاطفي|رومانس|\b(?:emotional|sad|romantic)\b/iu;

/** The voice and music a message names. Only meant for a message already known to be about a reading. */
export function readingChoices(input: string | null | undefined): ReadingChoices {
  const text = (input ?? "").normalize("NFC");
  const voice = NATURAL.test(text)
    ? "natural"
    : /الراوي|\bnarrator\b/iu.test(text) ? "clartts" : /كريم|\bkareem\b/iu.test(text) ? "kareem" : undefined;
  const music = NO_MUSIC.test(text)
    ? "none"
    : EMOTIONAL.test(text) ? "emotional" : CALM.test(text) ? "calm" : undefined;
  return { ...(voice ? { voice } : {}), ...(music ? { music } : {}) };
}

const MOOD = "(?:\\s+(?:تصويري[ةه]|هاد[يئ](?:[ةه])?|خفيف[ةه]?|رايق[ةه]|مؤثر[ةه]|حزين[ةه]|عاطفي[ةه]|رومانسي[ةه]))*";
const ONTO = "(?:\\s*(?:عليها|عليه|لها|معها|فيها|وراها|تحتها|لإلها))?";
const LEAD = "^(?:(?:طيب|ممكن|فيك|بدي|أريد|اريد|لو سمحت|هلق)\\s+)*";

/** Which of the two is being changed, and to what when the words say. */
export type AudioChange = ReadingChoices & { changes: "voice" | "music" };

/** «ضيف عليها موسيقى», «حط موسيقى هادية», «بدي ياها مع موسيقى», «بدون موسيقى». */
const CHANGE_AR: readonly RegExp[] = [
  new RegExp(`${LEAD}(?:ضيف|ضيفي|أضف|اضف|حط|حطي|زيد|ركب|ركّب)(?:لها|ها|لي)?${ONTO}\\s*(?:ال)?موسيق[ىي]${MOOD}${ONTO}$`, "u"),
  new RegExp(`${LEAD}(?:ياها|إياها|اياها|نفسها)?\\s*(?:مع|ب)\\s*(?:ال)?موسيق[ىي]${MOOD}$`, "u"),
  new RegExp(`${LEAD}(?:بدون|بلا|من غير|شيل)\\s*(?:ال)?موسيق[ىي]$`, "u"),
];

/** «غيّر الصوت», «بصوت الراوي», «جرّب صوت كريم». */
const VOICE_CHANGE_AR: readonly RegExp[] = [
  new RegExp(`${LEAD}(?:غيّ?ر|بدّ?ل)\\s+الصوت$`, "u"),
  new RegExp(
    `${LEAD}(?:(?:جرّ?ب|خليها|اعملها)\\s+)?(?:ب?صوت|بالصوت|الصوت)\\s+(?:الراوي|كريم|(?:ال)?(?:طبيعي|نسائي|بنت|صبية|امرأة|أنثى))$`,
    "u",
  ),
];

const CHANGE_EN: readonly RegExp[] = [
  /^(?:please\s+)?(?:add|put)\s+(?:some\s+)?(?:(?:calm|soft|gentle|light|emotional|sad)\s+)?music(?:\s+(?:to|on|under|behind)\s+(?:it|that|this|the\s+(?:story|reading)))?$/i,
  /^(?:please\s+)?(?:with|without|no)\s+(?:(?:calm|soft|emotional)\s+)?music$/i,
];

const VOICE_CHANGE_EN: readonly RegExp[] = [
  /^(?:please\s+)?(?:change\s+the\s+voice|(?:use|try)\s+(?:the|a)\s+(?:narrator|kareem|natural|female)(?:\s+voice)?)$/i,
];

/**
 * A change to the reading of what was just written: other music, or the other
 * voice. Null for anything else, including every sentence that merely mentions
 * music. The caller decides whether there is anything to change.
 */
export function parseAudioChange(input: string | null | undefined): AudioChange | null {
  const message = (input ?? "").normalize("NFC").trim().replace(/[.!؟?…]+$/u, "").trim();
  if (!message || message.length > 60) return null;
  const matches = (patterns: readonly RegExp[]) => patterns.some((pattern) => pattern.test(message));
  if (matches(CHANGE_AR) || matches(CHANGE_EN)) return { changes: "music", ...readingChoices(message) };
  if (matches(VOICE_CHANGE_AR) || matches(VOICE_CHANGE_EN)) return { changes: "voice", ...readingChoices(message) };
  return null;
}

/** Whether this is a request to turn a recording-less text into speech. */
export function isSpeechConversion(text: string | null | undefined): boolean {
  return parseReadAloud(text) !== null;
}

/**
 * Whether the pronoun or noun in a convert-to-voice message points back.
 *
 * `حولها الى صوت` and `حول القصة الى صوت` do; `حول نص الى صوت` does not.
 */
function convertPointsBack(message: string): boolean {
  const match = CONVERT_TO_VOICE_AR.exec(message);
  if (!match) return false;
  const pronoun = match[1];
  const between = match[2] ?? "";
  if (pronoun === "ها" || pronoun === "هم") return true;
  // «حوله» is "convert it" for a masculine noun; «حولي» is the imperative to a
  // woman and carries no object.
  if (pronoun === "ه") return true;
  return new RegExp(`${NOT_AR_BEFORE}(?:${REFERENT_NOUN_AR}|منها${NOT_AR_AFTER})`, "u").test(between);
}

/**
 * Read a request to hear a written answer aloud, or null for anything else.
 *
 * Returns null for most messages, which is the point: this runs on every typed
 * message, so it has to be cheap, specific, and silent about a sentence that
 * merely contains the word «صوت». A bare «صوت» is a support message about a
 * broken speaker, and `wantsSpokenReply` leaves it alone for the same reason.
 */
export function parseReadAloud(input: string | null | undefined): ReadAloudRequest | null {
  const raw = (input ?? "").normalize("NFC");
  const message = raw.trim();
  if (!message) return null;

  // Material that came with the request. The only long-form case: everything
  // after the colon is the text, not the command.
  const inline = INLINE_RE.exec(message);
  const inlineText = (inline?.[1] ?? inline?.[2] ?? "").trim();
  if (inlineText) {
    return inlineText.length <= READ_ALOUD_INLINE_MAX_CHARS ? { kind: "inline", text: inlineText } : null;
  }

  if (message.length > READ_ALOUD_COMMAND_MAX_CHARS) return null;
  // A request for something NEW, answered in the other medium, is the job of
  // `wantsSpokenReply`: «اكتب لي قصة وأرسلها صوتية» has a story to write first.
  if (/(?:^|\s)(?:اكتب|اكتبي|ألف|الف|احك|احكي|write|tell\s+me\s+a|compose)(?:\s|$)/iu.test(message)) return null;

  if (CONVERT_TO_VOICE_AR.test(message) && convertPointsBack(message)) return { kind: "previous" };
  if (READ_PREVIOUS_AR.some((pattern) => pattern.test(message))) return { kind: "previous" };
  if (READ_PREVIOUS_EN.some((pattern) => pattern.test(message))) return { kind: "previous" };

  if (ASK_AR.some((pattern) => pattern.test(message)) || ASK_EN.some((pattern) => pattern.test(message))) {
    return { kind: "ask" };
  }
  // «حوّل نص إلى صوت» — a convert verb and a voice, with nothing to point at.
  if (CONVERT_TO_VOICE_AR.test(message)) return { kind: "ask" };
  return null;
}
