// A file or a text turned into an audiobook: the two questions asked on
// WhatsApp, and how a document is made ready to be read aloud.
//
// The draft lives in the conversation's pending operation like the montage's, so
// "#", the main menu, another menu row or thirty idle minutes end it. Nothing is
// downloaded, sent or written here, and a document's words are never kept in the
// draft: only the id Meta gave the file. The one text a draft holds is an answer
// the assistant wrote itself, already in the transcript, waiting for its voice.
//
// The website uses `prepareReading` too, so one rule decides on both doors.

import { parseCommand } from "./whatsappCommands.ts";
import { asText, compose, type Tappable } from "./whatsappInteractive.ts";
import type { Language } from "./whatsappCatalog.ts";
import { detectLanguage } from "./whatsappLanguageDetect.ts";
import { extractDocumentText, type DocumentTextResult } from "./whatsappDocumentText.ts";
import { audiobookSay, type AudiobookKey } from "./whatsappAudiobookStrings.ts";
import { parseAudioChange, parseReadAloud, readingChoices } from "./whatsappReadAloudParse.ts";

export const AUDIOBOOK_OPERATION = "audiobook";
export const AUDIOBOOK_TTL_MS = 30 * 60_000;
/** Matching the processing service. About half an hour of Arabic. */
export const MAX_AUDIOBOOK_CHARS = 18_000;
/** The natural voice's own limit, matching the service: about three minutes. */
export const MAX_NATURAL_CHARS = 1_800;

/** The languages the local voice service speaks. A test keeps them in step. */
export const READING_LANGUAGES = [
  "ar", "bn", "de", "en", "es", "fa", "fr", "hi", "id", "it", "ko", "nl", "pl", "pt", "ru", "tr", "ur", "vi",
] as const;

/**
 * Arabic has two quick voices and a natural one that is slow; every other
 * language has one, so nobody is asked. The natural one is offered only while
 * the server says it has it.
 */
export const ARABIC_VOICES = ["kareem", "clartts", "natural"] as const;
export const AUDIOBOOK_MUSIC = ["none", "calm", "emotional"] as const;

export type AudiobookVoice = (typeof ARABIC_VOICES)[number];
export type AudiobookMusic = (typeof AUDIOBOOK_MUSIC)[number];

export const isAudiobookVoice = (value: unknown): value is AudiobookVoice =>
  (ARABIC_VOICES as readonly unknown[]).includes(value);
export const isAudiobookMusic = (value: unknown): value is AudiobookMusic =>
  (AUDIOBOOK_MUSIC as readonly unknown[]).includes(value);

// ── What is read, and in which language ──────────────────────────────────────

const SCRIPTS: ReadonlyArray<readonly [string, RegExp]> = [
  ["arabic", /\p{Script=Arabic}/u],
  ["latin", /\p{Script=Latin}/u],
  ["cyrillic", /\p{Script=Cyrillic}/u],
  ["bengali", /\p{Script=Bengali}/u],
  ["devanagari", /\p{Script=Devanagari}/u],
  ["hangul", /\p{Script=Hangul}/u],
];
const ONE_LANGUAGE: Record<string, string> = { cyrillic: "ru", bengali: "bn", devanagari: "hi", hangul: "ko" };
const LATIN_VOICES = ["de", "en", "es", "fr", "id", "it", "nl", "pl", "pt", "tr", "vi"];
const ARABIC_SCRIPT_VOICES = ["ar", "fa", "ur"];

/**
 * The voice language for a text, by the script most of it is written in; null
 * when no voice reads that script. Where several languages share one, the text
 * is asked first and the sender's own language second.
 */
export function readingLanguage(text: string, own: string): string | null {
  const sample = text.slice(0, 6_000);
  const letters: Record<string, string> = {};
  let other = 0;
  let current = "";
  for (const ch of sample) {
    if (/\p{L}/u.test(ch)) {
      current = SCRIPTS.find(([, pattern]) => pattern.test(ch))?.[0] ?? "";
      if (!current) other += 1;
    } else if (!/\s/.test(ch)) {
      continue;
    }
    if (current) letters[current] = (letters[current] ?? "") + ch;
  }
  const count = (name: string) => (letters[name] ?? "").replace(/\s/g, "").length;
  const [script] = SCRIPTS.map(([name]) => name).sort((a, b) => count(b) - count(a));
  // Digits alone are read in the sender's language.
  if (!count(script) && !other) return (READING_LANGUAGES as readonly string[]).includes(own) ? own : "en";
  if (other > count(script)) return null;
  if (ONE_LANGUAGE[script]) return ONE_LANGUAGE[script];

  const family = script === "arabic" ? ARABIC_SCRIPT_VOICES : LATIN_VOICES;
  const found = detectLanguage(letters[script])?.language;
  if (found && family.includes(found)) return found;
  return family.includes(own) ? own : script === "arabic" ? "ar" : "en";
}

export type ReadingRefusal =
  | "wrong_file" | "empty" | "scanned" | "protected" | "unreadable" | "too_long" | "wrong_language"
  | "natural_too_long";

export type Reading =
  | { ok: true; text: string; query: { language: string; voice: string; music: AudiobookMusic } }
  | { ok: false; code: ReadingRefusal };

const REFUSALS: Record<NonNullable<DocumentTextResult["reason"]>, ReadingRefusal> = {
  unsupported_format: "wrong_file",
  empty: "empty",
  scanned_pdf: "scanned",
  encrypted_pdf: "protected",
  extract_failed: "unreadable",
};

type ExtractInput = Parameters<typeof extractDocumentText>[0];

/** The words to read and what to ask the processing service for. */
export async function prepareReading(input: {
  /** Text typed by the sender; a document otherwise. */
  text?: string | null;
  bytes?: Uint8Array;
  mimeType?: string | null;
  filename?: string | null;
  readPdf?: ExtractInput["readPdf"];
  readOffice?: ExtractInput["readOffice"];
  /** The sender's own language. */
  language: string;
  voice?: unknown;
  music?: unknown;
  /** Whether this door can wait half an hour for the natural voice. */
  natural?: boolean;
}): Promise<Reading> {
  let text = (input.text ?? "").trim();
  if (!text) {
    if (!input.bytes?.length) return { ok: false, code: "empty" };
    const found = await extractDocumentText({
      bytes: input.bytes,
      mimeType: input.mimeType ?? "",
      filename: input.filename ?? "",
      readPdf: input.readPdf,
      readOffice: input.readOffice,
    } as ExtractInput);
    if (!found.ok) return { ok: false, code: REFUSALS[found.reason ?? "extract_failed"] };
    text = (found.text ?? "").trim();
  }
  if (!/[\p{L}\p{N}]/u.test(text)) return { ok: false, code: "empty" };
  // The service counts the same way, so a refusal costs no synthesis.
  if (text.length > MAX_AUDIOBOOK_CHARS) return { ok: false, code: "too_long" };
  const language = readingLanguage(text, input.language);
  if (!language) return { ok: false, code: "wrong_language" };
  const natural = language === "ar" && input.voice === "natural" && input.natural === true;
  if (natural && text.length > MAX_NATURAL_CHARS) return { ok: false, code: "natural_too_long" };
  return {
    ok: true,
    text,
    query: {
      language,
      // The language's own voice is asked for by saying nothing.
      voice: natural ? "natural" : language === "ar" && input.voice === "clartts" ? "clartts" : "",
      music: isAudiobookMusic(input.music) ? input.music : "none",
    },
  };
}

// ── The two questions on WhatsApp ────────────────────────────────────────────

export interface AudiobookSource {
  mediaId: string;
  mime?: string;
  filename?: string;
}

export interface AudiobookDraft {
  stage: "voice" | "music" | "file";
  language: Language;
  voice?: AudiobookVoice;
  music?: AudiobookMusic;
  /** A file that arrived before the questions were answered. */
  source?: AudiobookSource;
  /** An earlier answer to be read: nothing more has to be sent. */
  text?: string;
  /** The natural voice is among the choices. */
  natural?: boolean;
}

export type AudiobookInput =
  | { kind: "media"; media: { id: string; kind: string; mimeType?: string; filename?: string } }
  | { kind: "tap"; id: string }
  | { kind: "text"; text: string };

export interface AudiobookStep {
  /** Null ends the flow. */
  draft: AudiobookDraft | null;
  message?: Tappable;
  note?: string;
  /** Set when everything needed is here. */
  queue?: { voice: AudiobookVoice; music: AudiobookMusic; source?: AudiobookSource; text?: string };
}

const PREFIX = "abk:";
export const isAudiobookTap = (id: string | null | undefined): boolean => !!id && id.startsWith(PREFIX);

type Choice = readonly [id: string, title: AudiobookKey];

const CHOICES: Record<AudiobookDraft["stage"], readonly Choice[]> = {
  voice: [
    ["voice:kareem", "voiceKareem"], ["voice:clartts", "voiceNarrator"], ["voice:natural", "voiceNatural"],
    ["cancel", "cancel"],
  ],
  music: [["music:none", "musicNone"], ["music:calm", "musicCalm"], ["music:emotional", "musicEmotional"], ["cancel", "cancel"]],
  file: [["cancel", "cancel"]],
};
const PROMPT: Record<AudiobookDraft["stage"], AudiobookKey> = { voice: "askVoice", music: "askMusic", file: "sendFile" };

const choicesOf = (stage: AudiobookDraft["stage"], natural?: boolean): readonly Choice[] =>
  CHOICES[stage].filter(([id]) => id !== "voice:natural" || natural === true);

/** A sentence with the limit it speaks of filled in. */
const said = (key: AudiobookKey, language: string): string =>
  audiobookSay(key, language).replace("{limit}", String(MAX_NATURAL_CHARS));

export function audiobookPrompt(
  stage: AudiobookDraft["stage"],
  language: Language,
  lead?: string,
  natural?: boolean,
): Tappable {
  // The title's first line heads every question; the rest of it is said once, at the start.
  const [header] = audiobookSay("title", language).split("\n");
  const body = [lead, audiobookSay(PROMPT[stage], language)].filter(Boolean).join("\n\n");
  const rows = choicesOf(stage, natural).map(([id, key]) => ({ id: PREFIX + id, title: audiobookSay(key, language) }));
  return { interactive: compose(header, body, rows, language), text: asText(header, body, rows, language) };
}

export function startAudiobook(language: Language, natural = false): AudiobookStep {
  // Only a sender who writes Arabic has voices to choose between.
  const stage = language === "ar" ? "voice" : "music";
  const about = audiobookSay("title", language).split("\n").slice(1).join("\n");
  return {
    draft: { stage, language, ...(natural ? { natural } : {}) },
    message: audiobookPrompt(stage, language, about, natural),
  };
}

/**
 * The questions still open for something already at hand: an earlier answer, or
 * the file of an earlier reading. What the sender already said is not asked again.
 */
export function startReadingOf(
  language: Language,
  what: { text?: string; source?: AudiobookSource },
  readingIn: string,
  wanted: { voice?: AudiobookVoice; music?: AudiobookMusic },
  naturalReady = false,
): AudiobookStep {
  // Not offered for something already known to be longer than it can read.
  const natural = naturalReady && readingIn === "ar" && (what.text?.length ?? 0) <= MAX_NATURAL_CHARS;
  // A voice that cannot be had is asked about again, not quietly swapped.
  const voice = wanted.voice === "natural" && !natural ? undefined : wanted.voice;
  const draft: AudiobookDraft = {
    stage: "music",
    language,
    ...what,
    ...(voice ? { voice } : {}),
    ...(wanted.music ? { music: wanted.music } : {}),
    ...(natural ? { natural } : {}),
  };
  // Only Arabic has a voice to choose.
  if (readingIn === "ar" && !voice) {
    return { draft: { ...draft, stage: "voice" }, message: audiobookPrompt("voice", language, undefined, natural) };
  }
  if (!wanted.music) return { draft, message: audiobookPrompt("music", language) };
  return ready(draft, what.source, what.text);
}

const to = (draft: AudiobookDraft, stage: AudiobookDraft["stage"], language: Language, lead?: AudiobookKey): AudiobookStep => ({
  draft: { ...draft, stage },
  message: audiobookPrompt(stage, language, lead ? said(lead, language) : undefined, draft.natural),
});

const ready = (draft: AudiobookDraft, source?: AudiobookSource, text?: string): AudiobookStep => ({
  draft: null,
  queue: {
    voice: draft.voice ?? "kareem",
    music: draft.music ?? "none",
    ...(source ? { source } : {}),
    ...(text ? { text } : {}),
  },
});

function choose(draft: AudiobookDraft, choice: string, language: Language): AudiobookStep {
  // An older message's button: answered by showing where the draft really is.
  if (!choicesOf(draft.stage, draft.natural).some(([id]) => id === choice)) return to(draft, draft.stage, language);
  if (choice === "cancel") return { draft: null, note: audiobookSay("cancelled", language) };
  const [group, value] = choice.split(":");
  if (group === "voice") {
    const voiced = { ...draft, voice: value as AudiobookVoice };
    return voiced.music && (voiced.source || voiced.text)
      ? ready(voiced, voiced.source, voiced.text)
      : to(voiced, "music", language);
  }
  const next = { ...draft, music: value as AudiobookMusic };
  return next.source || next.text ? ready(next, next.source, next.text) : to(next, "file", language);
}

const folded = (text: string): string =>
  text.normalize("NFKC").replace(/[ً-ْ]/g, "").replace(/[•*.!؟?]/g, "").trim().toLowerCase();

const isDocument = (media: { kind: string; mimeType?: string }): boolean =>
  media.kind === "document" && !/^(audio|video|image)\//.test((media.mimeType ?? "").toLowerCase());

/** What this message does to the draft, or null when it is not the audiobook's to answer. */
export function advanceAudiobook(draft: AudiobookDraft, input: AudiobookInput, language: Language): AudiobookStep | null {
  if (input.kind === "tap") {
    return isAudiobookTap(input.id) ? choose(draft, input.id.slice(PREFIX.length), language) : null;
  }
  if (input.kind === "media") {
    if (isDocument(input.media)) {
      const source: AudiobookSource = {
        mediaId: input.media.id,
        ...(input.media.mimeType ? { mime: input.media.mimeType } : {}),
        ...(input.media.filename ? { filename: input.media.filename } : {}),
      };
      return draft.stage === "file" ? ready(draft, source) : to({ ...draft, source }, draft.stage, language);
    }
    // A voice note may be a question; a photo is another service's.
    return draft.stage === "file" && input.media.kind !== "audio" ? to(draft, "file", language, "wrongFile") : null;
  }
  const text = (input.text ?? "").trim();
  // "#", "back", "menu" and "help" belong to the menu, in every step.
  if (!text || parseCommand(text)) return null;
  const typedWords = folded(text);
  const typed = choicesOf(draft.stage, draft.natural).find(([, key]) =>
    folded(audiobookSay(key, language)) === typedWords || folded(audiobookSay(key, "en")) === typedWords);
  if (typed) return choose(draft, typed[0], language);
  // «هادية», «الراوي»: the choice in the sender's own words.
  if (text.length <= 40) {
    const named = readingChoices(text);
    if (draft.stage === "voice" && named.voice) return choose(draft, `voice:${named.voice}`, language);
    if (draft.stage === "music" && named.music) return choose(draft, `music:${named.music}`, language);
  }
  if (draft.stage === "file") {
    // «حولها الى صوت» is about the answer above, and «ضيف موسيقى» about this
    // reading: neither is a text to be read.
    if (parseReadAloud(text)?.kind === "previous") return null;
    const change = parseAudioChange(text);
    if (change?.changes === "music") {
      return change.music ? to({ ...draft, music: change.music }, "file", language) : to(draft, "music", language);
    }
    if (change) {
      const offered = change.voice && (change.voice !== "natural" || draft.natural);
      return offered ? to({ ...draft, voice: change.voice }, "file", language) : to(draft, "voice", language);
    }
    // Said now, while the sender can still send something shorter.
    if (draft.voice === "natural" && text.length > MAX_NATURAL_CHARS) {
      return to(draft, "file", language, "naturalTooLong");
    }
  }
  // At the last step any ordinary text is the thing to be read.
  return draft.stage === "file" ? ready(draft, undefined, text) : null;
}

/** The draft held in the session, or null when there is none or it has gone stale. */
export function readAudiobookDraft(
  pending: { operation?: string; startedAt?: string; context?: unknown } | null | undefined,
  nowMs: number,
): AudiobookDraft | null {
  if (pending?.operation !== AUDIOBOOK_OPERATION) return null;
  const began = Date.parse(pending.startedAt ?? "");
  if (!Number.isFinite(began) || nowMs - began > AUDIOBOOK_TTL_MS) return null;
  const draft = pending.context as AudiobookDraft | null | undefined;
  return draft && typeof draft === "object" && Object.prototype.hasOwnProperty.call(CHOICES, draft.stage)
    ? draft
    : null;
}

/**
 * The row a queued reading carries. It is queued as a montage: the same one-at-a-
 * time studio on the server, the same long wait and the same daily count.
 */
export function audiobookJob(queue: NonNullable<AudiobookStep["queue"]>) {
  return {
    operation: "montage",
    target: "mp3",
    // The column is required; typed text has no file.
    source_media_id: queue.source?.mediaId ?? "text",
    options: {
      audiobook: true,
      voice: queue.voice,
      music: queue.music,
      ...(queue.text ? { text: queue.text } : {}),
      ...(queue.source?.mime ? { mime: queue.source.mime } : {}),
      ...(queue.source?.filename ? { filename: queue.source.filename } : {}),
    },
  };
}
