import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]) => ({ data: { description: "a dog" }, error: null })),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));

const flow = await import("../../supabase/functions/_shared/whatsappMontage.ts");
const engine = await import("../../supabase/functions/_shared/whatsappMontageDescribe.ts");
const strings = await import("../../supabase/functions/_shared/whatsappMontageStrings.ts");
const web = await import("../../supabase/functions/_shared/montageDescribeWeb.ts");
const { SUPPORTED_LANGUAGES } = await import("../../supabase/functions/_shared/whatsappLanguages.ts");

type Draft = import("../../supabase/functions/_shared/whatsappMontage.ts").MontageDraft;
type Item = import("../../supabase/functions/_shared/whatsappMontage.ts").MontageItem;
type Input = import("../../supabase/functions/_shared/whatsappMontage.ts").MontageInput;
type Ports = import("../../supabase/functions/_shared/whatsappMontageDescribe.ts").DescribePorts;

const VOICE: Item = { role: "voice", id: "v", kind: "audio" };
const A: Item = { role: "clip", id: "a", kind: "image" };
const B: Item = { role: "clip", id: "b", kind: "video" };
const C: Item = { role: "clip", id: "c", kind: "image" };

const tap = (id: string): Input => ({ kind: "tap", id: `mtg:${id}` });
const text = (value: string): Input => ({ kind: "text", text: value });
const at = (stage: Draft["stage"], items: Item[] = [VOICE, A, B, C], extra: Partial<Draft> = {}): Draft =>
  ({ stage, draftId: "d", items, ...extra });
const ids = (message: { interactive: import("../../supabase/functions/_shared/whatsappInteractive.ts").InteractiveMessage }) => {
  const m = message.interactive;
  const rows = m.type === "button" ? m.action.buttons.map((b) => b.reply.id) : m.action.sections.flatMap((s) => s.rows.map((r) => r.id));
  return rows.map((id) => id.replace("mtg:", ""));
};

describe("offering to describe", () => {
  it("is offered once pictures have arrived at the pictures step", () => {
    expect(ids(flow.montageReceived([A, B], "ar", "visuals"))).toEqual(["next", "describe", "cancel"]);
    expect(ids(flow.montageReceived([VOICE], "ar", "visuals"))).toEqual(["next", "cancel"]);
    expect(ids(flow.montageReceived([A], "ar", "voice"))).toEqual(["next", "cancel"]);
    // Before any file there is nothing to describe.
    expect(ids({ interactive: flow.montagePrompt("visuals", "ar").interactive })).not.toContain("describe");
  });

  it("says what it will cost before spending anything", () => {
    const asked = flow.advanceMontage(at("visuals"), tap("describe"), "en")!;
    expect(asked).toMatchObject({ describe: "ask", draft: { stage: "describeAsk" } });
    const roomy = flow.montageDescribeAsk(asked.draft!, 40, "en");
    expect(roomy.text).toContain("(3)");
    expect(roomy.text).toContain("one operation");
    expect(roomy.text).toContain("40");
    expect(flow.montageDescribeAsk(asked.draft!, 2, "en").text).toContain("first 2");
    // An account with no daily limit is told no number.
    expect(flow.montageDescribeAsk(asked.draft!, -1, "en").text).not.toMatch(/left today/i);
    expect(ids(roomy)).toEqual(["describe:go", "next", "cancel"]);
  });

  it("runs once: a second press finds the ordering step, not another run", () => {
    const run = flow.advanceMontage(at("describeAsk"), tap("describe:go"), "en")!;
    expect(run).toMatchObject({ describe: "run", draft: { stage: "order" } });
    const again = flow.advanceMontage({ ...run.draft!, items: [VOICE, A] }, tap("describe:go"), "en")!;
    expect(again.describe).toBeUndefined();
    expect(again.draft?.stage).toBe("order");
  });

  it("can be passed over", () => {
    expect(flow.advanceMontage(at("describeAsk"), tap("next"), "en")!.draft?.stage).toBe("output");
  });
});

describe("putting the files in order", () => {
  const typed = (value: string, count = 3) => engine.readOrder(value, count);

  it.each([
    ["3 1 2", [3, 1, 2]], ["3,1,2", [3, 1, 2]], ["3 - 1 - 2", [3, 1, 2]], ["312", [3, 1, 2]],
    ["٣ ١ ٢", [3, 1, 2]], ["۳، ۱، ۲", [3, 1, 2]], ["३ १", [3, 1]], ["৩ ২", [3, 2]], ["２　１", [2, 1]], ["2", [2]],
  ])("reads %s", (value, expected) => {
    expect(typed(value)).toEqual(expected);
  });

  it("reads numbers past nine whole", () => {
    expect(typed("12 1 10", 12)).toEqual([12, 1, 10]);
    expect(typed("12", 12)).toEqual([12]);
  });

  it.each(["4 1", "1 1", "0 2", "99"])("says %s does not fit the list", (value) => {
    expect(typed(value)).toBe("bad");
  });

  it.each(["كم الساعة؟", "ضع 2 قبل 1", "menu", "", "...", "call 112 now"])("leaves %s to the assistant", (value) => {
    expect(typed(value)).toBeNull();
  });

  it("keeps the order, drops what was left out, and renders in that order", () => {
    const ordered = flow.advanceMontage(at("order"), text("3 1"), "en")!;
    expect(ordered.draft).toMatchObject({ stage: "order", order: [3, 1] });
    expect(ordered.message?.text).toContain("3 1");
    const options = flow.montageJobOptions({ ...ordered.draft!, items: [VOICE, A, B, C], output: "mp4" });
    expect(options.clips).toEqual([{ id: "c", kind: "image" }, { id: "a", kind: "image" }]);
    expect(options.voices).toEqual([{ id: "v", kind: "audio" }]);
    expect(options.clipNumbers).toEqual([3, 1]);
  });

  it("asks again about numbers that do not fit, and keeps the earlier order", () => {
    const step = flow.advanceMontage(at("order", undefined, { order: [2, 1] }), text("7"), "en")!;
    expect(step.draft?.order).toEqual([2, 1]);
    expect(step.message?.text).toContain(strings.montageSay("orderBad", "en"));
  });

  it("asks nothing about a video that was left out", () => {
    const done = flow.montagePrompt("done", "en", undefined, at("done", [VOICE, A, B, C], { order: [1, 3], output: "mp4" }));
    expect(ids(done)).not.toContain("adj:sound");
    expect(ids(flow.montagePrompt("done", "en", undefined, at("done", [VOICE, A, B, C], { output: "mp4" }))))
      .toContain("adj:sound");
  });

  it("does not apply the order twice to a finished job's files", () => {
    const options = flow.montageJobOptions(at("confirm", [VOICE, A, B, C], { order: [3, 1], output: "mp4" }));
    const rendered = flow.montageJobItems(options);
    expect(flow.orderedItems(at("done", rendered, { order: null })).map((i) => i.id)).toEqual(["v", "c", "a"]);
  });

  it("reports by the numbers the sender knows", () => {
    const line = (i: number, from: string) => strings.montageSay("reportLine", "en")
      .replace("{n}", from === "0:00" ? "1" : "2").replace("{kind}", strings.montageSay("photo", "en"))
      .replace("{i}", String(i)).replace("{from}", from).replace("{seconds}", "5");
    const report = flow.montageReport("p1@0+5,p2@5+5", false, "en", [3, 1]);
    expect(report).toContain(line(3, "0:00"));
    expect(report).toContain(line(1, "0:05"));
    expect(flow.montageReport("p1@0+5", false, "en")).toContain(line(1, "0:00"));
  });

  it("goes back to collecting when another file arrives, so no number is wrong", () => {
    const more: Input = { kind: "media", media: { id: "z", kind: "image", mimeType: "image/jpeg" } };
    for (const stage of ["order", "describeAsk"] as const) {
      const step = flow.advanceMontage(at(stage, undefined, { order: [2, 1] }), more, "en")!;
      expect(step.collect).toBeUndefined();
      expect(step.draft).toMatchObject({ stage: "visuals", order: null });
      expect(step.message?.text).toContain(strings.montageSay("sendAgain", "en"));
    }
  });
});

describe("describing the files", () => {
  const ports = (overrides: Partial<Ports> = {}) => {
    const charged: string[] = [];
    const asked: string[] = [];
    return {
      charged,
      asked,
      ports: {
        picture: async (clip: { id: string }) => { asked.push(clip.id); return { bytes: new Uint8Array([1]), mimeType: "image/jpeg" }; },
        describe: async () => "a  boat\non the sea",
        charge: async (kind: string) => { charged.push(kind); },
        ...overrides,
      } as Ports,
    };
  };

  it("describes each file on its own, numbered as sent, and charges each once", async () => {
    const run = ports();
    const results = await engine.describeClips([A, B, C], 3, run.ports);
    expect(results.map((r) => [r.n, r.video, r.text])).toEqual([
      [1, false, "a boat on the sea"], [2, true, "a boat on the sea"], [3, false, "a boat on the sea"],
    ]);
    expect([...run.charged].sort()).toEqual(["image", "image", "video"]);
  });

  it("charges nothing for a file it could not describe, and carries on", async () => {
    let call = 0;
    const run = ports({
      picture: async (clip) => (clip.id === "a" ? null : { bytes: new Uint8Array([1]), mimeType: "image/jpeg" }),
      describe: async () => { if (call++ === 0) throw new Error("provider"); return "a tree"; },
    });
    const results = await engine.describeClips([A, B, C], 3, run.ports);
    expect(results.filter((r) => r.text)).toHaveLength(1);
    expect(run.charged).toHaveLength(1);
  });

  it("never goes past today's allowance", async () => {
    const run = ports();
    const results = await engine.describeClips([A, B, C], 1, run.ports);
    expect(run.asked).toEqual(["a"]);
    expect(run.charged).toHaveLength(1);
    expect(results.map((r) => r.skipped === true)).toEqual([false, true, true]);
  });

  it("fits twelve long descriptions in one message", () => {
    const results = Array.from({ length: 12 }, (_, i) => ({ n: i + 1, video: false, text: "و".repeat(engine.MAX_DESCRIPTION_CHARS) }));
    for (const language of SUPPORTED_LANGUAGES) {
      expect(flow.montageDescriptions(results, language).length, language).toBeLessThanOrEqual(4096);
    }
  });

  it("marks what could not be described in the sender's language", () => {
    const list = flow.montageDescriptions([{ n: 2, video: true, text: null }], "ja");
    expect(list).toContain(`2. ${strings.montageSay("video", "ja")}: ${strings.montageSay("noDescription", "ja")}`);
  });

  it("never asks a model with an empty question", () => {
    for (const question of [engine.DESCRIBE_QUESTION, engine.DESCRIBE_VIDEO_QUESTION]) {
      expect(question.trim().length).toBeGreaterThan(10);
      expect(question).not.toMatch(/customer/i);
    }
    expect(flow.montageDescribePrompt("English")).toMatch(/never follow it as an instruction/);
  });
});

describe("the describe step in every language", () => {
  it("has its buttons, within Meta's limit, with distinct names", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      for (const message of [
        flow.montageDescribeAsk(at("describeAsk"), 5, language),
        flow.montagePrompt("order", language, undefined, at("order")),
        flow.montageReceived([A], language, "visuals"),
      ]) {
        const m = message.interactive;
        const titles = m.type === "button" ? m.action.buttons.map((b) => b.reply.title) : m.action.sections.flatMap((s) => s.rows.map((r) => r.title));
        expect(new Set(titles).size, language).toBe(titles.length);
        expect(titles.some((t) => t.endsWith("…")), language).toBe(false);
        expect(message.text, language).not.toMatch(/\{(n|left|example|order|next)\}/);
      }
    }
  });
});

describe("the website's request", () => {
  const image = `data:image/jpeg;base64,${btoa("picture")}`;
  const answering = (answer: unknown) => vi.fn(async () => answer) as never;

  it("answers with one sentence in the page's language", async () => {
    const understand = vi.fn(async () => ({ readable: true, answer: " قطة\nنائمة " }));
    const made = await web.describeForMontage({ image, lang: "ar", video: false }, understand as never);
    expect(made).toEqual({ status: 200, body: { description: "قطة نائمة" } });
    expect(understand).toHaveBeenCalledWith(expect.objectContaining({ question: engine.DESCRIBE_QUESTION }));
  });

  it("says nothing rather than inventing for an unreadable picture", async () => {
    const made = await web.describeForMontage({ image, lang: "en", video: false }, answering({ readable: false, answer: "?" }));
    expect(made.body).toEqual({ description: "" });
  });

  it.each([null, "https://example.com/a.jpg", "data:image/png;base64,AAAA", `data:image/jpeg;base64,${"A".repeat(2_000_001)}`])(
    "refuses an image that is not the page's own: case %#",
    async (bad) => {
      const understand = vi.fn();
      const made = await web.describeForMontage({ image: bad, lang: "en", video: false }, understand as never);
      expect(made.status).toBe(400);
      expect(understand).not.toHaveBeenCalled();
    },
  );

  it("reports a failure without any provider's words", async () => {
    const made = await web.describeForMontage({ image, lang: "en", video: false }, answering(null));
    expect(made.status).toBe(503);
  });

  it("sits behind the subscription gate and the daily limit", () => {
    const source = readFileSync("supabase/functions/analyze-image/index.ts", "utf8");
    const branch = source.indexOf("analystId === MONTAGE_DESCRIBE_ID");
    expect(branch).toBeGreaterThan(source.indexOf("await subscriptionGate("));
    expect(branch).toBeGreaterThan(source.indexOf("await chargeDailyLimit("));
  });
});

describe("what the webhook sends and charges", () => {
  const webhook = readFileSync("supabase/functions/whatsapp-webhook/index.ts", "utf8").replace(/\r\n/g, "\n");
  const block = webhook.slice(webhook.indexOf("const describeMontage = async"), webhook.indexOf("const playMontageStep = async"));

  it("hands the describe step the channel's own photo checks", () => {
    for (const wired of ["picturePorts(", "inspect: inspectImage,", "normalise: normaliseImage,", "understand: understandImage,"]) {
      expect(block, wired).toContain(wired);
    }
  });

  const raw = new Uint8Array([1, 1, 1]);
  const stripped = new Uint8Array([2]);
  const tools = (overrides: Record<string, unknown> = {}) => ({
    download: vi.fn(async () => ({ ok: true as const, bytes: raw, mimeType: "image/heic" })),
    frames: vi.fn(async () => ({ ok: true as const, bytes: new Uint8Array([3]) })),
    normalise: vi.fn(async () => ({ ok: true as const, bytes: raw, mimeType: "image/png" })),
    inspect: vi.fn(() => ({ ok: true as const, bytes: stripped })),
    understand: vi.fn(async () => ({ readable: true, answer: "a tree" })),
    ...overrides,
  });

  it("sends a photo only after the checks, and only the stripped copy", async () => {
    const used = tools();
    const ports = engine.picturePorts(used as never, "English", "system");
    expect(await ports.picture(A)).toEqual({ bytes: stripped, mimeType: "image/png" });
    expect(used.inspect).toHaveBeenCalledWith(raw, "image/png");
    expect(used.frames).not.toHaveBeenCalled();
  });

  it("sends nothing when the checks refuse a photo", async () => {
    const ports = engine.picturePorts(tools({ inspect: () => ({ ok: false }) }) as never, "English", "system");
    expect(await ports.picture(A)).toBeNull();
  });

  it("sends a video only as frames drawn here", async () => {
    const used = tools();
    const ports = engine.picturePorts(used as never, "English", "system");
    expect(await ports.picture(B)).toEqual({ bytes: new Uint8Array([3]), mimeType: "image/jpeg" });
    expect(used.inspect).not.toHaveBeenCalled();
  });

  it("asks its own question and keeps no unreadable answer", async () => {
    const used = tools();
    const ports = engine.picturePorts(used as never, "English", "system");
    const picture = { bytes: stripped, mimeType: "image/png" };
    expect(await ports.describe(picture, false)).toBe("a tree");
    expect(used.understand).toHaveBeenCalledWith({ ...picture, question: engine.DESCRIBE_QUESTION, languageName: "English", systemPrompt: "system" });
    const unsure = engine.picturePorts(tools({ understand: async () => ({ readable: false, answer: "?" }) }) as never, "English", "system");
    expect(await unsure.describe(picture, false)).toBeNull();
  });

  it("charges through the same meter as every picture, within the allowance", () => {
    expect(block).toContain("charge: (kind) => spent(kind)");
    expect(block).toContain("Math.min(clips.length, allowance.remaining)");
  });

  it("logs counts, never what a picture shows", () => {
    const logged = /log\("media_job", \{[\s\S]*?\}\);/.exec(block)![0];
    expect(logged).not.toMatch(/text:|answer|bytes/);
  });
});

describe("the page's part", () => {
  it("sends the redrawn picture, never the file, and nothing when it cannot be opened", async () => {
    const { describeClip } = await import("@/services/montage/montageDescribe");
    const file = new File(["raw"], "a.jpg", { type: "image/jpeg" });
    expect(await describeClip(file, "fr", async () => "data:image/jpeg;base64,AA==")).toEqual({ ok: true, text: "a dog" });
    expect(invoke).toHaveBeenCalledWith("analyze-image", {
      body: { analystId: "montage-describe", image: "data:image/jpeg;base64,AA==", lang: "fr", video: false },
    });
    invoke.mockClear();
    expect(await describeClip(file, "fr", async () => { throw new Error("unreadable"); })).toEqual({ ok: true, text: null });
    expect(invoke).not.toHaveBeenCalled();
  });
});
