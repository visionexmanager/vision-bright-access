import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const trial = await import("../../supabase/functions/_shared/whatsappMontageTrial.ts");
const web = await import("../../supabase/functions/_shared/montageTrialWeb.ts");
const flow = await import("../../supabase/functions/_shared/whatsappMontage.ts");
const strings = await import("../../supabase/functions/_shared/whatsappMontageStrings.ts");
const catalog = await import("../../supabase/functions/_shared/whatsappCatalog.ts");
const { SUPPORTED_LANGUAGES } = await import("../../supabase/functions/_shared/whatsappLanguages.ts");

type Draft = import("../../supabase/functions/_shared/whatsappMontage.ts").MontageDraft;
type Item = import("../../supabase/functions/_shared/whatsappMontage.ts").MontageItem;
type Input = import("../../supabase/functions/_shared/whatsappMontage.ts").MontageInput;
type Feature = import("../../supabase/functions/_shared/whatsappMontageTrial.ts").TrialFeature;

const VOICE: Item = { role: "voice", id: "v", kind: "audio" };
const PHOTO: Item = { role: "clip", id: "p", kind: "image" };
const text = (value: string): Input => ({ kind: "text", text: value });
const tap = (id: string): Input => ({ kind: "tap", id: `mtg:${id}` });
const photo: Input = { kind: "media", media: { id: "p", kind: "image", mimeType: "image/jpeg" } };

/** A number with `left` tries, and everything the studio did to it. */
function studio(left: { audio: number; video: number } | null, files: Item[] = []) {
  const remaining = left ? { ...left } : null;
  const seen = {
    said: [] as string[], sent: [] as string[], saved: [] as Array<Draft | null>,
    kept: [] as Item[], taken: [] as Feature[], released: [] as Feature[], queued: [] as Draft[], asked: 0,
  };
  const key = (feature: Feature) => (feature === "montage_video" ? "video" as const : "audio" as const);
  return {
    seen,
    ports: {
      left: async () => { seen.asked++; return remaining && { ...remaining }; },
      take: async (feature: Feature) => {
        if (!remaining || remaining[key(feature)] < 1) return false;
        remaining[key(feature)]--; seen.taken.push(feature); return true;
      },
      release: async (feature: Feature) => { seen.released.push(feature); },
      items: async () => files,
      keep: async (_draft: Draft, item: Item) => { seen.kept.push(item); },
      save: async (draft: Draft | null) => { seen.saved.push(draft); },
      send: async (message: { text: string }) => { seen.sent.push(message.text); },
      say: async (value: string) => { seen.said.push(value); },
      queue: async (draft: Draft, _feature: Feature): Promise<"queued" | "limit" | "failed"> => {
        seen.queued.push(draft); return "queued";
      },
      dailyLimit: 5,
      newDraftId: () => "new",
    },
  };
}

const said = (key: Parameters<typeof strings.montageSay>[0], language: "ar" | "en" = "ar") =>
  strings.montageSay(key, language).replace("{url}", "https://visionex.app/pricing");
const turn = (ports: ReturnType<typeof studio>["ports"], input: Input | null, draft: Draft | null = null) =>
  trial.runMontageTrialTurn(ports, { draft, input, language: "ar" });
const ready = (output: "mp3" | "mp4"): Draft =>
  ({ stage: "confirm", draftId: "d", output, trial: true, language: "ar" });

describe("asking for the studio", () => {
  it("is recognised by its name in every language and by its keywords", () => {
    const node = catalog.nodeById("listen.montage")!;
    for (const language of SUPPORTED_LANGUAGES) {
      expect(trial.asksForStudio(catalog.localized(node.title, language)), language).toBe(true);
    }
    for (const word of ["مونتاج", "اعمل مونتاج", "Montage", "montage studio!"]) {
      expect(trial.asksForStudio(word), word).toBe(true);
    }
  });

  it.each(["", "مرحبا", "what is a montage in film?", "بدي اشترك", "1"])("is not %s", (word) => {
    expect(trial.asksForStudio(word)).toBe(false);
  });
});

describe("the free week's studio on WhatsApp", () => {
  it("touches nothing for a number that is not on the free week", async () => {
    const run = studio(null);
    for (const input of [text("مونتاج"), tap("kind:ad")]) expect(await turn(run.ports, input)).toBe(false);
    expect(run.seen).toMatchObject({ said: [], sent: [], saved: [], taken: [], queued: [] });
  });

  it("leaves other messages, and a photo on its own, to the gate's own path", async () => {
    const run = studio({ audio: 1, video: 1 });
    for (const input of [text("مرحبا"), photo, null]) expect(await turn(run.ports, input)).toBe(false);
    // Not even the database is asked about them.
    expect(run.seen.asked).toBe(0);
  });

  it("opens with what the week includes, then the first question", async () => {
    const run = studio({ audio: 1, video: 1 });
    expect(await turn(run.ports, text("مونتاج"))).toBe(true);
    expect(run.seen.said).toEqual([said("trialIntro")]);
    expect(run.seen.saved[0]).toMatchObject({ stage: "kind", trial: true });
    expect(run.seen.sent[0]).toContain(strings.montageSay("askKind", "ar"));
  });

  it("tells somebody with nothing left to subscribe, every time they try", async () => {
    const run = studio({ audio: 0, video: 0 });
    await turn(run.ports, text("مونتاج"));
    await turn(run.ports, text("montage"));
    expect(run.seen.said).toEqual([said("trialAllUsed"), said("trialAllUsed")]);
    expect(run.seen.said[0]).toContain("https://visionex.app/pricing");
    expect(run.seen.saved).toEqual([]);
  });

  it("never offers or runs a description, which would reach a model", async () => {
    const draft: Draft = { stage: "visuals", draftId: "d", trial: true };
    const offered = flow.montagePrompt("visuals", "en", undefined, { ...draft, items: [PHOTO] });
    expect(JSON.stringify(offered.interactive)).not.toContain("describe");
    expect(JSON.stringify(flow.montageReceived([PHOTO], "en").interactive)).not.toContain("describe");
    const pressed = flow.advanceMontage({ ...draft, items: [PHOTO] }, tap("describe"), "en")!;
    expect(pressed.describe).toBeUndefined();
    const run = studio({ audio: 1, video: 1 }, [PHOTO]);
    await turn(run.ports, tap("describe"), draft);
    expect(run.seen.queued).toEqual([]);
  });

  it("keeps the files of its own draft", async () => {
    const run = studio({ audio: 1, video: 1 });
    expect(await turn(run.ports, photo, { stage: "visuals", draftId: "d", trial: true })).toBe(true);
    expect(run.seen.kept).toEqual([{ role: "clip", id: "p", kind: "image" }]);
  });

  it.each([["mp3", "montage_audio"], ["mp4", "montage_video"]] as const)(
    "spends the right try for %s, once, and ends the draft",
    async (output, feature) => {
      const run = studio({ audio: 1, video: 1 }, [VOICE, PHOTO]);
      await turn(run.ports, tap("go"), ready(output));
      expect(run.seen.taken).toEqual([feature]);
      expect(run.seen.queued).toHaveLength(1);
      expect(run.seen.saved).toEqual([null]);
      expect(run.seen.said).toEqual([said("queued")]);
      // The same kind again: told to subscribe, nothing queued.
      await turn(run.ports, tap("go"), ready(output));
      expect(run.seen.queued).toHaveLength(1);
      expect(run.seen.said.at(-1)).toBe(said("trialUsed"));
    },
  );

  it.each([["failed", "failed"], ["limit", "limit"]] as const)(
    "hands the try back and says why when the render is not queued (%s)",
    async (answer, message) => {
      const run = studio({ audio: 1, video: 1 }, [VOICE]);
      run.ports.queue = async () => answer;
      await turn(run.ports, tap("go"), ready("mp3"));
      expect(run.seen.released).toEqual(["montage_audio"]);
      expect(run.seen.said).toEqual([said(message).replace("{limit}", "5")]);
    },
  );

  it("does not continue a montage opened with a subscription that has ended", async () => {
    const run = studio({ audio: 1, video: 1 }, [VOICE]);
    expect(await turn(run.ports, tap("go"), { stage: "confirm", draftId: "d", output: "mp3" })).toBe(true);
    expect(run.seen.queued).toEqual([]);
    expect(run.seen.saved[0]).toMatchObject({ stage: "kind", trial: true, draftId: "new" });
  });

  it("has its messages, with the way to subscribe, in every language", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      for (const key of ["trialUsed", "trialDone", "trialAllUsed"] as const) {
        expect(strings.montageSay(key, language), `${language} ${key}`).toContain("{url}");
      }
      if (language !== "en") {
        expect(strings.montageSay("trialIntro", language)).not.toBe(strings.montageSay("trialIntro", "en"));
      }
    }
  });
});

describe("the free week's montage on the website", () => {
  const rpc = (status: string, error: unknown = null) =>
    vi.fn(async (..._args: unknown[]) => ({ data: { status }, error }));
  const made = (status = 200) => vi.fn(async () => new Response(status === 200 ? "file" : "{}", {
    status, headers: { "Access-Control-Expose-Headers": "X-Montage-Timeline" },
  }));
  const ask = (deps: { rpc: ReturnType<typeof rpc>; render: ReturnType<typeof made> }, output = "mp4", within = true) =>
    web.trialMontage({ ...deps, withinDailyLimit: async () => within }, { userId: "u1", output, headers: {} });

  it.each([["not_trial", null], ["", { message: "down" }]])(
    "leaves anybody else to the gate's refusal (%s)",
    async (status, error) => {
      const deps = { rpc: rpc(status, error), render: made() };
      expect(await ask(deps)).toBeNull();
      expect(deps.render).not.toHaveBeenCalled();
    },
  );

  it("says the try is used, with the way to subscribe", async () => {
    const deps = { rpc: rpc("exhausted"), render: made() };
    const answer = await ask(deps);
    expect(answer!.status).toBe(403);
    expect(await answer!.json()).toMatchObject({ error: "trial_used", code: "trial_used", upgrade_url: expect.stringContaining("/pricing") });
    expect(deps.render).not.toHaveBeenCalled();
  });

  it.each([["mp4", "montage_video"], ["mp3", "montage_audio"]])("renders once taken, for %s", async (output, feature) => {
    const deps = { rpc: rpc("ok"), render: made() };
    const answer = await ask(deps, output);
    expect(deps.rpc.mock.calls[0]).toEqual(["montage_trial_take", { _user_id: "u1", _feature: feature }]);
    expect(answer!.headers.get("x-montage-trial")).toBe(feature);
    expect(answer!.headers.get("access-control-expose-headers")).toContain("X-Montage-Trial");
    expect(deps.rpc).toHaveBeenCalledTimes(1);
  });

  it("answers to the daily count too, so failed tries cannot be repeated for ever", async () => {
    const deps = { rpc: rpc("ok"), render: made() };
    expect((await ask(deps, "mp4", false))!.status).toBe(429);
    expect(deps.render).not.toHaveBeenCalled();
    expect(deps.rpc.mock.calls[1][0]).toBe("montage_trial_release");
  });

  it("hands the try back when no montage comes out", async () => {
    const failed = { rpc: rpc("ok"), render: made(422) };
    expect((await ask(failed))!.status).toBe(422);
    expect(failed.rpc.mock.calls[1][0]).toBe("montage_trial_release");
    const threw = { rpc: rpc("ok"), render: vi.fn(async () => { throw new Error("boom"); }) };
    await expect(ask(threw as never)).rejects.toThrow("boom");
    expect(threw.rpc.mock.calls[1][0]).toBe("montage_trial_release");
  });

  it("is named to the page as a reason to subscribe", async () => {
    const client = await import("@/services/montage/montageClient");
    expect(client.montageErrorKey(403, "trial_used")).toBe("errTrialUsed");
    expect(client.montageErrorKey(403)).toBe("errNotAllowed");
  });
});

describe("what the free week can reach", () => {
  // The reason this migration may read the free week at all (see trial-entitlement.test.ts).
  it("only counts: no section, no grant to a browser, and nothing of the AI gate is redefined", () => {
    const sql = readFileSync("supabase/migrations/20261202000000_montage_free_trial.sql", "utf8")
      .replace(/--[^\n]*/g, "");
    const defined = [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.([a-z_]+)/g)].map((m) => m[1]).sort();
    expect(defined).toEqual(["montage_trial_release", "montage_trial_state", "montage_trial_take", "trial_local_limit"]);
    expect(sql).not.toMatch(/trial_sections|ai_subscription_gate|ai_eligible_plans|user_sections|billing_plans|user_subscriptions|whatsapp_entitlements/);
    expect(sql).not.toMatch(/CREATE POLICY|GRANT [^;]*TO (anon|authenticated|PUBLIC)/i);
    expect(sql).toMatch(/WHEN 'montage_audio' THEN 1 WHEN 'montage_video' THEN 1/);
    expect(sql.match(/IS DISTINCT FROM 'free_trial'/g)).toHaveLength(2);
  });

  const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  const webhook = read("supabase/functions/whatsapp-webhook/index.ts");
  const start = webhook.indexOf("const taken = await runMontageTrialTurn(");
  const block = webhook.slice(webhook.lastIndexOf("// The free week's one montage of each kind", start), webhook.indexOf("// The free week's local lane:", start));

  it("runs only after the gate has refused, before the local reader, and calls no model", () => {
    expect(start).toBeGreaterThan(webhook.indexOf("await requireActiveSubscription(db"));
    expect(block).toContain('verdict === "blocked_first_notice" || verdict === "blocked_silent"');
    expect(block).not.toContain('"unavailable"');
    expect(block).toContain("assistantIsSilenced(");
    expect(block).toContain('if ((count ?? 0) >= MONTAGE_DAILY_LIMIT) return "limit";');
    expect(block).not.toMatch(/askAssistant|understandImage|understandVideo|describeMontage|transcribe|speakReply/);
  });

  it("has the files' helpers declared before the gate that now uses them", () => {
    for (const name of ["const montageItems =", "const announceMontageFiles =", "const keepMontageFile ="]) {
      expect(webhook.indexOf(name), name).toBeLessThan(webhook.indexOf('stage = "subscription_gate";'));
      expect(webhook.split(name), name).toHaveLength(2);
    }
  });

  it("hands a failed render's try back and offers no second render after a delivered one", () => {
    expect(webhook).toMatch(/status === "failed" && typeof job\.options\?\.trial === "string"[\s\S]{0,200}trial_local_release/);
    expect(webhook).toMatch(/if \(typeof job\.options\?\.trial === "string"\) \{[\s\S]{0,300}montageSay\("trialDone"/);
  });

  it("opens the website's function to nothing but the montage, and only on a real refusal", () => {
    const source = read("supabase/functions/file-convert/index.ts");
    const gate = source.indexOf("await subscriptionGate(serviceClient");
    const door = source.indexOf('refused?.status === 403 && asked.searchParams.get("kind") === "montage"');
    expect(door).toBeGreaterThan(gate);
    expect(source.indexOf("if (refused) return refused;")).toBeGreaterThan(door);
    expect(source.slice(door, source.indexOf("if (refused) return refused;"))).toContain("check_ai_rate_limit");
    expect(source.indexOf("await maySeeSection(")).toBeGreaterThan(source.indexOf("if (refused) return refused;"));
  });
});
