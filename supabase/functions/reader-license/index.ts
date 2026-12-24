// Activates a Visionex Reader code on one of its two computers. Called by the
// program, which has no account: the code is the credential.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { readReaderRequest } from "../_shared/readerSales.ts";
import { activation, signActivation } from "../_shared/voiceLicenseToken.ts";

const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405, { status: "method" });
  const key = Deno.env.get("READER_SIGNING_KEY");
  if (!key) return reply(503, { status: "unavailable" });
  if (Number(req.headers.get("content-length") ?? 0) > 2_000) return reply(400, { status: "invalid" });
  const request = readReaderRequest(await req.json().catch(() => null));
  if (!request) return reply(400, { status: "invalid" });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await db.rpc("reader_activate", { _code: request.code, _device: request.device });
  // The code is never logged.
  if (error || !data) {
    console.error("reader-license: activation failed", error?.code);
    return reply(503, { status: "unavailable" });
  }
  const result = data as { status: string; reference?: string; expires_at?: string };
  if (result.status !== "ok") return reply(200, { status: result.status });
  const token = await signActivation(activation(result.reference!, request.device, result.expires_at!, new Date()), key);
  return reply(200, { status: "ok", token });
});
