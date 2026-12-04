import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  advanceAudiobook,
  ARABIC_VOICES,
  AUDIOBOOK_MUSIC,
  audiobookJob,
  MAX_AUDIOBOOK_CHARS,
  prepareReading,
  READING_LANGUAGES,
  readAudiobookDraft,
  readingLanguage,
  startAudiobook,
  type AudiobookDraft,
  type AudiobookInput,
} from "../../supabase/functions/_shared/whatsappAudiobook.ts";
import {
  AUDIOBOOK_BUTTON_KEYS,
  AUDIOBOOK_STRING_KEYS,
  AUDIOBOOK_TEXT,
  audiobookSay,
} from "../../supabase/functions/_shared/whatsappAudiobookStrings.ts";
import { runAudiobookJob, type AudiobookPorts, type MontageJob } from "../../supabase/functions/_shared/whatsappMediaWorker.ts";
import { audiobookLocally } from "../../supabase/functions/_shared/whatsappProcessor.ts";
import { SUPPORTED_LANGUAGES } from "../../supabase/functions/_shared/whatsappLanguages.ts";
import * as processor from "../../services/media-processor/src/audiobook.mjs";

// An audiobook: two questions, one file or text, one MP3.

const tap = (id: string): AudiobookInput => ({ kind: "tap", id: `abk:${id}` });
const typed = (text: string): AudiobookInput => ({ kind: "text", text });
const pdf: AudiobookInput = { kind: "media", media: { id: "m1", kind: "document", mimeType: "application/pdf", filename: "book.pdf" } };
const step = (draft: AudiobookDraft, input: AudiobookInput, language = draft.language) =>
  advanceAudiobook(draft, input, language)!;

describe("the questions", () => {
  it("asks an Arabic sender for a voice, then music, then the file", () => {
    const voice = startAudiobook("ar").draft!;
    expect(voice.stage).toBe("voice");
    const music = step(voice, tap("voice:clartts")).draft!;
    const file = step(music, tap("music:calm")).draft!;
    expect(file.stage).toBe("file");
    expect(step(file, pdf)).toEqual({
      draft: null,
      queue: { voice: "clartts", music: "calm", source: { mediaId: "m1", mime: "application/pdf", filename: "book.pdf" } },
    });
  });

  it("has no voice to ask anybody else about", () => {
    expect(startAudiobook("en").draft?.stage).toBe("music");
    expect(startAudiobook("fr").draft?.stage).toBe("music");
  });

  it("keeps a file sent early and uses it after the answers", () => {
    const early = step(startAudiobook("ar").draft!, pdf);
    expect(early.queue).toBeUndefined();
    expect(early.draft?.source?.mediaId).toBe("m1");
    const done = step(step(early.draft!, tap("voice:kareem")).draft!, tap("music:none"));
    expect(done.queue?.source?.mediaId).toBe("m1");
    expect(done.draft).toBeNull();
  });

  it("reads typed text at the last step, and answers a typed choice before it", () => {
    const music = step(startAudiobook("ar").draft!, typed("الراوي")).draft!;
    expect(music.voice).toBe("clartts");
    const file = step(music, typed("بلا موسيقى")).draft!;
    expect(step(file, typed("كان يا ما كان في قديم الزمان")).queue).toMatchObject({ text: "كان يا ما كان في قديم الزمان" });
  });

  it("leaves other messages to the rest of the assistant", () => {
    const voice = startAudiobook("ar").draft!;
    expect(advanceAudiobook(voice, typed("ما أخبار اليوم؟"), "ar")).toBeNull();
    expect(advanceAudiobook(voice, typed("#"), "ar")).toBeNull();
    expect(advanceAudiobook({ stage: "file", language: "ar" }, { kind: "media", media: { id: "a", kind: "audio" } }, "ar")).toBeNull();
    expect(advanceAudiobook(voice, { kind: "tap", id: "mtg:go" }, "ar")).toBeNull();
  });

  it("says what it needs when handed a picture, and can be cancelled", () => {
    const file: AudiobookDraft = { stage: "file", language: "en" };
    const photo = step(file, { kind: "media", media: { id: "p", kind: "image", mimeType: "image/jpeg" } });
    expect(photo.draft?.stage).toBe("file");
    expect(photo.message?.text).toContain(audiobookSay("wrongFile", "en"));
    expect(step(file, tap("cancel"))).toEqual({ draft: null, note: audiobookSay("cancelled", "en") });
  });

  it("answers an old button with where the draft really is", () => {
    expect(step({ stage: "file", language: "en" }, tap("voice:kareem")).draft?.stage).toBe("file");
  });

  it("forgets a draft after thirty minutes or when it is another feature's", () => {
    const pending = { operation: "audiobook", startedAt: new Date(0).toISOString(), context: { stage: "file", language: "ar" } };
    expect(readAudiobookDraft(pending, 60_000)?.stage).toBe("file");
    expect(readAudiobookDraft(pending, 31 * 60_000)).toBeNull();
    expect(readAudiobookDraft({ ...pending, operation: "montage" }, 60_000)).toBeNull();
    expect(readAudiobookDraft({ ...pending, context: { stage: "nowhere" } }, 60_000)).toBeNull();
  });

  it("queues as a montage, told apart by its options", () => {
    expect(audiobookJob({ voice: "kareem", music: "none", text: "نص" })).toEqual({
      operation: "montage", target: "mp3", source_media_id: "text",
      options: { audiobook: true, voice: "kareem", music: "none", text: "نص" },
    });
    expect(audiobookJob({ voice: "clartts", music: "calm", source: { mediaId: "m1", filename: "a.docx" } }))
      .toMatchObject({ source_media_id: "m1", options: { audiobook: true, filename: "a.docx" } });
  });
});

describe("making the words ready", () => {
  const ready = (input: Partial<Parameters<typeof prepareReading>[0]>) => prepareReading({ language: "ar", ...input });

  it("reads a text file in the language it is written in", async () => {
    const made = await ready({
      bytes: new TextEncoder().encode("The quick brown fox is in the garden with all of the others."),
      mimeType: "text/plain", voice: "clartts", music: "calm",
    });
    expect(made).toMatchObject({ ok: true, query: { language: "en", voice: "", music: "calm" } });
  });

  it("names the second voice only for Arabic, and refuses an unknown music", async () => {
    await expect(ready({ text: "مرحبا بكم في هذه القصة", voice: "clartts", music: "loud" }))
      .resolves.toMatchObject({ query: { language: "ar", voice: "clartts", music: "none" } });
  });

  it.each([
    ["en", "ar", "Hello", "en"],
    ["ar", "ar", "123 456", "ar"],
    ["fa", "ar", "سلام", "fa"],
    ["ar", "en", "Привет, как дела", "ru"],
    ["ar", "en", "안녕하세요 여러분", "ko"],
    ["ar", "en", "आपका स्वागत है", "hi"],
  ])("with %s as its own language, reads the sample in the right one", (own, _other, text, expected) => {
    expect(readingLanguage(text, own)).toBe(expected);
  });

  it("has no voice for Chinese or Japanese", async () => {
    expect(readingLanguage("欢迎来到我们的网站", "ar")).toBeNull();
    await expect(ready({ text: "こんにちは、元気ですか" })).resolves.toEqual({ ok: false, code: "wrong_language" });
  });

  it("refuses what is empty, too long or not a document", async () => {
    await expect(ready({ text: "   " })).resolves.toEqual({ ok: false, code: "empty" });
    await expect(ready({ text: "***" })).resolves.toEqual({ ok: false, code: "empty" });
    await expect(ready({ text: "ك".repeat(MAX_AUDIOBOOK_CHARS + 1) })).resolves.toEqual({ ok: false, code: "too_long" });
    await expect(ready({ bytes: new Uint8Array([1, 2]), mimeType: "application/zip", filename: "a.zip" }))
      .resolves.toEqual({ ok: false, code: "wrong_file" });
    await expect(ready({
      bytes: new Uint8Array([1]), mimeType: "application/pdf",
      readPdf: async () => ({ ok: false, reason: "encrypted_pdf" }) as never,
    })).resolves.toMatchObject({ ok: false });
  });

  it("keeps its limit, voices and music in step with the service", () => {
    expect(MAX_AUDIOBOOK_CHARS).toBe(processor.MAX_AUDIOBOOK_CHARS);
    expect([...AUDIOBOOK_MUSIC]).toEqual(processor.MUSIC_CHOICES);
    const lock = JSON.parse(readFileSync("services/local-tts/voices.json", "utf8"));
    expect([...READING_LANGUAGES].sort()).toEqual(Object.keys(lock.voices).sort());
    // The natural voice is another service's (natural-voice.test.ts).
    expect(Object.keys(lock.extra)).toEqual(ARABIC_VOICES.filter((v) => v !== "kareem" && v !== "natural"));
  });
});

describe("the queued reading", () => {
  const job: MontageJob = { id: "j", target: "mp3", source_media_id: "m1", options: { audiobook: true }, attempts: 1 };
  const reading = { ok: true as const, text: "نص", query: { language: "ar", voice: "", music: "none" as const } };
  const ports = (over: Partial<AudiobookPorts> = {}): AudiobookPorts => ({
    read: vi.fn(async () => reading),
    render: vi.fn(async () => ({ ok: false, code: "job", jobId: "a".repeat(32) })),
    collect: vi.fn(async () => ({ ok: true, bytes: new Uint8Array([1]), mime: "audio/mpeg" })),
    hold: vi.fn(async () => {}),
    deliver: vi.fn(async () => ({ outcome: "delivered_audio", ms: 1 }) as never),
    finish: vi.fn(async () => {}),
    notify: vi.fn(async () => {}),
    ...over,
  });

  it("holds the job while the service works", async () => {
    const used = ports();
    await expect(runAudiobookJob(job, used)).resolves.toBe("queued");
    expect(used.hold).toHaveBeenCalledWith("a".repeat(32), true);
    expect(used.finish).not.toHaveBeenCalled();
  });

  it("collects a finished one without reading the file again", async () => {
    const used = ports();
    await expect(runAudiobookJob({ ...job, options: { audiobook: true, processor_job: "b".repeat(32) } }, used)).resolves.toBe("done");
    expect(used.read).not.toHaveBeenCalled();
    expect(used.deliver).toHaveBeenCalledWith(new Uint8Array([1]), "audio/mpeg", "visionex-audiobook.mp3");
    expect(used.notify).not.toHaveBeenCalled();
  });

  it.each([
    ["scanned", "scanned"], ["too_long", "too_long"], ["wrong_language", "wrong_language"], ["unreadable", "failed"],
  ])("tells the sender once about %s, and does not try again", async (code, kind) => {
    const used = ports({ read: async () => ({ ok: false, code: code as never }) });
    await expect(runAudiobookJob(job, used)).resolves.toBe("failed");
    expect(used.notify).toHaveBeenCalledWith(kind);
  });

  it("tries again when the voices are restarting or the download fails", async () => {
    for (const over of [
      { render: async () => ({ ok: false, code: "tts_unavailable" }) },
      { read: async () => { throw new Error("download_failed"); } },
    ] as Array<Partial<AudiobookPorts>>) {
      const used = ports(over);
      await expect(runAudiobookJob(job, used)).resolves.toBe("queued");
      expect(used.notify).not.toHaveBeenCalled();
    }
  });

  it("asks the service with the language, the voice and the music, and the text as the body", async () => {
    let seen: { url: string; body: string } | null = null;
    const made = await audiobookLocally({
      text: "مرحبا",
      query: { language: "ar", voice: "clartts", music: "calm" },
      config: { url: "http://p", token: "t" },
      fetchImpl: (async (url: string, init: { body: ArrayBuffer }) => {
        seen = { url, body: new TextDecoder().decode(init.body) };
        return new Response(JSON.stringify({ job: "c".repeat(32) }), { status: 202 });
      }) as unknown as typeof fetch,
    });
    expect(made).toEqual({ ok: false, code: "job", jobId: "c".repeat(32) });
    expect(seen).toEqual({ url: "http://p/audiobook?language=ar&music=calm&voice=clartts", body: "مرحبا" });
  });
});

describe("the words", () => {
  it("has every sentence in all twenty languages, with the limit where it is named", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const column = AUDIOBOOK_TEXT[language];
      expect(column, language).toHaveLength(AUDIOBOOK_STRING_KEYS.length);
      for (const sentence of column) expect(sentence.trim(), language).not.toBe("");
      expect(audiobookSay("tooLong", language), language).toContain("{limit}");
      expect(audiobookSay("limit", language), language).toContain("{limit}");
    }
  });

  it("fits Meta's button titles in every language", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      for (const key of AUDIOBOOK_BUTTON_KEYS) {
        expect(audiobookSay(key, language).length, `${language} ${key}`).toBeLessThanOrEqual(20);
      }
    }
  });
});

describe("in the webhook", () => {
  const hook = readFileSync("supabase/functions/whatsapp-webhook/index.ts", "utf8");

  it("answers the open audiobook before the attachment branches", () => {
    expect(hook.indexOf("advanceAudiobook(draft, input, answerLanguage)"))
      .toBeLessThan(hook.indexOf("// ── Converting it, which costs nothing"));
  });

  it("shares the montage's daily count and runs before the montage branch of the queue", () => {
    const play = hook.slice(hook.indexOf("const playAudiobookStep"), hook.indexOf("const playMontageStep"));
    expect(play).toContain("MONTAGE_DAILY_LIMIT");
    expect(play).toContain('.eq("operation", "montage")');
    expect(hook.indexOf("job.options?.audiobook === true")).toBeLessThan(hook.indexOf("await runMontageJob("));
  });

  it("logs no word of a text", () => {
    const logs = hook.match(/log\("[^\n]*audiobook[^\n]*/g) ?? [];
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) expect(line).not.toMatch(/\.text\b|questionText/);
  });
});
