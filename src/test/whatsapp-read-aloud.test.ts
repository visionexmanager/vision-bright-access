// "Now read it to me": a written answer, then a request to hear it.
//
// ── What went wrong, from the logs of 2026-12-01 ────────────────────────────
//
// A sender asked for a children's story and got it as text (1,702 characters).
// Over the next six minutes they asked, in eight messages, to hear it. Every one
// failed in a different way, and the log shows why:
//
//   «تمام حولها الى صوت حتى نمنتجها مع موسيقى»
//        read as a PRODUCT question («منتج» inside «نمنتجها», "so we can make a
//        montage of it") — answered "send a photo of the product or barcode".
//   «حول القصة المكتوبة الى صصوت» / «انت حولها الى صوت»
//        no handler: the language model answered, and it has no speech tool, so
//        it said it could not make audio.
//   «اريد تحويل نص الى صوت»
//        parsed as "find an audio recording called «تحويل نص»" and a stranger's
//        clip from Wikimedia was delivered — the "audio" that was not the story.
//   «هل ارسل لك النص»
//        read as "read the text in a photo" («النص» inside a sentence) —
//        answered "send the photo and I'll read it".
//
// The fix has one cause and three symptoms: there was no way to say "read that"
// (so it fell to parsers that matched one word), and two of those parsers
// matched a word inside another word. Everything here replays those messages
// against the real parsers, the real delivery policy and the real speech
// pipeline, counting what would have gone out.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseAssetRequest } from "../../supabase/functions/_shared/whatsappImageRequest.ts";
import { SUPPORTED_LANGUAGES } from "../../supabase/functions/_shared/whatsappLanguages.ts";
import {
  exceedsReadAloud,
  isAwaitingTextToRead,
  parseReadAloud,
  pickAnswerToRead,
  READ_ALOUD_ASK_WINDOW_MS,
  READ_ALOUD_CAPABILITY_DIRECTIVE,
  READ_ALOUD_INLINE_MAX_CHARS,
  READ_ALOUD_PARTS,
  readAloudNotices,
  readAloudPrompts,
  textAfterPrompt,
} from "../../supabase/functions/_shared/whatsappReadAloud.ts";
import { say } from "../../supabase/functions/_shared/whatsappStrings.ts";
import { parseVisionMode } from "../../supabase/functions/_shared/whatsappVisionModes.ts";
import {
  deliverReply,
  MAX_SPOKEN_CHARS,
  speakReply,
  speechSegments,
  wantsSpokenReply,
} from "../../supabase/functions/_shared/whatsappVoiceReply.ts";
import type { SpeechOperations } from "../../supabase/functions/_shared/whatsappVoiceReply.ts";

const webhook = readFileSync("supabase/functions/whatsapp-webhook/index.ts", "utf8");

/** A story the length of the one that failed: two sentences, repeated to ~1.7k characters. */
const STORY = Array.from(
  { length: 17 },
  (_, i) => `كان يا ما كان طفل اسمه جادو يلعب مع القطة روزا في الحديقة رقم ${i + 1}، وكانت الشمس دافئة والعصافير تغني.`,
).join(" ");

describe("the story the owner was sent", () => {
  it("is long enough to be the failing case: more than one ordinary voice note", () => {
    expect(STORY.length).toBeGreaterThan(MAX_SPOKEN_CHARS);
    expect(STORY.length).toBeLessThan(READ_ALOUD_INLINE_MAX_CHARS);
  });
});

// ── 1: the owner's own messages, replayed ───────────────────────────────────

describe("every message the owner sent while trying to hear the story", () => {
  const POINTING_BACK = [
    "تمام حولها الى صوت حتى نمنتجها مع موسيقى",
    "حول القصة المكتوبة الى صصوت",
    "انت حولها الى صوت",
  ];

  it.each(POINTING_BACK)("«%s» means: read my last answer", (message) => {
    expect(parseReadAloud(message)).toEqual({ kind: "previous" });
  });

  it("«اريد تحويل نص الى صوت» means: speech wanted, text not sent yet", () => {
    expect(parseReadAloud("اريد  تحويل نص الى صوت")).toEqual({ kind: "ask" });
  });

  it("is no longer read as a product, a photo to read, or a recording to find", () => {
    expect(parseVisionMode("تمام حولها الى صوت حتى نمنتجها مع موسيقى")).toBeNull();
    expect(parseVisionMode("هل ارسسل لك النص")).toBeNull();
    expect(parseAssetRequest("اريد  تحويل نص الى صوت")).toBeNull();
  });
});

// ── 2: the same request in the other phrasings people use ───────────────────

describe("asking to hear the previous answer", () => {
  const ARABIC = [
    "اقرأها",
    "اقرأها لي",
    "اقراها",
    "اقرأ القصة",
    "اقرأ لي القصة",
    "اسمعني القصة",
    "اسمعني اياها",
    "ابعتها صوت",
    "ارسلها بصوت",
    "حولها الى صوت",
    "حوّلها إلى صوت",
    "حوله الى صوت",
    "حول الرد الى صوت",
    "اريد نسخة صوتية",
    "اريد سماعها",
    "خلها صوتية",
  ];
  const ENGLISH = [
    "read it aloud",
    "read it out loud",
    "please read it to me",
    "read that to me",
    "read the story",
    "make it a voice note",
    "turn it into audio",
    "convert the story to audio",
    "send it as a voice note",
    "the audio version",
    "I want to hear it",
  ];

  it.each(ARABIC)("Arabic «%s»", (message) => {
    expect(parseReadAloud(message)).toEqual({ kind: "previous" });
  });

  it.each(ENGLISH)("English “%s”", (message) => {
    expect(parseReadAloud(message)).toEqual({ kind: "previous" });
  });

  it("recognises the text that came with the request", () => {
    expect(parseReadAloud("اقرأ: كان يا ما كان")).toEqual({ kind: "inline", text: "كان يا ما كان" });
    expect(parseReadAloud("read aloud: once upon a time")).toEqual({ kind: "inline", text: "once upon a time" });
    expect(parseReadAloud("read this text aloud: hello there")).toEqual({ kind: "inline", text: "hello there" });
  });

  it("asks for the text when there is nothing to point at", () => {
    for (const message of ["حول النص الى صوت", "تحويل نص الى كلام", "text to speech", "convert text to audio", "I need tts"]) {
      expect(parseReadAloud(message)).toEqual({ kind: "ask" });
    }
  });
});

describe("what is not a request to hear an answer", () => {
  const NOT_ONE = [
    // A fault report, not a medium choice — `wantsSpokenReply` leaves it alone for the same reason.
    "ما في صوت في التطبيق",
    "الصوت لا يعمل",
    "the app has no sound",
    // A NEW request in the other medium belongs to `wantsSpokenReply`: there is a story to write first.
    "اكتب لي قصة وارسلها صوتية",
    "write me a story and send it as audio",
    // A photo to read is the camera flow's, not this one.
    "اقرأ",
    "read the label",
    "ما هو النص",
    "هل ارسسل لك النص",
    "عندي نص",
    "hello",
    "",
  ];
  it.each(NOT_ONE)("«%s»", (message) => {
    expect(parseReadAloud(message)).toBeNull();
  });

  it("never reads a long message as a command", () => {
    expect(parseReadAloud(`${"قصة طويلة ".repeat(40)} حولها الى صوت`)).toBeNull();
  });

  it("leaves a new request for audio to the existing rule", () => {
    expect(wantsSpokenReply("ابعتلي نشرة صوتية")).toBe(true);
    expect(parseReadAloud("ابعتلي نشرة صوتية")).toBeNull();
  });
});

// ── 3: the two parsers that matched a word inside another word ──────────────

describe("Arabic words are matched as words, not as substrings", () => {
  it("«منتج» inside «نمنتجها» is not a product question", () => {
    expect(parseVisionMode("حتى نمنتجها مع موسيقى")).toBeNull();
    expect(parseVisionMode("سنمنتج الفيديو")).toBeNull();
  });

  it("a real product question is still one, with or without the article or a prefix", () => {
    for (const message of ["ما هذا المنتج؟", "منتج", "ما هو المنتج", "شو الباركود", "اقرأ المكونات", "وش تاريخ الصلاحية"]) {
      expect(parseVisionMode(message)?.mode, message).toBe("product");
    }
  });

  it("«النص» inside a sentence is not a request to read a photo; on its own it still is", () => {
    expect(parseVisionMode("هل ارسل لك النص")).toBeNull();
    expect(parseVisionMode("عندي النص جاهز")).toBeNull();
    expect(parseVisionMode("النص")?.mode).toBe("read_text");
    expect(parseVisionMode("ما هو النص؟")?.mode).toBe("read_text");
    expect(parseVisionMode("اقرأ هذا")?.mode).toBe("read_text");
  });

  it("«جد» and «وصف» inside other words do not arm the camera modes", () => {
    // Same trap, found while reading the same logs: a recipe request asked for a
    // photo to describe, and «جديد» / «جدول» / «جدا» asked what to look for.
    for (const message of ["اريد وصفة كيك", "هل عندكم عرض جديد", "جدول الرحلات", "الأسعار جيدة جدا", "مين جدك"]) {
      expect(parseVisionMode(message), message).toBeNull();
    }
    // The real commands survive, with and without a pronoun.
    expect(parseVisionMode("جد لي القلم")?.mode).toBe("find_object");
    expect(parseVisionMode("وين المفاتيح")?.mode).toBe("find_object");
    expect(parseVisionMode("وصفلي الصورة")?.mode).toBe("describe");
    expect(parseVisionMode("صف لي هذه الصورة")?.mode).toBe("describe");
    expect(parseVisionMode("وصف")?.mode).toBe("describe");
    expect(parseVisionMode("شو في الصورة")?.mode).toBe("describe");
  });

  it("a request to convert text to speech is not a search for a recording", () => {
    for (const message of ["اريد تحويل نص الى صوت", "text to speech", "convert text to audio"]) {
      expect(parseAssetRequest(message), message).toBeNull();
    }
    // An actual recording request is untouched.
    expect(parseAssetRequest("ارسل لي تسجيل صوت المطر")?.kind).toBe("audio");
    expect(parseAssetRequest("send me an audio recording of rain")?.kind).toBe("audio");
  });
});

// ── 4: which answer is "it" ─────────────────────────────────────────────────

describe("which earlier answer a sender means", () => {
  const row = (body: string, kind: string | null = "reply") => ({ direction: "outbound", kind, body });
  const notices = readAloudNotices();

  it("is the newest answer", () => {
    expect(pickAnswerToRead([row(STORY), row("جواب أقدم يكفي طوله ليكون جوابا حقيقيا عن سؤال سابق ".repeat(3))], notices)).toBe(STORY);
  });

  it("looks past the short prompts that came after the story, as in the owner's thread", () => {
    const rows = [
      row("أرسل الصورة وسأقرأ ما فيها."),
      row("أرسل صورة المنتج أو الباركود."),
      row(STORY),
    ];
    expect(pickAnswerToRead(rows, notices)).toBe(STORY);
  });

  it("falls back to a short answer when it is the only one", () => {
    expect(pickAnswerToRead([row("نعم")], notices)).toBe("نعم");
  });

  it("never picks its own notices, in any language", () => {
    const rows = [
      row(say("readAloudAsk", "ar")),
      row(say("readAloudNothing", "fr")),
      row(say("readAloudFailed", "ja")),
      row(say("readAloudCut", "ru")),
    ];
    expect(pickAnswerToRead(rows, notices)).toBeNull();
  });

  it("ignores rows that are not answers, and answers with nothing speakable", () => {
    expect(pickAnswerToRead([row(STORY, "welcome"), { direction: "inbound", kind: null, body: STORY }], notices)).toBeNull();
    expect(pickAnswerToRead([row("https://example.com/x")], notices)).toBeNull();
    expect(pickAnswerToRead([], notices)).toBeNull();
  });
});

// ── 5: delivery — the story is actually spoken, whole ───────────────────────

describe("reading the story out", () => {
  function fakeOps() {
    const notes: string[] = [];
    const ops: SpeechOperations = {
      synthesise: async (text) => {
        notes.push(text);
        return { ok: true, bytes: new Uint8Array([1, 2, 3]), mimeType: "audio/ogg" };
      },
      upload: async () => "media-1",
      send: async () => true,
    };
    return { notes, ops };
  }

  it("an ordinary answer is still ONE voice note, cut at 900 characters", async () => {
    const { notes, ops } = fakeOps();
    await speakReply({ phoneNumberId: "1", token: "t", to: "2", text: STORY, ops });
    expect(notes).toHaveLength(1);
    expect(notes[0].length).toBeLessThanOrEqual(MAX_SPOKEN_CHARS);
  });

  it("a read-aloud is as many notes as the story needs, up to the cap, and none is cut mid-sentence", async () => {
    const { notes, ops } = fakeOps();
    const spoken = await speakReply({ phoneNumberId: "1", token: "t", to: "2", text: STORY, maxParts: READ_ALOUD_PARTS, ops });
    expect(spoken).toBe(true);
    expect(notes.length).toBeGreaterThan(1);
    expect(notes.length).toBeLessThanOrEqual(READ_ALOUD_PARTS);
    for (const note of notes) {
      expect(note.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARS);
      expect(/[.!?؟…،]$/.test(note) || note === notes[notes.length - 1]).toBe(true);
    }
    // Nothing of the story is lost between the notes.
    expect(notes.join(" ").replace(/\s+/g, " ")).toBe(STORY.replace(/\s+/g, " "));
  });

  it("knows when a text is longer than a read-aloud can carry, and says nothing when it is not", () => {
    expect(exceedsReadAloud(STORY)).toBe(false);
    expect(exceedsReadAloud(`${STORY} ${STORY} ${STORY}`)).toBe(true);
    expect(exceedsReadAloud("")).toBe(false);
    expect(speechSegments(STORY, MAX_SPOKEN_CHARS, READ_ALOUD_PARTS).length).toBeLessThanOrEqual(READ_ALOUD_PARTS);
  });

  it("a typed «read it» is delivered as voice through the real policy, with the notes allowed", async () => {
    const calls: Array<{ kind: "text" | "voice"; parts?: number }> = [];
    const delivery = await deliverReply(
      {
        body: STORY,
        kind: "reply",
        spokenInput: false,
        voiceRequested: true,
        spokenParts: READ_ALOUD_PARTS,
        failureNotice: say("readAloudFailed", "ar"),
      },
      {
        sendText: async () => {
          calls.push({ kind: "text" });
          return true;
        },
        speak: async (_body, parts) => {
          calls.push({ kind: "voice", parts });
          return true;
        },
      },
    );
    expect(delivery).toEqual({ medium: "voice", sent: true, spokenFailed: false });
    expect(calls).toEqual([{ kind: "voice", parts: READ_ALOUD_PARTS }]);
  });

  it("when no audio can be made the sender is told so in a sentence, not given the story twice or silence", async () => {
    const sent: string[] = [];
    const delivery = await deliverReply(
      {
        body: STORY,
        kind: "reply",
        spokenInput: false,
        voiceRequested: true,
        spokenParts: READ_ALOUD_PARTS,
        failureNotice: say("readAloudFailed", "ar"),
      },
      {
        sendText: async (text) => {
          sent.push(text);
          return true;
        },
        speak: async () => false,
      },
    );
    expect(delivery.spokenFailed).toBe(true);
    expect(sent).toEqual([say("readAloudFailed", "ar")]);
  });

  it("an ordinary reply with no read-aloud asks for no extra notes", async () => {
    let asked: number | undefined = -1;
    await deliverReply(
      { body: "نعم", kind: "reply", spokenInput: true, failureNotice: "x" },
      { sendText: async () => true, speak: async (_b, parts) => { asked = parts; return true; } },
    );
    expect(asked).toBeUndefined();
  });
});

// ── 6: «send me the text» then the text ─────────────────────────────────────

describe("after the assistant asks for the text", () => {
  const now = Date.parse("2026-12-01T03:00:00Z");
  const prompt = say("readAloudAsk", "ar");

  it("the next message is the text to read, in any language the prompt went out in", () => {
    const fresh = new Date(now - 30_000).toISOString();
    for (const language of SUPPORTED_LANGUAGES) {
      expect(isAwaitingTextToRead({ body: say("readAloudAsk", language), created_at: fresh }, readAloudPrompts(), now), language).toBe(true);
    }
  });

  it("only while the prompt is fresh", () => {
    const stale = new Date(now - READ_ALOUD_ASK_WINDOW_MS - 1_000).toISOString();
    expect(isAwaitingTextToRead({ body: prompt, created_at: stale }, readAloudPrompts(), now)).toBe(false);
  });

  it("only when the last thing sent was that prompt", () => {
    const fresh = new Date(now - 30_000).toISOString();
    expect(isAwaitingTextToRead({ body: STORY, created_at: fresh }, readAloudPrompts(), now)).toBe(false);
    expect(isAwaitingTextToRead({ body: say("readAloudNothing", "ar"), created_at: fresh }, readAloudPrompts(), now)).toBe(false);
    expect(isAwaitingTextToRead(null, readAloudPrompts(), now)).toBe(false);
    expect(isAwaitingTextToRead({ body: prompt, created_at: null }, readAloudPrompts(), now)).toBe(false);
  });

  it("accepts text up to the ceiling and nothing shorter than a word or longer than the notes", () => {
    expect(textAfterPrompt("مرحبا بك")).toBe("مرحبا بك");
    expect(textAfterPrompt("a")).toBeNull();
    expect(textAfterPrompt(null)).toBeNull();
    expect(textAfterPrompt("x".repeat(READ_ALOUD_INLINE_MAX_CHARS + 1))).toBeNull();
  });
});

// ── 7: every sentence exists in every language ──────────────────────────────

describe("the sentences this feature sends", () => {
  const KEYS = ["readAloudNothing", "readAloudAsk", "readAloudFailed", "readAloudCut"] as const;

  it("exist in all twenty languages, finished, and distinct from each other", () => {
    expect(SUPPORTED_LANGUAGES).toHaveLength(20);
    for (const language of SUPPORTED_LANGUAGES) {
      const seen = new Set<string>();
      for (const key of KEYS) {
        const text = say(key, language);
        expect(text.trim().length, `${key}/${language}`).toBeGreaterThan(8);
        expect(text, `${key}/${language}`).not.toMatch(/\{[a-z]+\}/i);
        seen.add(text);
      }
      expect(seen.size, language).toBe(KEYS.length);
    }
  });

  it("name a trigger the parser actually understands", () => {
    // The prompt promises «اقرأها» and “read it aloud”; the instruction to the model says the same.
    expect(parseReadAloud("اقرأها")).not.toBeNull();
    expect(parseReadAloud("read it aloud")).not.toBeNull();
    expect(say("readAloudAsk", "ar")).toContain("اقرأها");
    expect(say("readAloudAsk", "en")).toContain("read it aloud");
    expect(say("readAloudNothing", "en")).toContain("read aloud:");
    expect(parseReadAloud("read aloud: hello")).toEqual({ kind: "inline", text: "hello" });
    expect(READ_ALOUD_CAPABILITY_DIRECTIVE).toMatch(/CAN turn any written answer into a voice note/);
    expect(READ_ALOUD_CAPABILITY_DIRECTIVE).toMatch(/Never say that you cannot make or send audio/);
  });
});

// ── 8: the webhook is wired, in the right place ─────────────────────────────

describe("the webhook is wired to it", () => {
  it("runs before the parsers that used to eat these messages", () => {
    const readAloud = webhook.indexOf("const readRequest = parseReadAloud(questionText);");
    expect(readAloud).toBeGreaterThan(0);
    for (const later of [
      "parseVisionMode(questionText)",
      "parseMediaRequest(questionText)",
      "parseAssetRequest(questionText)",
      "const asked = await askAssistant(",
    ]) {
      const at = webhook.indexOf(later);
      expect(at, later).toBeGreaterThan(readAloud);
    }
  });

  it("speaks through the same delivery path, never around it", () => {
    expect(webhook).toContain("readAloud = true;");
    expect(webhook).toContain("spokenParts = READ_ALOUD_PARTS;");
    expect(webhook).toContain("voiceRequested: voiceRequested || readAloud,");
    expect(webhook).toContain("failureNotice: failureNoticeText ?? say(\"failed\", answerLanguage),");
    expect(webhook).toContain("text, maxParts: spokenParts, trace: correlationId");
    // One synthesis path: the read-aloud makes no provider call of its own.
    const block = webhook.slice(webhook.indexOf("// ── \"Read it to me\""), webhook.indexOf("// ── Your account, and the orders on it"));
    expect(block).not.toMatch(/synthesiseSpeech|fetch\(|Deno\.env/);
    expect(block).toContain("await reply(text, \"reply\");");
  });

  it("never logs what was read, only that it was", () => {
    const block = webhook.slice(webhook.indexOf("// ── \"Read it to me\""), webhook.indexOf("// ── Your account, and the orders on it"));
    const logs = block.match(/log\("read_aloud", \{[^}]*\}\)/g) ?? [];
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) expect(line).not.toMatch(/\btext\b(?!\.length)|questionText|incoming/);
  });

  it("stands down for a human-handled conversation and for taps", () => {
    expect(webhook).toContain("if (!humanOwnsThis && (!incoming.media || spokenInput) && !incoming.selection) {");
  });

  it("tells the model it can read aloud, so a missed phrasing is not answered with a refusal", () => {
    expect(webhook).toContain("READ_ALOUD_CAPABILITY_DIRECTIVE,");
  });
});
