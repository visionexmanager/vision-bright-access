// The montage studio on WhatsApp: which step comes next, and what to offer.
//
// The draft lives in the conversation's pending operation, so the session's own
// rules end it: "#", the main menu, another menu row or thirty idle minutes. The
// files do not live there. An album arrives as many deliveries at the same
// moment, each of which would read the draft and write it back over the others,
// so every file is a row of its own and the draft is handed them to read. This
// module only decides. It downloads nothing, sends nothing and writes nothing.
//
// Anything that is not an answer to the current step is handed back (`null`), so
// somebody who asks an unrelated question half way is answered, not trapped. The
// exceptions are the two writing steps, where any ordinary text *is* the answer.

import { parseCommand } from "./whatsappCommands.ts";
import { compose, asText, type Tappable } from "./whatsappInteractive.ts";
import type { Language } from "./whatsappCatalog.ts";
import { montageSay, type MontageKey } from "./whatsappMontageStrings.ts";

export const MONTAGE_OPERATION = "montage";
export const MONTAGE_TTL_MS = 30 * 60_000;
/** Renders are free of any provider bill, so this guards the server's CPU. */
export const MONTAGE_DAILY_LIMIT = 5;
export const MAX_VERSES_CHARS = 4_000;
const MAX_CAPTION_CHARS = 80;

export type MontageRole = "voice" | "music" | "clip";

/** Matching the processing service. A test keeps them in step. */
export const MONTAGE_MAX_PER_ROLE: Readonly<Record<MontageRole, number>> = { voice: 3, music: 3, clip: 12 };
export const MONTAGE_MAX_ITEMS = 18;

export interface MontageItem {
  role: MontageRole;
  id: string;
  /** How Meta's download is to be asked for it. */
  kind: "audio" | "video" | "image";
}

export type MontageStage =
  | "voice" | "music" | "visuals" | "style" | "output" | "shape" | "titles" | "verses" | "confirm" | "done";

export interface MontageDraft {
  stage: MontageStage;
  /** What the files' rows are filed under. */
  draftId: string;
  /** Read from those rows for every message, and never saved with the draft. */
  items?: MontageItem[];
  style?: "calm" | "emotional" | "powerful";
  output?: "mp3" | "mp4";
  shape?: "portrait" | "square" | "landscape";
  title?: string | null;
  credit?: string | null;
  verses?: string | null;
  level?: "low" | "normal" | "high";
  /** The videos' own sound; unset means the service's own rule. */
  sound?: "off" | "low" | "full";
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
  /** A file to keep. The draft is not saved again for it. */
  collect?: MontageItem;
}

/** Audio that arrives as a document, which is how a music file is usually shared. */
export const MONTAGE_AUDIO_MIMES: readonly string[] = [
  "audio/ogg", "audio/opus", "audio/mpeg", "audio/mp3", "audio/mp4", "audio/m4a", "audio/x-m4a",
  "audio/amr", "audio/aac", "audio/wav", "audio/x-wav", "audio/webm", "audio/flac", "audio/x-flac",
];
const IMAGE_MIMES = ["image/jpeg", "image/png"];
/** The videos Meta lets this channel download. */
const VIDEO_MIMES = ["video/mp4", "video/quicktime", "video/3gpp"];

const PREFIX = "mtg:";
export const isMontageTap = (id: string | null | undefined): boolean => !!id && id.startsWith(PREFIX);

type Choice = readonly [id: string, title: MontageKey];

const CANCEL: Choice = ["cancel", "cancel"];
/** Offered before and after the first file; only one of the two is shown. */
const COLLECT: readonly Choice[] = [["skip", "skip"], ["next", "next"], CANCEL];

/** What each step offers. The same list makes the buttons and reads a typed answer. */
const CHOICES: Record<MontageStage, readonly Choice[]> = {
  voice: COLLECT,
  music: COLLECT,
  visuals: COLLECT,
  style: [["style:calm", "calm"], ["style:emotional", "emotional"], ["style:powerful", "powerful"], CANCEL],
  output: [["out:mp3", "audio"], ["out:mp4", "video"], CANCEL],
  shape: [["shape:portrait", "portrait"], ["shape:square", "square"], ["shape:landscape", "landscape"]],
  titles: [["titles:none", "skip"], CANCEL],
  verses: [["verses:none", "noText"], CANCEL],
  confirm: [["go", "go"], ["change", "change"], CANCEL],
  done: [
    ["adj:louder", "louder"], ["adj:softer", "softer"], ["adj:intro", "longerIntro"],
    ["adj:denoise", "denoise"], ["adj:sound", "videoSound"], ["change", "change"], ["finish", "finish"],
  ],
};

const PROMPT: Record<MontageStage, MontageKey> = {
  voice: "start", music: "sendMusic", visuals: "sendVisuals", style: "chooseStyle", output: "chooseOutput",
  shape: "chooseShape", titles: "sendTitles", verses: "sendVerses", confirm: "confirm", done: "adjust",
};

const COLLECTING: readonly MontageStage[] = ["voice", "music", "visuals"];
export const isCollecting = (stage: MontageStage): boolean => COLLECTING.includes(stage);

function tappable(body: string, choices: readonly Choice[], language: Language): Tappable {
  const rows = choices.map(([id, key]) => ({ id: PREFIX + id, title: montageSay(key, language) }));
  const header = montageSay("start", language).split("\n")[0];
  return { interactive: compose(header, body, rows, language), text: asText(header, body, rows, language) };
}

/** The message for one step: its sentence and its buttons, with a text twin. */
export function montagePrompt(stage: MontageStage, language: Language, lead?: MontageKey): Tappable {
  const body = [lead ? montageSay(lead, language) : null, montageSay(PROMPT[stage], language)]
    .filter(Boolean).join("\n\n");
  return tappable(body, CHOICES[stage].filter(([id]) => !isCollecting(stage) || id !== "next"), language);
}

export const countByRole = (items: readonly MontageItem[]): Record<MontageRole, number> => {
  const counts = { voice: 0, music: 0, clip: 0 };
  for (const item of items) counts[item.role] += 1;
  return counts;
};

/** The files that will be used: the first of each kind, up to its ceiling. */
export function usableItems(items: readonly MontageItem[]): MontageItem[] {
  const seen = { voice: 0, music: 0, clip: 0 };
  return items.filter((item) => ++seen[item.role] <= MONTAGE_MAX_PER_ROLE[item.role]);
}

/**
 * Said once, after a batch of files has stopped arriving: how many are held, and
 * the way on. One message for an album, not one for each picture in it.
 */
export function montageReceived(items: readonly MontageItem[], language: Language): Tappable {
  const kept = usableItems(items);
  const counts = countByRole(kept);
  const sentence = montageSay("received", language)
    .replace("{voices}", String(counts.voice))
    .replace("{tracks}", String(counts.music))
    .replace("{clips}", String(counts.clip));
  const body = kept.length < items.length ? `${montageSay("tooMany", language)}\n\n${sentence}` : sentence;
  return tappable(body, [["next", "next"], CANCEL], language);
}

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/**
 * In words, what the finished video shows and when. The number is the file's
 * place among the pictures and videos as they were sent.
 */
export function montageReport(timeline: string, repeated: boolean, language: Language): string {
  const lines = timeline.split(",").flatMap((entry) => {
    const found = /^([pv])(\d+)@(\d+)\+(\d+)$/.exec(entry);
    return found ? [found] : [];
  }).map(([, kind, file, start, seconds], i) =>
    montageSay("reportLine", language)
      .replace("{n}", String(i + 1))
      .replace("{kind}", montageSay(kind === "v" ? "video" : "photo", language))
      .replace("{i}", file)
      .replace("{from}", clock(Number(start)))
      .replace("{seconds}", seconds));
  if (!lines.length) return "";
  return [montageSay("report", language), ...lines, ...(repeated ? [montageSay("repeated", language)] : [])].join("\n");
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
  return draft && typeof draft === "object" && STAGES.has(draft.stage) && typeof draft.draftId === "string"
    ? draft
    : null;
}

export const startMontage = (language: Language, draftId: string): MontageStep => ({
  draft: { stage: "voice", draftId },
  message: montagePrompt("voice", language),
});

const to = (draft: MontageDraft, stage: MontageStage, language: Language, lead?: MontageKey): MontageStep => ({
  draft: { ...draft, stage },
  message: montagePrompt(stage, language, lead),
});

/** Which part a file plays when it arrives at this step, or null when it plays none. */
export function montageItemOf(
  stage: MontageStage,
  media: { id: string; kind: string; mimeType?: string },
): MontageItem | null {
  if (!isCollecting(stage)) return null;
  const mime = (media.mimeType ?? "").split(";")[0].trim().toLowerCase();
  const document = media.kind === "document";
  if (media.kind === "image" ? IMAGE_MIMES.includes(mime) : document && IMAGE_MIMES.includes(mime)) {
    return { role: "clip", id: media.id, kind: "image" };
  }
  if (media.kind === "video" || (document && VIDEO_MIMES.includes(mime))) {
    return { role: "clip", id: media.id, kind: "video" };
  }
  if (media.kind === "audio" || (document && MONTAGE_AUDIO_MIMES.includes(mime))) {
    if (stage === "visuals") return null;
    return { role: stage === "voice" ? "voice" : "music", id: media.id, kind: "audio" };
  }
  return null;
}

const hasSound = (items: readonly MontageItem[]): boolean =>
  items.some((item) => item.role !== "clip" || item.kind === "video");

const INTRO_STEPS = ["8", "12"];
const SOUNDS = ["off", "low", "full"] as const;

function choose(draft: MontageDraft, choice: string, language: Language): MontageStep | null {
  if (!CHOICES[draft.stage].some(([id]) => id === choice)) {
    // An older message's button: answered by showing where the draft really is.
    return to(draft, draft.stage, language);
  }
  if (choice === "cancel") return { draft: null, note: montageSay("cancelled", language) };
  if (choice === "finish") return { draft: null, note: montageSay("finished", language) };
  if (choice === "change") return to(draft, "style", language);

  const items = draft.items ?? [];
  if (choice === "next" || choice === "skip") {
    if (draft.stage === "voice") return to(draft, "music", language);
    if (draft.stage === "music") return to(draft, "visuals", language);
    return items.length ? to(draft, "style", language) : to(draft, "voice", language, "needSomething");
  }

  const [group, value] = choice.split(":");
  if (group === "style") return to({ ...draft, style: value as MontageDraft["style"], intro: null }, "output", language);
  if (group === "out") {
    if (value === "mp4") return to({ ...draft, output: "mp4" }, "shape", language);
    return hasSound(items)
      ? to({ ...draft, output: "mp3" }, "confirm", language)
      : to(draft, "voice", language, "nothingToHear");
  }
  if (group === "shape") return to({ ...draft, shape: value as MontageDraft["shape"] }, "titles", language);
  if (group === "titles") return to({ ...draft, title: null, credit: null }, "verses", language);
  if (group === "verses") return to({ ...draft, verses: null }, "confirm", language);

  // A render: from the confirm step, or again with one thing changed.
  const next: MontageDraft = { ...draft };
  if (group === "adj") {
    const level = draft.level ?? "normal";
    if (value === "louder") next.level = level === "low" ? "normal" : "high";
    if (value === "softer") next.level = level === "high" ? "normal" : "low";
    if (value === "denoise") next.denoise = true;
    if (value === "intro") next.intro = INTRO_STEPS.find((s) => Number(s) > Number(draft.intro ?? 0)) ?? "12";
    if (value === "sound") {
      const now = draft.sound ?? (items.some((i) => i.role === "voice") ? "off" : "full");
      next.sound = SOUNDS[(SOUNDS.indexOf(now) + 1) % SOUNDS.length];
    }
  }
  if (!items.length) return to({ stage: "voice", draftId: draft.draftId }, "voice", language, "needSomething");
  next.stage = "done";
  return { draft: next, render: next };
}

/** What this message does to the draft, or null when it is not the montage's to answer. */
export function advanceMontage(draft: MontageDraft, input: MontageInput, language: Language): MontageStep | null {
  if (input.kind === "tap") {
    return isMontageTap(input.id) ? choose(draft, input.id.slice(PREFIX.length), language) : null;
  }

  if (input.kind === "media") {
    if (!isCollecting(draft.stage)) return null;
    const item = montageItemOf(draft.stage, input.media);
    return item ? { draft, collect: item } : to(draft, draft.stage, language, "wrongFile");
  }

  const text = (input.text ?? "").trim();
  // "#", "back", "menu" and "help" belong to the menu, in every step.
  if (!text || parseCommand(text)) return null;
  const typed = typedChoice(draft.stage, text, language);
  if (typed) return choose(draft, typed, language);
  if (draft.stage === "titles") {
    const [title, ...rest] = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const short = (value: string) => [...value].slice(0, MAX_CAPTION_CHARS).join("") || null;
    return to({ ...draft, title: short(title ?? ""), credit: short(rest.join(" ")) }, "verses", language);
  }
  if (draft.stage === "verses") {
    return to({ ...draft, verses: [...text].slice(0, MAX_VERSES_CHARS).join("") }, "confirm", language);
  }
  return null;
}

/** What is saved with the conversation: everything but the files, which have rows. */
export function storedDraft(draft: MontageDraft): Omit<MontageDraft, "items"> {
  const { items: _items, ...kept } = draft;
  return kept;
}

/** The options a queued render carries, files included. */
export function montageJobOptions(draft: MontageDraft): Record<string, unknown> {
  const items = usableItems(draft.items ?? []);
  const files = (role: MontageRole) =>
    items.filter((item) => item.role === role).map(({ id, kind }) => ({ id, kind }));
  return {
    voices: files("voice"),
    tracks: files("music"),
    clips: files("clip"),
    style: draft.style ?? "calm",
    level: draft.level ?? "normal",
    ...(draft.sound ? { sound: draft.sound } : {}),
    ...(draft.intro ? { intro: draft.intro } : {}),
    ...(draft.denoise ? { denoise: true } : {}),
    ...(draft.output === "mp4"
      ? {
        shape: draft.shape ?? "portrait",
        title: draft.title ?? null,
        credit: draft.credit ?? null,
        verses: draft.verses ?? null,
      }
      : {}),
  };
}

/**
 * How many of this minute's messages the burst limit leaves uncounted.
 *
 * A montage is sent as a pile of files, often one album arriving in the same
 * second, and counting them would silence the sender for a quarter of an hour
 * for doing what they were asked. Only files an open montage actually keeps are
 * left out, never more than one montage can hold. The hourly limit, a block
 * already in force and the repeat limit count everything as before.
 */
export const montageBurstAllowance = (keptThisMinute: number, thisOneIsKept: boolean): number =>
  Math.min(MONTAGE_MAX_ITEMS, keptThisMinute + (thisOneIsKept ? 1 : 0));
