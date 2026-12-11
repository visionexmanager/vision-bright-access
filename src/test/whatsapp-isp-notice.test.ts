import { describe, expect, it } from "vitest";
import {
  ispNoticedRecently,
  ispNoticeRemember,
  ispNoticeText,
  ispOwnerNotice,
  ispWaLink,
} from "../../supabase/functions/_shared/whatsappIspNotice.ts";
import { ispExecutor } from "../../supabase/functions/_shared/whatsappIspBridge.ts";
import { ispCustomerMessage, ispStep, parseIspTap } from "../../supabase/functions/_shared/whatsappIspOwner.ts";

const NOW = new Date("2026-12-10T09:00:00Z");
const PAY = "70000000";
const CASH = "71000000";
const account = { username: "cust1", name: "Test One", phone: "70 123 456", expires: "2026-12-12" };
const list = async () => ({ due: [], accounts: [account] });
const ask = (kind: "reminder" | "renewed", username = "cust1", payNumber = PAY) => ({ username, kind, lang: "ar" as const, payNumber, cashNumber: CASH });

let n = 0;
const nonce = () => `nonce${String(++n).padStart(6, "0")}`;
const tap = (id: string) => ({ type: "tap" as const, tap: parseIspTap(id)! });

describe("the message the owner sends from their own number", () => {
  it("says the account will end, or has ended, and where to pay", () => {
    const soon = ispNoticeText(account, "reminder", PAY, CASH, NOW);
    expect(soon).toContain("Test One");
    expect(soon).not.toContain("cust1");
    expect(soon).toContain("سينتهي");
    expect(soon).toContain(PAY);
    expect(soon).toContain(CASH);
    const noCash = ispNoticeText(account, "reminder", PAY, "", NOW);
    expect(noCash).not.toContain("نقد");
    expect(noCash).not.toContain("{{");
    expect(soon).not.toContain("{{");
    expect(ispNoticeText({ ...account, expires: "2026-12-10" }, "reminder", PAY, CASH, NOW)).toContain("سينتهي");
    expect(ispNoticeText({ ...account, expires: "2026-12-09" }, "reminder", PAY, CASH, NOW)).toContain("انتهى");
  });

  it("gives the new end date after a renewal, and no date rather than an old one", () => {
    const renewed = ispNoticeText({ ...account, expires: "2027-01-12" }, "renewed", "", CASH, NOW);
    expect(renewed).toContain("تم تجديد");
    expect(renewed).toContain("صالح حتى");
    const stale = ispNoticeText({ ...account, expires: "2026-12-10" }, "renewed", "", CASH, NOW);
    expect(stale).toContain("بنجاح.");
    expect(stale).not.toContain("صالح حتى");
  });

  it("opens the customer's own chat with exactly that text", async () => {
    const outcome = await ispOwnerNotice(ask("reminder", "CUST1"), list, NOW);
    expect(outcome).toMatchObject({ type: "send", expires: "2026-12-12" });
    if (outcome.type !== "send") throw new Error("no link");
    const { url, display_text } = outcome.message.interactive.action.parameters;
    expect([...display_text].length).toBeLessThanOrEqual(20);
    expect(url).toBe(ispWaLink("96170123456", ispNoticeText(account, "reminder", PAY, CASH, NOW)));
    expect(new URL(url).searchParams.get("text")).toContain("Test One");
    expect([...outcome.message.interactive.body.text].length).toBeLessThanOrEqual(1024);
    // The words-only copy still carries the link.
    expect(outcome.message.text).toContain(url);
  });

  it("asks for the payment number only for a reminder, and says why when there is no link", async () => {
    expect(await ispOwnerNotice(ask("reminder", "cust1", ""), list, NOW)).toEqual({ type: "pay_number" });
    expect((await ispOwnerNotice(ask("renewed", "cust1", ""), list, NOW)).type).toBe("send");
    for (const outcome of [
      await ispOwnerNotice(ask("reminder", "nobody"), list, NOW),
      await ispOwnerNotice(ask("reminder"), async () => null, NOW),
      await ispOwnerNotice(ask("reminder"), async () => ({ due: [], accounts: [{ ...account, phone: "-" }] }), NOW),
    ]) {
      expect(outcome.type).toBe("say");
    }
  });

  it("starts from the customer's card and runs at once, with no confirm", () => {
    expect(JSON.stringify(ispCustomerMessage("cust1", "ar"))).toContain("isp:c:remind:ar:cust1");
    expect(ispStep(null, tap("isp:c:remind:ar:cust1"), nonce)).toMatchObject({
      pending: null,
      run: { action: "remind", kind: "username", value: "cust1" },
    });
    const staff = ispCustomerMessage("cust1", "ar", ["status", "ping"]);
    expect(JSON.stringify(staff)).not.toContain("remind");
  });

  it("takes the payment number the waiting step asked for", () => {
    const waiting = { action: "remind" as const, kind: "username" as const, stage: "await_value" as const, value: "cust1", nonce: nonce(), lang: "ar" as const };
    expect(ispStep(waiting, { type: "text", text: "abc" }, nonce)).toMatchObject({ run: null, pending: waiting });
    expect(ispStep(waiting, { type: "text", text: "70 000 000" }, nonce)).toMatchObject({
      pending: null,
      run: { action: "remind", value: "cust1", text: "70000000" },
    });
  });

  it("marks in the lists who already has a reminder prepared", async () => {
    const stored: Record<string, unknown>[] = [];
    const db = {
      from: () => ({
        upsert: async (row: Record<string, unknown>) => void stored.push(row),
        select: () => ({ eq: () => ({ gte: async () => ({ data: stored }) }) }),
      }),
    };
    await ispNoticeRemember(db, "cust1", "2026-12-12", NOW);
    expect(stored[0]).toMatchObject({ username: "cust1", stage: "manual" });
    const noticed = await ispNoticedRecently(db, NOW);

    const answer = { ok: true, expiring: [{ username: "cust1", days: 2 }, { username: "cust2", name: "Two", days: 2 }], expiringTotal: 2 };
    const run = ispExecutor("ar", {
      read: (key: string) => (key.endsWith("URL") ? "https://processor.example.com" : "x".repeat(40)),
      fetchImpl: (async () => new Response(JSON.stringify(answer))) as typeof fetch,
    }, noticed);
    const result = await run({ action: "expiring", kind: null, value: "" });
    if ("reason" in result) throw new Error(result.reason);
    expect(result.detail).toContain("cust1 - (جهّزتلو تذكير)");
    expect(result.detail).toContain("cust2 - Two");
    expect(result.detail).not.toContain("Two (");
  });
});
