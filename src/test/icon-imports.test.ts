import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("lucide imports", () => {
  it("never pulls the whole icon library into a page", () => {
    const src = join(process.cwd(), "src");
    const offenders = (readdirSync(src, { recursive: true }) as string[])
      .filter((file) => /\.tsx?$/.test(file))
      .filter((file) => /^import \* as \w+ from ["']lucide-react["']/m.test(readFileSync(join(src, file), "utf8")));
    expect(offenders).toEqual([]);
  });
});
