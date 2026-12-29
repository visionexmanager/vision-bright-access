/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const pages = path.resolve(__dirname, "../pages/academy");

// A screen-reader user jumps to the page title with the 1 key. These pages
// shipped with section headers only, so there was nothing to jump to.
describe("academy pages have one main heading", () => {
  const titled = readdirSync(pages)
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => [file, readFileSync(path.join(pages, file), "utf8")] as const)
    .filter(([, source]) => source.includes("<AcademySectionHeader"));

  it.each(titled)("%s", (_file, source) => {
    const mainHeadings = source.match(/<h1[\s>]|headingLevel=\{1\}/g) ?? [];
    expect(mainHeadings.length).toBeGreaterThan(0);
    expect(source.match(/headingLevel=\{1\}/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });
});
