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
    ["transition", "spin"], ["still", "60"], ["sound", "loud"], ["weather", "hail"],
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
    for (const seconds of [10, 60, 150, 300, 316, 600, 900, 1200, 1800, 1816]) {
      const bytes = ((engine.videoKbps(seconds) + engine.audioKbps(seconds)) * 1000 * seconds) / 8;
      if (engine.videoKbps(seconds) < 2200) expect(bytes, `${seconds}s`).toBeLessThan(15.5 * 1024 * 1024);
      expect((engine.mp3Kbps(seconds) * 1000 * seconds) / 8, `mp3 ${seconds}s`).toBeLessThan(15 * 1024 * 1024);
    }
  });
});

describe("a montage longer than five minutes", () => {
  const photo = { kind: "photo" as const, seconds: 0 };

  it("stops at what one WhatsApp message holds, and sooner when a picture moves", () => {
    expect(engine.LONG_MAX_SECONDS).toBe(1800);
    expect(engine.LONG_VIDEO_MAX_SECONDS).toBe(600);
    // The ordinary request still stops at five minutes.
    expect(engine.MAX_TOTAL_SECONDS).toBe(300);
    expect(() => engine.planTimeline({ clips: [{ kind: "video", seconds: 400 }], voiced: null, still: 5 })).toThrow("too_long");
    expect(() => engine.planTimeline({ clips: [photo], voiced: null, still: 5, length: 1900, limit: 1800 })).toThrow("too_long");
    expect(engine.planTimeline({ clips: [photo], voiced: 1700, still: 5, limit: 1800 }).total).toBe(1700);
  });

  it("is drawn smaller, while a short one stays as it was", () => {
    expect(engine.frameFor("portrait", 1200)).toEqual({ w: 360, h: 640 });
    expect(engine.frameFor("landscape", 301)).toEqual({ w: 640, h: 360 });
    expect(engine.audioKbps(300)).toBe(128);
    expect(engine.audioKbps(1800)).toBe(48);
    expect(engine.mp3Kbps(300)).toBe(192);
    expect(engine.mp3Kbps(1800)).toBe(64);
  });

  it("never describes more scenes than a response header and a message can carry", () => {
    const clips = [{ kind: "video" as const, seconds: 2 }];
    const { segments } = engine.planTimeline({ clips, voiced: 400, still: 5, limit: 1800 });
    expect(segments.length).toBeGreaterThan(40);
    expect(engine.describeTimeline(segments, clips).split(",")).toHaveLength(40);
  });
});

describe("trimming a long recording", () => {
  it("never reverses it, and leaves a short one as it was", () => {
    const chain = (options: Record<string, unknown>) =>
      engine.voiceArgs("in", "out", { denoise: false, ...options }).join(" ");
    expect(chain({}).match(/areverse/g)).toHaveLength(2);
    expect(chain({ long: true, end: 1700.2 })).not.toContain("areverse");
    expect(chain({ long: true, end: 1700.2 })).toContain("atrim=end=1700.2");
    expect(chain({ long: true })).not.toContain("atrim");
  });

  it("finds the silence it ends on, and not a pause in the middle", () => {
    const pause = ["silence_start: 10.5", "silence_end: 11.2 | silence_duration: 0.7"];
    const report = (...more: string[]) => [...pause, ...more].join("\n");
    expect(engine.trailingSilence(report(), 600)).toBeNull();
    expect(engine.trailingSilence(report("silence_start: 590"), 600)).toBe(590.15);
    expect(engine.trailingSilence(report("silence_start: 590", "silence_end: 600 | silence_duration: 10"), 600)).toBe(590.15);
    expect(engine.trailingSilence("", 600)).toBeNull();
    expect(engine.trailingSilence("silence_start: 590", 0)).toBeNull();
  });
});

describe("a montage that outlasts its request", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  it("answers at once when it is quick, and carries on when it is not", async () => {
    const jobs = await import("../../services/media-processor/src/montagejobs.mjs");
    await expect(jobs.within(Promise.resolve("made"), 1000)).resolves.toEqual({ made: "made" });
    await expect(jobs.within(Promise.reject(new Error("no")), 1000)).resolves.toHaveProperty("error");
    await expect(jobs.within(new Promise(() => {}), 10)).resolves.toBeNull();
  });

  it("keeps the finished file under an id nobody can guess, and forgets it", async () => {
    const jobs = await import("../../services/media-processor/src/montagejobs.mjs");
    const store = jobs.createMontageJobs();
    let finish: (value: unknown) => void = () => {};
    const id = store.keep(new Promise((resolve) => { finish = resolve; }));
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(store.status(id)).toEqual({ state: "running" });
    await expect(store.result(id)).resolves.toBeNull();
    finish({ bytes: Buffer.from("montage"), headers: { "content-type": "audio/mpeg" } });
    await settle();
    expect(store.status(id)).toEqual({ state: "done" });
    const done = await store.result(id);
    expect(done?.bytes.toString()).toBe("montage");
    expect(done?.headers).toEqual({ "content-type": "audio/mpeg" });
    store.drop(id);
    expect(store.status(id)).toBeNull();
    expect(store.status("../etc")).toBeNull();
  });

  it("says by name why a render failed", async () => {
    const jobs = await import("../../services/media-processor/src/montagejobs.mjs");
    const store = jobs.createMontageJobs();
    const id = store.keep(Promise.reject(Object.assign(new Error("timeout"), { code: "timeout" })));
    await settle();
    expect(store.status(id)).toEqual({ state: "failed", reason: "timeout" });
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

describe("the finish", () => {
  const frame = { w: 720, h: 1280 };
  const clips = [{ kind: "photo" }, { kind: "photo" }, { kind: "video" }];
  const segments = [
    { clip: 0, start: 0, seconds: 5 }, { clip: 1, start: 5, seconds: 5 }, { clip: 2, start: 10, seconds: 8 },
  ];

  it("polishes the voice before it is compressed, without letting the boosts clip", () => {
    const chain = engine.voiceArgs("a", "b", { denoise: false }).join(" ");
    expect(chain).toMatch(/volume=-4dB,equalizer=.*deesser=.*acompressor=/);
  });

  it("builds a room from noise and measures it rather than trusting the filter's gain", () => {
    expect(engine.impulseArgs(engine.ROOMS.hall, "i.wav").join(" ")).toContain("aevalsrc");
    expect(engine.wetArgs("v.wav", "i.wav", engine.ROOMS.hall, "w.wav").join(" ")).toContain("afir[out]");
    expect(engine.roomArgs("v.wav", "w.wav", -9, "r.wav").join(" ")).toContain("volume=-9dB[room]");
  });

  it("finds where the music strikes, and nothing in a held tone", () => {
    const rate = 8000;
    const tone = (i: number) => Math.sin((2 * Math.PI * 220 * i) / rate);
    const beat = Int16Array.from({ length: rate * 4 }, (_, i) => 20000 * tone(i) * Math.exp(-12 * ((i / rate) % 1)));
    const hits: number[] = engine.findHits(beat);
    for (const second of [1, 2, 3]) expect(hits.some((h) => Math.abs(h - second) < 0.05), `${second}`).toBe(true);
    const held = Int16Array.from({ length: rate * 4 }, (_, i) => 8000 * tone(i));
    expect(engine.findHits(held).filter((h: number) => h > 0.1)).toEqual([]);
    expect(engine.findHits(new Int16Array(0))).toEqual([]);
  });

  it("moves a change of photo onto a hit, and never a video's edges", () => {
    const moved = engine.snapToHits(segments, clips, [5.4, 10.3]);
    expect(moved[0]).toEqual({ clip: 0, start: 0, seconds: 5.4 });
    expect(moved[1]).toEqual({ clip: 1, start: 5.4, seconds: 4.6 });
    expect(moved[2]).toEqual(segments[2]);
    expect(engine.snapToHits(segments, clips, [6, 2])).toEqual(segments);
    expect(segments[0].seconds).toBe(5);
  });

  const segment = (extra: Record<string, unknown>) => engine.segmentArgs({
    source: { kind: "photo", file: "p.jpg" }, output: "o.mp4", frame, at: 0, frames: 96, index: 0,
    first: false, last: false, motion: true, transition: "fade", script: null, kbps: 500, ...extra,
  }).join(" ");

  it("dissolves out of the picture the scene before ended on", () => {
    const joined = segment({ tail: "tail.jpg", script: "text.ass" });
    expect(joined).toContain("-i tail.jpg");
    expect(joined).toContain("fade=t=out:st=0:d=0.7:alpha=1[before]");
    expect(joined).toContain("[now][before]overlay=eof_action=pass[changed];[changed]");
    expect(joined).not.toContain("fade=t=in");
    // Words go over the dissolve, not into one side of it.
    expect(joined.indexOf("ass=text.ass")).toBeGreaterThan(joined.indexOf("overlay="));
    expect(segment({ tail: "tail.jpg", transition: "cut" })).not.toContain("[before]");
    expect(segment({ tail: "tail.jpg", first: true })).not.toContain("[before]");
  });

  it("closes in on one photo and drifts across the next, zooming only when asked", () => {
    expect(segment({ zoom: true })).toContain("perspective=");
    expect(segment({ zoom: true, index: 1 })).not.toContain("perspective=");
    expect(segment({ zoom: false })).not.toContain("perspective=");
    expect(segment({ zoom: true, motion: false })).not.toMatch(/perspective=|crop=/);
  });

  it("underlines the title and the credit, and nothing when there is neither", () => {
    const rules = (options: Record<string, unknown>) =>
      engine.versesScript([], frame, { total: 30, ...options }).match(/,Accent,/g)?.length ?? 0;
    expect(rules({ title: "عنوان", credit: "visionex" })).toBe(2);
    expect(rules({})).toBe(0);
    expect(engine.versesScript([], frame, { title: "عنوان" })).toContain("Style: Title,Noto Kufi Arabic,");
    expect(engine.versesScript([], frame, { title: "Title" })).toContain("Style: Title,Noto Sans,");
  });
});

describe("ready music and recorded sounds", () => {
  const at30 = (kind: string, recorded: string | null) => engine.effectArgs(kind, 30, "o.wav", recorded).join(" ");

  it("repeats a recorded bed to length, plays a recorded stroke once, and generates without a file", () => {
    expect(at30("rain", "rain.flac")).toMatch(/-stream_loop -1 -i rain\.flac -t 30 /);
    expect(at30("chime", "chime.wav")).not.toMatch(/stream_loop|lavfi/);
    expect(at30("waves", null)).toContain("lavfi");
  });

  it("has a track for every mood and a recording for every added sound", () => {
    expect(Object.keys(engine.READY_MUSIC)).toEqual(Object.keys(engine.STYLES));
    expect(Object.keys(engine.RECORDED_SOUNDS)).toEqual(engine.SOUND_EFFECTS.filter((s: string) => s !== "none"));
    const made = readFileSync("services/media-processor/assets.sh", "utf8");
    for (const name of [...Object.values(engine.READY_MUSIC), ...Object.values(engine.RECORDED_SOUNDS)]) {
      expect(made, String(name)).toContain(`$out/${name}`);
    }
  });

  it("fetches every source over a checksum", () => {
    const image = readFileSync("services/media-processor/Dockerfile", "utf8");
    const block = image.slice(image.indexOf("COPY assets.sh"), image.indexOf("# ── Who it runs as"));
    const named = [...block.matchAll(/curl -fsSL -o "?([\w$]+\.\w+)/g)].map((m) => m[1]);
    const summed = [...block.matchAll(/^\s+[0-9a-f]{64} (\S+) \\\r?$/gm)].map((m) => m[1]);
    expect(named).toHaveLength(7);
    expect(summed).toHaveLength(10);
    for (const name of named.filter((n) => !n.includes("$"))) expect(summed, name).toContain(name);
    expect(block).toContain("sha256sum -c -");
  });

  it("is asked for only when it is wanted", () => {
    const asked = (query: string) =>
      engine.readMontageOptions(new URLSearchParams(`${query}&parts=voice:10`)).options.ready;
    expect(asked("output=mp3")).toBe(false);
    expect(asked("output=mp3&ready=1")).toBe(true);
    // There has to be something of the sender's to lay it under.
    expect(engine.readMontageOptions(new URLSearchParams("ready=1&parts=")).ok).toBe(false);
  });

  it("is a button at the music step, until music is sent", () => {
    const ids = (items: Item[]) => {
      const message = flow.montagePrompt("music", "en", undefined, at("music", items)).interactive;
      return (message.type === "button"
        ? message.action.buttons.map((b) => b.reply.id)
        : message.action.sections.flatMap((s) => s.rows.map((r) => r.id)));
    };
    expect(ids([{ role: "voice", id: "v", kind: "audio" }])).toEqual(["mtg:skip", "mtg:ready", "mtg:cancel"]);
    expect(ids([{ role: "music", id: "m", kind: "audio" }])).not.toContain("mtg:ready");
  });

  it("asks its mood, is named before the render and goes with the job", () => {
    const { draft, rows, last } = play([audio("v"), tap("next"), tap("ready"), tap("next")]);
    expect(draft).toMatchObject({ stage: "style", ready: true });
    const chosen = flow.advanceMontage({ ...draft, items: rows }, tap("style:emotional"), "ar")!;
    expect(chosen.draft!.stage).toBe("confirm");
    expect(JSON.stringify(chosen.message)).toContain("🎵");
    expect(flow.montageJobOptions({ ...chosen.draft!, items: rows })).toMatchObject({ ready: true, style: "emotional" });
    expect(last).toBeTruthy();
  });

  it("is dropped by skipping, and gives way to music that was sent", () => {
    const skipped = flow.advanceMontage({ ...at("music"), ready: true }, tap("skip"), "en")!;
    expect(skipped.draft!.ready).toBe(false);
    const own: Item[] = [{ role: "music", id: "m", kind: "audio" }];
    expect(flow.montageJobOptions({ ...at("confirm", own), ready: true })).not.toHaveProperty("ready");
  });

  it("leaves silent pictures a video", () => {
    const { draft } = play([tap("skip"), tap("ready"), image("p"), tap("next"), tap("style:calm")]);
    expect(draft).toMatchObject({ stage: "shape", output: "mp4", ready: true });
  });

  it("travels from the website only without music of one's own", async () => {
    const { montageRequest } = await import("@/services/montage/montageClient");
    const settings = { output: "mp3", style: "calm", level: "normal", shape: "portrait", intro: "", sound: "",
      transition: "fade", voicefx: "auto", fx: "none", look: "none", length: "0", captions: "speech",
      motion: "gentle", weather: "none", denoise: false, ready: true } as const;
    const voice = new Blob(["v"]);
    const query = (music: Blob[]) =>
      montageRequest({ voices: [voice], music, clips: [], verses: "", title: "", credit: "" }, settings).query;
    expect(query([])).toContain("ready=1");
    expect(query([new Blob(["m"])])).not.toContain("ready=");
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

// No pictures, so the mood is the last question: audio needs no choosing.
const TO_CONFIRM_MP3 = [audio("v"), tap("next"), audio("m"), tap("next"), tap("skip"), tap("style:calm")];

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
    // Photos with nothing to hear are a video: audio is not even offered.
    const photos = play([tap("skip"), tap("skip"), image("p"), tap("next")]);
    expect(photos.draft).toMatchObject({ stage: "shape", output: "mp4" });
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
    const { draft, rows } = play([
      audio("v"), tap("next"), audio("m"), tap("next"), video("c"), tap("next"),
      tap("style:calm"), tap("out:mp3"), tap("go"),
    ]);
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
    const { draft } = play([
      audio("v"), text("التالي"), audio("m"), text("التالي"), video("c"), text("التالي"), text("هادئ"), text("صوت فقط"),
    ]);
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
    const body = source.slice(from, source.indexOf('stage = "subscription_gate";', from));
    expect(from).toBeGreaterThan(-1);
    expect(body.length).toBeGreaterThan(200);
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
  const stages = [
    "kind", "length", "voice", "music", "visuals", "style", "output", "shape", "titles", "verses", "confirm", "done",
    "effects", "voiceEffect", "soundEffect", "look", "transition", "describeAsk", "order",
  ] as const;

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
        ["done, few", flow.montagePrompt("done", language, undefined, at("done", [{ role: "clip", id: "c", kind: "video" }]))] as const,
        ["done, voice", flow.montagePrompt("done", language, undefined, at("done", [{ role: "voice", id: "v", kind: "audio" }]))] as const,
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

// ── Nothing is asked about what was not sent ──────────────────────────────

const VOICE: Item = { role: "voice", id: "v", kind: "audio" };
const MUSIC: Item = { role: "music", id: "m", kind: "audio" };
const PHOTO: Item = { role: "clip", id: "p", kind: "image" };
const FILM: Item = { role: "clip", id: "c", kind: "video" };

const offered = (items: Item[], extra: Partial<Draft> = {}) => {
  const message = flow.montagePrompt("done", "en", undefined, { ...at("done", items), output: "mp4", ...extra }).interactive;
  const rows = message.type === "button"
    ? message.action.buttons.map((b) => b.reply.id)
    : message.action.sections.flatMap((s) => s.rows.map((r) => r.id));
  return rows.map((id) => id.replace("mtg:", ""));
};

describe("a skipped step", () => {
  it("is never asked about after the files: no music, no mood", () => {
    const { draft } = play([audio("v"), tap("next"), tap("skip"), image("p"), tap("next")]);
    expect(draft.stage).toBe("output");
    expect(draft.style).toBeUndefined();
  });

  it("goes straight to the video's shape when only silent pictures were sent", () => {
    const { draft } = play([tap("skip"), tap("skip"), image("p"), tap("next")]);
    expect(draft).toMatchObject({ stage: "shape", output: "mp4" });
  });

  it("sends change back to the first question this montage has", () => {
    const changed = (items: Item[]) =>
      flow.advanceMontage({ ...at("done", items), output: "mp4" }, tap("change"), "en")!.draft!.stage;
    expect(changed([VOICE, MUSIC])).toBe("style");
    expect(changed([VOICE, PHOTO])).toBe("output");
    expect(changed([PHOTO])).toBe("shape");
    expect(changed([MUSIC])).toBe("style");
  });

  it.each<[string, Item[], string[]]>([
    ["photos and videos without music", [PHOTO, FILM], ["adj:sound", "open:effects", "change", "finish"]],
    ["only photos", [PHOTO], ["open:effects", "change", "finish"]],
    ["a recording alone", [VOICE], ["adj:denoise", "open:effects", "finish"]],
    ["a recording with pictures", [VOICE, PHOTO], ["adj:denoise", "open:effects", "change", "finish"]],
    ["music alone", [MUSIC], ["open:effects", "change", "finish"]],
    ["music over photos", [MUSIC, PHOTO], ["open:effects", "change", "finish"]],
    ["music under a video", [MUSIC, FILM],
      ["adj:louder", "adj:softer", "adj:sound", "open:effects", "change", "finish"]],
    ["a recording with music: every sound button, none about video", [VOICE, MUSIC],
      ["adj:louder", "adj:softer", "adj:intro", "adj:denoise", "open:effects", "change", "finish"]],
  ])("offers after %s only what can be heard", (_name, items, expected) => {
    expect(offered(items)).toEqual(expected);
  });

  it("drops a change that has nowhere left to go", () => {
    expect(offered([VOICE, MUSIC], { level: "high", intro: "12", denoise: true }))
      .toEqual(["adj:softer", "open:effects", "change", "finish"]);
    expect(offered([VOICE, MUSIC], { level: "low" })).not.toContain("adj:softer");
    // A mood that starts at eight seconds gets twelve, not the same file again.
    const longer = flow.advanceMontage({ ...at("done", [VOICE, MUSIC]), style: "emotional" }, tap("adj:intro"), "en")!;
    expect(longer.render?.intro).toBe("12");
  });

  it("does not render from an older message's button about music that was never sent", () => {
    const step = flow.advanceMontage({ ...at("done", [VOICE]), output: "mp3" }, tap("adj:louder"), "en")!;
    expect(step.render).toBeUndefined();
    expect(step.draft?.stage).toBe("done");
    expect(JSON.stringify(step.message?.interactive)).not.toContain("adj:louder");
  });

  it("never makes an audio file of videos with their sound off", () => {
    const step = flow.advanceMontage({ ...at("done", [FILM]), output: "mp3", sound: "full" }, tap("adj:sound"), "en")!;
    expect(step.render?.sound).toBe("low");
  });

  it("mentions the recording's pauses only when there is a recording", () => {
    const timing = (items: Item[], language: "ar" | "ja") =>
      flow.montagePrompt("verses", language, undefined, at("verses", items)).text
        .includes(strings.montageSay("versesTiming", language));
    expect(timing([VOICE, PHOTO], "ar")).toBe(true);
    expect(timing([PHOTO], "ar")).toBe(false);
    expect(timing([MUSIC, PHOTO], "ja")).toBe(false);
  });

  it("reads back the files a queued render named", () => {
    const items = [VOICE, MUSIC, PHOTO, FILM];
    expect(flow.montageJobItems(flow.montageJobOptions({ ...at("confirm", items), output: "mp4" }))).toEqual(items);
    expect(flow.montageJobItems(null)).toEqual([]);
  });

  it("leaves no echo and no silent lead-in when there is no music", () => {
    const graph = (music: string | null) => engine.mixArgs({
      voice: "v.wav", music, output: "o.wav", style: engine.STYLES.emotional, intro: 8, total: 30,
    }).join(" ");
    // The mood's room belongs to the music; the mix itself adds no echo.
    expect(engine.roomFor("auto", engine.STYLES.emotional, true)).toBe(engine.ROOMS.hall);
    expect(engine.roomFor("auto", engine.STYLES.emotional, false)).toBeNull();
    expect(graph(null)).not.toContain("aecho");
    expect(engine.BARE_EDGES.intro + engine.BARE_EDGES.outro).toBeLessThan(2);
  });
});

describe("without pictures or videos", () => {
  it.each<[string, Input[]]>([
    ["a recording with music", [audio("v"), tap("next"), audio("m"), tap("next"), tap("skip"), tap("style:calm")]],
    ["a recording alone", [audio("v"), tap("next"), tap("skip"), tap("skip")]],
    ["music alone", [tap("skip"), audio("m"), tap("next"), tap("skip"), tap("style:powerful")]],
  ])("makes %s as audio without ever mentioning a video", (_name, inputs) => {
    const { draft, rows, last } = play(inputs);
    expect(draft).toMatchObject({ stage: "confirm", output: "mp3" });
    const ready = flow.advanceMontage({ ...draft, items: rows }, tap("go"), "ar")!;
    expect(ready.render?.output).toBe("mp3");
    expect(JSON.stringify(last.message?.interactive)).not.toMatch(/out:|shape:|adj:sound|open:look|open:transition/);
  });
});

const menu = (stage: Draft["stage"], items: Item[], extra: Partial<Draft> = {}) => {
  const message = flow.montagePrompt(stage, "en", undefined, { ...at(stage, items), ...extra });
  const rows = message.interactive.type === "button"
    ? message.interactive.action.buttons.map((b) => b.reply.id)
    : message.interactive.action.sections.flatMap((s) => s.rows.map((r) => r.id));
  return { ids: rows.map((id) => id.replace("mtg:", "")), text: message.text };
};

describe("the effects", () => {
  const SECOND: Item = { role: "clip", id: "q", kind: "image" };

  it("offers only the lists this montage can use", () => {
    expect(menu("effects", [VOICE, MUSIC], { output: "mp3" }).ids)
      .toEqual(["open:voiceEffect", "open:soundEffect", "open:confirm"]);
    expect(menu("effects", [MUSIC, PHOTO], { output: "mp4" }).ids)
      .toEqual(["open:soundEffect", "open:look", "open:motion", "open:weather", "open:confirm"]);
    expect(menu("effects", [VOICE, PHOTO, SECOND], { output: "mp4" }).ids)
      .toEqual([
        "open:voiceEffect", "open:soundEffect", "open:look", "open:transition", "open:motion", "open:weather",
        "open:confirm",
      ]);
    // A video moves as it was filmed: there is no photo here to move.
    const film: Item = { role: "clip", id: "f", kind: "video" };
    expect(menu("effects", [VOICE, film], { output: "mp4" }).ids)
      .toEqual(["open:voiceEffect", "open:soundEffect", "open:look", "open:weather", "open:confirm"]);
    expect(menu("soundEffect", [VOICE], { output: "mp3" }).ids).not.toContain("soundEffect:whoosh");
    expect(menu("soundEffect", [PHOTO, SECOND], { output: "mp4" }).ids).toContain("soundEffect:whoosh");
    expect(menu("voiceEffect", [VOICE], { output: "mp3" }).ids).not.toContain("voiceEffect:auto");
    expect(menu("voiceEffect", [VOICE, MUSIC], { output: "mp3" }).ids).toContain("voiceEffect:auto");
  });

  it("collects several, names them, and renders them", () => {
    const { draft, rows, last } = play([
      audio("v"), tap("next"), tap("skip"), image("a"), image("b"), tap("next"),
      tap("out:mp4"), tap("shape:square"), tap("titles:none"), tap("verses:none"),
      tap("open:effects"), tap("open:voiceEffect"), tap("voiceEffect:hall"),
      tap("open:soundEffect"), tap("soundEffect:whoosh"), tap("open:look"), tap("look:cinema"),
      tap("open:transition"), tap("transition:white"), tap("open:confirm"),
    ]);
    expect(draft.stage).toBe("confirm");
    for (const key of ["voiceHall", "soundWhoosh", "lookCinema", "transWhite"] as const) {
      expect(last.message?.text, key).toContain(strings.montageSay(key, "ar"));
    }
    const ready = flow.advanceMontage({ ...draft, items: rows }, tap("go"), "ar")!;
    expect(flow.montageJobOptions(ready.render!)).toMatchObject({
      voicefx: "hall", fx: "whoosh", look: "cinema", transition: "white",
    });
  });

  it("can be changed after listening, without sending the files again", () => {
    const heard = { ...at("done", [VOICE]), output: "mp3" as const };
    const opened = flow.advanceMontage(heard, tap("open:effects"), "ar")!;
    const picked = flow.advanceMontage(
      { ...opened.draft!, stage: "soundEffect", items: [VOICE] }, tap("soundEffect:rain"), "ar",
    )!;
    expect(picked.draft).toMatchObject({ stage: "effects", fx: "rain" });
    expect(picked.render).toBeUndefined();
  });

  it("can be typed, and does not list what no longer applies", () => {
    const typed = flow.advanceMontage(
      { ...at("soundEffect", [VOICE]), output: "mp3" }, text(strings.montageSay("soundWaves", "ar")), "ar",
    )!;
    expect(typed.draft?.fx).toBe("waves");
    // A sweep chosen for a video is not heard once the result is audio.
    const summary = (output: "mp3" | "mp4") =>
      menu("confirm", [VOICE, PHOTO, SECOND], { output, fx: "whoosh", look: "bw" }).text;
    const named = [strings.montageSay("soundWhoosh", "en"), strings.montageSay("lookBw", "en")];
    for (const name of named) {
      expect(summary("mp4")).toContain(name);
      expect(summary("mp3")).not.toContain(name);
    }
  });

  it("is accepted by the service, name for name", () => {
    const known: Record<string, readonly string[]> = {
      voicefx: Object.keys(engine.VOICE_EFFECTS), fx: engine.SOUND_EFFECTS,
      look: Object.keys(engine.LOOKS), transition: engine.TRANSITIONS, weather: Object.keys(engine.WEATHER),
    };
    const lists = {
      voiceEffect: "voicefx", soundEffect: "fx", look: "look", transition: "transition", weather: "weather",
    } as const;
    const everything = [VOICE, MUSIC, PHOTO, SECOND];
    for (const [stage, field] of Object.entries(lists)) {
      const values = menu(stage as Draft["stage"], everything, { output: "mp4" }).ids
        .filter((id) => id.startsWith(`${stage}:`)).map((id) => id.split(":")[1]);
      expect([...values].sort(), stage).toEqual([...known[field]].sort());
      for (const value of values) {
        expect(options({ [field]: value }).ok, `${field}=${value}`).toBe(true);
      }
      expect(options({ [field]: "loud" }).ok).toBe(false);
    }
  });

  it("shapes the voice, adds its sound to the mix and colours the picture", () => {
    const graph = (voicefx: string, effects: string | null = null) => engine.mixArgs({
      voice: "v.wav", music: null, effects, voicefx, output: "o.wav", style: engine.STYLES.calm, intro: 1, total: 20,
    }).join(" ");
    expect(engine.roomFor("hall", engine.STYLES.calm, false)).toBe(engine.ROOMS.hall);
    expect(engine.roomFor("room", engine.STYLES.calm, false)).toBe(engine.ROOMS.light);
    expect(engine.roomFor("radio", engine.STYLES.calm, true)).toBeNull();
    // A room is a stem of its own, never a filter in the mix.
    expect(graph("hall")).not.toContain("undefined");
    expect(graph("hall")).not.toContain("[object");
    expect(graph("radio")).toContain("lowpass=f=3000");
    expect(graph("auto")).not.toContain("aecho");
    expect(graph("none", "added.wav")).toContain("-i added.wav");
    const frame = { w: 720, h: 1280 };
    const still = engine.stillArgs({ input: "a.jpg", output: "s.jpg", frame, motion: false, orientation: 1, look: "bw" });
    expect(still.join(" ")).toContain("hue=s=0");
    const segment = (transition: string, first: boolean) => engine.segmentArgs({
      source: { kind: "video", file: "c.mp4" }, output: "o.mp4", frame, at: 0, frames: 100, index: 1,
      first, last: false, motion: false, transition, script: null, kbps: 500, look: "warm",
    }).join(" ");
    expect(segment("white", false)).toContain("color=white");
    expect(segment("white", true)).toMatch(/fade=t=in:st=0:d=1\.2,/);
    expect(segment("fade", false)).not.toContain("color=white");
    expect(segment("fade", false)).toContain("lutyuv");
  });

  it("sends the movement and the weather as the service reads them", () => {
    const sent = (extra: Partial<Draft>) => {
      const job = flow.montageJobOptions({ ...at("done", [VOICE, PHOTO, SECOND]), output: "mp4", ...extra });
      const asked = Object.fromEntries(
        ["motion", "weather"].flatMap((name) => (typeof job[name] === "string" ? [[name, job[name] as string]] : [])),
      );
      return options(asked).options;
    };
    expect(sent({})).toMatchObject({ motion: true, lively: false, weather: "none" });
    expect(sent({ motion: "lively", weather: "snow" })).toMatchObject({ motion: true, lively: true, weather: "snow" });
    expect(sent({ motion: "still", weather: "none" })).toMatchObject({ motion: false, lively: false, weather: "none" });
  });

  it("draws the weather under the words, and the newer changes out of the scene before", () => {
    const frame = { w: 720, h: 1280 };
    const segment = (extra: Record<string, unknown>) => {
      const args = engine.segmentArgs({
        source: { kind: "photo", file: "s.jpg" }, output: "o.mp4", frame, at: 90, frames: 90, index: 1,
        first: false, last: false, motion: true, transition: "cut", script: "words.ass", kbps: 500, ...extra,
      });
      return args[args.indexOf("-filter_complex") + 1] ?? "";
    };
    const rain = segment({ weather: { file: "weather.png", kind: "rain", offset: 3 } });
    expect(rain.indexOf("overlay=")).toBeGreaterThan(-1);
    expect(rain.indexOf("overlay=")).toBeLessThan(rain.indexOf("ass=words.ass"));
    // Counted from the start of the whole montage, so it does not jump at a new photo.
    expect(rain).toContain("(t+3)");
    expect(segment({ transition: "slide", tail: "tail.jpg" })).toContain("xfade=transition=slideleft");
    expect(segment({ transition: "circle", tail: "tail.jpg" })).toContain("xfade=transition=circleopen");
    // Black dips like white, without being told a colour.
    const dip = engine.segmentArgs({
      source: { kind: "video", file: "c.mp4" }, output: "o.mp4", frame, at: 0, frames: 90, index: 1,
      first: false, last: false, motion: false, transition: "black", script: null, kbps: 500,
    }).join(" ");
    expect(dip).toContain("fade=t=in:st=0:d=0.4");
    expect(dip).not.toContain("color=white");
  });

  it("scatters the flakes by their place, not by a generator that restarts in each slice", () => {
    const sheet = engine.weatherArgs({ output: "w.png", frame: { w: 720, h: 1280 }, kind: "snow" }).join(" ");
    expect(sheet).not.toContain("random(");
    expect(sheet).toContain("sin(X*");
  });

  it("tells rain to see from rain to hear, and takes movement said in words", () => {
    const done = { ...at("done", [VOICE, PHOTO]), output: "mp4" as const };
    const said = (words: string, draft: Draft = done) => flow.advanceMontage(draft, text(words), "ar")?.render;
    expect(said("ضيف مطر")).toMatchObject({ fx: "rain" });
    expect(said("ضيف مطر")?.weather).toBeUndefined();
    expect(said("ضيف مطر على الصور")).toMatchObject({ weather: "rain" });
    expect(said("حط تلج")).toMatchObject({ weather: "snow" });
    expect(said("شيل التلج", { ...done, weather: "snow" })).toMatchObject({ weather: "none" });
    expect(said("ضيف حركة")).toMatchObject({ motion: "lively" });
    expect(said("بدون حركة")).toMatchObject({ motion: "still" });
    // An audio file has no picture for snow to fall on.
    expect(said("حط تلج", { ...at("done", [VOICE]), output: "mp3" })).toBeUndefined();
  });

  it("places a bell at both ends and a sweep before every new scene", () => {
    expect(engine.effectStarts("chime", 20, [])).toEqual([0, 17.5]);
    expect(engine.effectStarts("whoosh", 9, [{ start: 0 }, { start: 3 }, { start: 6 }])).toEqual([2.55, 5.55]);
    expect(engine.effectStarts("whoosh", 9, [])).toEqual([]);
  });
});

const KIND_IDS = Object.keys(flow.MONTAGE_KINDS) as Array<keyof typeof flow.MONTAGE_KINDS>;

/** A studio opened and told what is being made. */
const making = (kind: string) =>
  flow.advanceMontage(flow.startMontage("ar", "d").draft!, tap(`kind:${kind}`), "ar")!;

describe("what is being made", () => {
  it("is the first question, with every kind on one list", () => {
    const first = flow.startMontage("ar", "d");
    expect(first.draft?.stage).toBe("kind");
    const message = first.message!.interactive;
    expect(message.type).toBe("list");
    if (message.type !== "list") return;
    const ids = message.action.sections.flatMap((s) => s.rows.map((r) => r.id));
    expect(ids).toEqual([...KIND_IDS.map((k) => `mtg:kind:${k}`), "mtg:cancel"]);
    expect(ids.length).toBeLessThanOrEqual(10);
  });

  it.each(KIND_IDS.filter((k) => k !== "free"))("words the questions for %s in every language", (kind) => {
    const name = flow.MONTAGE_KINDS[kind].name;
    for (const language of SUPPORTED_LANGUAGES) {
      const draft = { ...at("voice", [{ role: "clip", id: "p", kind: "image" }]), kind } as Draft;
      const say = (stage: Draft["stage"]) => flow.montagePrompt(stage, language, undefined, draft).text;
      const words = (part: string) =>
        strings.montageSay(`${name}${part}` as Parameters<typeof strings.montageSay>[0], language);
      expect(say("voice"), language).toContain(words("Hint"));
      expect(say("titles"), language).toContain(words("Titles"));
      expect(say("titles"), language).toContain(strings.montageSay("orSkip", language));
      expect(say("verses"), language).toContain(words("Lines"));
    }
  });

  it("keeps the general questions for something else", () => {
    const step = making("free");
    expect(step.draft).toMatchObject({ stage: "voice", kind: "free" });
    const titles = flow.montagePrompt("titles", "en", undefined, { ...at("titles"), kind: "free" });
    expect(titles.text).toContain(strings.montageSay("sendTitles", "en"));
  });

  it("starts its effects where the kind does, and names them before the render", () => {
    expect(making("occasion").draft).toMatchObject({ fx: "chime", look: "warm", transition: "white" });
    const ready = menu("confirm", [VOICE, PHOTO, { role: "clip", id: "q", kind: "image" }], {
      output: "mp4", kind: "ad", ...flow.MONTAGE_KINDS.ad.starts,
    });
    expect(ready.text).toContain(strings.montageSay("soundWhoosh", "en"));
    expect(ready.text).toContain(strings.montageSay("transCut", "en"));
  });

  it("starts only with effects the menus offer", () => {
    for (const kind of KIND_IDS) {
      for (const [field, value] of Object.entries(flow.MONTAGE_KINDS[kind].starts)) {
        const known: Record<string, readonly string[]> = {
          voicefx: Object.keys(engine.VOICE_EFFECTS), fx: engine.SOUND_EFFECTS,
          look: Object.keys(engine.LOOKS), transition: engine.TRANSITIONS,
        };
        expect(known[field], `${kind} ${field}`).toContain(value);
      }
    }
  });

  it("is the same list on the website", async () => {
    const client = await import("@/services/montage/montageClient");
    expect(Object.fromEntries(Object.entries(client.MONTAGE_KINDS))).toEqual(flow.MONTAGE_KINDS);
  });

  const AD_PICTURES: Input[] = [tap("kind:ad"), tap("skip"), tap("skip"), image("a"), image("b"), tap("next")];

  it("asks an advert's length only when no recording decides it", () => {
    const silent = play(AD_PICTURES, flow.startMontage("ar", "d").draft!);
    expect(silent.draft.stage).toBe("length");
    const chosen = flow.advanceMontage({ ...silent.draft, items: silent.rows }, tap("len:30"), "ar")!;
    expect(chosen.draft).toMatchObject({ stage: "shape", length: "30" });
    expect(flow.montageJobOptions({ ...chosen.draft!, items: silent.rows })).toMatchObject({ length: "30" });

    const spoken = play(
      [tap("kind:ad"), audio("v"), tap("next"), tap("skip"), image("a"), tap("next")],
      flow.startMontage("ar", "d").draft!,
    );
    expect(spoken.draft.stage).toBe("output");
    expect(flow.montageJobOptions({ ...spoken.draft, length: "30", items: spoken.rows })).not.toHaveProperty("length");
  });

  it("asks the length again on change, and not of other kinds", () => {
    const items: Item[] = [{ role: "clip", id: "p", kind: "image" }];
    const changed = (kind: "ad" | "memories") =>
      flow.advanceMontage({ ...at("confirm", items), kind, output: "mp4" }, tap("change"), "ar")!.draft!.stage;
    expect(changed("ad")).toBe("length");
    expect(changed("memories")).toBe("shape");
  });

  it("writes an explanation under its pictures, with no word about pauses", () => {
    const items: Item[] = [VOICE, PHOTO];
    const draft = { ...at("verses", items), kind: "explainer" as const, output: "mp4" as const };
    expect(flow.montagePrompt("verses", "ar", undefined, draft).text)
      .not.toContain(strings.montageSay("versesTiming", "ar"));
    expect(flow.montageJobOptions(draft)).toMatchObject({ captions: "scenes" });
    expect(flow.montageJobOptions({ ...draft, kind: "ad" })).not.toHaveProperty("captions");
  });
});

describe("a length that was asked for", () => {
  const photo = { kind: "photo", seconds: 0 };
  const film = (seconds: number) => ({ kind: "video", seconds });

  it("shows every file: short videos whole, the rest shared evenly", () => {
    const shares = engine.shareLength([photo, film(2), photo, film(40)], 30);
    expect(shares[1]).toBe(2);
    for (const i of [0, 2, 3]) expect(shares[i]).toBeCloseTo(28 / 3, 6);
    const plan = engine.planTimeline({ clips: [photo, photo, film(40)], voiced: null, still: 5, length: 15 });
    expect(plan.total).toBe(15);
    expect(plan.segments.map((s) => s.clip)).toEqual([0, 1, 2]);
    expect(plan.segments.map((s) => s.seconds)).toEqual([5, 5, 5]);
  });

  it("repeats videos that are too short to fill it", () => {
    const plan = engine.planTimeline({ clips: [film(4)], voiced: null, still: 5, length: 15 });
    expect([plan.total, plan.repeated, plan.segments.length]).toEqual([15, true, 4]);
  });

  it("never cuts a recording to fit one", () => {
    const plan = engine.planTimeline({ clips: [photo], voiced: 48, still: 5, length: 15 });
    expect(plan.total).toBe(48);
  });

  it("is one of the offered lengths", () => {
    for (const length of engine.LENGTHS) expect(options({ length }).ok, length).toBe(true);
    expect(options({ length: "600" }).ok).toBe(false);
    expect(options({ captions: "none" }).ok).toBe(false);
  });

  it("puts each line under its own scene", () => {
    expect(engine.sceneCaptions(["one", "two"], [{ start: 0, seconds: 5 }, { start: 5, seconds: 3 }]))
      .toEqual([{ text: "one", start: 0.2, end: 4.8 }, { text: "two", start: 5.2, end: 7.8 }]);
  });
});

describe("every language of the site", () => {
  it("keeps the chosen language when the words for the screen are in another", () => {
    const opened = flow.startMontage("fr", "d").draft!;
    const step = flow.advanceMontage(
      { ...opened, stage: "titles", items: [PHOTO] }, text("Summer sale\nVisionex"), "en",
    )!;
    expect(step.message?.text).toContain(strings.montageSay("sendVerses", "fr"));
    expect(step.draft?.language).toBe("fr");
  });

  it("has the whole studio, website and service card, in each of them", async () => {
    const english = (await import("../i18n/en.ts")).translations as Record<string, string>;
    const keys = Object.keys(english).filter((key) => key.startsWith("montage."));
    const { SERVICE_CATALOG } = await import("../features/servicecenter/catalog.ts");
    const card = SERVICE_CATALOG.find((s) => s.slug === "montage-studio")!;
    // The service list translates by matching the English sentence exactly.
    for (const sentence of [card.title.en, card.tagline.en, ...card.outcomes!.en, ...card.skills!.en]) {
      expect(keys.map((key) => english[key]), sentence).toContain(sentence);
    }
    for (const language of SUPPORTED_LANGUAGES) {
      const dictionary = (await import(`../i18n/${language}.ts`)).translations as Record<string, string>;
      for (const key of keys) expect(dictionary[key]?.trim(), `${language} ${key}`).toBeTruthy();
      if (language !== "en") {
        for (const key of ["montage.cardTagline", "montage.cardOutcomeText", "montage.versesTiming"]) {
          expect(dictionary[key], `${language} ${key}`).not.toBe(english[key]);
        }
      }
    }
  }, 60_000);
});

// ── The queued work ───────────────────────────────────────────────────────

function ports(overrides: Partial<import("../../supabase/functions/_shared/whatsappMediaWorker.ts").MontagePorts> = {}) {
  const seen = {
    downloads: [] as string[], notices: [] as string[], reports: [] as string[], offers: 0,
    query: {} as Record<string, string>, roles: [] as string[],
    long: [] as boolean[], held: [] as string[], finished: [] as string[], asked: [] as string[],
  };
  return {
    seen,
    ports: {
      download: async (id: string, kind: string) => { seen.downloads.push(`${id}:${kind}`); return new Uint8Array([1]); },
      render: async (input: { parts: Array<{ role: string }>; options: Record<string, string>; long?: boolean }) => {
        seen.long.push(input.long === true);
        seen.query = input.options;
        seen.roles = input.parts.map((p) => p.role);
        return { ok: true, bytes: new Uint8Array([1]), mime: "video/mp4", timeline: "p1@0+5" };
      },
      collect: async (id: string) => { seen.asked.push(id); return { ok: false, code: "job", jobId: id }; },
      hold: async (id: string, first: boolean) => { seen.held.push(`${id}:${first}`); },
      deliver: async () => ({ outcome: "delivered_document", ms: 1 }) as never,
      finish: async (status: string) => { seen.finished.push(status); },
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

  it("holds a long montage, asking after it without downloading or rendering again", async () => {
    const id = "a".repeat(32);
    const started = ports({ render: async () => ({ ok: false, code: "job", jobId: id }) });
    expect(await worker.runMontageJob(job, started.ports)).toBe("queued");
    expect(started.seen.held).toEqual([`${id}:true`]);
    expect(started.seen.finished).toEqual([]);
    expect(started.seen.notices).toEqual([]);

    const later = ports();
    expect(await worker.runMontageJob({ ...job, options: { ...job.options, processor_job: id } }, later.ports)).toBe("queued");
    expect(later.seen.asked).toEqual([id]);
    expect(later.seen.held).toEqual([`${id}:false`]);
    expect(later.seen.downloads).toEqual([]);
    expect(later.seen.long).toEqual([]);
  });

  it("delivers a long montage once it is ready, and makes a forgotten one again", async () => {
    const pending = { ...job, options: { ...job.options, processor_job: "b".repeat(32) } };
    const ready = ports({
      collect: async () => ({ ok: true, bytes: new Uint8Array([1]), mime: "video/mp4", timeline: "p1@0+1200" }),
    });
    expect(await worker.runMontageJob(pending, ready.ports)).toBe("done");
    expect(ready.seen.downloads).toEqual([]);
    expect(ready.seen.reports).toEqual(["p1@0+1200"]);

    const forgotten = ports({ collect: async () => ({ ok: false, code: "unknown_job" }) });
    expect(await worker.runMontageJob(pending, forgotten.ports)).toBe("done");
    expect(forgotten.seen.downloads).toHaveLength(4);
    expect(forgotten.seen.long).toEqual([true]);
  });

  it("keeps the free week's montage at the ordinary limit", async () => {
    const run = ports();
    await worker.runMontageJob({ ...job, options: { ...job.options, trial: "montage_video" } }, run.ports);
    expect(run.seen.long).toEqual([false]);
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
    transition: "circle", motion: "lively", weather: "snow", denoise: true, voicefx: "clear", fx: "chime",
    look: "vintage", length: "30", captions: "scenes", ready: false,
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
      options: {
        output: "mp4", style: "emotional", level: "low", shape: "square", intro: 12, sound: "low",
        transition: "circle", motion: true, lively: true, weather: "snow", denoise: true, voicefx: "clear",
        fx: "chime", look: "vintage",
      },
    });
  });

  it("sends only the videos, and no text, with an audio-only request", async () => {
    const { montageRequest } = await import("@/services/montage/montageClient");
    const sent = new URLSearchParams(montageRequest(files, { ...settings, output: "mp3" }).query);
    expect(sent.get("parts")).toBe("voice:6,music:2,clip:4");
    // An audio file has no picture to colour; its voice and sounds still travel.
    expect([sent.get("look"), sent.get("voicefx"), sent.get("fx")]).toEqual([null, "clear", "chime"]);
    expect([sent.get("motion"), sent.get("weather")]).toEqual([null, null]);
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
    const handler = source.slice(source.indexOf("Deno.serve("));
    const render = handler.indexOf("return await renderMontageCounted(");
    expect(render).toBeGreaterThan(-1);
    for (const gate of ["auth.getUser()", "subscriptionGate(serviceClient", "maySeeSection(serviceClient", "check_ai_rate_limit"]) {
      expect(handler.indexOf(gate), gate).toBeGreaterThan(-1);
      expect(handler.indexOf(gate), gate).toBeLessThan(render);
    }
    // One render behind all of those, and one behind the free week's counted try.
    // The upload is read in one place, which only those two reach.
    expect(handler.match(/renderMontageUpload\(/g)).toHaveLength(1);
    expect(handler.match(/renderMontageCounted\(/g)).toHaveLength(2);
    expect(handler).toContain("render: () => renderMontageCounted(");
    // "Is it my turn?" needs a signed-in caller and answers one boolean.
    const turn = handler.indexOf('turn.get("ask") === "turn"');
    expect(turn).toBeGreaterThan(handler.indexOf("auth.getUser()"));
    expect(handler).toContain("return json({ busy: await montageBusy() }, 200, cors);");
    expect(source.match(/montageLocally\(\{ \.\.\.upload, long \}\)/g)).toHaveLength(1);
    // A page loaded before the change cannot follow an id, so it is not given one.
    expect(source).toContain('renderMontageCounted(url, url.searchParams.get("long") === "1")');
    // The one thing answered without a gate is a montage already being made.
    expect(source.match(/collectMontageJob\(/g)).toHaveLength(1);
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
