// The free week's one montage of each kind, on the website.
//
// Called only after the subscription gate has refused a signed-in caller, and
// only for the montage. The try is taken before the upload is read, atomically,
// and handed back whenever no montage comes out of it.

import { PRICING_URL } from "./subscriptionGate.ts";

export interface TrialWebDeps {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
  /**
   * The same daily count every conversion answers to. A failed render hands the
   * try back, so without this a free account could keep the server busy with
   * uploads that never produce anything.
   */
  withinDailyLimit(): Promise<boolean>;
  /** Reads the upload and renders it. Anything but a 2xx is "no montage came out". */
  render(): Promise<Response>;
}

export const TRIAL_USED = "trial_used";

/**
 * The response for a free-week caller, or null for anybody else, who then gets
 * the gate's own refusal.
 */
export async function trialMontage(
  deps: TrialWebDeps,
  params: { userId: string; output: string | null; headers: Record<string, string> },
): Promise<Response | null> {
  const feature = params.output === "mp4" ? "montage_video" : "montage_audio";
  let status = "";
  try {
    const { data, error } = await deps.rpc("montage_trial_take", { _user_id: params.userId, _feature: feature });
    status = error ? "" : String((data as { status?: unknown } | null)?.status ?? "");
  } catch {
    status = "";
  }
  if (status === "exhausted") {
    return new Response(JSON.stringify({ ok: false, error: TRIAL_USED, code: TRIAL_USED, upgrade_url: PRICING_URL }), {
      status: 403,
      headers: { ...params.headers, "Content-Type": "application/json" },
    });
  }
  // Fails closed: only a try that was really taken renders anything.
  if (status !== "ok") return null;

  const release = async () => {
    try {
      await deps.rpc("montage_trial_release", { _user_id: params.userId, _feature: feature });
    } catch {
      // The try stays spent; the log of the failed render says what happened.
    }
  };
  try {
    if (!(await deps.withinDailyLimit())) {
      await release();
      return new Response(JSON.stringify({ error: "Daily limit reached. Try again tomorrow." }), {
        status: 429,
        headers: { ...params.headers, "Content-Type": "application/json" },
      });
    }
    const made = await deps.render();
    if (!made.ok) {
      await release();
      return made;
    }
    const headers = new Headers(made.headers);
    headers.set("X-Montage-Trial", feature);
    const exposed = headers.get("Access-Control-Expose-Headers");
    headers.set("Access-Control-Expose-Headers", exposed ? `${exposed}, X-Montage-Trial` : "X-Montage-Trial");
    return new Response(made.body, { status: made.status, headers });
  } catch (e) {
    await release();
    throw e;
  }
}
