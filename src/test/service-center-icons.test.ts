import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HUBS, INTENTS } from "@/features/servicecenter/hubs";
import { SERVICE_ICONS } from "@/features/servicecenter/components/icons";

describe("service center icons", () => {
  it("has an icon for every hub and intent", () => {
    for (const { icon } of [...HUBS, ...INTENTS]) expect(SERVICE_ICONS[icon], icon).toBeDefined();
  });

  it("never imports the whole icon library", () => {
    const dir = join(process.cwd(), "src/features/servicecenter/components");
    for (const file of readdirSync(dir)) {
      expect(readFileSync(join(dir, file), "utf8"), file).not.toMatch(/import \* as \w+ from "lucide-react"/);
    }
  });
});
