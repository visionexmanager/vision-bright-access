// Answering in the medium the question arrived in.
//
// ── What changed, and why ───────────────────────────────────────────────────
//
// Audio used to be an *addition*: the text always went out, and a voice note
// followed it when a stored preference said so. That meant somebody who asked a
// question out loud received the answer twice — once to read and once to hear —
// and somebody who had once asked for voice kept getting audio for questions
// they typed weeks later, on a train, in a meeting.
//
// Now the medium of the answer is the medium of the question. A voice note is
// answered with a voice note and nothing else; a typed message is answered in
// writing and nothing else. No stored preference can make it sticky, because
// the only thing that knows which one a person wants right now is the message
// they just sent.
//
// The interface is the exception, and stays text: menus, onboarding questions,
// language lists and refusals. A list of things to tap cannot be a voice note,
// and a failure notice that needs a second provider to be heard is a failure
// notice that can itself go missing.
//
// Sending audio is two calls, not one: upload the bytes to the phone number's
// media store to get an id, then send a message referencing that id.

import { GRAPH_BASE } from "./meta.ts";
import { synthesize } from "./voice/tts.ts";
import type { TtsExecution } from "./voice/tts.ts";
import type { ResolvedVoice } from "./whatsappVoiceChoice.ts";
import { toBlob } from "./whatsappAttachments.ts";
import { clampUnits } from "./whatsappSafety.ts";
import { trace } from "./whatsappTelemetry.ts";
import {
  isCacheableSpeech,
  neverThrows,
  speechCacheKey,
  SPEECH_CACHE_TTL_MS,
  type SpeechCacheStore,
} from "./whatsappSpeechCache.ts";

function env(name: string): string | undefined {
  const deno = (globalThis as {
    Deno?: { env?: { get(key: string): string | undefined } };
  }).Deno;
  return deno?.env?.get(name);
}

/**
 * Longest single voice note.
 *
 * Past this a voice note stops being convenient and becomes a lecture nobody
 * can skim, and the synthesis cost rises with every character.
 */
export const MAX_SPOKEN_CHARS = 900;

/**
 * How many voice notes one reply may become.
 *
 * One. A spoken question gets one voice note of at most `MAX_SPOKEN_CHARS`,
 * cut on a sentence boundary. It used to be three (2700 characters of synthesis
 * for one question); the owner asked for one voice to cut the synthesis bill, and
 * `SPOKEN_ANSWER_DIRECTIVE` asks the model to write an answer that fits, so the
 * cut is the exception rather than the way every long answer ends.
 *
 * It is also the reason a spoken answer is no longer put through `splitAnswer`
 * first. That split exists for WhatsApp's 4096-character text ceiling, which
 * does not apply to audio at all — and three text parts each becoming three
 * voice notes is nine voice notes for one question, which is not an answer,
 * it is a podcast.
 */
export const MAX_SPOKEN_PARTS = 1;

/**
 * Told to the model when the question was spoken, so the answer is written to be
 * heard once, in one note, rather than written long and then cut.
 */
export const SPOKEN_ANSWER_DIRECTIVE =
  "The user spoke this question and will hear your answer as ONE short voice note. Answer in at most five short sentences, under 700 characters in total, putting the most important thing first. No lists, tables, headings or symbols: write it the way you would say it aloud.";

/**
 * How a conversation wants its replies delivered.
 *
 * Kept as a type and a column reader because the preference parser still
 * recognises the phrases people say — but it no longer decides anything. The
 * medium of an answer is the medium of the question and nothing else; see
 * `replyMedium` for why.
 */
export type VoiceMode = "mirror" | "always" | "never";

export const DEFAULT_VOICE_MODE: VoiceMode = "mirror";

/** Read the column safely: an unknown or missing value means the default. */
export function voiceModeOf(value: string | null | undefined): VoiceMode {
  return value === "always" || value === "never" || value === "mirror" ? value : DEFAULT_VOICE_MODE;
}

/** How one reply travels. There is no third option and no "both". */
export type ReplyMedium = "text" | "voice";

/**
 * The kinds of message that are an *answer* rather than the interface talking.
 *
 * Both mirror the medium — a refusal to somebody who asked out loud is spoken
 * exactly as an answer is. What the distinction decides is what happens when
 * synthesis *fails*: see `deliverReply`, where an answer that could not be
 * spoken is replaced by a short apology rather than dumped as a wall of text,
 * and a notice that could not be spoken is simply written out, because it was
 * already one short safe sentence.
 */
const ANSWER_KINDS: ReadonlySet<string> = new Set(["reply"]);

/**
 * Asking for the answer out loud, in writing.
 *
 * ── The gap this closes ─────────────────────────────────────────────────────
 *
 * The medium used to be decided by one fact: was the question itself a voice
 * note. That is right as a *default* and wrong as the only rule, because it
 * leaves no way at all to ask for audio — somebody typed "send me a voice
 * bulletin of the top technology news" and received a written list, which is
 * not a partial answer to that request, it is a refusal of the only part of it
 * that mattered. For a sender who cannot read the screen they typed on with
 * one hand while cooking with the other, it is the whole request.
 *
 * So the inbound message still decides, and it decides on two facts now: how it
 * arrived, and whether it *says* how it wants to come back. A message that says
 * so wins, because it is the more specific of the two.
 *
 * ── Why these phrases and not a model call ──────────────────────────────────
 *
 * Same reason the rest of this channel's parsing is regex: a wrong guess here
 * costs a medium, not an answer, and paying a provider to read every message
 * twice to learn something a phrase list gets right is a bill with no upside.
 *
 * Arabic and English, which is what this channel receives and what every other
 * parser here reads. A sender writing Turkish who wants audio can send a voice
 * note and be answered in one — the default still covers them.
 *
 * ── What is deliberately not in the list ────────────────────────────────────
 *
 * Bare «صوت» and bare "sound". "The app has no sound" is a support message
 * about a broken feature, and answering it with a voice note would be the
 * assistant misreading a fault report as a preference. Every entry below is a
 * request shape — a verb, a preposition or a compound noun — not the topic word
 * on its own.
 */
const SPOKEN_REQUEST: readonly RegExp[] = [
  // Arabic. «بالصوت» (by voice), «صوتية/صوتي» in the compound nouns people
  // actually type — a bulletin, a message, a clip, a recording, a reply.
  /بالصوت/u,
  /صوتي(?:ة|اً|ا)?\b/u,
  /نشرة\s*صوتي/u,
  /(?:رسالة|مقطع|تسجيل|ملف|رد|ردّ|جواب|إجابة)\s*صوتي/u,
  /بصوتك/u,
  /(?:سمعني|اسمعني|خليني\s*اسمع|ابعتلي\s*صوت|ارسل\s*لي\s*صوت)/u,
  /(?:اقرأ|اقرا|إقرأ)\s*(?:لي|ها\s*لي|لي\s*بصوت)/u,
  // English.
  /\b(?:voice|audio)\s*(?:note|message|reply|clip|bulletin|summary|briefing|version|format)\b/i,
  /\b(?:as|in|by|via|with)\s+(?:a\s+)?(?:voice|audio)\b/i,
  /\bout\s*loud\b/i,
  /\b(?:read|say|speak)\s+(?:it|this|that|them|these)?\s*(?:to\s+me|aloud|out\s*loud)\b/i,
  /\bspeak\s+(?:it|this|that)\b/i,
  /\bsend\s+(?:me\s+)?(?:a\s+)?(?:voice|audio)\b/i,
];

/**
 * Longest a message can be and still be read as asking for audio.
 *
 * The same shape of cap every parser here uses. A three-paragraph message that
 * happens to contain "out loud" is somebody telling a story, not somebody
 * choosing a medium.
 */
export const SPOKEN_REQUEST_MAX_CHARS = 300;

/** Whether this message asks, in words, to be answered out loud. */
export function wantsSpokenReply(text: string | null | undefined): boolean {
  const value = (text ?? "").trim();
  if (!value || value.length > SPOKEN_REQUEST_MAX_CHARS) return false;
  return SPOKEN_REQUEST.some((pattern) => pattern.test(value));
}

/**
 * The medium one reply goes out in.
 *
 * The inbound message decides, and nothing else does — on two facts, not one.
 * A voice note is answered out loud and *only* out loud; a typed message is
 * answered in writing, unless it asked in writing to be answered out loud, and
 * then it is spoken and only spoken. Nobody receives the same thing twice in
 * two forms, which is what used to happen and what made a spoken reply feel
 * like an echo rather than an answer.
 *
 * Every user-facing response, not only the answer. A refusal, an apology, a
 * "that service isn't open yet" — somebody who asked out loud hears all of it,
 * because half a conversation in audio and half on screen is worse than either
 * on its own for the person this channel is built for.
 *
 * ── Why no preference is consulted ──────────────────────────────────────────
 *
 * There used to be a stored `voice_mode`, and it could say "always speak" or
 * "never speak". Both are wrong here, and wrong in the same way: they make the
 * medium sticky. Somebody who sent one voice note last Tuesday would get audio
 * for a question they typed on a train today, and somebody who once asked for
 * text would get silence in reply to a voice note they recorded because their
 * hands were full. The question in hand is the only thing that knows which of
 * those a person wants right now, so it is the only thing asked.
 *
 * Pure, and deliberately not async: the decision is separable from the sending,
 * which is what lets the suite assert the transport of a whole conversation
 * without a Meta account or a synthesis bill.
 */
export function replyMedium(params: {
  /** Whether the message being answered was itself a voice note. */
  spokenInput: boolean;
  /**
   * Whether the message asked, in words, to be answered out loud.
   *
   * Decided by `wantsSpokenReply` over the sender's own text, once per message,
   * and then carried through every reply of that turn — so somebody who asked
   * for a spoken bulletin hears the bulletin *and* the sentence that says there
   * is nothing published today, rather than half the exchange in each medium.
   */
  voiceRequested?: boolean;
  /** Text with nothing speakable in it — a bare URL — cannot be a voice note. */
  body?: string;
}): ReplyMedium {
  if (!params.spokenInput && !params.voiceRequested) return "text";
  if (params.body !== undefined && speakableText(params.body).length === 0) return "text";
  return "voice";
}

/**
 * Strip what does not survive being read aloud.
 *
 * A URL read character by character is noise, and markdown emphasis read aloud
 * is a star. What is left is what a person would actually say — and if that
 * turns out to be nothing at all, `replyMedium` sends the reply as text
 * instead, because an empty voice note is worse than a short message.
 */
export function speakableText(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, "")
    // A markdown table read aloud is "pipe dash dash dash pipe": the rule line
    // between the header and the rows says nothing, and each row is a run of
    // cells that reads as a sentence once the pipes become pauses.
    .split("\n")
    .filter((line) => !/^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(line) || !line.includes("|"))
    .map((line) => (line.includes("|") ? line.replace(/^\s*\|\s*/, "").replace(/\s*\|\s*$/, "").replace(/\s*\|\s*/g, ", ") + "." : line))
    .join("\n")
    .replace(/[*_~`#]+/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Cut a reply into voice notes that each end where a sentence does.
 *
 * Splitting on a character count alone would cut mid-word, and mid-word in
 * Arabic is often mid-meaning. Sentence enders are matched for both scripts —
 * the Arabic question mark is `؟`, not `?` — and a single sentence too long for
 * one note is split on the last space that fits, because a sentence that long
 * is a list, and any word boundary reads better than none.
 */
export function speechSegments(
  text: string,
  limit = MAX_SPOKEN_CHARS,
  maxParts = MAX_SPOKEN_PARTS,
): string[] {
  const spoken = speakableText(text);
  if (!spoken) return [];

  // The delimiter stays with the sentence it closes.
  const sentences = spoken
    .split(/(?<=[.!?؟…])\s+|\n+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const segments: string[] = [];
  let current = "";

  const flush = () => {
    if (current.trim()) segments.push(current.trim());
    current = "";
  };

  for (const sentence of sentences) {
    if (segments.length >= maxParts) break;

    let rest = sentence;
    // A sentence that cannot fit in a note of its own is broken on spaces.
    while (rest.length > limit) {
      flush();
      if (segments.length >= maxParts) return segments.slice(0, maxParts);
      // Whole characters only. A voice note is synthesised from these bytes,
      // and half a surrogate pair is a character the synthesiser cannot say.
      const window = clampUnits(rest, limit);
      const cut = window.lastIndexOf(" ");
      const head = cut > limit / 2 ? window.slice(0, cut) : window;
      segments.push(head.trim());
      rest = rest.slice(head.length).trim();
    }

    if (!current) current = rest;
    else if (current.length + 1 + rest.length <= limit) current = `${current} ${rest}`;
    else {
      flush();
      current = rest;
    }
  }

  if (segments.length < maxParts) flush();
  return segments.slice(0, maxParts);
}

export type SpeechResult =
  | { ok: true; bytes: Uint8Array; mimeType: string }
  | { ok: false };

/**
 * Synthesise speech with OpenAI `gpt-4o-mini-tts`.
 *
 * Chosen over ElevenLabs on cost — both keys exist, and this is an optional
 * extra on top of a reply that has already been delivered, so the cheaper one
 * is the right default. `gpt-4o-mini-tts` is priced at about the same per
 * minute of audio as `tts-1`, which this path used until 2026-09-17; it was
 * adopted for the `marin` voice and for style instructions, neither of which
 * `tts-1` accepts. Opus in an OGG container is what WhatsApp wants for a
 * voice note.
 */
/**
 * The model and the voice, named rather than repeated.
 *
 * They were both defaults inside `synthesiseSpeech` until the cache needed
 * them: a cache key has to include everything that changes the audio, and a
 * default buried in a call site is exactly the kind of thing that changes one
 * day and silently starts returning the old voice from cache.
 */
export const SPEECH_MODEL = "gpt-4o-mini-tts";

/**
 * A calm, warm, professional female voice.
 *
 * `marin` is one of the two voices OpenAI recommends for best quality, and
 * the female one of the pair; it is only offered by `gpt-4o-mini-tts`. It
 * replaced `alloy`, a neutral voice, on 2026-09-17.
 */
export const DEFAULT_VOICE = "marin";

/**
 * How the default voice speaks.
 *
 * Written once, in English, because it directs delivery rather than being
 * spoken. The language line matters most: replies go out in twenty languages,
 * and the model must pronounce each in its own way rather than read Arabic or
 * Hindi with English rules. The cache key includes this text, so changing it
 * cannot serve audio made under the old direction.
 */
export const SPEECH_STYLE = [
  "Voice: a calm, warm, friendly and professional female personal assistant.",
  "Pace: relaxed and unhurried, with clear articulation and natural pauses between sentences, comfortable to listen to for a long time.",
  "Tone: reassuring and attentive; never robotic, never overly energetic or dramatic.",
  "Language: speak in the language the text is written in, with that language's native pronunciation and intonation. Do not apply English pronunciation to other languages, and do not translate or add words.",
].join(" ");

/**
 * The voice a segment is spoken in.
 *
 * Null is the default — `gpt-4o-mini-tts`/`marin` at OpenAI — and is what every sender
 * gets unless they have deliberately chosen one of their own cloned voices and
 * that voice still passes its consent and lifecycle checks. Nothing about the
 * default path changed when cloning arrived.
 */
export const defaultSpokenVoice = (): SpokenVoice => ({
  // Fish Audio is the first-choice synthesizer for default replies. Its hosted
  // default voice is used unless the caller has explicitly selected a Fish
  // model id; OpenAI remains the fallback below.
  provider: "fish",
  voice: "",
  model: "s2.1-pro-free",
});

/**
 * `instructions` is OpenAI style direction and belongs to the default voice
 * only. A cloned voice has none: it already sounds like its owner.
 */
export type SpokenVoice = { provider: "openai" | "elevenlabs" | "mistral" | "fish"; voice: string; model: string; instructions?: string };

/** A resolved cloned voice, or the default when there is none. */
export const spokenVoiceOf = (resolved: ResolvedVoice | null | undefined): SpokenVoice =>
  resolved ? { provider: resolved.provider, voice: resolved.voice, model: resolved.model } : defaultSpokenVoice();

export async function synthesiseSpeech(params: {
  text: string;
  voice?: string;
  /**
   * The whole voice, when it is not the default one.
   *
   * Takes precedence over `voice`, which named an OpenAI voice and stays for
   * the callers and tests that pass one. A cloned voice needs three values —
   * provider, id and model — and none of them can be inferred from the others.
   */
  spoken?: SpokenVoice;
  fetchImpl?: typeof fetch;
  /**
   * Told about a successful synthesis (Phase 2K-1): provider, model and
   * duration — never the words. The webhook hands it the registry recorder;
   * omitted, nothing is recorded, which is what every test and default does.
   */
  record?: (execution: TtsExecution) => void;
}): Promise<SpeechResult> {
  // The call itself moved to `voice/tts.ts`, which every other synthesising
  // path now uses as well. What stays here is this channel's policy — the
  // model, the voice, opus in an OGG container — and this channel's answer to
  // a failure, which is silence plus a log line, because the text reply has
  // already been delivered and a missing voice note is an absent extra rather
  // than a lost answer.
  // Still the one shared seam. A cloned voice is a different provider, id and
  // model passed to the same function — not a second synthesis path.
  const spoken = params.spoken ?? (params.voice
    ? { provider: "openai" as const, voice: params.voice, model: SPEECH_MODEL, instructions: SPEECH_STYLE }
    : defaultSpokenVoice());
  let result = await synthesize({
    text: params.text,
    provider: spoken.provider,
    model: spoken.model,
    voice: spoken.voice,
    instructions: spoken.provider === "openai" ? spoken.instructions : undefined,
    format: "opus",
    fetchImpl: params.fetchImpl,
    read: env,
    record: params.record,
  });

  // Fish Audio is primary for default WhatsApp voice notes. Try ElevenLabs
  // second, then OpenAI. A custom Fish voice is not silently replaced by a
  // different vendor's default voice.
  const isDefaultFishVoice = spoken.provider === "fish" && !spoken.voice;
  if (result.outcome === "failed" && isDefaultFishVoice) {
    result = await synthesize({
      text: params.text,
      provider: "elevenlabs",
      model: "eleven_multilingual_v2",
      voice: "JBFqnCBsd6RMkjVDRZzb",
      format: "opus",
      fetchImpl: params.fetchImpl,
      read: env,
      record: params.record,
    });
  }

  if (result.outcome === "failed" && isDefaultFishVoice) {
    result = await synthesize({
      text: params.text,
      provider: "openai",
      model: SPEECH_MODEL,
      voice: DEFAULT_VOICE,
      instructions: SPEECH_STYLE,
      format: "opus",
      fetchImpl: params.fetchImpl,
      read: env,
      record: params.record,
    });
  }

  if (result.outcome === "audio") return { ok: true, bytes: result.bytes, mimeType: result.mimeType };

  // The same four sentences this file has always logged, chosen by the same
  // four conditions. A voice note that failed must still be diagnosable from
  // the log alone, and nothing here names the sender or the words.
  const { failure } = result;
  if (failure.reason === "no_key") {
    const keyName = {
      openai: "OPENAI_API_KEY",
      elevenlabs: "ELEVENLABS_API_KEY",
      mistral: "MISTRAL_API_KEY",
      fish: "FISH_AUDIO_API_KEY",
      google: "GOOGLE_CLOUD_TTS_API_KEY",
    }[failure.provider];
    console.error(`[whatsapp-tts] no ${keyName} — the reply went out as text only`);
  } else if (failure.reason === "rejected") {
    console.error("[whatsapp-tts] synthesis rejected:", failure.status);
  } else if (failure.reason === "empty") {
    console.error("[whatsapp-tts] synthesis returned no audio");
  } else {
    console.error("[whatsapp-tts] synthesis transport error");
  }
  return { ok: false };
}

/** Upload bytes to the phone number's media store. Returns the media id. */
export async function uploadWhatsAppMedia(params: {
  phoneNumberId: string;
  token: string;
  bytes: Uint8Array;
  mimeType: string;
  filename?: string;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  const doFetch = params.fetchImpl ?? fetch;
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", params.mimeType);
  form.append(
    "file",
    toBlob(params.bytes, params.mimeType),
    params.filename ?? "reply.ogg",
  );

  try {
    const res = await doFetch(`${GRAPH_BASE}/${params.phoneNumberId}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${params.token}` },
      body: form,
    });
    if (!res.ok) {
      console.error("[whatsapp-tts] media upload rejected:", res.status);
      return null;
    }
    const body = await res.json() as { id?: string };
    if (!body.id) console.error("[whatsapp-tts] media upload returned no id");
    return body.id ?? null;
  } catch {
    console.error("[whatsapp-tts] media upload transport error");
    return null;
  }
}

/** Send an already-uploaded audio id as a voice note. */
export async function sendWhatsAppAudio(params: {
  phoneNumberId: string;
  token: string;
  to: string;
  mediaId: string;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const doFetch = params.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${GRAPH_BASE}/${params.phoneNumberId}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: params.to,
        type: "audio",
        audio: { id: params.mediaId },
      }),
    });
    if (!res.ok) console.error("[whatsapp-tts] audio send rejected:", res.status);
    return res.ok;
  } catch {
    console.error("[whatsapp-tts] audio send transport error");
    return false;
  }
}

/**
 * What a recording on our own disk says about one spoken segment.
 *
 *   audio - this exact phrase has a verified recording; use it, pay no synthesis
 *   text  - this is a known phrase but no usable recording exists; the caller
 *           sends the written copy instead of paying a provider to say it
 *   null  - not a known phrase; the ordinary path (cache, then synthesis)
 */
export type LocalSpeech =
  | { kind: "audio"; bytes: Uint8Array; mimeType: string; clip: string; sha256: string }
  | { kind: "text" }
  | null;

export type LocalSpeechResolver = (segment: string) => Promise<LocalSpeech>;

/**
 * The three calls one voice note costs, as a unit that can be substituted.
 *
 * A miss pays all three. A hit pays only `send`, which is the whole point of
 * the cache.
 */
export interface SpeechOperations {
  synthesise(text: string, spoken: SpokenVoice): Promise<SpeechResult>;
  upload(bytes: Uint8Array, mimeType: string, phoneNumberId: string, token: string): Promise<string | null>;
  send(mediaId: string, phoneNumberId: string, token: string, to: string): Promise<boolean>;
}

const DEFAULT_SPEECH_OPS: SpeechOperations = {
  synthesise: (text, spoken) => synthesiseSpeech({ text, spoken }),
  upload: (bytes, mimeType, phoneNumberId, token) =>
    uploadWhatsAppMedia({ phoneNumberId, token, bytes, mimeType }),
  send: (mediaId, phoneNumberId, token, to) =>
    sendWhatsAppAudio({ phoneNumberId, token, to, mediaId }),
};

/**
 * Speak a reply that has already been sent as text.
 *
 * Every failure is swallowed: the customer has their answer, and a missing
 * voice note is a smaller problem than an error message about one. Every
 * failure is now also printed. Nothing about a spoken reply is recorded in the
 * transcript — by design, it is the same words as the text row above it — so
 * without these lines a reply that was never spoken looked exactly like a reply
 * nobody had asked to hear, which is the state this feature was reported in.
 *
 * Parts are sent one at a time and a failed part ends the sequence: three notes
 * arriving out of order would be worse than two in order.
 */
export async function speakReply(params: {
  phoneNumberId: string;
  token: string;
  to: string;
  text: string;
  /**
   * Voice notes this text may become. Omitted is `MAX_SPOKEN_PARTS`, which is
   * what every ordinary answer gets; only an explicit "read it to me" asks for
   * more, because reading out a text somebody chose is not the same as
   * answering a question (see `whatsappReadAloud.ts`).
   */
  maxParts?: number;
  /**
   * The delivery's correlation id, for the lines this prints.
   *
   * Optional, and used for nothing but a log suffix. It is what lets a failed
   * synthesis or an unreadable download be tied to the delivery that asked
   * for it, without the log line naming the person who sent it.
   */
  trace?: string;
  /**
   * Where already-synthesised voice notes are remembered, if anywhere.
   *
   * Omitted means every segment is synthesised and uploaded, which is what this
   * function did before the cache existed and is what it still does in every
   * test that does not ask for one. A cache is an optimisation on a path that
   * already worked; it is never a dependency.
   */
  cache?: SpeechCacheStore | null;
  /**
   * The three operations a voice note is made of, injectable.
   *
   * The same seam `deliverReply` already has, and for the same reason it gives:
   * a suite can drive a cache hit, a cache miss, and a cached id Meta has
   * forgotten, through the real policy, counting what actually happened —
   * without a Meta account, a synthesis bill, or a single assertion about the
   * shape of this file.
   *
   * That is not a luxury here. The branch that matters most is the one where a
   * cached id is refused and the segment is synthesised again, and it is
   * unreachable from a test that cannot make a send fail.
   */
  ops?: Partial<SpeechOperations>;
  /**
   * The sender's chosen cloned voice, when they have a usable one.
   *
   * Omitted or null is the default voice, which is what every existing caller
   * and every existing test passes and what every unlinked sender gets. The
   * caller resolves it, because only the caller can: it needs a database round
   * trip that re-checks consent, and this function must stay free of one.
   */
  voice?: ResolvedVoice | null;
  /**
   * Prerecorded phrases. Omitted is exactly the behaviour before this existed:
   * every segment goes through the cache and synthesis. See `localAudio.ts`.
   */
  local?: LocalSpeechResolver | null;
}): Promise<boolean> {
  const ops: SpeechOperations = { ...DEFAULT_SPEECH_OPS, ...(params.ops ?? {}) };
  const chosenVoice = spokenVoiceOf(params.voice);
  // Wrapped rather than trusted. The parameter's type is an interface, so the
  // store is whatever the caller passed, and a throw from it would come out of
  // a function whose whole contract is that it never costs somebody their
  // answer. The live store already swallows its errors; this makes that true of
  // any store.
  const store = params.cache ? neverThrows(params.cache) : null;
  const segments = speechSegments(params.text, MAX_SPOKEN_CHARS, Math.max(1, params.maxParts ?? MAX_SPOKEN_PARTS));
  if (segments.length === 0) return false;

  let spoken = 0;
  let reused = 0;

  for (const segment of segments) {
    // ── A phrase we hold the recording of ────────────────────────────────
    //
    // A fixed notice has an exact, verified recording on our own disk, so it is
    // neither synthesised nor paid for. A known phrase with no usable recording
    // is *not* handed to the synthesiser: the loop ends and the caller sends the
    // written copy, which is the documented fallback and costs nothing. A
    // resolver that throws is the ordinary path, never a lost answer.
    const local = params.local ? await params.local(segment).catch(() => null) : null;
    if (local?.kind === "text") break;
    if (local?.kind === "audio") {
      const localKey = store
        ? await speechCacheKey({
          phoneNumberId: params.phoneNumberId,
          provider: "prerecorded",
          voice: local.clip,
          model: local.sha256,
          text: segment,
        })
        : null;
      let localId = localKey ? await store!.get(localKey) : null;
      const localCached = localId !== null;
      if (!localId) {
        localId = await ops.upload(local.bytes, local.mimeType, params.phoneNumberId, params.token);
        if (!localId) break;
      }
      let localSent = await ops.send(localId, params.phoneNumberId, params.token, params.to);
      // The same single retry the synthesised path has for a media id Meta forgot.
      if (!localSent && localCached && localKey) {
        await store!.drop(localKey);
        const fresh = await ops.upload(local.bytes, local.mimeType, params.phoneNumberId, params.token);
        if (!fresh) break;
        localId = fresh;
        localSent = await ops.send(localId, params.phoneNumberId, params.token, params.to);
      }
      if (!localSent) break;
      spoken += 1;
      if (localCached) reused += 1;
      if (localKey && !localCached) await store!.put(localKey, localId, new Date(Date.now() + SPEECH_CACHE_TTL_MS));
      continue;
    }

    // ── Has this exact sentence already been said? ─────────────────────
    //
    // The main menu, the twenty language names and every refusal notice are
    // fixed strings that are synthesised again for every sender who hears
    // them. A hit skips the synthesis *and* the upload, so the whole segment
    // costs one Graph call instead of three.
    //
    // The key is computed only for text short enough to be worth a row — see
    // `isCacheableSpeech`. A long answer is almost certainly unique, and
    // hashing it would buy a row that is never hit again.
    const key = store && isCacheableSpeech(segment)
      // Provider, voice and model are all in the key. Without them a sender
      // who chose a cloned voice would be handed the audio the *default* voice
      // produced for the same sentence — the exact failure Phase D's widened
      // key exists to make impossible.
      ? await speechCacheKey({
          phoneNumberId: params.phoneNumberId,
          provider: chosenVoice.provider,
          voice: chosenVoice.voice,
          model: chosenVoice.model,
          instructions: chosenVoice.instructions,
          text: segment,
        })
      : null;

    let mediaId = key ? await store!.get(key) : null;
    const fromCache = mediaId !== null;

    if (!mediaId) {
      const speech = await ops.synthesise(segment, chosenVoice);
      if (!speech.ok) break;

      mediaId = await ops.upload(speech.bytes, speech.mimeType, params.phoneNumberId, params.token);
      if (!mediaId) break;
    }

    let sent = await ops.send(mediaId, params.phoneNumberId, params.token, params.to);

    // ── A cached id Meta no longer recognises ──────────────────────────
    //
    // Meta keeps uploaded media for thirty days and the TTL sits well inside
    // that, but "well inside" is not "never". When a send fails on an id that
    // came from the cache, the row is dropped and the segment takes the
    // ordinary path once. That single retry is the entire cost of a stale
    // entry, and it is why a cache miss and a cache lie both end with the
    // customer hearing their answer.
    //
    // Only for a cached id. Retrying a freshly uploaded one would be retrying
    // a genuine send failure, which is the case where stopping is right.
    if (!sent && fromCache && key) {
      console.log(`[whatsapp-tts] a cached voice note was refused; synthesising again${trace(params.trace)}`);
      await store!.drop(key);

      const speech = await ops.synthesise(segment, chosenVoice);
      if (!speech.ok) break;
      const fresh = await ops.upload(speech.bytes, speech.mimeType, params.phoneNumberId, params.token);
      if (!fresh) break;
      mediaId = fresh;
      sent = await ops.send(mediaId, params.phoneNumberId, params.token, params.to);
    }

    if (!sent) break;
    spoken += 1;
    if (fromCache) reused += 1;

    // Written after the send, never before. A row that promises audio which
    // was never successfully delivered would hand the same broken id to
    // everybody who hears this sentence next.
    if (key && !fromCache) {
      await store!.put(key, mediaId, new Date(Date.now() + SPEECH_CACHE_TTL_MS));
    }
  }

  if (spoken === 0) {
    console.error(`[whatsapp-tts] nothing was spoken; the reply stands as text${trace(params.trace)}`);
    return false;
  }
  // The reuse count is how "is this cache doing anything" is answered, and it
  // is answered here rather than by a column, because a counter in the table
  // would mean a database write on the very path the cache exists to shorten.
  console.log(
    `[whatsapp-tts] spoke a reply in ${spoken}/${segments.length} parts, ${reused} from cache${trace(params.trace)}`,
  );
  return true;
}

// ── Delivering one reply ─────────────────────────────────────────────────────
//
// The decision above and the two ways of sending, joined — with the sending
// handed in rather than reached for. That is the whole reason this function
// exists instead of an `if` in the webhook: a suite can drive a text question,
// a voice question, a failed synthesis and four alternating turns through the
// real policy and count what actually went out, without a Meta account, a
// synthesis bill, or a single assertion about the shape of the source.

export interface ReplyTransport {
  /** Send the words. Returns whether Meta accepted them. */
  sendText(body: string): Promise<boolean>;
  /** Speak the words. Returns whether at least one voice note was delivered. */
  speak(body: string, maxParts?: number): Promise<boolean>;
}

export interface ReplyDelivery {
  /** What was chosen, before anything was attempted. */
  medium: ReplyMedium;
  /** Whether the sender received it. */
  sent: boolean;
  /**
   * Set when audio was chosen, could not be produced, and the minimal notice
   * went out in its place. Logged; never a second copy of the answer.
   */
  spokenFailed: boolean;
}

/**
 * Send one reply, in one medium, exactly once.
 *
 * ── When synthesis fails ────────────────────────────────────────────────────
 *
 * This is the one documented exception to "a voice sender receives no text",
 * and it exists because the alternative is silence. Somebody who asked a
 * question and hears nothing back cannot tell a broken synthesiser from a
 * broken assistant, and for a blind sender that silence is the whole failure.
 *
 * What goes out depends on what could not be spoken, and neither case is ever
 * a second copy of something already delivered:
 *
 *   an answer  - replaced by the short failure sentence the caller passes in.
 *                Emphatically *not* the answer as text: a voice question
 *                answered with a wall of text is the assistant ignoring how it
 *                was asked, and that is the behaviour this whole change
 *                removes. The answer is not lost — the caller has already put
 *                it in the transcript, where the team triaging the thread sees
 *                exactly what the assistant said.
 *
 *   a notice   - written out as itself. It is already one short, translated,
 *                provider-free sentence, and replacing "I couldn't hear that
 *                voice note" with "something went wrong" would tell the sender
 *                less than the thing it replaced.
 */
export async function deliverReply(
  params: {
    body: string;
    kind: string;
    spokenInput: boolean;
    /** Set when the sender asked for audio in writing. See `wantsSpokenReply`. */
    voiceRequested?: boolean;
    /** Voice notes this body may become; omitted is one. Only "read it to me" sets it. */
    spokenParts?: number;
    /** Short, translated, and safe to show. Used only if an *answer* cannot be spoken. */
    failureNotice: string;
    /** The delivery's correlation id, for the one line this prints. */
    trace?: string;
  },
  transport: ReplyTransport,
): Promise<ReplyDelivery> {
  const medium = replyMedium({
    spokenInput: params.spokenInput,
    voiceRequested: params.voiceRequested,
    body: params.body,
  });

  if (medium === "text") {
    return { medium, sent: await transport.sendText(params.body), spokenFailed: false };
  }

  if (await transport.speak(params.body, params.spokenParts)) {
    return { medium, sent: true, spokenFailed: false };
  }

  // A kind, and nothing else. Not the answer, not the transcript, not the
  // number: this repository is public and its CI logs are world-readable.
  console.error(`[whatsapp-tts] a spoken reply could not be delivered: kind=${params.kind}${trace(params.trace)}`);
  const fallback = ANSWER_KINDS.has(params.kind) ? params.failureNotice : params.body;
  const sent = await transport.sendText(fallback);
  return { medium, sent, spokenFailed: true };
}
