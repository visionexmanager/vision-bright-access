// The media queue waits its turn: busy is not an attempt, the queue is run
// without an incoming message, and a waiting web page does not pay for waiting.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUSY_PATIENCE_MS, MAX_ATTEMPTS, nextStatus, waitsForTurn } from "../../supabase/functions/_shared/whatsappMediaJobs";
import * as bell from "../../supabase/functions/_shared/whatsappQueueBell";
import * as timer from "../../services/media-processor/src/queuebell.mjs";
import { collectMontageJob, montageBusy, montageLocally } from "../../supabase/functions/_shared/whatsappProcessor";

// jsdom has no AbortSignal.timeout; Deno and the service both do.
if (!("timeout" in AbortSignal)) Object.assign(AbortSignal, { timeout: () => new AbortController().signal });

const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const webhook = read("supabase/functions/whatsapp-webhook/index.ts");
const sql = read("supabase/migrations/20261203000000_whatsapp_media_queue_waits.sql");
const TOKEN = "test-processor-token";

describe("a busy service", () => {
  it("is waited on however many attempts the job has had, for a while", () => {
    expect(nextStatus({ errorCode: "busy", attempts: MAX_ATTEMPTS, waitedMs: 60_000 })).toBe("queued");
    expect(waitsForTurn("busy", BUSY_PATIENCE_MS - 1)).toBe(true);
    expect(nextStatus({ errorCode: "busy", attempts: MAX_ATTEMPTS, waitedMs: BUSY_PATIENCE_MS })).toBe("failed");
    // Only busy: a timeout is a try at the work.
    expect(nextStatus({ errorCode: "timeout", attempts: MAX_ATTEMPTS, waitedMs: 60_000 })).toBe("failed");
    expect(waitsForTurn("busy", Number.NaN)).toBe(false);
  });

  it("puts the job back without spending the claim, and is told how long it has waited", () => {
    expect(webhook).toContain('rpc("whatsapp_requeue_busy_media_job"');
    // Conversion, montage, audiobook and translation.
    expect(webhook.match(/\n +waitedMs,\n/g)).toHaveLength(4);
    expect(sql).toContain("GREATEST(attempts - 1, 0)");
    expect(sql).toContain("(j.not_before IS NULL OR j.not_before <= now())");
    expect(sql).toContain("j.operation = 'montage' AND EXISTS");
  });

  it("keeps the new functions to the service role", () => {
    for (const fn of ["whatsapp_requeue_busy_media_job(uuid, integer)", "refund_ai_rate_limit(uuid, text)"]) {
      expect(sql).toContain("REVOKE ALL ON FUNCTION public." + fn + " FROM PUBLIC, anon, authenticated;");
      expect(sql).toContain("GRANT EXECUTE ON FUNCTION public." + fn + " TO service_role;");
    }
  });
});

describe("the queue's bell", () => {
  it("is derived the same way on both sides and is not the token", async () => {
    const key = await bell.queueKey(TOKEN);
    expect(timer.queueKey(TOKEN)).toBe(key);
    expect(timer.QUEUE_KEY_HEADER).toBe(bell.QUEUE_KEY_HEADER);
    expect(key).not.toContain(TOKEN);
    expect(await bell.isQueueKey(key, TOKEN)).toBe(true);
  });

  it("stays shut for anything else, and with no token at all", async () => {
    const key = await bell.queueKey(TOKEN);
    for (const given of ["", "x", TOKEN, key.slice(1), key.replace(/.$/, key.endsWith("0") ? "1" : "0")]) {
      expect(await bell.isQueueKey(given, TOKEN), given).toBe(false);
    }
    expect(await bell.isQueueKey(key, "")).toBe(false);
    expect(await bell.isQueueKey(key, undefined)).toBe(false);
  });

  it("is checked before anything else is done, and reads no body", () => {
    const handler = webhook.slice(webhook.indexOf("Deno.serve("));
    const start = handler.indexOf("const bell = req.headers.get(QUEUE_KEY_HEADER)");
    const branch = handler.slice(start, handler.indexOf("const rawBody = await req.text()"));
    expect(start).toBeGreaterThan(-1);
    expect(branch.indexOf("isQueueKey(")).toBeLessThan(branch.indexOf("runQueuedMediaJob("));
    expect(branch).toContain('status: 403');
    expect(branch).toContain("here: null");
    expect(branch).not.toMatch(/req\.(text|json|arrayBuffer)\(/);
    // A real delivery still has to be signed by Meta.
    expect(handler).toContain("const signed = await verifySignature(rawBody");
  });

  it("rings the webhook, and says false rather than throwing", async () => {
    const calls: Array<[string, RequestInit]> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response("OK", { status: 202 });
    }) as unknown as typeof fetch;
    expect(await bell.ringQueue({ baseUrl: "https://example.test/", token: TOKEN, fetchImpl })).toBe(true);
    expect(calls[0][0]).toBe("https://example.test/functions/v1/whatsapp-webhook");
    expect((calls[0][1].headers as Record<string, string>)[bell.QUEUE_KEY_HEADER]).toBe(await bell.queueKey(TOKEN));
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await bell.ringQueue({ baseUrl: "https://example.test", token: TOKEN, fetchImpl: down })).toBe(false);
    expect(await bell.ringQueue({ baseUrl: "", token: TOKEN, fetchImpl })).toBe(false);
  });

  it("is rung when a job reaches its end, not when one goes back in line", () => {
    expect(webhook).toContain('settled = status !== "queued";');
    expect(webhook).toContain("if (settled) {\n      await ringQueue(");
  });

  it("is rung by the service on a timer, saying only when the answer changes", async () => {
    const heard: number[] = [];
    let status = 202;
    const started = timer.startQueueBell({
      url: "https://example.test/functions/v1/whatsapp-webhook",
      token: TOKEN,
      fetchImpl: async () => ({ status }),
      onChange: (s: number) => heard.push(s),
    });
    await started.ring();
    await started.ring();
    status = 403;
    await started.ring();
    started.stop();
    expect(heard).toEqual([202, 403]);
    expect(timer.startQueueBell({ url: "", token: TOKEN })).toBeNull();
    expect(timer.startQueueBell({ url: "http://example.test", token: TOKEN })).toBeNull();
    expect(read("services/media-processor/src/server.mjs")).toContain("url: process.env.QUEUE_URL");
    expect(read(".github/workflows/deploy-media-processor.yml")).toContain("QUEUE_URL=%s");
  });
});

describe("asking whether it is one's turn", () => {
  const config = { url: "http://processor.test", token: TOKEN };
  const answering = (body: string, status = 200) =>
    (async () => new Response(body, { status })) as unknown as typeof fetch;

  it("is busy only when the service says so", async () => {
    expect(await montageBusy({ config, fetchImpl: answering('{"busy":true}') })).toBe(true);
    expect(await montageBusy({ config, fetchImpl: answering('{"busy":false}') })).toBe(false);
    // An image without the route, or no service at all, never holds anybody back.
    expect(await montageBusy({ config, fetchImpl: answering("{}", 404) })).toBe(false);
    expect(await montageBusy({ config, fetchImpl: answering("nonsense") })).toBe(false);
    expect(await montageBusy({ config: null })).toBe(false);
  });
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functionsUrl: "https://example.test/functions/v1",
    auth: { getSession: async () => ({ data: { session: { access_token: "session" } } }) },
  },
}));

describe("asking after a long montage", () => {
  const config = { url: "https://processor.example", token: "t" };
  const jobId = "c".repeat(32);
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it("asks for a long one only when it can come back, and reads the id", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => { urls.push(url); return answer(202, { ok: true, job: jobId }); }) as typeof fetch;
    const parts = [{ role: "voice" as const, bytes: new Uint8Array([1]) }];
    await expect(montageLocally({ parts, options: {}, long: true, config, fetchImpl }))
      .resolves.toEqual({ ok: false, code: "job", jobId });
    await montageLocally({ parts, options: {}, config, fetchImpl });
    expect(urls[0]).toContain("job=1");
    expect(urls[1]).not.toContain("job=1");
  });

  it("tells running, forgotten, failed and finished apart", async () => {
    const says = (status: number, body: unknown) =>
      collectMontageJob({ jobId, config, stateOnly: true, fetchImpl: (async () => answer(status, body)) as typeof fetch });
    await expect(says(200, { state: "running" })).resolves.toMatchObject({ code: "job" });
    await expect(says(404, {})).resolves.toMatchObject({ code: "unknown_job" });
    await expect(says(200, { state: "failed", reason: "too_long" })).resolves.toMatchObject({ code: "too_long" });
    // Its own twenty minutes ran out: asking for it again would not help.
    await expect(says(200, { state: "failed", reason: "timeout" })).resolves.toMatchObject({ code: "render_failed" });
    await expect(says(200, { state: "done" })).resolves.toEqual({ ok: true });
    await expect(collectMontageJob({ jobId: "../health", config })).resolves.toMatchObject({ code: "unknown_job" });
  });

  it("fetches the finished file with what it says about itself", async () => {
    const fetchImpl = (async (url: string) => url.endsWith("/result")
      ? new Response(new Uint8Array([7]), { headers: { "content-type": "video/mp4", "x-montage-timeline": "p1@1200+600" } })
      : answer(200, { state: "done" })) as typeof fetch;
    const made = await collectMontageJob({ jobId, config, fetchImpl });
    expect(made).toMatchObject({ ok: true, mime: "video/mp4", timeline: "p1@1200+600" });
  });

  it("leaves the other jobs in line while one is being made", () => {
    const webhook = read("supabase/functions/whatsapp-webhook/index.ts");
    // One place holds a long render, for the montage and the audiobook alike.
    const hold = webhook.slice(webhook.indexOf("const holdRender ="));
    expect(webhook).toContain("hold: (renderId) => holdRender(renderId)");
    expect(webhook).toContain("await holdRender(jobId);");
    // Still running under a short lease, so no second montage is claimed; the attempt is given back.
    expect(hold).toContain("attempts: Math.max(job.attempts - 1, 0)");
    expect(hold).toContain("lease_until: new Date(Date.now() + MONTAGE_LOOK_AGAIN_MS)");
    expect(hold.indexOf("settled = true")).toBeGreaterThan(0);
    expect(webhook).toMatch(/MONTAGE_LOOK_AGAIN_MS = 50_000/);
    expect(timer.QUEUE_BELL_MS).toBeGreaterThan(50_000);
  });
});

describe("a web page that is told the studio is busy", () => {
  afterEach(() => vi.unstubAllGlobals());

  const files = { voices: [new Blob(["v"])], music: [], clips: [], verses: "", title: "", credit: "" };
  const settings = {
    output: "mp3", style: "calm", level: "normal", shape: "portrait", intro: "", sound: "", transition: "fade",
    voicefx: "auto", fx: "none", look: "none", length: "0", captions: "speech", motion: "gentle", weather: "none", denoise: false, ready: false,
  } as const;
  const busy = () => new Response(JSON.stringify({ code: "busy" }), { status: 503 });

  async function run(answers: Array<() => Response>, patience = 5_000) {
    const asked: string[] = [];
    const waits: number[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      asked.push((url.includes("ask=turn") ? "ask" : "upload") + (init.body ? "+files" : ""));
      return (answers.shift() ?? busy)();
    });
    const { renderMontage } = await import("@/services/montage/montageClient");
    const outcome = await renderMontage(files, settings, { every: 1, patience, onWaiting: () => waits.push(1) });
    return { outcome, asked, waits };
  }

  it("waits, asks without sending the files, and then sends them again", async () => {
    const { outcome, asked, waits } = await run([
      busy,
      () => new Response('{"busy":true}'),
      () => new Response('{"busy":false}'),
      () => new Response("mp3", { status: 200 }),
    ]);
    expect(outcome.ok).toBe(true);
    expect(asked).toEqual(["upload+files", "ask", "ask", "upload+files"]);
    expect(waits).toHaveLength(1);
  });

  it("follows a long montage by its id and collects it", async () => {
    const asked: string[] = [];
    const urls: string[] = [];
    const answers = [
      () => new Response(JSON.stringify({ job: "d".repeat(32) }), { status: 202 }),
      () => new Response('{"state":"running"}'),
      () => new Response('{"state":"done"}'),
      () => new Response("mp3", { status: 200 }),
    ];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      urls.push(url);
      asked.push((/ask=(job|result)/.exec(url)?.[1] ?? "upload") + (init.body ? "+files" : ""));
      return answers.shift()!();
    });
    const { renderMontage } = await import("@/services/montage/montageClient");
    let told = 0;
    const outcome = await renderMontage(files, settings, { every: 1, onLong: () => { told += 1; } });
    expect(outcome.ok).toBe(true);
    expect(asked).toEqual(["upload+files", "job", "job", "result"]);
    expect(urls[0]).toContain("long=1");
    expect(told).toBe(1);
  });

  it("says anything else at once", async () => {
    const { outcome, asked } = await run([() => new Response('{"code":"timeout"}', { status: 504 })]);
    expect(outcome).toEqual({ ok: false, error: "errBusy" });
    expect(asked).toEqual(["upload+files"]);
  });

  it("gives up in the end", async () => {
    const { outcome } = await run([busy], 0);
    expect(outcome).toEqual({ ok: false, error: "errBusy" });
  });
});
