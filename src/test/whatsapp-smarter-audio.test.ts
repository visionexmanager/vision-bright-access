import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  parseAudioChange,
  parseReadAloud,
  readingChoices,
} from "../../supabase/functions/_shared/whatsappReadAloudParse.ts";
import { readAloudNotices } from "../../supabase/functions/_shared/whatsappReadAloud.ts";
import { advanceAudiobook, startReadingOf } from "../../supabase/functions/_shared/whatsappAudiobook.ts";
import { audiobookSay } from "../../supabase/functions/_shared/whatsappAudiobookStrings.ts";
import { advanceMontage, type MontageDraft } from "../../supabase/functions/_shared/whatsappMontage.ts";
import { runEngine } from "../../supabase/functions/_shared/whatsappEngine.ts";
import { readSession } from "../../supabase/functions/_shared/whatsappSession.ts";

// Ordinary phrasings the assistant used to miss, and their close relatives.

const open = (text: string) =>
  runEngine({ text, kind: "text" }, readSession(null), {
    language: "ar",
    nowMs: Date.now(),
    timeoutMs: 60_000,
    available: [],
    disabled: [],
    isNewConversation: false,
    configVerified: true,
  });

describe("naming a studio opens it", () => {
  it.each([
    ["مونتاج", "listen.montage"],
    ["رواية صوتية", "listen.audiobook"],
  ])("«%s» is delegated to %s from outside any menu", (words, node) => {
    const outcome = open(words);
    expect(outcome.kind).toBe("delegate");
    expect(outcome.kind === "delegate" && outcome.node.id).toBe(node);
  });

  it("leaves other named features to their own parsers", () => {
    expect(open("راديو").kind).toBe("passthrough");
  });
});

describe("what is said about a reading", () => {
  it.each([
    ["ضيف عليها موسيقى", { changes: "music" }],
    ["حط موسيقى هادية", { changes: "music", music: "calm" }],
    ["أضف لها موسيقى حزينة", { changes: "music", music: "emotional" }],
    ["بدون موسيقى", { changes: "music", music: "none" }],
    ["add music to it", { changes: "music" }],
    ["غيّر الصوت", { changes: "voice" }],
    ["بصوت الراوي", { changes: "voice", voice: "clartts" }],
  ])("«%s» is a change", (words, change) => {
    expect(parseAudioChange(words)).toEqual(change);
  });

  it.each([
    "بدي أسمع موسيقى",
    "موسيقى",
    "شو رأيك نضيف موسيقى على الفيديو يلي عملناه امبارح",
    "اكتب لي قصة عن الموسيقى",
    "بدون صوت المطر",
  ])("«%s» is not", (words) => {
    expect(parseAudioChange(words)).toBeNull();
  });

  it("reads the voice and the music out of the request itself", () => {
    expect(parseReadAloud("حولها الى صوت")).toEqual({ kind: "previous" });
    expect(parseReadAloud("اعمل منها رواية صوتية")).toEqual({ kind: "previous" });
    expect(readingChoices("حولها الى صوت بصوت الراوي مع موسيقى هادية")).toEqual({ voice: "clartts", music: "calm" });
    expect(readingChoices("حولها الى صوت")).toEqual({});
  });
});

describe("reading an earlier answer in the studio", () => {
  const story = { text: "كانت المدينة نائمة." };

  it("asks the voice, then the music, then queues the answer itself", () => {
    const first = startReadingOf("ar", story, "ar", {});
    expect(first.draft?.stage).toBe("voice");
    const second = advanceAudiobook(first.draft!, { kind: "text", text: "الراوي" }, "ar")!;
    expect(second.draft?.stage).toBe("music");
    const done = advanceAudiobook(second.draft!, { kind: "text", text: "هادية" }, "ar")!;
    expect(done.queue).toEqual({ voice: "clartts", music: "calm", text: story.text });
  });

  it("asks nothing that was already said", () => {
    expect(startReadingOf("ar", story, "ar", { voice: "kareem", music: "none" }).queue).toBeTruthy();
    const musicKnown = startReadingOf("ar", story, "ar", { music: "calm" });
    const done = advanceAudiobook(musicKnown.draft!, { kind: "tap", id: "abk:voice:kareem" }, "ar")!;
    expect(done.queue).toMatchObject({ voice: "kareem", music: "calm" });
    expect(startReadingOf("ar", { text: "Hello." }, "en", {}).draft?.stage).toBe("music");
  });

  it("does not read a command aloud while waiting for the text", () => {
    const waiting = { stage: "file" as const, language: "ar" as const, voice: "kareem" as const, music: "none" as const };
    expect(advanceAudiobook(waiting, { kind: "text", text: "حولها الى صوت" }, "ar")).toBeNull();
    const step = advanceAudiobook(waiting, { kind: "text", text: "حط موسيقى هادية" }, "ar")!;
    expect(step.queue).toBeUndefined();
    expect(step.draft).toMatchObject({ stage: "file", music: "calm" });
  });

  it("never reads our own studio sentences back", () => {
    expect(readAloudNotices().has(audiobookSay("queued", "ar").trim())).toBe(true);
  });
});

describe("a montage change said in words", () => {
  const made: MontageDraft = {
    stage: "done",
    draftId: "d",
    language: "ar",
    fx: "rain",
    ready: true,
    items: [{ id: "v", kind: "audio", role: "voice" }],
  };
  const say = (text: string, draft = made) => advanceMontage(draft, { kind: "text", text }, "ar");

  it("takes the rain away and renders again", () => {
    expect(say("بدون صوت المطر")?.render?.fx).toBe("none");
    expect(say("شيل المطر")?.render?.fx).toBe("none");
  });

  it("adds an effect, and turns the music down", () => {
    expect(say("ضيف صوت البحر")?.render?.fx).toBe("waves");
    expect(say("وطّي الموسيقى")?.render?.level).toBe("low");
  });

  it("only changes the choice before the first render", () => {
    const step = say("بدون صوت المطر", { ...made, stage: "soundEffect" });
    expect(step?.draft?.fx).toBe("none");
    expect(step?.render).toBeUndefined();
  });

  it("leaves a sentence that is not a change to somebody else", () => {
    expect(say("بدون زعل بدي اسألك")).toBeNull();
    expect(say("شو أخبار المطر اليوم")).toBeNull();
  });
});

describe("the webhook", () => {
  const webhook = readFileSync("supabase/functions/whatsapp-webhook/index.ts", "utf8");

  it("uses the studio's voices before the cloud voice, inside the same daily count", () => {
    const studio = webhook.indexOf('if (await readInStudio(text, source === "previous" ? questionText : ""))');
    expect(studio).toBeGreaterThan(0);
    expect(studio).toBeLessThan(webhook.indexOf("readAloud = true;"));
    const gate = webhook.slice(webhook.indexOf("const studioOpen = async"), webhook.indexOf("const readInStudio = async"));
    expect(gate).toContain('featureOn("listen.audiobook")');
    expect(gate).toContain("processorAvailable()");
    expect(gate).toContain("MONTAGE_DAILY_LIMIT");
  });
});
