import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const engine = await import("../../services/media-processor/src/montage.mjs");
const flow = await import("../../supabase/functions/_shared/whatsappMontage.ts");
const strings = await import("../../supabase/functions/_shared/whatsappMontageStrings.ts");
const processor = await import("../../supabase/functions/_shared/whatsappProcessor.ts");
const worker = await import("../../supabase/functions/_shared/whatsappMediaWorker.ts");
const catalog = await import("../../supabase/functions/_shared/whatsappCatalog.ts");
const channel = await import("../../supabase/functions/_shared/whatsapp.ts");
const { SUPPORTED_LANGUAGES } = await import("../../supabase/functions/_shared/whatsappLanguages.ts");

type Draft = import("../../supabase/functions/_shared/whatsappMontage.ts").MontageDraft;
type Input = import("../../supabase/functions/_shared/whatsappMontage.ts").MontageInput;
type Item = import("../../supabase/functions/_shared/whatsappMontage.ts").MontageItem;

const query = (extra: Record<string, string> = {}) => new URLSearchParams({ parts: "voice:10,music:10", ...extra });
const options = (extra: Record<string, string> = {}) => engine.readMontageOptions(query(extra));

describe("what the montage service accepts", () => {
  it("fills in a mood's own intro", () => {
    expect(options({ style: "emotional" }).options?.intro).toBe(8);
    expect(options({ style: "emotional", intro: "3" }).options?.intro).toBe(3);
  });

  it.each([
    ["output", "gif"], ["style", "__proto__"], ["level", "11"], ["shape", "circle"], ["intro", "7"],
    ["transition", "spin"], ["still", "60"], ["sound", "loud"],
    ["parts", "voice:0"], ["parts", "voice:-1"], ["parts", "voice:1e9"], ["parts", "constructor:5"],
    ["parts", "voice:5:5"], ["parts", ""], ["parts", "verses:5"],
  ])("refuses %s=%s", (name, value) => {
    expect(options({ [name]: value }).ok).toBe(false);
  });

  it("bounds how many of each part and how large", () => {
    const refusal = (parts: string) => engine.readMontageOptions(new URLSearchParams({ parts }));
    expect(refusal(`voice:${engine.MAX_VOICE_BYTES + 1}`)).toEqual({ ok: false, reason: "too_large" });
    expect(refusal(Array(engine.MAX_CLIPS + 1).fill("clip:1").join(","))).toEqual({ ok: false, reason: "too_many" });
    expect(refusal(Array(engine.MAX_VOICES + 1).fill("voice:1").join(","))).toEqual({ ok: false, reason: "too_many" });
    expect(refusal(Array(3).fill(`clip:${engine.MAX_VIDEO_BYTES}`).join(","))).toEqual({ ok: false, reason: "too_large" });
  });

  it("keeps a video's sound under a recitation unless asked otherwise", () => {
    expect(options({ parts: "voice:1,clip:1" }).options?.sound).toBe("off");
    expect(options({ parts: "clip:1" }).options?.sound).toBe("full");
    expect(options({ parts: "voice:1,clip:1", sound: "low" }).options?.sound).toBe("low");
  });

  it("still understands a caller that sends one length per name", () => {
    const read = engine.readMontageOptions(new URLSearchParams({ voice: "2", music: "3", picture: "4", verses: "5" }));
    expect(read.options?.parts).toEqual([
      { role: "voice", bytes: 2 }, { role: "music", bytes: 3 }, { role: "clip", bytes: 4 }, { role: "verses", bytes: 5 },
    ]);
  });

  it("cuts the body only when the lengths account for every byte", () => {
    const parts = [
      { role: "voice", bytes: 2 }, { role: "clip", bytes: 1 }, { role: "clip", bytes: 2 }, { role: "title", bytes: 1 },
    ];
    const cut = engine.splitMontageBody(Buffer.from("aabccd"), parts);
    expect(cut?.clips.map(String)).toEqual(["b", "cc"]);
    expect(cut?.title).toBe("d");
    expect(engine.splitMontageBody(Buffer.from("aabccdX"), parts)).toBeNull();
  });

  it("keeps the same ceilings on both sides of the wire", () => {
    expect(processor.MONTAGE_ROLES).toEqual({
      voice: { count: engine.MAX_VOICES, bytes: engine.MAX_VOICE_BYTES },
      music: { count: engine.MAX_TRACKS, bytes: engine.MAX_MUSIC_BYTES },
      clip: { count: engine.MAX_CLIPS, bytes: engine.MAX_VIDEO_BYTES },
      verses: { count: 1, bytes: engine.MAX_VERSES_BYTES },
      title: { count: 1, bytes: engine.MAX_CAPTION_BYTES },
      credit: { count: 1, bytes: engine.MAX_CAPTION_BYTES },
    });
    expect(processor.MONTAGE_BODY_LIMIT).toBe(engine.MAX_MONTAGE_BODY_BYTES);
    expect(flow.MONTAGE_MAX_PER_ROLE).toEqual({ voice: engine.MAX_VOICES, music: engine.MAX_TRACKS, clip: engine.MAX_CLIPS });
    expect(flow.MONTAGE_MAX_ITEMS).toBe(engine.MAX_VOICES + engine.MAX_TRACKS + engine.MAX_CLIPS);
    expect(engine.MAX_VERSES_BYTES).toBeGreaterThanOrEqual(flow.MAX_VERSES_CHARS * 4);
    expect(engine.MAX_CAPTION_BYTES).toBeGreaterThanOrEqual(engine.MAX_CAPTION_CHARS * 4);
  });

  it("gives up before the proxy and the caller do, and fits through the proxy", () => {
    const nginx = readFileSync("services/media-processor/nginx/visionex-media.location.conf", "utf8");
    const proxy = Number(/proxy_read_timeout\s+(\d+)s/.exec(nginx)?.[1]) * 1000;
    const ceiling = Number(/client_max_body_size\s+(\d+)m/.exec(nginx)?.[1]) * 1024 * 1024;
    expect(engine.MONTAGE_TIMEOUT_MS).toBeLessThan(processor.MONTAGE_REQUEST_TIMEOUT_MS);
    expect(processor.MONTAGE_REQUEST_TIMEOUT_MS).toBeLessThan(proxy);
    expect(engine.MAX_MONTAGE_BODY_BYTES).toBeLessThanOrEqual(ceiling);
  });
});

describe("what is on screen, and when", () => {
  const photo = { kind: "photo", seconds: 0 };
  const video = (seconds: number) => ({ kind: "video", seconds });
  const lengths = (plan: ReturnType<typeof engine.planTimeline>) => plan.segments.map((s: { seconds: number }) => s.seconds);

  it("shares the recitation's time among the photos, after the videos", () => {
    const plan = engine.planTimeline({ clips: [photo, video(10), photo], voiced: 40, still: 5 });
    expect(plan.total).toBe(40);
    expect(lengths(plan)).toEqual([15, 10, 15]);
  });

  it("never cuts what was sent to fit the recitation", () => {
    const plan = engine.planTimeline({ clips: [video(30), video(30), photo], voiced: 20, still: 5 });
    expect(plan.total).toBe(63);
    expect(plan.repeated).toBe(false);
  });

  it("shows videos again to fill a longer recitation, and says so", () => {
    const plan = engine.planTimeline({ clips: [video(4)], voiced: 10, still: 5 });
    expect(plan.repeated).toBe(true);
    expect(lengths(plan).reduce((a: number, b: number) => a + b, 0)).toBe(10);
  });

  it("lets the pictures set the length when nothing is recited", () => {
    expect(engine.planTimeline({ clips: [photo, photo, video(6)], voiced: null, still: 3 }).total).toBe(12);
  });

  it("refuses more than five minutes, but keeps a full recitation's lead-in", () => {
    expect(() => engine.planTimeline({ clips: [video(200), video(200)], voiced: null, still: 5 })).toThrow("too_long");
    expect(engine.planTimeline({ clips: [photo], voiced: 311, still: 5 }).total).toBe(311);
  });

  it("ends exactly at the end however many pieces it takes", () => {
    const plan = engine.planTimeline({ clips: [video(1)], voiced: 200, still: 5 });
    const last = plan.segments.at(-1)!;
    expect(plan.segments.length).toBeLessThanOrEqual(40);
    expect(last.start + last.seconds).toBeCloseTo(200, 2);
  });

  it("describes the picture by each file's place among those sent", () => {
    const clips = [photo, video(8)];
    const { segments } = engine.planTimeline({ clips, voiced: null, still: 3 });
    expect(engine.describeTimeline(segments, clips)).toBe("p1@0+3,v2@3+8");
  });

  it("draws a long result smaller, and keeps every length inside what WhatsApp takes", () => {
    expect(engine.frameFor("portrait", 60)).toEqual({ w: 720, h: 1280 });
    expect(engine.frameFor("portrait", 300)).toEqual({ w: 540, h: 960 });
    for (const seconds of [10, 60, 150, 300, 316]) {
      const bytes = ((engine.videoKbps(seconds) + 128) * 1000 * seconds) / 8;
      if (engine.videoKbps(seconds) < 2200) expect(bytes, `${seconds}s`).toBeLessThan(15.5 * 1024 * 1024);
    }
  });
});

describe("pictures", () => {
  /** The smallest JPEG shape that matters here: a start, an EXIF block, a scan. */
  const jpeg = (orientation: number | null) => {
    const tiff = Buffer.alloc(26);
    tiff.write("II", 0, "latin1");
    tiff.writeUInt16LE(42, 2);
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(1, 8);
    tiff.writeUInt16LE(0x0112, 10);
    tiff.writeUInt16LE(3, 12);
    tiff.writeUInt32LE(1, 14);
    tiff.writeUInt16LE(orientation ?? 0, 18);
    const payload = Buffer.concat([Buffer.from("Exif\u0000\u0000", "latin1"), tiff]);
    const block = Buffer.concat([Buffer.from([0xff, 0xe1, 0, payload.length + 2]), payload]);
    return Buffer.concat([Buffer.from([0xff, 0xd8]), ...(orientation === null ? [] : [block]), Buffer.from([0xff, 0xda, 1, 2, 3])]);
  };

  it("reads which way up a phone photo is", () => {
    expect(engine.jpegOrientation(jpeg(6))).toBe(6);
    expect(engine.jpegOrientation(jpeg(null))).toBe(1);
    expect(engine.jpegOrientation(jpeg(99))).toBe(1);
    expect(engine.orientationFilters(6)).toEqual(["transpose=1"]);
  });

  it("removes the EXIF block, so that no ffmpeg turns the photo a second time", () => {
    const stripped = engine.stripExif(jpeg(6));
    expect(stripped.equals(jpeg(null))).toBe(true);
  });

  it("survives a broken EXIF block", () => {
    const broken = jpeg(6).subarray(0, 14);
    expect(engine.jpegOrientation(broken)).toBe(1);
    expect(() => engine.stripExif(broken)).not.toThrow();
  });

  it("fits a photo whole into every position of the moving window", () => {
    const args = engine.stillArgs({ input: "a", output: "b", frame: { w: 720, h: 1280 }, motion: true, orientation: 1 }).join(" ");
    const [, canvasW] = /crop=\d+:\d+,boxblur=4:2,scale=(\d+):/.exec(args)!;
    const [, wholeW] = /\[front\]scale=(\d+):\d+:force_original_aspect_ratio=decrease/.exec(args)!;
    // The window is 720 wide inside the canvas; the photo is centred in it.
    expect((Number(canvasW) - Number(wholeW)) / 2).toBeGreaterThanOrEqual(Number(canvasW) - 720);
    expect(args).toContain("-noautorotate");
  });
});

describe("the poem and the titles on screen", () => {
  it("cannot carry subtitle markup into the script", () => {
    const [line] = engine.cleanVerses("{\\an8}\\N يا ليل\u0000");
    expect(line).not.toMatch(/[{}\\]/);
    expect(line).toContain("يا ليل");
    expect(engine.cleanCaption("{\\b1}عنوان\nثان")).not.toMatch(/[{}\\\n]/);
  });

  it("drops blank lines and bounds the rest", () => {
    expect(engine.cleanVerses("أ\n\n\nب")).toEqual(["أ", "ب"]);
    expect(engine.cleanVerses(Array(200).fill("x").join("\n"))).toHaveLength(engine.MAX_VERSE_LINES);
    expect([...engine.cleanVerses("ي".repeat(500))[0]]).toHaveLength(engine.MAX_VERSE_CHARS);
    expect([...engine.cleanCaption("ي".repeat(500))]).toHaveLength(engine.MAX_CAPTION_CHARS);
  });

  it("opens with the title and closes with the credit", () => {
    const script = engine.versesScript([], { w: 720, h: 1280 }, { title: "عنوان", credit: "شاعر", total: 30 });
    expect(script).toMatch(/Dialogue: 0,0:00:00\.40,0:00:05\.00,Title,.*عنوان/);
    expect(script).toMatch(/Dialogue: 0,0:00:25\.00,0:00:30\.00,Credit,.*شاعر/);
  });

  it("reads speech as what lies between the silences", () => {
    const report = "silence_start: 2\nsilence_end: 3 | x\nsilence_start: 5\nsilence_end: 6";
    expect(engine.speechSegments(report, 8)).toEqual([
      { start: 0, end: 2 }, { start: 3, end: 5 }, { start: 6, end: 8 },
    ]);
  });

  it("moves a line change onto the reader's pause, after the intro", () => {
    const timed = engine.planVerses(["aaaaaaaa", "bbbbbbbb"], [{ start: 0, end: 4 }, { start: 5, end: 9 }], 3);
    expect(timed.map((t: { start: number }) => t.start)).toEqual([3, 8]);
    expect(timed[0].end).toBe(timed[1].start);
  });

  it("keeps lines in order when there are more of them than pauses", () => {
    const timed = engine.planVerses(["a", "b", "c", "d", "e"], [{ start: 0, end: 10 }]);
    for (let i = 1; i < timed.length; i++) expect(timed[i].start).toBeGreaterThan(timed[i - 1].start);
  });
});

describe("the mix", () => {
  const style = engine.STYLES.calm;
  const mix = (inputs: Record<string, unknown>) =>
    engine.mixArgs({ output: "o.wav", style, intro: 5, total: 20, voiceGain: 1, musicGain: -4, voice: null, music: null, ...inputs }).join(" ");

  it("ducks the music under the voice and loops it to length", () => {
    const graph = mix({ voice: "v.wav", music: "m.wav" });
    expect(graph).toContain("sidechaincompress");
    expect(graph).toContain("-stream_loop -1");
    expect(graph).toContain("adelay=5000:all=1");
  });

  it("lets a video at full sound push the music down, and one played quietly not", () => {
    expect(mix({ music: "m.wav", clips: "c.wav", clipsLead: true })).toContain("sidechaincompress");
    expect(mix({ music: "m.wav", clips: "c.wav", clipsLead: false })).not.toContain("sidechaincompress");
    expect(mix({ voice: "v.wav", music: "m.wav", clips: "c.wav", clipsLead: true })).toContain("[vkey][ckey]amix=inputs=2");
  });

  it("works with any one of the three on its own", () => {
    for (const only of [{ voice: "v" }, { music: "m" }, { clips: "c" }]) {
      const graph = mix(only);
      expect(graph).not.toContain("sidechaincompress");
      expect(graph).toMatch(/atrim=0:20\[out\]/);
    }
  });

  it("never boosts silence into noise", () => {
    expect(engine.gainFor(-70, -16)).toBe(0);
    expect(engine.gainFor(Number.NaN, -16)).toBe(0);
    expect(engine.gainFor(-60, -16)).toBe(24);
  });

  it("reads the loudness from the summary, not from a running line", () => {
    expect(engine.readLoudness("I: -40.0 LUFS\n Summary:\n  I:         -18.2 LUFS")).toBe(-18.2);
  });

  it("joins the pieces of picture without encoding them again", () => {
    expect(engine.assembleArgs({ list: "l", mix: "m", output: "o", total: 20, gain: 0 }).join(" ")).toContain("-c:v copy");
  });
});

// ── The conversation ─────────────────────────────────────────────────────

const media = (id: string, kind: string, mimeType: string): Input => ({ kind: "media", media: { id, kind, mimeType } });
const audio = (id: string) => media(id, "audio", "audio/ogg");
const image = (id: string) => media(id, "image", "image/jpeg");
const video = (id: string) => media(id, "video", "video/mp4");
const tap = (id: string): Input => ({ kind: "tap", id: `mtg:${id}` });
const text = (value: string): Input => ({ kind: "text", text: value });
const at = (stage: Draft["stage"], items: Item[] = []): Draft => ({ stage, draftId: "d", items });

/** The webhook's part: keeps each collected file and hands them all back. */
function play(inputs: Input[], from: Draft = at("voice")) {
  let draft = from;
  let last = flow.startMontage("ar", "d") as ReturnType<typeof flow.advanceMontage>;
  const rows: Item[] = [...(from.items ?? [])];
  for (const input of inputs) {
    last = flow.advanceMontage({ ...draft, items: rows }, input, "ar");
    expect(last, JSON.stringify(input)).not.toBeNull();
    if (last?.collect) rows.push(last.collect);
    else if (last?.draft) draft = flow.storedDraft(last.draft) as Draft;
  }
  return { draft, rows, last: last! };
}

const TO_CONFIRM_MP3 = [audio("v"), tap("next"), audio("m"), tap("next"), tap("skip"), tap("style:calm"), tap("out:mp3")];

describe("the montage conversation", () => {
  it("goes from two recordings to a render", () => {
    const { last } = play([...TO_CONFIRM_MP3, tap("go")]);
    expect(last.render).toMatchObject({ output: "mp3", style: "calm" });
    expect(flow.montageJobOptions(last.render!)).toMatchObject({
      voices: [{ id: "v", kind: "audio" }], tracks: [{ id: "m", kind: "audio" }], clips: [],
    });
  });

  it("keeps an album and videos in order, with the video's titles and poem", () => {
    const { last } = play([
      tap("skip"), audio("song"), tap("next"), image("a"), image("b"), video("c"), tap("next"),
      tap("style:emotional"), tap("out:mp4"), tap("shape:square"), text("يا ليل\nالحصري"), text("بيت أول\nبيت ثان"), tap("go"),
    ]);
    expect(flow.montageJobOptions(last.render!)).toMatchObject({
      voices: [], tracks: [{ id: "song" }],
      clips: [{ id: "a", kind: "image" }, { id: "b", kind: "image" }, { id: "c", kind: "video" }],
      shape: "square", title: "يا ليل", credit: "الحصري", verses: "بيت أول\nبيت ثان",
    });
  });

  it("takes a picture at any collecting step", () => {
    for (const stage of ["voice", "music", "visuals"] as const) {
      expect(flow.advanceMontage(at(stage), image("p"), "ar")?.collect).toEqual({ role: "clip", id: "p", kind: "image" });
    }
  });

  it("gives audio the part the step asks for", () => {
    expect(flow.advanceMontage(at("voice"), audio("x"), "ar")?.collect?.role).toBe("voice");
    expect(flow.advanceMontage(at("music"), media("x", "document", "audio/x-m4a"), "ar")?.collect?.role).toBe("music");
    expect(flow.advanceMontage(at("visuals"), audio("x"), "ar")?.collect).toBeUndefined();
    expect(flow.advanceMontage(at("music"), media("x", "document", "application/pdf"), "ar")?.collect).toBeUndefined();
  });

  it("does not move on with nothing, and does not make audio from photos", () => {
    expect(play([tap("skip"), tap("skip"), tap("skip")]).draft.stage).toBe("voice");
    const photos = play([tap("skip"), tap("skip"), image("p"), tap("next"), tap("style:calm"), tap("out:mp3")]);
    expect(photos.draft.stage).toBe("voice");
    expect(photos.rows).toHaveLength(1);
  });

  it("uses no more than the most of each kind", () => {
    const many: Item[] = Array.from({ length: 15 }, (_, i) => ({ role: "clip", id: String(i), kind: "image" }));
    expect(flow.usableItems(many)).toHaveLength(12);
    expect(JSON.stringify(flow.montageReceived(many, "en").interactive)).toContain("not added");
  });

  it("answers a batch once, with the counts", () => {
    const body = flow.montageReceived([{ role: "voice", id: "a", kind: "audio" }, { role: "clip", id: "b", kind: "image" }], "en");
    expect(body.text).toContain("recordings 1, music 0, pictures and videos 1");
  });

  it("changes one thing and renders again without the files", () => {
    const { draft, rows } = play([...TO_CONFIRM_MP3, tap("go")]);
    const step = (id: string, from: Draft = draft) => flow.advanceMontage({ ...from, items: rows }, tap(id), "ar")!;
    expect(step("adj:softer").render).toMatchObject({ level: "low" });
    expect(step("adj:intro").render?.intro).toBe("8");
    // With a recitation the videos start muted, so the first press makes them quiet.
    expect(step("adj:sound").render?.sound).toBe("low");
  });

  it("never saves the files with the conversation", () => {
    expect(flow.storedDraft(at("music", [{ role: "voice", id: "a", kind: "audio" }]))).not.toHaveProperty("items");
  });

  it("reads a typed button title, for when the buttons do not arrive", () => {
    const { draft } = play([audio("v"), text("التالي"), text("تخطّي"), text("تخطّي"), text("هادئ"), text("صوت فقط")]);
    expect(draft).toMatchObject({ stage: "confirm", style: "calm", output: "mp3" });
  });

  it("never takes a menu command, in any step", () => {
    for (const stage of ["voice", "titles", "verses", "done"] as const) {
      for (const command of ["#", "menu", "رجوع"]) {
        expect(flow.advanceMontage(at(stage), text(command), "ar"), `${stage} ${command}`).toBeNull();
      }
    }
  });

  it("hands an unrelated question back instead of trapping the sender", () => {
    for (const stage of ["voice", "music", "style", "confirm", "done"] as const) {
      expect(flow.advanceMontage(at(stage), text("ما هو الطقس اليوم؟"), "ar")).toBeNull();
    }
    expect(flow.advanceMontage(at("done"), audio("x"), "ar")).toBeNull();
    expect(flow.advanceMontage(at("style"), image("x"), "ar")).toBeNull();
  });

  it("does not render from a stale button", () => {
    const step = flow.advanceMontage(at("voice"), tap("go"), "ar")!;
    expect(step.render).toBeUndefined();
    expect(step.draft?.stage).toBe("voice");
  });

  it("ends on cancel", () => {
    expect(play([tap("cancel")]).last.draft).toBeNull();
  });

  it("forgets a draft after thirty idle minutes", () => {
    const pending = { operation: "montage", startedAt: new Date(0).toISOString(), context: { stage: "music", draftId: "d" } };
    expect(flow.readMontageDraft(pending, flow.MONTAGE_TTL_MS)).not.toBeNull();
    expect(flow.readMontageDraft(pending, flow.MONTAGE_TTL_MS + 1)).toBeNull();
    expect(flow.readMontageDraft({ ...pending, operation: "other" }, 1)).toBeNull();
    expect(flow.readMontageDraft({ ...pending, context: { stage: "music" } }, 1)).toBeNull();
  });

  it("says in words what the video shows and when", () => {
    const report = flow.montageReport("p1@0+12,v2@12+8,junk", true, "en");
    expect(report).toContain("1. Picture 1: from 0:00, for 12 seconds");
    expect(report).toContain("2. Video 2: from 0:12, for 8 seconds");
    expect(report).toContain("shown again");
    expect(flow.montageReport("", false, "en")).toBe("");
  });

  it("can be opened from the menu", () => {
    expect(catalog.nodeById("listen.montage")?.handler).toBe("montage");
  });
});

describe("an album and the burst limit", () => {
  const decide = (minute: number, hour = minute) => channel.rateLimitDecision({
    now: 1, blockedUntil: null, notifiedAt: null, lastHourCount: hour, lastMinuteCount: minute, repeatCount: 0,
  });

  it("does not silence a sender for the files the montage asked for", () => {
    // Twelve pictures and two taps in a minute, thirteen already kept.
    expect(decide(15).allow).toBe(false);
    expect(decide(15 - flow.montageBurstAllowance(12, true)).allow).toBe(true);
  });

  it("never leaves out more than one montage can hold", () => {
    expect(flow.montageBurstAllowance(500, true)).toBe(flow.MONTAGE_MAX_ITEMS);
    expect(flow.montageBurstAllowance(0, false)).toBe(0);
    expect(decide(channel.RATE_LIMIT_PER_MINUTE + flow.MONTAGE_MAX_ITEMS + 1 - flow.montageBurstAllowance(99, true)).allow).toBe(false);
  });

  it("changes only the burst count in the webhook", () => {
    const source = readFileSync("supabase/functions/whatsapp-webhook/index.ts", "utf8");
    expect(source).toContain("lastMinuteCount: Math.max((minuteCount ?? 0) - uncounted, 0),");
    expect(source).toContain("lastHourCount: hourCount ?? 0,");
    expect(source.match(/montageBurstAllowance\(/g)).toHaveLength(1);
  });

  it("keeps each file as a row, without writing the conversation", () => {
    const source = readFileSync("supabase/functions/whatsapp-webhook/index.ts", "utf8");
    const from = source.indexOf("const keepMontageFile");
    const body = source.slice(from, source.indexOf("const playMontageStep", from));
    expect(body).toContain('from("whatsapp_montage_items").insert(');
    expect(body).not.toContain("saveSession");
  });

  it("holds the rows where only the service role can reach them", () => {
    const sql = readFileSync("supabase/migrations/20261201000000_whatsapp_montage_items.sql", "utf8");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("REVOKE ALL ON TABLE public.whatsapp_montage_items FROM PUBLIC, anon, authenticated;");
    expect(sql).toContain("GRANT SELECT, INSERT, DELETE ON TABLE public.whatsapp_montage_items TO service_role;");
    expect(sql).toContain("ON DELETE CASCADE");
    expect(sql).not.toMatch(/CREATE POLICY/i);
  });

  it("reads when Meta says an attachment was sent", () => {
    const [message] = channel.extractMessages({
      entry: [{ changes: [{ value: { messages: [{ from: "1", id: "a", type: "image", timestamp: "1700000000", image: { id: "m" } }] } }] }],
    });
    expect(message.sentAt).toBe(1_700_000_000);
  });
});

describe("the montage's words", () => {
  const stages = ["voice", "music", "visuals", "style", "output", "shape", "titles", "verses", "confirm", "done"] as const;

  it("has every sentence in all twenty languages, within Meta's limits", () => {
    expect(SUPPORTED_LANGUAGES).toHaveLength(20);
    for (const language of SUPPORTED_LANGUAGES) {
      const column = strings.MONTAGE_TEXT[language];
      expect(column, language).toHaveLength(strings.MONTAGE_STRING_KEYS.length);
      expect(column.every((s) => s.trim().length > 0), language).toBe(true);
      expect(strings.montageSay("limit", language), language).toContain("{limit}");
      for (const slot of ["{voices}", "{tracks}", "{clips}"]) {
        expect(strings.montageSay("received", language), language).toContain(slot);
      }
      for (const slot of ["{n}", "{kind}", "{i}", "{from}", "{seconds}"]) {
        expect(strings.montageSay("reportLine", language), language).toContain(slot);
      }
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
      const messages = [
        ...stages.map((stage) => [stage, flow.montagePrompt(stage, language)] as const),
        ["received", flow.montageReceived([], language)] as const,
      ];
      for (const [name, prompt] of messages) {
        const message = prompt.interactive;
        const titles = message.type === "button"
          ? message.action.buttons.map((b) => b.reply.title)
          : message.action.sections.flatMap((s) => s.rows.map((r) => r.title));
        expect(new Set(titles).size, `${language} ${name}`).toBe(titles.length);
        expect(titles.some((t) => t.endsWith("…")), `${language} ${name}`).toBe(false);
        expect(message.body.text.length, `${language} ${name}`).toBeLessThanOrEqual(1024);
      }
    }
  });
});

// ── The queued work ───────────────────────────────────────────────────────

function ports(overrides: Partial<import("../../supabase/functions/_shared/whatsappMediaWorker.ts").MontagePorts> = {}) {
  const seen = {
    downloads: [] as string[], notices: [] as string[], reports: [] as string[], offers: 0,
    query: {} as Record<string, string>, roles: [] as string[],
  };
  return {
    seen,
    ports: {
      download: async (id: string, kind: string) => { seen.downloads.push(`${id}:${kind}`); return new Uint8Array([1]); },
      render: async (input: { parts: Array<{ role: string }>; options: Record<string, string> }) => {
        seen.query = input.options;
        seen.roles = input.parts.map((p) => p.role);
        return { ok: true, bytes: new Uint8Array([1]), mime: "video/mp4", timeline: "p1@0+5" };
      },
      deliver: async () => ({ outcome: "delivered_document", ms: 1 }) as never,
      finish: async () => {},
      notify: async (kind: string) => { seen.notices.push(kind); },
      report: async (timeline: string) => { seen.reports.push(timeline); },
      offerAdjustments: async () => { seen.offers += 1; },
      ...overrides,
    },
  };
}

describe("a queued montage", () => {
  const job = {
    id: "j", target: "mp4", source_media_id: "v", attempts: 1,
    options: {
      voices: [{ id: "v", kind: "audio" }], tracks: [{ id: "m", kind: "audio" }],
      clips: [{ id: "p", kind: "image" }, { id: "c", kind: "video" }],
      style: "powerful", sound: "low", denoise: true, title: "عنوان", verses: "بيت",
    },
  };

  it("gathers the files in order, renders, delivers, describes and offers changes", async () => {
    const run = ports();
    expect(await worker.runMontageJob(job, run.ports)).toBe("done");
    expect(run.seen.downloads).toEqual(["v:audio", "m:audio", "p:image", "c:video"]);
    expect(run.seen.roles).toEqual(["voice", "music", "clip", "clip", "verses", "title"]);
    expect(run.seen.query).toMatchObject({ output: "mp4", style: "powerful", sound: "low", denoise: "1" });
    const parts = run.seen.roles.map((role) => `${role}:1`).join(",");
    expect(engine.readMontageOptions(new URLSearchParams({ ...run.seen.query, parts })).ok).toBe(true);
    expect(run.seen.reports).toEqual(["p1@0+5"]);
    expect(run.seen.offers).toBe(1);
  });

  it("still runs a job queued in the earlier shape", async () => {
    const run = ports();
    const old = { ...job, options: { music_id: "m", picture_id: "p", voice_kind: "audio" } };
    expect(await worker.runMontageJob(old, run.ports)).toBe("done");
    expect(run.seen.downloads).toEqual(["v:audio", "m:audio", "p:image"]);
  });

  it("stops before downloading more than one montage may weigh", async () => {
    const heavy = new Uint8Array(15 * 1024 * 1024);
    const run = ports({ download: async () => heavy });
    expect(await worker.runMontageJob(job, run.ports)).toBe("failed");
    expect(run.seen.notices).toEqual(["too_large"]);
  });

  it.each([["too_long", "too_long"], ["voice_too_long", "too_long"], ["nothing_to_hear", "nothing_to_hear"], ["bad_clip", "failed"]])(
    "says what %s means, and does not retry it", async (code, notice) => {
      const run = ports({ render: async () => ({ ok: false, code }) });
      expect(await worker.runMontageJob(job, run.ports)).toBe("failed");
      expect(run.seen.notices).toEqual([notice]);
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
    output: "mp4", style: "emotional", level: "low", shape: "square", intro: "12", sound: "low",
    transition: "cut", motion: false, denoise: true,
  } as const;
  const files = {
    voices: [new Blob(["voice!"])], music: [new Blob(["mu"])],
    clips: [new Blob(["pic"], { type: "image/jpeg" }), new Blob(["film"], { type: "video/mp4" })],
    verses: "يا ليل", title: "عنوان", credit: "",
  };
  const bytesOf = (blob: Blob) =>
    new Promise<Uint8Array>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.readAsArrayBuffer(blob);
    });
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

  it("is read back by the function and accepted by the service, part for part", async () => {
    const { montageRequest } = await import("@/services/montage/montageClient");
    const sent = montageRequest(files, { ...settings });
    const upload = processor.readMontageUpload(new URLSearchParams(sent.query), await bytesOf(sent.body))!;
    expect(upload.parts.map((p) => [p.role, decode(p.bytes)])).toEqual([
      ["voice", "voice!"], ["music", "mu"], ["clip", "pic"], ["clip", "film"], ["verses", "يا ليل"], ["title", "عنوان"],
    ]);
    const parts = upload.parts.map((p) => `${p.role}:${p.bytes.byteLength}`).join(",");
    expect(engine.readMontageOptions(new URLSearchParams({ ...upload.options, parts }))).toMatchObject({
      ok: true,
      options: { output: "mp4", style: "emotional", level: "low", shape: "square", intro: 12, sound: "low", transition: "cut", motion: false, denoise: true },
    });
  });

  it("sends only the videos, and no text, with an audio-only request", async () => {
    const { montageRequest } = await import("@/services/montage/montageClient");
    const sent = new URLSearchParams(montageRequest(files, { ...settings, output: "mp3" }).query);
    expect(sent.get("parts")).toBe("voice:6,music:2,clip:4");
  });

  it("still takes the upload of a page loaded before the change", () => {
    const upload = processor.readMontageUpload(new URLSearchParams({ voice: "2", music: "3", picture: "0" }), new Uint8Array(5));
    expect(upload?.parts.map((p) => p.role)).toEqual(["voice", "music"]);
  });

  it("is refused when the lengths do not account for the body", () => {
    const body = new Uint8Array(10);
    for (const parts of ["voice:5,music:4", "voice:10,music:1", "voice:-1,music:11", "verses:10", "other:10"]) {
      expect(processor.readMontageUpload(new URLSearchParams({ parts }), body), parts).toBeNull();
    }
  });

  it("keeps the page's limits equal to the service's, and says them before uploading", async () => {
    const client = await import("@/services/montage/montageClient");
    expect(client.MONTAGE_FILE_LIMITS).toEqual({
      voice: engine.MAX_VOICE_BYTES, music: engine.MAX_MUSIC_BYTES, picture: engine.MAX_PICTURE_BYTES,
      video: engine.MAX_VIDEO_BYTES, total: engine.MAX_MONTAGE_BODY_BYTES,
    });
    expect(client.MONTAGE_COUNTS).toEqual({ voice: engine.MAX_VOICES, music: engine.MAX_TRACKS, clip: engine.MAX_CLIPS });
    expect(client.MAX_VERSES_CHARS).toBe(flow.MAX_VERSES_CHARS);
    const none = { voices: [], music: [], clips: [], verses: "", title: "", credit: "" };
    expect(client.checkMontageFiles(none, "mp4")).toBe("errMissing");
    expect(client.checkMontageFiles({ ...none, clips: [files.clips[0]] }, "mp3")).toBe("errMissing");
    expect(client.checkMontageFiles({ ...none, clips: [files.clips[0]] }, "mp4")).toBeNull();
    expect(client.checkMontageFiles({ ...none, voices: Array(4).fill(new Blob(["a"])) }, "mp3")).toBe("errTooMany");
  });

  it("reads the timeline the function passes on", async () => {
    const { readTimeline } = await import("@/services/montage/montageClient");
    expect(readTimeline("p1@0+3,v2@3+8,x")).toEqual([
      { kind: "photo", index: 1, start: 0, seconds: 3 }, { kind: "video", index: 2, start: 3, seconds: 8 },
    ]);
    expect(readTimeline(null)).toEqual([]);
    const source = readFileSync("supabase/functions/file-convert/index.ts", "utf8");
    expect(source).toContain('"Access-Control-Expose-Headers": "X-Montage-Timeline, X-Montage-Repeated"');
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
    const cases: Array<[number, string?]> = [
      [401], [402], [403], [413], [422], [429], [503], [504], [422, "voice_too_long"], [422, "too_long"],
      [422, "nothing_to_hear"], [422, "bad_clip"], [422, "clip_too_big"],
    ];
    for (const [status, code] of cases) {
      expect(english[`montage.${montageErrorKey(status, code)}`], `${status} ${code}`).toBeTruthy();
    }
    expect(english["montage.errTooMany"]).toBeTruthy();
  });

  it("uses no sentence the dictionaries lack", async () => {
    const english = (await import("@/i18n/en")).default as Record<string, string>;
    const page = readFileSync("src/pages/services/MontageStudio.tsx", "utf8");
    const used = [...page.matchAll(/\b(?:m|say)\("([a-zA-Z]+)"/g)].map((found) => found[1]);
    expect(used.length).toBeGreaterThan(20);
    for (const key of used) expect(english[`montage.${key}`], key).toBeTruthy();
  });
});
