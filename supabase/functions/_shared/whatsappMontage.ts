// The montage studio on WhatsApp: which step comes next, and what to offer.
//
// The draft lives in the conversation's pending operation, so no table holds it
// and the session's own rules end it: "#", the main menu, another menu row or
// thirty idle minutes. This module only decides. It downloads nothing, sends
// nothing and writes nothing.
//
// Anything that is not an answer to the current step is handed back (`null`), so
// somebody who asks an unrelated question half way is answered, not trapped. The
// one exception is the verses step, where any ordinary text *is* the answer.

import { parseCommand } from "./whatsappCommands.ts";
import { compose, asText, type Tappable } from "./whatsappInteractive.ts";
import type { Language } from "./whatsappCatalog.ts";
import { montageSay, type MontageKey } from "./whatsappMontageStrings.ts";

export const MONTAGE_OPERATION = "montage";
export const MONTAGE_TTL_MS = 30 * 60_000;
/** Renders are free of any provider bill, so this guards the server's CPU. */
export const MONTAGE_DAILY_LIMIT = 5;
export const MAX_VERSES_CHARS = 4_000;

export type MontageStage =
  | "voice" | "music" | "style" | "output" | "picture" | "shape" | "verses" | "confirm" | "done";

export interface MontageSource {
  id: string;
  /** How Meta's download is to be asked for it. */
  kind: "audio" | "video";
}

export interface MontageDraft {
  stage: MontageStage;
  voice?: MontageSource;
  music?: MontageSource;
  style?: "calm" | "emotional" | "powerful";
  output?: "mp3" | "mp4";
  picture?: string | null;
  shape?: "portrait" | "square" | "landscape";
  verses?: string | null;
  level?: "low" | "normal" | "high";
  /** Seconds of music before the voice; unset means the mood's own. */
  intro?: string | null;
  denoise?: boolean;
}

export type MontageInput =
  | { kind: "media"; media: { id: string; kind: string; mimeType?: string } }
  | { kind: "tap"; id: string }
  | { kind: "text"; text: string };

export interface MontageStep {
  /** Null ends the flow. */
  draft: MontageDraft | null;
  /** The next question with its buttons. */
  message?: Tappable;
  /** A closing sentence with nothing to press. */
  note?: string;
  /** Set when this step asks for a render. */
  render?: MontageDraft;
}

/** Audio that arrives as a document, which is how a music file is usually shared. */
export const MONTAGE_AUDIO_MIMES: readonly string[] = [
  "audio/ogg", "audio/opus", "audio/mpeg", "audio/mp3", "audio/mp4", "audio/m4a", "audio/x-m4a",
  "audio/amr", "audio/aac", "audio/wav", "audio/x-wav", "audio/webm", "audio/flac", "audio/x-flac",
];

const PREFIX = "mtg:";
export const isMontageTap = (id: string | null | undefined): boolean => !!id && id.startsWith(PREFIX);

type Choice = readonly [id: string, title: MontageKey];

const CANCEL: Choice = ["cancel", "cancel"];

/** What each step offers. The same list makes the buttons and reads a typed answer. */
const CHOICES: Record<MontageStage, readonly Choice[]> = {
  voice: [CANCEL],
  music: [CANCEL],
  style: [["style:calm", "calm"], ["style:emotional", "emotional"], ["style:powerful", "powerful"], CANCEL],
  output: [["out:mp3", "audio"], ["out:mp4", "video"], CANCEL],
  picture: [["pic:none", "defaultBackground"], CANCEL],
  shape: [["shape:portrait", "portrait"], ["shape:square", "square"], ["shape:landscape", "landscape"]],
  verses: [["verses:none", "noText"], CANCEL],
  confirm: [["go", "go"], ["change", "change"], CANCEL],
  done: [
    ["adj:louder", "louder"], ["adj:softer", "softer"], ["adj:intro", "longerIntro"],
    ["adj:denoise", "denoise"], ["change", "change"], ["finish", "finish"],
  ],
};

const PROMPT: Record<MontageStage, MontageKey> = {
  voice: "start", music: "sendMusic", style: "chooseStyle", output: "chooseOutput",
  picture: "sendPicture", shape: "chooseShape", verses: "sendVerses", confirm: "confirm", done: "adjust",
};

/** The message for one step: its sentence and its buttons, with a text twin. */
export function montagePrompt(stage: MontageStage, language: Language, lead?: MontageKey): Tappable {
  const body = [lead ? montageSay(lead, language) : null, montageSay(PROMPT[stage], language)]
    .filter(Boolean).join("\n\n");
  const rows = CHOICES[stage].map(([id, key]) => ({ id: PREFIX + id, title: montageSay(key, language) }));
  const header = montageSay("start", language).split("\n")[0];
  return { interactive: compose(header, body, rows, language), text: asText(header, body, rows, language) };
}

const folded = (text: string): string =>
  text.normalize("NFKC").replace(/[ً-ْ]/g, "").replace(/[•*.!؟?]/g, "").trim().toLowerCase();

/** A typed answer that is exactly one of this step's titles, as its tap. */
function typedChoice(stage: MontageStage, text: string, language: Language): string | null {
  const said = folded(text);
  const found = CHOICES[stage].find(([, key]) =>
    folded(montageSay(key, language)) === said || folded(montageSay(key, "en")) === said);
  return found ? found[0] : null;
}

const STAGES = new Set(Object.keys(CHOICES));

/** The draft held in the session, or null when there is none or it has gone stale. */
export function readMontageDraft(
  pending: { operation?: string; startedAt?: string; context?: unknown } | null | undefined,
  nowMs: number,
): MontageDraft | null {
  if (pending?.operation !== MONTAGE_OPERATION) return null;
  const began = Date.parse(pending.startedAt ?? "");
  if (!Number.isFinite(began) || nowMs - began > MONTAGE_TTL_MS) return null;
  const draft = pending.context as MontageDraft | null | undefined;
  return draft && typeof draft === "object" && STAGES.has(draft.stage) ? draft : null;
}

export const startMontage = (language: Language): MontageStep => ({
  draft: { stage: "voice" },
  message: montagePrompt("voice", language),
});

const to = (draft: MontageDraft, stage: MontageStage, language: Language, lead?: MontageKey): MontageStep => ({
  draft: { ...draft, stage },
  message: montagePrompt(stage, language, lead),
});

function sourceOf(media: { id: string; kind: string; mimeType?: string }): MontageSource | null {
  if (media.kind === "audio") return { id: media.id, kind: "audio" };
  if (media.kind === "video") return { id: media.id, kind: "video" };
  const mime = (media.mimeType ?? "").split(";")[0].trim().toLowerCase();
  if (media.kind === "document" && MONTAGE_AUDIO_MIMES.includes(mime)) return { id: media.id, kind: "audio" };
  return null;
}

const INTRO_STEPS = ["8", "12"];

function choose(draft: MontageDraft, choice: string, language: Language): MontageStep | null {
  if (!CHOICES[draft.stage].some(([id]) => id === choice)) {
    // An older message's button: answered by showing where the draft really is.
    return to(draft, draft.stage, language);
  }
  if (choice === "cancel") return { draft: null, note: montageSay("cancelled", language) };
  if (choice === "finish") return { draft: null, note: montageSay("finished", language) };
  if (choice === "change") return to(draft, "style", language);

  const [group, value] = choice.split(":");
  if (group === "style") return to({ ...draft, style: value as MontageDraft["style"], intro: null }, "output", language);
  if (group === "out") {
    return value === "mp4"
      ? to({ ...draft, output: "mp4" }, "picture", language)
      : to({ ...draft, output: "mp3" }, "confirm", language);
  }
  if (group === "pic") return to({ ...draft, picture: null }, "shape", language);
  if (group === "shape") return to({ ...draft, shape: value as MontageDraft["shape"] }, "verses", language);
  if (group === "verses") return to({ ...draft, verses: null }, "confirm", language);

  // A render: from the confirm step, or again with one thing changed.
  let next: MontageDraft = { ...draft };
  if (group === "adj") {
    const level = draft.level ?? "normal";
    if (value === "louder") next.level = level === "low" ? "normal" : "high";
    if (value === "softer") next.level = level === "high" ? "normal" : "low";
    if (value === "denoise") next.denoise = true;
    if (value === "intro") next.intro = INTRO_STEPS.find((s) => Number(s) > Number(draft.intro ?? 0)) ?? "12";
  }
  if (!next.voice || !next.music) return to({ stage: "voice" }, "voice", language);
  next = { ...next, stage: "done" };
  return { draft: next, render: next };
}

/** What this message does to the draft, or null when it is not the montage's to answer. */
export function advanceMontage(draft: MontageDraft, input: MontageInput, language: Language): MontageStep | null {
  if (input.kind === "tap") {
    return isMontageTap(input.id) ? choose(draft, input.id.slice(PREFIX.length), language) : null;
  }

  if (input.kind === "media") {
    const media = input.media;
    if (draft.stage === "voice" || draft.stage === "music") {
      const source = sourceOf(media);
      if (!source) return to(draft, draft.stage, language, "wrongFile");
      return draft.stage === "voice"
        ? to({ ...draft, voice: source }, "music", language)
        : to({ ...draft, music: source }, "style", language);
    }
    if (draft.stage === "picture") {
      const mime = (media.mimeType ?? "").split(";")[0].trim().toLowerCase();
      if (media.kind !== "image" || (mime !== "image/jpeg" && mime !== "image/png")) {
        return to(draft, "picture", language, "wrongFile");
      }
      return to({ ...draft, picture: media.id }, "shape", language);
    }
    return null;
  }

  const text = (input.text ?? "").trim();
  // "#", "back", "menu" and "help" belong to the menu, in every step.
  if (!text || parseCommand(text)) return null;
  const typed = typedChoice(draft.stage, text, language);
  if (typed) return choose(draft, typed, language);
  if (draft.stage === "verses") {
    return to({ ...draft, verses: [...text].slice(0, MAX_VERSES_CHARS).join("") }, "confirm", language);
  }
  return null;
}

/** The options a queued render carries. The recitation's id travels on the job itself. */
export function montageJobOptions(draft: MontageDraft): Record<string, unknown> {
  return {
    voice_kind: draft.voice?.kind ?? "audio",
    music_id: draft.music?.id,
    music_kind: draft.music?.kind ?? "audio",
    style: draft.style ?? "calm",
    level: draft.level ?? "normal",
    ...(draft.intro ? { intro: draft.intro } : {}),
    ...(draft.denoise ? { denoise: true } : {}),
    ...(draft.output === "mp4"
      ? { shape: draft.shape ?? "portrait", picture_id: draft.picture ?? null, verses: draft.verses ?? null }
      : {}),
  };
}
