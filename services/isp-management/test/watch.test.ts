import { describe, expect, it, vi } from "vitest";
import { idleWatch, readCounts, startWatch, telegramSender, watchStep, type Counts, type WatchState } from "../src/watch.js";

const now = new Date("2026-01-15T10:00:00Z");
const counts = (offline: number): Counts => ({ online: 116 - offline, offline });
/** Feeds readings one after the other and collects what the owner would be told. */
function feed(readings: (number | null)[], from: WatchState = idleWatch) {
  let state = from;
  const told: string[] = [];
  for (const offline of readings) {
    const step = watchStep(state, offline === null ? null : counts(offline), 25, now);
    state = step.state;
    if (step.message) told.push(step.message);
  }
  return { state, told };
}

describe("outage watch", () => {
  it("says nothing of an ordinary day or a single blip", () => {
    expect(feed([10, 12, 9]).told).toEqual([]);
    expect(feed([10, 60, 10, 60, 10]).told).toEqual([]);
  });

  it("alerts once, on the second reading over the line, with both figures", () => {
    const { told } = feed([10, 40, 41, 42, 40]);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("غير المتصلين: 41");
    expect(told[0]).toContain("المتصلين: 75 من 116");
    expect(told[0]).toContain("12:00");
  });

  it("says it again only when it grows much, and says when they are back", () => {
    const { told, state } = feed([40, 40, 50, 66, 70, 22, 23, 10, 10]);
    expect(told.map((m) => m.split(" (")[0])).toEqual(["تنبيه انقطاع", "الانقطاع زاد", "رجعوا"]);
    expect(state.alerted).toBe(false);
  });

  it("says when PI stops answering, once, and when it answers again", () => {
    const { told } = feed([null, null, null, null, null, null, null, 10]);
    expect(told).toHaveLength(2);
    expect(told[0]).toContain("ما عم أقدر أوصل");
    expect(told[1]).toContain("رجعت أوصل");
    expect(feed([null, null, 10]).told).toEqual([]);
  });

  it("reads PI's two figures, wrapped or not, and nothing else", async () => {
    const pi = (body: unknown) => ({ get: async () => body }) as never;
    expect(await readCounts(pi({ online_count: 5, offline_count: 2 }))).toEqual({ online: 5, offline: 2 });
    expect(await readCounts(pi({ body: { online_count: 5, offline_count: 2 } }))).toEqual({ online: 5, offline: 2 });
    expect(await readCounts(pi({ online_count: 5 }))).toBeNull();
    expect(await readCounts(pi(null))).toBeNull();
  });

  it("repeats an alert Telegram did not take, and logs no count", async () => {
    const sent: string[] = [];
    let refuse = true;
    const words: string[] = [];
    const watch = startWatch({
      pi: { get: async () => ({ online_count: 50, offline_count: 66 }) } as never,
      announce: async (text) => {
        if (refuse) throw new Error("no");
        sent.push(text);
      },
      threshold: 25,
      everyMs: 60_000,
      log: (word) => words.push(word),
    });
    await vi.waitFor(() => expect(words).toContain("first reading ok"));
    await watch.tick();
    refuse = false;
    await watch.tick();
    await watch.tick();
    watch.stop();
    expect(sent).toHaveLength(1);
    expect(words.join(" ")).not.toMatch(/\d/);
  });

  it("keeps the token out of a failure", async () => {
    const failing = (async () => {
      throw new Error("https://api.telegram.org/botSECRET/sendMessage failed");
    }) as typeof fetch;
    await expect(telegramSender("SECRET", "1", failing)("x")).rejects.toThrow(/^telegram did not take the message$/);
  });
});
