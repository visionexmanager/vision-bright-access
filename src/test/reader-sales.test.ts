import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  asksForReader, asksForReaderCode, ownerReaderRequest, parseReaderCommand, parseReaderDecision, readerOffer, readerPlan,
  readerText, readReaderRequest,
} from "../../supabase/functions/_shared/readerSales.ts";
import { READER_KEYS, READER_TEXT } from "../../supabase/functions/_shared/readerSalesStrings.ts";

describe("selling Visionex Reader from the chat", () => {
  it("answers the program's button and plain questions, not the voice or the screen reader", () => {
    for (const yes of ["Visionex Reader", "بدي قارئ الكتب", "قارئ Visionex", "اشتراك قارئ فيجن"]) {
      expect(asksForReader(yes), yes).toBe(true);
    }
    for (const no of ["صوت قارئ visionex", "صوت قارئ الشاشة", "بدي الأخبار", "/reader stop RR-000000", "", `visionex reader ${"x".repeat(90)}`]) {
      expect(asksForReader(no), no).toBe(false);
    }
    for (const yes of ["رمز القارئ", "ضاع كود تفعيل القارئ", "reader code"]) expect(asksForReaderCode(yes), yes).toBe(true);
    for (const no of ["رمز الصوت", "رمز التحقق"]) expect(asksForReaderCode(no), no).toBe(false);
  });

  it("says it in all twenty languages, keeping the placeholders and the three prices", () => {
    expect(Object.keys(READER_TEXT)).toHaveLength(20);
    for (const [language, row] of Object.entries(READER_TEXT)) {
      expect(row).toHaveLength(READER_KEYS.length);
      const info = readerText(language, "info");
      for (const price of [/50|۵۰/, /30|۳۰/, /reader code|رمز القارئ/]) expect(info, language).toMatch(price);
      for (const plan of ["month", "year", "blind_year"] as const) expect(readerText(language, plan).length, language).toBeLessThanOrEqual(20);
      expect(readerText(language, "received", { ref: "RR-1" })).toContain("RR-1");
      expect(readerText(language, "approved", { code: "VR-9", url: "U" })).toContain("VR-9");
      expect(readerText(language, "renewed", { url: "U" })).toContain("U");
      expect(readerText(language, "resent", { code: "VR-9", url: "" })).not.toContain("{url}");
      expect(readerText(language, "resent", { code: "VR-9", url: "" })).toContain("VR-9");
    }
    expect(readerOffer("ar").interactive.action.buttons.map((b) => readerPlan(b.reply.id))).toEqual(["month", "year", "blind_year"]);
  });

  it("reads only exact buttons, owner commands and activation requests", () => {
    expect(parseReaderDecision("reader:ok:RR-0A1B2C")).toEqual({ approve: true, reference: "RR-0A1B2C" });
    expect(parseReaderDecision("voice:ok:VV-0A1B2C")).toBeNull();
    expect(parseReaderCommand("/reader stop rr-0a1b2c")).toEqual({ action: "revoke", reference: "RR-0A1B2C" });
    expect(parseReaderCommand("/reader delete RR-0A1B2C")).toBeNull();
    expect(ownerReaderRequest("RR-0A1B2C", "+961 70 000 000", "blind_year").text).toContain("30$");
    const device = "a".repeat(64);
    expect(readReaderRequest({ code: " vr-0a1b-2c3d-4e5f-6071 ", device })).toEqual({ code: "VR-0A1B-2C3D-4E5F-6071", device });
    for (const bad of [null, {}, { code: "VX-0A1B-2C3D-4E5F-6071", device }, { code: "VR-1", device }, { code: "VR-0A1B-2C3D-4E5F-6071", device: "x" }]) {
      expect(readReaderRequest(bad)).toBeNull();
    }
  });

  it("is open at the gateway in both lists, since the program has no account", () => {
    expect(readFileSync("supabase/config.toml", "utf8")).toMatch(/\[functions\.reader-license\]\s*\nverify_jwt = false/);
    expect(readFileSync("scripts/deploy-changed-supabase-functions.sh", "utf8")).toContain("[reader-license]=1");
  });
});
