// The media queue's bell: "take the next job".
//
// The queue was only ever drained by an inbound message, so with nobody writing
// a waiting job stayed waiting. Two callers ring it instead: the webhook itself
// when a job ends, and the processing service on a timer
// (`services/media-processor/src/queuebell.mjs`, which derives the same key).
//
// The bell carries nothing and says nothing. The most somebody holding the key
// can do is make the oldest queued job run, which any message already does. The
// key is derived from the processor's token rather than being it, so a header
// that is ever written down somewhere opens nothing on the processor.
//
// Pure: no `Deno` at import time. The Vitest suite imports it directly.

export const QUEUE_KEY_HEADER = "x-vx-queue-key";
export const QUEUE_KEY_LABEL = "visionex-media-queue-v1";

const encode = (text: string) => new TextEncoder().encode(text);

export async function queueKey(token: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, encode(QUEUE_KEY_LABEL));
  return [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Constant time, and closed when no token is configured. */
export async function isQueueKey(given: string, token: string | null | undefined): Promise<boolean> {
  const secret = (token ?? "").trim();
  if (!secret || !/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = await queueKey(secret);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return difference === 0;
}

/**
 * Ring it. Never throws: the timer rings again, so a bell that was not heard
 * costs a minute and not a job.
 */
export async function ringQueue(params: {
  baseUrl: string | null | undefined;
  token: string | null | undefined;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const base = (params.baseUrl ?? "").trim().replace(/\/+$/, "");
  const token = (params.token ?? "").trim();
  if (!base || !token) return false;
  try {
    const response = await (params.fetchImpl ?? fetch)(`${base}/functions/v1/whatsapp-webhook`, {
      method: "POST",
      headers: { [QUEUE_KEY_HEADER]: await queueKey(token) },
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
