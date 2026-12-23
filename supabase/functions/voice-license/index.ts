// Activates a Visionex Voice code for one computer, gives a computer its free first
// month, and takes the words its user says the voice gets wrong. Called by the
// installer and the NVDA add-on, which have no account: the code is the credential.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { activation, readRequest, readTrialRequest, readWordReport, signActivation } from "../_shared/voiceLicenseToken.ts";

const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405, { status: "method" });
  const key = Deno.env.get("VOICE_SIGNING_KEY");
  if (!key) return reply(503, { status: "unavailable" });
  // Room for one short recording; an activation is a few hundred bytes.
  if (Number(req.headers.get("content-length") ?? 0) > 720_000) return reply(400, { status: "invalid" });
  const body = await req.json().catch(() => null) as { action?: unknown } | null;
  if (body?.action === "word") return await takeWord(body);
  if (body?.action === "trial") return await startTrial(body, key);
  const request = readRequest(body);
  if (!request) return reply(400, { status: "invalid" });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await db.rpc("voice_activate", { _code: request.code, _device: request.device });
  // The code is never logged.
  if (error || !data) {
    console.error("voice-license: activation failed", error?.code);
    return reply(503, { status: "unavailable" });
  }
  const result = data as { status: string; reference?: string; expires_at?: string };
  if (result.status !== "ok") return reply(200, { status: result.status });
  const token = await signActivation(activation(result.reference!, request.device, result.expires_at!, new Date()), key);
  return reply(200, { status: "ok", token });
});

async function takeWord(body: unknown): Promise<Response> {
  const report = readWordReport(body);
  if (!report) return reply(400, { status: "invalid" });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await db.rpc("voice_submit_word", {
    _code: report.code, _device: report.device, _dialect: report.dialect,
    _word: report.word, _how: report.how, _audio: report.audio,
  });
  // Neither the code nor what was sent is logged.
  if (error || !data) {
    console.error("voice-license: a word was not saved", error?.code);
    return reply(503, { status: "unavailable" });
  }
  return reply(200, data as Record<string, unknown>);
}

async function startTrial(body: unknown, key: string): Promise<Response> {
  const request = readTrialRequest(body);
  if (!request) return reply(400, { status: "invalid" });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await db.rpc("voice_trial", { _device: request.device });
  if (error || !data) {
    console.error("voice-license: the free month was not started", error?.code);
    return reply(503, { status: "unavailable" });
  }
  const result = data as { status: string; code?: string; reference?: string; expires_at?: string };
  if (result.status !== "ok") return reply(200, { status: result.status });
  const token = await signActivation(activation(result.reference!, request.device, result.expires_at!, new Date()), key);
  return reply(200, { status: "ok", code: result.code, token });
}
