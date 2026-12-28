import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanGutenberg, toChapters } from "../../scripts/content/import-library.mjs";
import { filterUniversities, getUniversityCountries, pickUniversities } from "@/lib/academy/universityLocalStore";
import type { AcademyUniversityRow } from "@/lib/types/academy-modules";

const uni = (id: string, over: Partial<AcademyUniversityRow>) =>
  ({ id, name: id, country: "لبنان", city: null, programs: [], description: null, ...over }) as AcademyUniversityRow;

describe("universities directory", () => {
  const list = [
    uni("a", { name: "الجامعة الأميركية في بيروت", name_en: "American University of Beirut" }),
    uni("b", { name: "جامعة دمشق", country: "سوريا" }),
  ];

  it("finds a university by its English name and filters by country", () => {
    expect(filterUniversities(list, { query: "american" }).map((u) => u.id)).toEqual(["a"]);
    expect(filterUniversities(list, { country: "سوريا" }).map((u) => u.id)).toEqual(["b"]);
    expect(getUniversityCountries(list)).toEqual(["سوريا", "لبنان"]);
    expect(pickUniversities(list, ["b", "missing"]).map((u) => u.id)).toEqual(["b"]);
  });

  it("keeps the public directory read-only for everyone but admins", () => {
    const sql = readFileSync("supabase/migrations/20261227000000_academy_universities.sql", "utf8");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("GRANT SELECT ON public.academy_universities TO anon, authenticated");
    expect(sql).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*\banon\b/);
    expect(sql).toContain("has_role");
  });
});

describe("library import", () => {
  it("removes the distributor's header, footer and name", () => {
    const raw = "header\n*** START OF THE PROJECT GUTENBERG EBOOK X ***\n\nFirst line\nwrapped.\n\nProduced by someone\n\n*** END OF THE PROJECT GUTENBERG EBOOK X ***\nlicense";
    expect(cleanGutenberg(raw)).toBe("First line wrapped.");
  });

  it("splits on chapter headings and drops a table of contents", () => {
    const body = "word ".repeat(200).trim();
    const chapters = toChapters(["CHAPTER I", "CHAPTER II", "CHAPTER I", body, "CHAPTER II", body].join("\n\n"));
    expect(chapters.map((c: { title: string }) => c.title)).toEqual(["CHAPTER I", "CHAPTER II"]);
  });
});
