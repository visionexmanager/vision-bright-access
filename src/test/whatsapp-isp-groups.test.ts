import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ISP_CATEGORIES,
  ispCategoriesMessage,
  ispCategoryMessage,
  ispStep,
  parseIspTap,
} from "../../supabase/functions/_shared/whatsappIspOwner.ts";
import { ispExecutor } from "../../supabase/functions/_shared/whatsappIspBridge.ts";
import { ispStaffStep } from "../../supabase/functions/_shared/whatsappIspStaff.ts";
import { checkIspRequest, ISP_ROUTES } from "../../services/media-processor/src/isp.mjs";

const nonce = () => "nonce000001";
const tap = (id: string) => ({ type: "tap" as const, tap: parseIspTap(id)! });
type List = { action: { sections: { rows: { id: string; title: string; description?: string }[] }[] } };
const rowsOf = (m: { interactive: unknown }) => (m.interactive as List).action.sections[0].rows;
const read = (key: string) => (key.endsWith("URL") ? "https://processor.example.com" : "x".repeat(40));

describe("the summary's groups", () => {
  it("is the same list on the desk and the bridge", () => {
    // Read as text: the service compiles under its own, stricter settings.
    const bridge = readFileSync("services/isp-management/src/bridge.ts", "utf8");
    expect(bridge).toContain(`export const CATEGORIES = [${ISP_CATEGORIES.map((c) => `"${c}"`).join(", ")}] as const;`);
  });

  it("offers each group with its number, and leaves an empty one out", () => {
    const rows = rowsOf(ispCategoriesMessage({ online: 5, active: 8, cancelled: 0 }, "ar"));
    expect(rows.length).toBeLessThanOrEqual(10);
    for (const row of rows) expect([...row.title].length).toBeLessThanOrEqual(24);
    expect(rows.map((r) => r.id)).toContain("isp:l:online:ar:1");
    expect(rows.map((r) => r.id)).not.toContain("isp:l:cancelled:ar:1");
    expect(rows[0].description).toBe("العدد: 5");
  });

  it("opens a group's page from a tap, for the owner only", () => {
    expect(ispStep(null, tap("isp:l:expired:ar:2"), nonce)).toMatchObject({ pending: null, run: { action: "category", value: "expired", page: 2 } });
    for (const id of ["isp:l:expired:ar:1", "isp:ls:ar"]) expect(ispStaffStep(null, tap(id), nonce).run).toBeNull();
    expect(JSON.stringify(ispStaffStep(null, tap("isp:ls:ar"), nonce).reply)).not.toContain("isp:l:");
    for (const id of ["isp:l:everyone:ar:1", "isp:l:active:ar:0", "isp:l:active:fr:1"]) expect(parseIspTap(id), id).toBeNull();
  });

  it("fits a full page with its ways on and back into ten rows", () => {
    const customers = Array.from({ length: 7 }, (_, i) => ({ username: `c${i}`, name: "Test", days: i - 3 }));
    const message = ispCategoryMessage({ category: "active", total: 30, page: 2, pages: 5, customers }, "ar");
    const rows = rowsOf(message);
    expect(rows).toHaveLength(10);
    expect(rows[0]).toMatchObject({ id: "isp:u:ar:c0" });
    expect(rows.slice(7).map((r) => r.id)).toEqual(["isp:l:active:ar:3", "isp:l:active:ar:1", "isp:ls:ar"]);
    for (const row of rows) expect([...row.title].length).toBeLessThanOrEqual(24);
    expect(message.text).toContain("صفحة 2 من 5");
    expect(rowsOf(ispCategoryMessage({ category: "online", total: 0, page: 1, pages: 1, customers: [] }, "en"))).toHaveLength(1);
  });

  it("asks the processor for one page, which it passes on", async () => {
    let sent: { url: string; body: Record<string, unknown> } | undefined;
    const run = ispExecutor("ar", {
      read,
      fetchImpl: (async (url: unknown, init?: RequestInit) => {
        sent = { url: String(url), body: JSON.parse(String(init?.body)) };
        return new Response(JSON.stringify({ ok: true, total: 9, page: 2, pages: 2, customers: [{ username: "c8" }] }));
      }) as typeof fetch,
    });
    const result = await run({ action: "category", kind: null, value: "expired", page: 2 });
    expect(sent?.url).toContain("/isp/list");
    expect(checkIspRequest(sent?.body, ISP_ROUTES["/isp/list"].kinds)).toMatchObject({ ok: true, kind: "category", value: "expired", service: 2 });
    expect(result).toMatchObject({ ok: true, listed: { category: "expired", page: 2, customers: [{ username: "c8" }] } });
  });

  it("carries the summary's numbers to the list of groups", async () => {
    const run = ispExecutor("ar", {
      read,
      fetchImpl: (async () => new Response(JSON.stringify({ ok: true, total: 3, active: 2, expired: 1, suspended: 0, cancelled: 0, expiringTotal: 1 }))) as typeof fetch,
    });
    expect(await run({ action: "summary", kind: null, value: "" })).toMatchObject({ counts: { active: 2, expired: 1, expiring: 1 } });
  });
});
