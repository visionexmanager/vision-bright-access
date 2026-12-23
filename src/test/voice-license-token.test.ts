import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { activation, readRequest, readTrialRequest, readWordReport, signActivation } from "../../supabase/functions/_shared/voiceLicenseToken.ts";

const device = "a".repeat(64);
const code = "VX-0A1B-2C3D-4E5F-6071";

describe("Visionex Voice activation", () => {
  it("takes only a code and a computer id", () => {
    expect(readRequest({ code: ` ${code.toLowerCase()} `, device })).toEqual({ code, device });
    for (const bad of [null, {}, { code, device: "x" }, { code: "VX-1", device }, { code: 5, device }]) {
      expect(readRequest(bad)).toBeNull();
    }
  });

  it("asks again within 30 days, and never after the year ends", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const year = activation("VV-1", device, "2027-01-01T00:00:00Z", now);
    expect(year.recheck - now.getTime() / 1000).toBe(30 * 86400);
    const last = activation("VV-1", device, "2026-01-05T00:00:00Z", now);
    expect(last.recheck).toBe(last.expires);
  });

  it("signs what the public key verifies, and a changed payload fails", async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true, ["sign", "verify"],
    );
    const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
    const value = activation("VV-1", device, "2027-01-01T00:00:00Z", new Date("2026-01-01T00:00:00Z"));
    const [payload, signature] = (await signActivation(value, pem)).split(".");
    const verify = (p: string) => crypto.subtle.verify("RSASSA-PKCS1-v1_5", pair.publicKey,
      Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)), new TextEncoder().encode(p));
    expect(JSON.parse(atob(payload))).toEqual(value);
    expect(await verify(payload)).toBe(true);
    expect(await verify(btoa(JSON.stringify({ ...value, expires: value.expires + 1 })))).toBe(false);
  });

  it("is open at the gateway in both lists, since the add-on has no account", () => {
    expect(readFileSync("supabase/config.toml", "utf8")).toMatch(/\[functions\.voice-license\]\s*\nverify_jwt = false/);
    expect(readFileSync("scripts/deploy-changed-supabase-functions.sh", "utf8")).toContain("[voice-license]=1");
  });
});

describe("Visionex Voice word reports", () => {
  const report = { code, device, dialect: "lebanese", word: " خربان ", how: "اكسر الباء" };

  it("takes a word with how it should sound, or a recording", () => {
    expect(readWordReport(report)).toMatchObject({ word: "خربان", audio: null });
    expect(readWordReport({ ...report, how: "", audio: "UklGRiQAAABXQVZF" })?.audio).toBe("UklGRiQAAABXQVZF");
  });

  it("refuses an empty report, other files and oversize text", () => {
    for (const bad of [
      { ...report, how: " " }, { ...report, word: "" }, { ...report, word: "a".repeat(61) },
      { ...report, how: "a".repeat(301) }, { ...report, dialect: "x y" }, { ...report, audio: "TVqQAAMAAAA=" },
      { ...report, audio: "UklGR" + "A".repeat(700_000) }, { ...report, code: "VX-1" },
    ]) {
      expect(readWordReport(bad)).toBeNull();
    }
  });
});

describe("Visionex Voice free month", () => {
  it("takes only a computer id", () => {
    expect(readTrialRequest({ device })).toEqual({ device });
    for (const bad of [null, {}, { device: "x" }, { device: 5 }]) expect(readTrialRequest(bad)).toBeNull();
  });
});
