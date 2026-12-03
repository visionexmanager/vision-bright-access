// The timer behind the WhatsApp media queue.
//
// The queue lives in the database and is run by the webhook, which only wakes
// when something calls it. This calls it once a minute, so a job that is waiting
// its turn does not wait for somebody to send a message. The header and the key
// match `supabase/functions/_shared/whatsappQueueBell.ts`; a test keeps them in
// step.

import { createHmac } from "node:crypto";

export const QUEUE_KEY_HEADER = "x-vx-queue-key";
export const QUEUE_KEY_LABEL = "visionex-media-queue-v1";
export const QUEUE_BELL_MS = 60_000;

export const queueKey = (token) => createHmac("sha256", token).update(QUEUE_KEY_LABEL).digest("hex");

/**
 * Ring every minute while the process runs. Does nothing without both the
 * address and the token. `onChange` hears the status only when it differs from
 * the last one, so a healthy bell writes one line and not 1,440 a day.
 */
export function startQueueBell({ url, token, fetchImpl = fetch, everyMs = QUEUE_BELL_MS, onChange = () => {} }) {
  const address = (url ?? "").trim();
  const secret = (token ?? "").trim();
  if (!address.startsWith("https://") || !secret) return null;

  const key = queueKey(secret);
  let last;
  const ring = async () => {
    let status;
    try {
      const response = await fetchImpl(address, {
        method: "POST",
        headers: { [QUEUE_KEY_HEADER]: key },
        signal: AbortSignal.timeout(10_000),
      });
      status = response.status;
    } catch {
      status = 0;
    }
    if (status !== last) onChange(status);
    last = status;
  };

  const timer = setInterval(ring, everyMs);
  timer.unref?.();
  return { ring, stop: () => clearInterval(timer) };
}
