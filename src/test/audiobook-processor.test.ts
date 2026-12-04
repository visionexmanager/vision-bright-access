import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MAX_AUDIOBOOK_CHARS,
  MAX_PIECE_CHARS,
  readWav,
  speakText,
  splitForSpeech,
  wavHeader,
} from "../../services/media-processor/src/audiobook.mjs";

// A document read aloud: where it is cut, how the pieces are joined, and what
// each failure of the voice service is called.

// The service runs on Node; the browser-like test environment lacks this one.
AbortSignal.timeout ??= (ms: number) => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms).unref?.();
  return controller.signal;
};

const RATE = 1000;
const wavOf = (seconds: number, rate = RATE) => {
  const data = Buffer.alloc(Math.round(seconds * rate) * 2, 1);
  return Buffer.concat([wavHeader(rate, data.length), data]);
};
const spoken = (seconds = 1, rate = RATE) => new Response(new Uint8Array(wavOf(seconds, rate)));
const refused = (status: number, error = "") => new Response(JSON.stringify({ error }), { status });

function say(text: string, answers: Array<Response | (() => Response)> = [], extra: Record<string, unknown> = {}) {
  const asked: Array<Record<string, unknown>> = [];
  const fetchImpl = async (_url: string, init: { body: string; headers: Record<string, string> }) => {
    asked.push({ ...JSON.parse(init.body), auth: init.headers.authorization });
    const next = answers.shift();
    return typeof next === "function" ? next() : next ?? spoken();
  };
  const made = speakText(text, {
    language: "ar", voice: "", url: "http://voices", token: "t", maxSeconds: 100,
    deadline: Date.now() + 60_000, fetchImpl: fetchImpl as unknown as typeof fetch, wait: async () => {}, ...extra,
  });
  return { made, asked };
}

describe("where the text is cut", () => {
  it("keeps every word, in order, within the voice's limit", () => {
    const sentence = "هذه جملة عربية فيها عدة كلمات، ثم فاصلة؛ وبعدها المزيد من الكلام المفيد. ";
    const text = `${sentence.repeat(60)}\n\n${sentence.repeat(30)}`;
    const pieces = splitForSpeech(text);
    expect(pieces.every((p) => p.text.length <= MAX_PIECE_CHARS)).toBe(true);
    expect(pieces.map((p) => p.text).join(" ").split(/\s+/)).toEqual(text.trim().split(/\s+/));
    // Cut at the end of a sentence where there is one.
    expect(pieces[0].text.endsWith(".")).toBe(true);
  });

  it("rests longer between paragraphs than inside one", () => {
    const pieces = splitForSpeech(`${"كلمة. ".repeat(250)}\n\nالفقرة التالية.`);
    const [inside, paragraphEnd] = [pieces[0].pause, pieces[pieces.length - 2].pause];
    expect(paragraphEnd).toBeGreaterThan(inside);
  });

  it("cuts a run with no space and never through a surrogate pair", () => {
    const pieces = splitForSpeech(`a${"𝐀".repeat(900)}`);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(/[\ud800-\udbff]$/.test(piece.text)).toBe(false);
  });

  it("drops control characters and pieces with nothing to say", () => {
    expect(splitForSpeech("\u0000---\n\n***\n\n  ")).toEqual([]);
    expect(splitForSpeech("سطر\u0007 أول\r\nسطر ثان").map((p) => p.text)).toEqual(["سطر أول سطر ثان"]);
  });
});

describe("joining what was spoken", () => {
  it("reads back the WAV it writes", () => {
    const wav = readWav(wavOf(2));
    expect(wav?.rate).toBe(RATE);
    expect(wav?.data.length).toBe(4 * RATE);
    expect(readWav(Buffer.from("not a wav at all, not even close to forty-four"))).toBeNull();
  });

  it("makes one recording with a rest after each piece, and sends the token and the voice", async () => {
    const { made, asked } = say("الأولى.\n\nالثانية.", [], { voice: "clartts" });
    const wav = readWav(await made)!;
    // Two seconds of speech and two paragraph rests of 0.7 s.
    expect(wav.data.length / 2 / wav.rate).toBeCloseTo(3.4, 2);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatchObject({ language: "ar", voice: "clartts", skip_unsupported: true, auth: "Bearer t" });
  });

  it("sends no voice name for the language's own voice", async () => {
    const { made, asked } = say("نص.");
    await made;
    expect("voice" in asked[0]).toBe(false);
  });

  it("waits while the voice service is busy", async () => {
    const { made, asked } = say("نص.", [refused(429), refused(429)]);
    await made;
    expect(asked).toHaveLength(3);
  });

  it("skips a piece with nothing to say", async () => {
    const { made } = say("12.\n\nنص أطول بكثير من الأول حتى يبقى هو الغالب.", [refused(422, "nothing_to_say")]);
    expect(readWav(await made)!.data.length).toBeGreaterThan(0);
  });

  it.each([
    ["a text in a script the voice cannot read", [refused(422, "nothing_to_say")], {}, "wrong_language"],
    ["a voice the service does not have", [refused(422, "unsupported_voice")], {}, "tts_unavailable"],
    ["a wrong token", [refused(401)], {}, "tts_unavailable"],
    ["something that is not audio", [new Response("oops")], {}, "tts_unavailable"],
    ["a recording that would run too long", [spoken(5)], { maxSeconds: 3 }, "too_long"],
    ["no time left", [], { deadline: Date.now() - 1 }, "timeout"],
    ["no voice service", [], { url: "" }, "not_configured"],
  ])("calls %s by its name", async (_name, answers, extra, code) => {
    await expect(say("نص.", [...answers], extra).made).rejects.toMatchObject({ code });
  });

  it("calls an unreachable service unavailable and an empty text empty", async () => {
    await expect(say("نص.", [], { fetchImpl: async () => { throw new Error("refused"); } }).made)
      .rejects.toMatchObject({ code: "tts_unavailable" });
    await expect(say("  ").made).rejects.toMatchObject({ code: "empty" });
  });
});

describe("the route", () => {
  const server = readFileSync("services/media-processor/src/server.mjs", "utf8");
  const deploy = readFileSync(".github/workflows/deploy-media-processor.yml", "utf8");
  const route = server.slice(server.indexOf("async function handleAudiobook"), server.indexOf("async function handleMontageJob"));

  it("sits behind the token and shares the one studio and its jobs", () => {
    expect(server.indexOf("if (!authorised(req))")).toBeLessThan(server.indexOf('url.pathname === "/audiobook"'));
    expect(route).toContain("if (montageRunning)");
    expect(route).toContain("montageJobs.keep(work)");
    expect(route).toContain("MAX_AUDIOBOOK_CHARS");
  });

  it("logs a length and labels, never the text", () => {
    const logs = server.slice(server.indexOf("async function makeAudiobook"), server.indexOf("async function handleMontageJob"));
    for (const line of logs.match(/log\("[^\n]+/g) ?? []) expect(line).not.toMatch(/\btext\b(?!\.length)/);
  });

  it("is told where the voices are by the deploy", () => {
    expect(deploy).toContain("TTS_URL=http://host.docker.internal:8090");
    expect(MAX_AUDIOBOOK_CHARS).toBeLessThanOrEqual(20_000);
  });
});
