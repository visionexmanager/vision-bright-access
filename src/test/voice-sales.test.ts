import { describe, expect, it } from "vitest";
import {
  asksForVoice, asksForVoiceCode, ownerVoiceRequest, parseVoiceCommand, parseVoiceDecision, voiceOffer, voicePlan, voiceText,
} from "../../supabase/functions/_shared/voiceSales.ts";
import { VOICE_KEYS, VOICE_TEXT } from "../../supabase/functions/_shared/voiceSalesStrings.ts";

describe("selling Visionex Voice from the chat", () => {
  it("answers a question about the voice, not every mention of NVDA", () => {
    for (const yes of ["بدي صوت nvda", "الناطق العربي", "Visionex Voice", "صوت قارئ الشاشة", "nvda voice price"]) {
      expect(asksForVoice(yes), yes).toBe(true);
    }
    for (const no of ["كيف بشغل nvda", "بدي الأخبار", "/voice stop VV-000000", "", `nvda voice ${"x".repeat(90)}`]) {
      expect(asksForVoice(no), no).toBe(false);
    }
  });

  it("says it in all twenty languages, keeping the placeholders and the price", () => {
    expect(Object.keys(VOICE_TEXT)).toHaveLength(20);
    for (const [language, row] of Object.entries(VOICE_TEXT)) {
      expect(row).toHaveLength(VOICE_KEYS.length);
      expect(voiceText(language, "info"), language).toMatch(/20|۲۰|২০/);
      for (const plan of ["month", "year"] as const) expect(voiceText(language, plan).length, language).toBeLessThanOrEqual(20);
      expect(voiceText(language, "received", { ref: "VV-1" })).toContain("VV-1");
      expect(voiceText(language, "approved", { code: "VX-9", url: "U" })).toContain("VX-9");
      expect(voiceText(language, "renewed", { url: "U" })).toContain("U");
      expect(voiceOffer(language).interactive.action.buttons[0].reply.title.length).toBeLessThanOrEqual(20);
    }
  });

  it("offers a lost code back, by button or by asking", () => {
    for (const yes of ["رمز الصوت", "ضاع كود التفعيل", "my voice code"]) expect(asksForVoiceCode(yes), yes).toBe(true);
    expect(asksForVoiceCode("رمز التحقق")).toBe(false);
    expect(voiceOffer("ar").interactive.action.buttons.map((b) => b.reply.id)).toEqual(["voice:buy:month", "voice:buy:year", "voice:lost"]);
    expect([voicePlan("voice:buy:month"), voicePlan("voice:buy:year"), voicePlan("voice:buy"), voicePlan("voice:lost")])
      .toEqual(["month", "year", "year", null]);
    for (const language of Object.keys(VOICE_TEXT)) {
      expect(voiceText(language, "lost").length, language).toBeLessThanOrEqual(20);
      expect(voiceText(language, "resent", { code: "VX-9", url: "U" }), language).toContain("VX-9");
    }
  });

  it("reads only exact buttons and owner commands", () => {
    expect(parseVoiceDecision("voice:ok:VV-0A1B2C")).toEqual({ approve: true, reference: "VV-0A1B2C" });
    expect(parseVoiceDecision("voice:ok:VX-0A1B2C")).toBeNull();
    expect(parseVoiceCommand("/voice stop vv-0a1b2c")).toEqual({ action: "revoke", reference: "VV-0A1B2C" });
    expect(parseVoiceCommand("/voice delete VV-0A1B2C")).toBeNull();
    expect(ownerVoiceRequest("VV-0A1B2C", "+961 70 000 000", "year").text).toContain("wa.me/96170000000");
    expect(ownerVoiceRequest("VV-0A1B2C", "1", "month").text).toContain("2$ عن شهر");
  });
});
