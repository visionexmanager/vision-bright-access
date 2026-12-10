// The outage watch: reads how many subscribers are connected, every couple of
// minutes, and tells the owner on Telegram when too many are not.
//
// Read only. What it learns goes to the owner's chat and nowhere else: the
// logs say that it read, never what it read.

import { PI_CONTRACT } from "./providers/pi/contract.js";
import type { PiClient } from "./providers/pi/client.js";

export interface Counts {
  online: number;
  offline: number;
}

export interface WatchState {
  /** An outage was announced and has not been closed. */
  alerted: boolean;
  /** The offline count last announced, to say it again only when it grows much. */
  said: number;
  /** Readings in a row on the other side of the line. */
  streak: number;
  /** Readings in a row that PI did not answer. */
  failed: number;
  /** "PI does not answer" was announced and has not been closed. */
  blind: boolean;
}

export const idleWatch: WatchState = { alerted: false, said: 0, streak: 0, failed: 0, blind: false };

/** One reading is a blip; two in a row are news. */
const CONFIRM = 2;
/** Ten minutes of no answer, at one reading every two. */
const BLIND_AFTER = 5;
/** Recovery needs to be this far under the line, so that it does not flap around it. */
const MARGIN = 5;
/** An outage that grows by this many more is said again. */
const WORSE = 25;

const clock = (now: Date): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);

const figures = ({ online, offline }: Counts): string => `غير المتصلين: ${offline}\nالمتصلين: ${online} من ${online + offline}`;

/** One reading's effect: the new state, and what to tell the owner, if anything. */
export function watchStep(state: WatchState, counts: Counts | null, threshold: number, now: Date): { state: WatchState; message?: string } {
  const at = `الساعة ${clock(now)}`;
  if (!counts) {
    const failed = state.failed + 1;
    if (failed < BLIND_AFTER || state.blind) return { state: { ...state, failed, streak: 0 } };
    return {
      state: { ...state, failed, streak: 0, blind: true },
      message: `مراقبة الانقطاع: ما عم أقدر أوصل لـ PI من حوالي 10 دقايق (${at}). ما بقدر أعرف مين متصل.`,
    };
  }
  const seen: WatchState = { ...state, failed: 0, blind: false };
  const back = state.blind ? `رجعت أوصل لـ PI (${at}).\n${figures(counts)}` : undefined;
  const floor = Math.max(1, threshold - MARGIN);

  if (!state.alerted) {
    if (counts.offline < threshold) return { state: { ...seen, streak: 0 }, message: back };
    const streak = state.streak + 1;
    if (streak < CONFIRM) return { state: { ...seen, streak }, message: back };
    return {
      state: { ...seen, alerted: true, said: counts.offline, streak: 0 },
      message: `تنبيه انقطاع (${at})\n${figures(counts)}\nلتشوف مين: /isp offline على واتساب.`,
    };
  }

  if (counts.offline < floor) {
    const streak = state.streak + 1;
    if (streak < CONFIRM) return { state: { ...seen, streak }, message: back };
    return { state: { ...seen, alerted: false, said: 0, streak: 0 }, message: `رجعوا (${at})\n${figures(counts)}` };
  }
  if (counts.offline >= state.said + WORSE) {
    return { state: { ...seen, said: counts.offline, streak: 0 }, message: `الانقطاع زاد (${at})\n${figures(counts)}` };
  }
  return { state: { ...seen, streak: 0 }, message: back };
}

/** PI's own two figures, the ones its dashboard shows. Null when it did not give both. */
export async function readCounts(pi: PiClient): Promise<Counts | null> {
  const body = (await pi.get(PI_CONTRACT.stats.path).catch(() => null)) as Record<string, unknown> | null;
  if (!body) return null;
  const stats = (typeof body.body === "object" && body.body !== null ? body.body : body) as Record<string, unknown>;
  const online = stats.online_count;
  const offline = stats.offline_count;
  return typeof online === "number" && typeof offline === "number" ? { online, offline } : null;
}

/**
 * Reads, decides and tells, on a timer. A message that Telegram does not take
 * leaves the state as it was, so the next reading says it again.
 */
export function startWatch(options: {
  pi: PiClient;
  announce: (text: string) => Promise<void>;
  threshold: number;
  everyMs: number;
  log: (word: string) => void;
  now?: () => Date;
}): { tick: () => Promise<void>; stop: () => void } {
  const { pi, announce, threshold, everyMs, log, now = () => new Date() } = options;
  let state = idleWatch;
  let busy = false;
  let read = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const counts = await readCounts(pi);
      if (counts && !read) {
        read = true;
        log("first reading ok");
      }
      const next = watchStep(state, counts, threshold, now());
      if (next.message) {
        await announce(next.message);
        log("told");
      }
      state = next.state;
    } catch {
      log("message not sent");
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), everyMs);
  void tick();
  return { tick, stop: () => clearInterval(timer) };
}

/** Telegram puts the token in the URL path, so no error here carries the URL. */
export function telegramSender(token: string, chatId: string, fetchImpl: typeof fetch = fetch): (text: string) => Promise<void> {
  return async (text) => {
    let ok = false;
    try {
      const reply = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(10_000),
      });
      ok = reply.ok;
    } catch {
      ok = false;
    }
    if (!ok) throw new Error("telegram did not take the message");
  };
}
