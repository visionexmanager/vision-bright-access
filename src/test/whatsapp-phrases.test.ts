import { describe, expect, it } from "vitest";
import { matchPhrases, phraseCategory, phraseDirective } from "../../supabase/functions/_shared/whatsappPhrases.ts";

const hit = (intent: string, score: number, source = "bitext") => [{ intent, source, score }];

describe("the phrase base", () => {
  it("labels only on a close match", () => {
    expect(phraseCategory(hit("track_order", 0.8))).toBe("order");
    expect(phraseCategory(hit("track_order", 0.55))).toBeNull();
    expect(phraseCategory(hit("weather_query", 0.9, "massive"))).toBe("general");
  });

  it("never yields a category that would hand the chat to a human", () => {
    for (const intent of ["complaint", "contact_human_agent", "contact_customer_service"]) {
      expect(phraseCategory(hit(intent, 1))).toBeNull();
    }
  });

  it("hints in words, and says nothing below the floor", () => {
    expect(phraseDirective(hit("get_refund", 0.6))).toContain("get refund");
    expect(phraseDirective(hit("get_refund", 0.4))).toBeNull();
    expect(phraseDirective([])).toBeNull();
  });

  it("costs nothing when the database fails or stalls", async () => {
    expect(await matchPhrases(async () => ({ data: null, error: "x" }))).toEqual([]);
    expect(await matchPhrases(async () => { throw new Error("down"); })).toEqual([]);
    expect(await matchPhrases(() => new Promise(() => {}), 10)).toEqual([]);
  });
});
