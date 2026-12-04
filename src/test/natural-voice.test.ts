import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  advanceAudiobook,
  MAX_NATURAL_CHARS,
  prepareReading,
  startAudiobook,
  startReadingOf,
  type AudiobookDraft,
  type AudiobookInput,
} from "../../supabase/functions/_shared/whatsappAudiobook.ts";
import { audiobookSay } from "../../supabase/functions/_shared/whatsappAudiobookStrings.ts";
import { parseAudioChange, readingChoices } from "../../supabase/functions/_shared/whatsappReadAloudParse.ts";
import { runAudiobookJob, type AudiobookPorts } from "../../supabase/functions/_shared/whatsappMediaWorker.ts";
import { naturalVoiceReady } from "../../supabase/functions/_shared/whatsappProcessor.ts";
import { SUPPORTED_LANGUAGES } from "../../supabase/functions/_shared/whatsappLanguages.ts";
import * as processor from "../../services/media-processor/src/audiobook.mjs";

// The slow natural Arabic voice: a service of its own, a line of its own, and a
// choice that is offered only while the server has it.

const SERVICE = "services/natural-tts";
const server = readFileSync(`${SERVICE}/server.py`, "utf8");
const worker = readFileSync(`${SERVICE}/worker.py`, "utf8");
const dockerfile = readFileSync(`${SERVICE}/Dockerfile`, "utf8");
const deploy = readFileSync(".github/workflows/deploy-natural-tts.yml", "utf8");
const processorServer = readFileSync("services/media-processor/src/server.mjs", "utf8");
const hook = readFileSync("supabase/functions/whatsapp-webhook/index.ts", "utf8");
const migration = readFileSync("supabase/migrations/20261205000000_natural_voice_own_lane.sql", "utf8");

const tap = (id: string): AudiobookInput => ({ kind: "tap", id: `abk:${id}` });
const typed = (text: string): AudiobookInput => ({ kind: "text", text });
const rows = (message: unknown) => JSON.stringify(message);
const step = (draft: AudiobookDraft, input: AudiobookInput) => advanceAudiobook(draft, input, draft.language)!;
const long = "كلمة ".repeat(500).trim();

describe("the choice", () => {
  it("is offered only while the server has it", () => {
    expect(rows(startAudiobook("ar").message)).not.toContain("abk:voice:natural");
    expect(rows(startAudiobook("ar", true).message)).toContain("abk:voice:natural");
    // An old button, tapped when it is no longer there, asks again.
    const without = step(startAudiobook("ar").draft!, tap("voice:natural"));
    expect(without.draft!.stage).toBe("voice");
    expect(without.draft!.voice).toBeUndefined();
    const chosen = step(startAudiobook("ar", true).draft!, tap("voice:natural"));
    expect(chosen.draft).toMatchObject({ stage: "music", voice: "natural" });
  });

  it("is not offered for a text it is known to be too short for", () => {
    expect(rows(startReadingOf("ar", { text: "مرحبا" }, "ar", {}, true).message)).toContain("abk:voice:natural");
    expect(rows(startReadingOf("ar", { text: long }, "ar", {}, true).message)).not.toContain("abk:voice:natural");
    const asked = startReadingOf("ar", { text: "مرحبا" }, "ar", { voice: "natural", music: "calm" }, false);
    expect(asked.queue).toBeUndefined();
    expect(asked.draft!.stage).toBe("voice");
    expect(startReadingOf("ar", { text: "مرحبا" }, "ar", { voice: "natural", music: "calm" }, true).queue)
      .toMatchObject({ voice: "natural", music: "calm" });
  });

  it("says at once that a typed text is too long, and keeps the draft", () => {
    const file: AudiobookDraft = { stage: "file", language: "ar", voice: "natural", music: "none", natural: true };
    const answer = step(file, typed(long));
    expect(answer.queue).toBeUndefined();
    expect(answer.draft!.stage).toBe("file");
    expect(rows(answer.message)).toContain(String(MAX_NATURAL_CHARS));
  });

  it("is named in the sender's own words, and not by a subject that shares one", () => {
    for (const said of ["اقرأها بالصوت الطبيعي", "بصوت نسائي", "الطبيعي", "use a natural voice", "female voice"]) {
      expect(readingChoices(said).voice, said).toBe("natural");
    }
    for (const said of ["اقرأ لي مقال العلاج الطبيعي", "قصة عن صوت الطبيعة", "natural remedies"]) {
      expect(readingChoices(said).voice, said).toBeUndefined();
    }
    for (const said of ["جرب الصوت الطبيعي", "بصوت نسائي", "try the natural voice"]) {
      expect(parseAudioChange(said), said).toMatchObject({ changes: "voice", voice: "natural" });
    }
  });

  it("is read only for a door that can wait, and only as far as it can", async () => {
    const asked = { language: "ar", voice: "natural" };
    expect(await prepareReading({ ...asked, text: "مرحبا بكم", natural: true }))
      .toMatchObject({ ok: true, query: { voice: "natural" } });
    // The website cannot wait half an hour: it gets the quick voice.
    expect(await prepareReading({ ...asked, text: "مرحبا بكم" })).toMatchObject({ ok: true, query: { voice: "" } });
    expect(await prepareReading({ ...asked, text: long, natural: true })).toEqual({ ok: false, code: "natural_too_long" });
    expect(await prepareReading({ ...asked, text: "Hello there, friends", natural: true }))
      .toMatchObject({ ok: true, query: { language: "en", voice: "" } });
    expect(readFileSync("supabase/functions/file-convert/index.ts", "utf8")).not.toContain("natural: true");
  });

  it("tells the sender why, when the document turns out too long", async () => {
    const notify = vi.fn(async () => {});
    const ports: AudiobookPorts = {
      read: async () => ({ ok: false, code: "natural_too_long" }),
      render: vi.fn(), collect: vi.fn(), hold: vi.fn(), deliver: vi.fn(),
      finish: vi.fn(async () => {}), notify,
    };
    await runAudiobookJob({ id: "j", target: "mp3", source_media_id: "m", options: { audiobook: true }, attempts: 1 }, ports);
    expect(notify).toHaveBeenCalledWith("natural_too_long");
    expect(hook).toContain('kind === "natural_too_long" ? "naturalTooLong"');
  });

  it("warns that it is slow and made by a computer, in all twenty languages", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      expect(audiobookSay("naturalTooLong", language), language).toContain("{limit}");
      if (language !== "en") expect(audiobookSay("naturalQueued", language), language).not.toBe(audiobookSay("naturalQueued", "en"));
    }
    expect(audiobookSay("naturalQueued", "en")).toContain("computer");
    expect(hook).toContain('step.queue.voice === "natural" ? "naturalQueued" : "queued"');
  });

  it("asks the processor whether it is there, and says no when unsure", async () => {
    const config = { url: "http://p", token: "t" };
    const answering = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
    expect(await naturalVoiceReady({ config, fetchImpl: answering({ audiobook: { natural: { max_chars: 1800 } } }) })).toBe(true);
    expect(await naturalVoiceReady({ config, fetchImpl: answering({ audiobook: { natural: false } }) })).toBe(false);
    expect(await naturalVoiceReady({ config, fetchImpl: answering({}, 500) })).toBe(false);
    expect(await naturalVoiceReady({ config: null })).toBe(false);
  });
});

// jsdom has no AbortSignal.timeout; the processor runs on Node, which has.
if (!("timeout" in AbortSignal)) Object.assign(AbortSignal, { timeout: () => new AbortController().signal });

/** A WAV of `samples` silent 16-bit samples at 24 kHz. */
const wav = (samples: number) => Buffer.concat([processor.wavHeader(24_000, samples * 2), Buffer.alloc(samples * 2)]);
const JOB = "a".repeat(32);

function service(states: Array<Record<string, unknown>>, started = 202) {
  const asked: Array<{ path: string; auth?: string }> = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const path = String(url).replace("http://n", "");
    asked.push({ path, auth: (init.headers as Record<string, string>).authorization });
    if (path === "/jobs") return new Response(JSON.stringify({ job: JOB }), { status: started });
    if (path.endsWith("/audio")) return new Response(wav(24_000));
    return new Response(JSON.stringify(states.shift() ?? { state: "done" }));
  }) as typeof fetch;
  return { asked, fetchImpl };
}

const speak = (fetchImpl: typeof fetch, text = "مرحبا بكم. هذه قراءة قصيرة.", over: Record<string, unknown> = {}) =>
  processor.speakNaturally(text, {
    url: "http://n", token: "t", maxSeconds: 600, deadline: Date.now() + 60_000, fetchImpl, wait: async () => {}, ...over,
  });

describe("the processor's side", () => {
  it("starts a job, asks after it and collects the recording", async () => {
    const { asked, fetchImpl } = service([{ state: "waiting" }, { state: "running" }, { state: "done" }]);
    const made = await speak(fetchImpl);
    expect(processor.readWav(made)).toMatchObject({ rate: 24_000 });
    expect(asked.map((a) => a.path)).toEqual(["/jobs", `/jobs/${JOB}`, `/jobs/${JOB}`, `/jobs/${JOB}`, `/jobs/${JOB}/audio`]);
    expect(asked.every((a) => a.auth === "Bearer t")).toBe(true);
  });

  it("waits its turn when another reading is being made, and reports a failure", async () => {
    await expect(speak(service([], 429).fetchImpl)).rejects.toMatchObject({ code: "busy" });
    await expect(speak(service([{ state: "failed", reason: "no_memory" }]).fetchImpl)).rejects.toMatchObject({ code: "tts_unavailable" });
    await expect(speak(service([{ state: "failed", reason: "timeout" }]).fetchImpl)).rejects.toMatchObject({ code: "timeout" });
    await expect(speak(service([]).fetchImpl, "نص", { url: "" })).rejects.toMatchObject({ code: "not_configured" });
    await expect(speak(service([]).fetchImpl, "نص", { deadline: Date.now() - 1 })).rejects.toMatchObject({ code: "timeout" });
  });

  it("reads short neighbours together, within what the service accepts", () => {
    const limit = (name: string) => Number(new RegExp(`${name} = ([\\d_]+)`).exec(server)![1].replace("_", ""));
    expect(MAX_NATURAL_CHARS).toBe(processor.NATURAL_MAX_CHARS);
    expect(limit("MAX_TEXT_CHARS")).toBeGreaterThanOrEqual(processor.NATURAL_MAX_CHARS);
    expect(limit("MAX_PIECE_CHARS")).toBeGreaterThanOrEqual(processor.NATURAL_PIECE_CHARS);
    for (const text of ["نعم.\n\n".repeat(300), "ا".repeat(1_800), "قال لها إنه آت. ".repeat(110)]) {
      const pieces = processor.splitForNaturalSpeech(text.slice(0, 1_800));
      expect(pieces.length).toBeLessThanOrEqual(limit("MAX_PIECES"));
      expect(Math.max(...pieces.map((p) => p.text.length))).toBeLessThanOrEqual(processor.NATURAL_PIECE_CHARS);
    }
    expect(processor.splitForNaturalSpeech("نعم\n\nلا")).toEqual([{ text: "نعم، لا", pause: 0.7 }]);
  });

  it("does not hold the studio while the voice is being made", () => {
    const lane = processorServer.slice(processorServer.indexOf("async function makeNaturalAudiobook"));
    expect(lane.indexOf("await speakNaturally(")).toBeLessThan(lane.indexOf("montageRunning = true"));
    expect(processorServer.indexOf('if (voice === "natural")')).toBeLessThan(processorServer.indexOf("work = makeAudiobook("));
    expect(processorServer).toContain("natural: await naturalVoice()");
  });

  it("waits in its own line in the queue, which stays the service role's", () => {
    expect(migration).toContain("r.options->>'voice' IS NOT DISTINCT FROM 'natural'");
    expect(migration).toContain("FOR UPDATE SKIP LOCKED");
    expect(migration).toContain("REVOKE ALL ON FUNCTION public.whatsapp_claim_media_job(integer, integer) FROM PUBLIC, anon, authenticated;");
    expect(migration).toContain("GRANT EXECUTE ON FUNCTION public.whatsapp_claim_media_job(integer, integer) TO service_role;");
  });
});

describe("the voice service", () => {
  it("never lets the text reach a log", () => {
    expect(server).toContain("stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL");
    expect(server).toContain("def log_message");
    for (const line of server.split("\n").filter((l) => l.includes("print("))) {
      expect(line).not.toMatch(/\{(text|pieces|payload|piece)\b/);
    }
    expect(worker).not.toContain("print(");
    expect(worker).toContain('note(job, "error", type(error).__name__)');
  });

  it("uses the setting the owner chose, one batch at a time, with no recogniser", () => {
    expect(worker).toContain('os.environ.get("NATURAL_STEPS", "16")');
    expect(worker).toContain("max_workers=1");
    expect(worker).toContain("api.preprocess_ref_audio_text = lambda");
    expect(dockerfile).toMatch(/HF_HOME=\/tmp\/asr python \/app\/prepare\.py reference/);
    expect(dockerfile).toContain("HF_HUB_OFFLINE=1");
    expect(dockerfile).toContain("USER 10001");
    // Only the reference voice SILMA licenses for commercial use.
    expect(readFileSync(`${SERVICE}/prepare.py`, "utf8")).toContain("silma-ref-voice-commercial.wav");
  });

  it("is deployed private, limited and with the token out of the command line", () => {
    expect(deploy).toContain("--publish 127.0.0.1:8091:8091");
    expect(deploy).not.toMatch(/--publish 8091|0\.0\.0\.0:8091/);
    for (const flag of ["--read-only", "--cap-drop ALL", "--security-opt no-new-privileges", "--memory 6g", "--env-file"]) {
      expect(deploy).toContain(flag);
    }
    expect(deploy).not.toMatch(/-e TTS_TOKEN|--env TTS_TOKEN/);
    expect(readFileSync(".github/workflows/deploy-media-processor.yml", "utf8"))
      .toContain("NATURAL_TTS_URL=http://host.docker.internal:8091");
  });
});

const python = ["python3", "python"].find((bin) => spawnSync(bin, ["--version"]).status === 0);

describe.skipIf(!python)("the voice service's Python (needs python on the machine)", () => {
  const run = (code: string) => {
    const done = spawnSync(python!, ["-c", `import sys, json; sys.dont_write_bytecode = True; sys.path.insert(0, "${SERVICE}")\n${code}`], { encoding: "utf8" });
    expect(done.status, done.stderr).toBe(0);
    return done.stdout.trim();
  };

  it("parses", () => {
    run(`import ast\nfor name in ("server.py", "worker.py", "prepare.py"):\n    ast.parse(open("${SERVICE}/" + name, encoding="utf-8").read())`);
  });

  it("takes only pieces within its limits", () => {
    const out = run([
      "import server",
      'good = server.read_pieces({"pieces": [{"text": " a ", "pause": 0.35}]})',
      'bad = [None, {}, {"pieces": []}, {"pieces": [{"text": ""}]}, {"pieces": [{"text": "a" * 121}]},',
      '       {"pieces": [{"text": "a", "pause": 9}]}, {"pieces": [{"text": "a" * 100}] * 21}]',
      "print(json.dumps([good, [server.read_pieces(b) for b in bad]]))",
    ].join("\n"));
    expect(JSON.parse(out)).toEqual([[{ text: "a", pause: 0.35 }], [null, null, null, null, null, null, null]]);
  });
});
