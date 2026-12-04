// What a "read it to me" request does once it is understood: which earlier answer
// is meant, whether it fits in the notes a read-aloud may be, and whether the
// next message is the text the sender was asked for. The parser is in
// `whatsappReadAloudParse.ts`; see there for why this exists.

import { SUPPORTED_LANGUAGES } from "./whatsappLanguages.ts";
import { say } from "./whatsappStrings.ts";
import { audiobookSay } from "./whatsappAudiobookStrings.ts";
import { MAX_SPOKEN_CHARS, speakableText, speechSegments } from "./whatsappVoiceReply.ts";
import { READ_ALOUD_ASK_WINDOW_MS, READ_ALOUD_INLINE_MAX_CHARS, READ_ALOUD_PARTS } from "./whatsappReadAloudParse.ts";

export * from "./whatsappReadAloudParse.ts";

// ── Which answer is meant ───────────────────────────────────────────────────

export interface AnswerRow {
  direction: string;
  kind: string | null;
  body: string | null;
}

/** An answer shorter than this is a prompt or an acknowledgement, not a text worth reading. */
const SUBSTANTIAL_CHARS = 120;
/** How many recent answers are looked through before giving up on a long one. */
const LOOKBACK = 6;

/**
 * The answer a sender means by "it".
 *
 * `rows` are the assistant's recent outbound rows, newest first. The newest
 * answer is what "it" means — unless it is only a short prompt («أرسل الصورة»),
 * in which case the story that came a few turns earlier is the thing being
 * asked about. Our own read-aloud notices are skipped: reading «send me the
 * text» back to somebody who asked for their story is the failure this fixes.
 */
export function pickAnswerToRead(rows: AnswerRow[], notices: ReadonlySet<string>): string | null {
  const answers = rows
    .filter((row) => row.direction === "outbound" && row.kind === "reply" && !!row.body)
    .map((row) => row.body as string)
    .filter((body) => !notices.has(body.trim()))
    .slice(0, LOOKBACK);
  const readable = answers.filter((body) => speakableText(body).length > 0);
  return readable.find((body) => body.length >= SUBSTANTIAL_CHARS) ?? readable[0] ?? null;
}

/** Whether a text is longer than the notes a read-aloud is allowed to be. */
export function exceedsReadAloud(text: string): boolean {
  const all = speakableText(text).length;
  if (all === 0) return false;
  const heard = speechSegments(text, MAX_SPOKEN_CHARS, READ_ALOUD_PARTS).join(" ").length;
  // Whitespace between sentences is collapsed when notes are cut; allow for it.
  return all - heard > 12;
}

/**
 * Whether the previous outbound row was our own "send me the text" prompt, and
 * is still fresh — so the next message is the text, not a question.
 */
export function isAwaitingTextToRead(
  last: { body: string | null; created_at: string | null } | null | undefined,
  prompts: ReadonlySet<string>,
  nowMs: number,
): boolean {
  if (!last?.body || !prompts.has(last.body.trim())) return false;
  const at = last.created_at ? Date.parse(last.created_at) : NaN;
  return Number.isFinite(at) && nowMs - at <= READ_ALOUD_ASK_WINDOW_MS;
}

/** The text that follows a "send me the text" prompt, or null when it is not one. */
export function textAfterPrompt(message: string | null | undefined): string | null {
  const text = (message ?? "").trim();
  if (text.length < 2 || text.length > READ_ALOUD_INLINE_MAX_CHARS) return null;
  return text;
}

/**
 * Told to the model, so that a request this parser missed is not answered with
 * "I cannot send audio". It can, and the sentence to say is one short instruction.
 */
export const READ_ALOUD_CAPABILITY_DIRECTIVE =
  "Visionex on WhatsApp CAN turn any written answer into a voice note: the person writes «اقرأها» (or \"read it aloud\") right after the answer, or sends «اقرأ: » followed by a text. " +
  "Never say that you cannot make or send audio, and never tell them to use another app for text to speech. " +
  "If they ask to hear something you wrote and you are answering rather than doing it, reply in one short sentence telling them to write «اقرأها».";

// ── Our own sentences, in every language ───────────────────────────────────

/** The "send me the text" prompt, in all twenty languages — whichever one it went out in. */
export function readAloudPrompts(): ReadonlySet<string> {
  return new Set(SUPPORTED_LANGUAGES.map((language) => say("readAloudAsk", language).trim()));
}

/**
 * Every sentence this feature sends. None of them is an answer worth reading
 * back, so "read it" never picks one of them as "it".
 */
export function readAloudNotices(): ReadonlySet<string> {
  const keys = ["readAloudNothing", "readAloudAsk", "readAloudFailed", "readAloudCut"] as const;
  const studio = ["queued", "cancelled", "expired", "failed"] as const;
  return new Set(SUPPORTED_LANGUAGES.flatMap((language) => [
    ...keys.map((key) => say(key, language).trim()),
    ...studio.map((key) => audiobookSay(key, language).trim()),
  ]));
}
