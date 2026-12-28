import { describe, expect, it } from "vitest";
import { searchLanguage } from "../../supabase/functions/_shared/externalContent/providers/openMore.ts";
import { wikipediaLanguage } from "../../supabase/functions/_shared/openResearchSources.ts";
import { readdirSync } from "node:fs";

const LOCALES = readdirSync("src/i18n").map((f) => /^([a-z]{2})\.ts$/.exec(f)?.[1]).filter((l): l is string => Boolean(l));

describe("external search follows the reader's language", () => {
  it("has every site language to check", () => {
    expect(LOCALES.length).toBeGreaterThanOrEqual(20);
  });

  it("gives every site language its own Wikipedia", () => {
    for (const lang of LOCALES) expect(wikipediaLanguage("water", lang)).toBe(lang);
  });

  it("lets the script of the words win over the interface language", () => {
    expect(searchLanguage({ query: "ماء", language: "fr" })).toBe("ar");
    expect(searchLanguage({ query: "آب", language: "fa" })).toBe("fa");
    expect(searchLanguage({ query: "water", language: "hi" })).toBe("en");
    expect(searchLanguage({ query: "पानी", language: "hi" })).toBe("hi");
    expect(searchLanguage({ query: "agua", language: "es" })).toBe("es");
  });
});
