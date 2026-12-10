import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ISP_DIGEST_TEMPLATE, ispDigestVariables, runIspDigest } from "../../supabase/functions/_shared/whatsappIspDigest.ts";

const now = new Date("2026-01-15T08:00:00Z"); // ten in the morning, Beirut
const account = (username: string, expires: string) => ({ username, name: `name ${username}`, phone: "03123456", expires });
const list = { due: [], accounts: [account("ends1", "2026-01-15"), account("later", "2026-01-16"), account("ends2", "2026-01-15")] };

function run(over: Partial<Parameters<typeof runIspDigest>[0]> & { open?: boolean } = {}) {
  const sent: { kind: string; body: string }[] = [];
  const claims = new Set<string>();
  const deps = {
    claim: async (day: string) => (claims.has(day) ? false : !!claims.add(day)),
    release: async (day: string) => void claims.delete(day),
    fetchDue: async () => list,
    owner: async () => ({ to: "owner", windowOpen: over.open ?? true }),
    sendText: async (_to: string, body: string) => !!sent.push({ kind: "text", body }),
    sendTemplate: async (_to: string, _name: string, variables: string[]) => !!sent.push({ kind: "template", body: variables.join(" | ") }),
    now,
    ...over,
  };
  return { deps, sent, claims };
}

describe("the owner's daily note of who ends today", () => {
  it("lists only those ending today, with their numbers, once a day", async () => {
    const { deps, sent } = run();
    expect(await runIspDigest(deps)).toEqual({ sent: "text" });
    expect(sent[0].body).toContain(": 2");
    expect(sent[0].body).toContain("ends1، +9613123456");
    expect(sent[0].body).toContain("ends2");
    expect(sent[0].body).not.toContain("later");
    expect(await runIspDigest(deps)).toEqual({ sent: "none", reason: "already" });
    expect(sent).toHaveLength(1);
  });

  it("uses the approved template outside the window, or when the text is refused", async () => {
    const closed = run({ open: false });
    expect(await runIspDigest(closed.deps)).toEqual({ sent: "template" });
    expect(closed.sent[0].body).toBe("2 | name ends1 (ends1)، name ends2 (ends2)");
    const refused = run({ sendText: async () => false });
    expect(await runIspDigest(refused.deps)).toEqual({ sent: "template" });
  });

  it("says nothing at night or on a day when nobody ends", async () => {
    const night = run({ now: new Date("2026-01-15T02:00:00Z") });
    expect(await runIspDigest(night.deps)).toEqual({ sent: "none", reason: "night" });
    const quiet = run({ fetchDue: async () => ({ due: [], accounts: [account("later", "2026-02-01")] }) });
    expect(await runIspDigest(quiet.deps)).toEqual({ sent: "none", reason: "nobody" });
    expect(night.sent.length + quiet.sent.length).toBe(0);
  });

  it("tries again after PI or WhatsApp fails", async () => {
    for (const over of [{ fetchDue: async () => null }, { sendText: async () => false, sendTemplate: async () => false }]) {
      const failed = run(over);
      expect((await runIspDigest(failed.deps)).sent).toBe("none");
      expect(failed.claims.size).toBe(0);
    }
  });

  it("keeps a long day inside Meta's limit", () => {
    const many = Array.from({ length: 120 }, (_, i) => account(`user${i}`, "2026-01-15"));
    const [count, names] = ispDigestVariables(many);
    expect(count).toBe("120");
    expect(names).toContain("غيرهم");
    expect(ISP_DIGEST_TEMPLATE.translations.ar.body.length + names.length).toBeLessThan(1024);
  });

  it("lets the bridge's token ask for this note and nothing else", () => {
    const code = readFileSync(resolve(__dirname, "../../supabase/functions/trial-billing/index.ts"), "utf8");
    expect(code).toContain('const fromBridge = parsed?.task === "isp_owner_digest"');
    expect(code).toContain("if (!fromBridge && (!secret ||");
    expect(code.match(/fromBridge/g)).toHaveLength(2);
  });
});
