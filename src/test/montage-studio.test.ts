import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const engine = await import("../../services/media-processor/src/montage.mjs");
const flow = await import("../../supabase/functions/_shared/whatsappMontage.ts");
const strings = await import("../../supabase/functions/_shared/whatsappMontageStrings.ts");
const processor = await import("../../supabase/functions/_shared/whatsappProcessor.ts");
const worker = await import("../../supabase/functions/_shared/whatsappMediaWorker.ts");
const catalog = await import("../../supabase/functions/_shared/whatsappCatalog.ts");
const { SUPPORTED_LANGUAGES } = await import("../../supabase/functions/_shared/whatsappLanguages.ts");

type Draft = import("../../supabase/functions/_shared/whatsappMontage.ts").MontageDraft;
type Input = import("../../supabase/functions/_shared/whatsappMontage.ts").MontageInput;

const query = (extra: Record<string, string> = {}) =>
  new URLSearchParams({ voice: "10", music: "10", ...extra });
const options = (extra: Record<string, string> = {}) => engine.readMontageOptions(query(extra));

describe("what the montage service accepts", () => {
  it("fills in a mood's own intro", () => {
    expect(options({ style: "emotional" }).options?.intro).toBe(8);
    expect(options({ style: "emotional", intro: "3" }).options?.intro).toBe(3);
  });

  it.each([
    ["output", "gif"], ["style", "__proto__"], ["level", "11"], ["shape", "circle"], ["intro", "7"],
    ["voice", "0"], ["music", "-1"], ["picture", "1e9"],
  ])("refuses %s=%s", (name, value) => {
    expect(options({ [name]: value }).ok).toBe(false);
  });

  it("refuses a part over its ceiling by name", () => {
    expect(options({ voice: String(engine.MAX_VOICE_BYTES + 1) })).toEqual({ ok: false, reason: "too_large" });
  });

  it("cuts the body only when the lengths account for every byte", () => {
    const parts = { voice: 2, music: 3, picture: 0, verses: 1 };
    const cut = engine.splitMontageBody(Buffer.from("aabbbc"), parts);
    expect(cut?.music.toString()).toBe("bbb");
    expect(cut?.verses.toString()).toBe("c");
    expect(engine.splitMontageBody(Buffer.from("aabbbcX"), parts)).toBeNull();
  });

  it("keeps the same ceilings on both sides of the wire", () => {
    expect(processor.MONTAGE_LIMITS).toEqual({
      voice: engine.MAX_VOICE_BYTES,
      music: engine.MAX_MUSIC_BYTES,
      picture: engine.MAX_PICTURE_BYTES,
      verses: engine.MAX_VERSES_BYTES,
    });
    expect(engine.MAX_VERSES_BYTES).toBeGreaterThanOrEqual(flow.MAX_VERSES_CHARS * 4);
  });

  it("gives up before the proxy and the caller do", () => {
    const nginx = readFileSync("services/media-processor/nginx/visionex-media.location.conf", "utf8");
    const proxy = Number(/proxy_read_timeout\s+(\d+)s/.exec(nginx)?.[1]) * 1000;
    expect(engine.MONTAGE_TIMEOUT_MS).toBeLessThan(processor.MONTAGE_REQUEST_TIMEOUT_MS);
    expect(processor.MONTAGE_REQUEST_TIMEOUT_MS).toBeLessThan(proxy);
  });
});

describe("the poem on screen", () => {
  it("cannot carry subtitle markup into the script", () => {
    const [line] = engine.cleanVerses("{\\an8}\\N يا ليل\u0000");
    expect(line).not.toMatch(/[{}\\]/);
    expect(line).toContain("يا ليل");
  });

  it("drops blank lines and bounds the rest", () => {
    expect(engine.cleanVerses("أ\n\n\nب")).toEqual(["أ", "ب"]);
    expect(engine.cleanVerses(Array(200).fill("x").join("\n"))).toHaveLength(engine.MAX_VERSE_LINES);
    expect([...engine.cleanVerses("ي".repeat(500))[0]]).toHaveLength(engine.MAX_VERSE_CHARS);
  });

  it("reads speech as what lies between the silences", () => {
    const report = "silence_start: 2\nsilence_end: 3 | x\nsilence_start: 5\nsilence_end: 6";
    expect(engine.speechSegments(report, 8)).toEqual([
      { start: 0, end: 2 }, { start: 3, end: 5 }, { start: 6, end: 8 },
    ]);
  });

  it("moves a line change onto the reader's pause, after the intro", () => {
    const timed = engine.planVerses(
      ["aaaaaaaa", "bbbbbbbb"], [{ start: 0, end: 4 }, { start: 5, end: 9 }], 3,
    );
    expect(timed.map((t) => t.start)).toEqual([3, 8]);
    expect(timed[0].end).toBe(timed[1].start);
  });

  it("keeps lines in order when there are more of them than pauses", () => {
    const timed = engine.planVerses(["a", "b", "c", "d", "e"], [{ start: 0, end: 10 }]);
    for (let i = 1; i < timed.length; i++) expect(timed[i].start).toBeGreaterThan(timed[i - 1].start);
    expect(timed.every((t) => t.end > t.start)).toBe(true);
  });
});

describe("the mix", () => {
  const style = engine.STYLES.calm;
  const graph = engine.mixArgs({
    voice: "v.wav", music: "m.wav", output: "o.wav", style, intro: 5, total: 20, voiceGain: 1, musicGain: -4,
  }).join(" ");

  it("ducks the music under the voice and loops it to length", () => {
    expect(graph).toContain("sidechaincompress");
    expect(graph).toContain("-stream_loop -1");
    expect(graph).toContain("adelay=5000:all=1");
  });

  it("never boosts silence into noise", () => {
    expect(engine.gainFor(-70, -16)).toBe(0);
    expect(engine.gainFor(Number.NaN, -16)).toBe(0);
    expect(engine.gainFor(-60, -16)).toBe(24);
  });

  it("reads the loudness from the summary, not from a running line", () => {
    expect(engine.readLoudness("I: -40.0 LUFS\n Summary:\n  I:         -18.2 LUFS")).toBe(-18.2);
  });

  it("caps the video's bitrate so five minutes fits WhatsApp", () => {
    const args = engine.videoArgs({
      mix: "m", picture: null, script: null, output: "o.mp4", frame: engine.SHAPES.portrait, total: 300, gain: 0,
    }).join(" ");
    const kbit = Number(/-maxrate (\d+)k/.exec(args)?.[1]) + Number(/-b:a (\d+)k/.exec(args)?.[1]);
    expect((kbit * 1000 * 312) / 8).toBeLessThan(16 * 1024 * 1024);
  });
});

// ── The conversation ─────────────────────────────────────────────────────

const audio = (id: string): Input => ({ kind: "media", media: { id, kind: "audio", mimeType: "audio/ogg" } });
const tap = (id: string): Input => ({ kind: "tap", id: `mtg:${id}` });
const text = (value: string): Input => ({ kind: "text", text: value });

function play(inputs: Input[], from: Draft = { stage: "voice" }) {
  let draft = from;
  let last = flow.startMontage("ar") as ReturnType<typeof flow.advanceMontage>;
  for (const input of inputs) {
    last = flow.advanceMontage(draft, input, "ar");
    expect(last, JSON.stringify(input)).not.toBeNull();
    if (last?.draft) draft = last.draft;
  }
  return { draft, last: last! };
}

describe("the montage conversation", () => {
  const toConfirm = [audio("voice-1"), audio("music-1"), tap("style:calm"), tap("out:mp3")];

  it("goes from two files to a render", () => {
    const { last } = play([...toConfirm, tap("go")]);
    expect(last.render).toMatchObject({ output: "mp3", style: "calm", voice: { id: "voice-1" }, music: { id: "music-1" } });
    expect(last.draft?.stage).toBe("done");
  });

  it("asks a video for its picture, shape and poem", () => {
    const { last } = play([
      audio("v"), audio("m"), tap("style:emotional"), tap("out:mp4"),
      { kind: "media", media: { id: "pic", kind: "image", mimeType: "image/jpeg" } },
      tap("shape:square"), text("بيت أول\nبيت ثان"), tap("go"),
    ]);
    expect(flow.montageJobOptions(last.render!)).toMatchObject({
      music_id: "m", picture_id: "pic", shape: "square", verses: "بيت أول\nبيت ثان",
    });
  });

  it("changes one thing and renders again without the files", () => {
    const done = play([...toConfirm, tap("go")]).draft;
    const quieter = flow.advanceMontage(done, tap("adj:softer"), "ar")!;
    expect(quieter.render).toMatchObject({ level: "low", voice: { id: "voice-1" } });
    expect(flow.advanceMontage(done, tap("adj:intro"), "ar")?.render?.intro).toBe("8");
  });

  it("accepts a music file shared as a document, and refuses another document", () => {
    const at: Draft = { stage: "music", voice: { id: "v", kind: "audio" } };
    const as = (mimeType: string) =>
      flow.advanceMontage(at, { kind: "media", media: { id: "d", kind: "document", mimeType } }, "en")?.draft?.stage;
    expect(as("audio/x-m4a")).toBe("style");
    expect(as("application/pdf")).toBe("music");
  });

  it("reads a typed button title, for when the buttons do not arrive", () => {
    const { draft } = play([audio("v"), audio("m"), text("هادئ"), text("صوت فقط")]);
    expect(draft).toMatchObject({ stage: "confirm", style: "calm", output: "mp3" });
  });

  it("never takes a menu command, in any step", () => {
    for (const stage of ["voice", "verses", "done"] as const) {
      for (const command of ["#", "menu", "رجوع"]) {
        expect(flow.advanceMontage({ stage }, text(command), "ar"), `${stage} ${command}`).toBeNull();
      }
    }
  });

  it("hands an unrelated question back instead of trapping the sender", () => {
    for (const stage of ["voice", "music", "style", "confirm", "done"] as const) {
      expect(flow.advanceMontage({ stage }, text("ما هو الطقس اليوم؟"), "ar")).toBeNull();
    }
    expect(flow.advanceMontage({ stage: "done" }, audio("x"), "ar")).toBeNull();
  });

  it("does not render from a stale button", () => {
    const step = flow.advanceMontage({ stage: "voice" }, tap("go"), "ar")!;
    expect(step.render).toBeUndefined();
    expect(step.draft?.stage).toBe("voice");
  });

  it("ends on cancel", () => {
    expect(play([tap("cancel")]).last.draft).toBeNull();
  });

  it("forgets a draft after thirty idle minutes", () => {
    const pending = { operation: "montage", startedAt: new Date(0).toISOString(), context: { stage: "music" } };
    expect(flow.readMontageDraft(pending, flow.MONTAGE_TTL_MS)).not.toBeNull();
    expect(flow.readMontageDraft(pending, flow.MONTAGE_TTL_MS + 1)).toBeNull();
    expect(flow.readMontageDraft({ ...pending, operation: "other" }, 1)).toBeNull();
  });

  it("can be opened from the menu", () => {
    expect(catalog.nodeById("listen.montage")?.handler).toBe("montage");
  });
});

describe("the montage's words", () => {
  const stages = ["voice", "music", "style", "output", "picture", "shape", "verses", "confirm", "done"] as const;

  it("has every sentence in all twenty languages, within Meta's limits", () => {
    expect(SUPPORTED_LANGUAGES).toHaveLength(20);
    for (const language of SUPPORTED_LANGUAGES) {
      const column = strings.MONTAGE_TEXT[language];
      expect(column, language).toHaveLength(strings.MONTAGE_STRING_KEYS.length);
      expect(column.every((s) => s.trim().length > 0), language).toBe(true);
      expect(strings.montageSay("limit", language), language).toContain("{limit}");
      for (const key of strings.MONTAGE_BUTTON_KEYS) {
        expect([...strings.montageSay(key, language)].length, `${language} ${key}`).toBeLessThanOrEqual(20);
      }
      for (const key of strings.MONTAGE_ROW_KEYS) {
        expect([...strings.montageSay(key, language)].length, `${language} ${key}`).toBeLessThanOrEqual(24);
      }
    }
  });

  it("gives every button a distinct name a screen reader can tell apart", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      for (const stage of stages) {
        const message = flow.montagePrompt(stage, language).interactive;
        const titles = message.type === "button"
          ? message.action.buttons.map((b) => b.reply.title)
          : message.action.sections.flatMap((s) => s.rows.map((r) => r.title));
        expect(new Set(titles).size, `${language} ${stage}`).toBe(titles.length);
        expect(titles.some((t) => t.endsWith("…")), `${language} ${stage}`).toBe(false);
        expect(message.body.text.length, `${language} ${stage}`).toBeLessThanOrEqual(1024);
      }
    }
  });
});

// ── The queued work ───────────────────────────────────────────────────────

function ports(overrides: Partial<import("../../supabase/functions/_shared/whatsappMediaWorker.ts").MontagePorts> = {}) {
  const seen = { downloads: [] as string[], finished: [] as unknown[], notices: [] as string[], offers: 0, query: {} as Record<string, string> };
  return {
    seen,
    ports: {
      download: async (id: string, kind: string) => { seen.downloads.push(`${id}:${kind}`); return new Uint8Array([1]); },
      render: async (input: { options: Record<string, string> }) => {
        seen.query = input.options;
        return { ok: true, bytes: new Uint8Array([1]), mime: "audio/mpeg" };
      },
      deliver: async () => ({ outcome: "delivered_document", ms: 1 }) as never,
      finish: async (status: string, code: string | null) => { seen.finished.push([status, code]); },
      notify: async (kind: string) => { seen.notices.push(kind); },
      offerAdjustments: async () => { seen.offers += 1; },
      ...overrides,
    },
  };
}

describe("a queued montage", () => {
  const job = { id: "j", target: "mp3", source_media_id: "v", options: { music_id: "m", style: "powerful", denoise: true }, attempts: 1 };

  it("gathers the files, renders, delivers and offers changes", async () => {
    const run = ports();
    expect(await worker.runMontageJob(job, run.ports)).toBe("done");
    expect(run.seen.downloads).toEqual(["v:audio", "m:audio"]);
    expect(run.seen.query).toMatchObject({ output: "mp3", style: "powerful", denoise: "1" });
    expect(engine.readMontageOptions(new URLSearchParams({ ...run.seen.query, voice: "1", music: "1" })).ok).toBe(true);
    expect(run.seen.offers).toBe(1);
    expect(run.seen.notices).toEqual([]);
  });

  it("says a long recitation is long, and does not retry it", async () => {
    const run = ports({ render: async () => ({ ok: false, code: "voice_too_long" }) });
    expect(await worker.runMontageJob(job, run.ports)).toBe("failed");
    expect(run.seen.notices).toEqual(["too_long"]);
  });

  it("queues a busy server again without a word", async () => {
    const run = ports({ render: async () => ({ ok: false, code: "busy" }) });
    expect(await worker.runMontageJob(job, run.ports)).toBe("queued");
    expect(run.seen.notices).toEqual([]);
    expect(run.seen.offers).toBe(0);
  });
});

// ── The website ───────────────────────────────────────────────────────────

describe("the website's upload", () => {
  const settings = {
    output: "mp4", style: "emotional", level: "low", shape: "square", intro: "12", denoise: true,
  } as const;
  const files = { voice: new Blob(["voice!"]), music: new Blob(["mu"]), picture: new Blob(["pic"]), verses: "يا ليل" };
  const bytesOf = (blob: Blob) =>
    new Promise<Uint8Array>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.readAsArrayBuffer(blob);
    });

  it("is read back by the function and accepted by the service, part for part", async () => {
    const { montageRequest } = await import("@/services/montage/montageClient");
    const sent = montageRequest(files, { ...settings });
    const upload = processor.readMontageUpload(new URLSearchParams(sent.query), await bytesOf(sent.body))!;
    expect(new TextDecoder().decode(upload.voice)).toBe("voice!");
    expect(new TextDecoder().decode(upload.music)).toBe("mu");
    expect(upload.verses).toBe("يا ليل");
    const forService = new URLSearchParams({ ...upload.options, voice: "6", music: "2" });
    expect(engine.readMontageOptions(forService)).toMatchObject({
      ok: true, options: { output: "mp4", style: "emotional", level: "low", shape: "square", intro: 12, denoise: true },
    });
  });

  it("sends no picture or poem with an audio-only request", async () => {
    const { montageRequest } = await import("@/services/montage/montageClient");
    const query = new URLSearchParams(montageRequest(files, { ...settings, output: "mp3" }).query);
    expect([query.get("picture"), query.get("verses")]).toEqual(["0", "0"]);
  });

  it("is refused when the lengths do not account for the body", () => {
    const body = new Uint8Array(10);
    expect(processor.readMontageUpload(new URLSearchParams({ voice: "5", music: "4" }), body)).toBeNull();
    expect(processor.readMontageUpload(new URLSearchParams({ voice: "10" }), body)).toBeNull();
    expect(processor.readMontageUpload(new URLSearchParams({ voice: "-1", music: "11" }), body)).toBeNull();
  });

  it("keeps the page's size limits equal to the service's", async () => {
    const { MONTAGE_FILE_LIMITS, MAX_VERSES_CHARS } = await import("@/services/montage/montageClient");
    expect(MONTAGE_FILE_LIMITS).toEqual({
      voice: engine.MAX_VOICE_BYTES, music: engine.MAX_MUSIC_BYTES, picture: engine.MAX_PICTURE_BYTES,
    });
    expect(MAX_VERSES_CHARS).toBe(flow.MAX_VERSES_CHARS);
  });

  it("puts the montage behind the same gate and daily allowance as a conversion", () => {
    const source = readFileSync("supabase/functions/file-convert/index.ts", "utf8");
    const render = source.indexOf("montageLocally(upload)");
    expect(render).toBeGreaterThan(-1);
    for (const gate of ["auth.getUser()", "subscriptionGate(serviceClient", "maySeeSection(serviceClient", "check_ai_rate_limit"]) {
      expect(source.indexOf(gate), gate).toBeGreaterThan(-1);
      expect(source.indexOf(gate), gate).toBeLessThan(render);
    }
  });

  it("names every error it can show in the dictionaries", async () => {
    const { montageErrorKey } = await import("@/services/montage/montageClient");
    const english = (await import("@/i18n/en")).default as Record<string, string>;
    for (const status of [401, 402, 403, 413, 422, 429, 503, 504]) {
      expect(english[`montage.${montageErrorKey(status)}`], String(status)).toBeTruthy();
    }
    expect(english[`montage.${montageErrorKey(422, "voice_too_long")}`]).toBeTruthy();
  });
});
