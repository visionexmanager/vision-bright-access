import { describe, expect, it } from "vitest";
import { safeReturnTo } from "./safeReturnTo";

describe("safeReturnTo", () => {
  it("follows a path on this site, query included", () => {
    expect(safeReturnTo("/community/voice-rooms?room=1")).toBe("/community/voice-rooms?room=1");
    expect(safeReturnTo(encodeURIComponent("/library/book"))).toBe("/library/book");
  });

  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "%2F%2Fevil.example",
    "javascript:alert(1)",
    "dashboard",
    "%",
    "",
  ])("refuses %j", (value) => {
    expect(safeReturnTo(value)).toBe("/dashboard");
  });

  it("falls back when there is no parameter", () => {
    expect(safeReturnTo(null)).toBe("/dashboard");
  });
});
