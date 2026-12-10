import { describe, expect, it } from "vitest";
import { ispNamedMove, ispTypedMove, parseIspTyped } from "../../supabase/functions/_shared/whatsappIspCommand.ts";
import { ispCustomerId, ispResultText, ispStep, parseIspCommand, type IspResult } from "../../supabase/functions/_shared/whatsappIspOwner.ts";
import { ispStaffStep } from "../../supabase/functions/_shared/whatsappIspStaff.ts";

let n = 0;
const nonce = () => `nonce${String(++n).padStart(6, "0")}`;
const found = (...usernames: string[]) => async (): Promise<IspResult> => ({ ok: true, detail: "found", customers: usernames.map((username) => ({ username })) });
/** What the desk does with a shortcut, from the text to its first step. */
async function typed(text: string, find = found("ankoun228"), staff = false) {
  const move = await ispTypedMove(parseIspTyped(text)!, { find: staff ? undefined : find });
  if (!("input" in move)) return { move, step: null };
  return { move, step: (staff ? ispStaffStep : ispStep)(null, move.input, nonce) };
}

describe("typed shortcuts", () => {
  it("leaves the bare command, the staff list and ordinary words alone", () => {
    for (const text of ["/isp", "/isp en", "/isp staff add 70123456", "isp ping x", "ping x", ""]) {
      expect(parseIspTyped(text), text).toBeNull();
    }
    expect(parseIspCommand("/isp en")).toEqual({ lang: "en" });
  });

  it("reads the command, the customer and the days, in either language", () => {
    expect(parseIspTyped("/isp ping ankoun228")).toMatchObject({ action: "ping", query: "ankoun228" });
    expect(parseIspTyped("/isp renew mohammad home")).toMatchObject({ action: "renew", query: "mohammad home" });
    expect(parseIspTyped("/isp reset mac ankoun228")).toMatchObject({ action: "resetmac", query: "ankoun228" });
    expect(parseIspTyped("/isp تجديد محمد")).toMatchObject({ action: "renew", query: "محمد" });
    expect(parseIspTyped("/isp أيام ankoun228 ٥")).toMatchObject({ action: "adddays", query: "ankoun228", days: 5 });
    expect(parseIspTyped("/isp mohammad home")).toMatchObject({ action: null, query: "mohammad home" });
    expect(parseIspTyped("/isp online")).toMatchObject({ type: "group", category: "online" });
    expect(parseIspTyped("/isp summary")).toMatchObject({ type: "list", action: "summary" });
    expect(parseIspTyped("/isp help")).toMatchObject({ type: "help" });
  });

  it("runs a read at once and still asks before a change", async () => {
    expect((await typed("/isp ping ankoun228")).step).toMatchObject({ run: { action: "ping", value: "ankoun228" }, pending: null });
    expect((await typed("/isp en status ankoun228")).step).toMatchObject({ lang: "en", run: { action: "status" } });
    const mac = (await typed("/isp mac ankoun228")).step!;
    expect(mac.run).toBeNull();
    expect(mac.pending).toMatchObject({ action: "resetmac", stage: "await_confirm", value: "ankoun228" });
    // A charged one only asks the price.
    expect((await typed("/isp renew ankoun228")).step).toMatchObject({ run: { action: "renew", quote: true }, pending: { stage: "await_confirm" } });
    expect((await typed("/isp days ankoun228 5")).step).toMatchObject({ run: { action: "adddays", quote: true, days: 5 } });
  });

  it("opens the card, asks who when nobody is named, and starts a new user", async () => {
    expect((await typed("/isp ankoun228")).step?.reply).toMatchObject({ text: expect.stringContaining("ankoun228") });
    expect((await typed("/isp ping")).step).toMatchObject({ run: null, pending: { action: "ping" } });
    expect((await typed("/isp new ankoun300")).step).toMatchObject({ run: null, pending: { action: "newuser", value: "ankoun300" } });
  });

  it("offers the matches when several fit, each carrying the command on", async () => {
    const { move } = await typed("/isp renew mohammad", found("m1", "m2"));
    const rows = JSON.stringify(move);
    expect(rows).toContain("isp:c:renew:ar:m1");
    expect(rows).toContain("isp:c:renew:ar:m2");
    const cards = JSON.stringify((await typed("/isp mohammad", found("m1", "m2"))).move);
    expect(cards).toContain(ispCustomerId("m1", "ar"));
  });

  it("says so when nothing matches or PI cannot be searched, and runs nothing", async () => {
    expect((await typed("/isp ping nobody", found())).move).toMatchObject({ message: expect.stringContaining("nobody") });
    const failing = async (): Promise<IspResult> => ({ ok: false, reason: "failed" });
    expect((await typed("/isp ping x1", failing)).step).toBeNull();
    expect((await typed("/isp ping x", found("ankoun228"))).step).toBeNull();
  });

  it("gives staff no search and nothing more than their taps", async () => {
    expect((await typed("/isp status ankoun228", found(), true)).step).toMatchObject({ run: { action: "status", value: "ankoun228" } });
    expect((await typed("/isp status mohammad home", found(), true)).step).toBeNull();
    for (const text of ["/isp renew ankoun228", "/isp pass ankoun228", "/isp online", "/isp new ankoun300", "/isp recent"]) {
      const { step } = await typed(text, found(), true);
      expect(step?.run ?? null, text).toBeNull();
      expect(step?.pending ?? null, text).toBeNull();
    }
  });

  it("titles an answer with what was asked, with no \"done\" before it", () => {
    const text = ispResultText({ action: "ping", kind: "username", value: "a" }, { ok: true, detail: "12 ms" }, "ar");
    expect(text).toBe("*Ping · فحص الاتصال*\n12 ms");
    expect(text).not.toContain("تم التنفيذ");
  });
});

describe("a name typed where the desk asked for a username", () => {
  const asked = (action: "ping" | "resetmac" | "renew") =>
    ispStep(null, { type: "tap", tap: { type: "action", action, lang: "ar" } }, nonce).pending!;

  it("goes on as the one customer it names, whether or not it asked which kind first", async () => {
    for (const action of ["ping", "resetmac", "renew"] as const) {
      const move = await ispNamedMove(asked(action), "mohammad home", found("ankoun228"));
      expect(move).toEqual({ input: { type: "tap", tap: { type: "do", action, username: "ankoun228", lang: "ar" } } });
    }
    const step = ispStep(asked("resetmac"), { type: "tap", tap: { type: "do", action: "resetmac", username: "ankoun228", lang: "ar" } }, nonce);
    expect(step.run).toBeNull();
    expect(step.pending).toMatchObject({ stage: "await_confirm", value: "ankoun228" });
  });

  it("offers the matches, or says there are none", async () => {
    expect(JSON.stringify(await ispNamedMove(asked("renew"), "mohammad", found("m1", "m2")))).toContain("isp:c:renew:ar:m2");
    expect(await ispNamedMove(asked("renew"), "nobody", found())).toMatchObject({ message: expect.stringContaining("nobody") });
  });

  it("never searches a number, a yes or no, a step that has its customer, or a new account", async () => {
    const never = async (): Promise<IspResult> => {
      throw new Error("searched");
    };
    const mac = asked("resetmac");
    for (const text of ["1", "إلغاء", "cancel"]) expect(await ispNamedMove(asked("ping"), text, never), text).toBeNull();
    expect(await ispNamedMove({ ...mac, value: "ankoun228" }, "secret99", never)).toBeNull();
    expect(await ispNamedMove({ ...mac, action: "newuser" }, "Ali Home", never)).toBeNull();
    const failing = async (): Promise<IspResult> => ({ ok: false, reason: "failed" });
    expect(await ispNamedMove(mac, "ankoun228", failing)).toBeNull();
  });
});
