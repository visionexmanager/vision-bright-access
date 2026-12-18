// The owner's ISP desk on WhatsApp: /isp → action → username | name → the
// identifier → Confirm | Reject. Pure machine first, then where the webhook
// puts it: owner-only, and the identifier never reaches a log line.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  ISP_ACTIONS,
  ispAwaitsPassword,
  ispConfirmId,
  ispConfirmMessage,
  ispDaysMessage,
  ispCustomerMessage,
  ispDayLabel,
  ispRecentNext,
  ispRecentResult,
  ispExpiringPicker,
  ispFollowUp,
  ispMenuMessage,
  ispResultText,
  ispSpeedsMessage,
  ispStep,
  parseIspAnswer,
  parseIspCommand,
  parseIspTap,
  cleanIdentifier,
  type IspPending,
  type IspStep,
} from "../../supabase/functions/_shared/whatsappIspOwner.ts";

let n = 0;
const nonce = () => `nonce${String(++n).padStart(6, "0")}`;

const tap = (id: string) => {
  const parsed = parseIspTap(id);
  if (!parsed) throw new Error(`not an isp id: ${id}`);
  return { type: "tap", tap: parsed } as const;
};

/** Walk /isp → Disconnect → username, returning the step waiting for Confirm. */
function toConfirm(lang: "ar" | "en" = "ar"): IspPending {
  let step: IspStep = ispStep(null, { type: "command", lang }, nonce);
  step = ispStep(step.pending, tap(`isp:a:disconnect:${lang}`), nonce);
  step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
  expect(step.pending?.stage).toBe("await_confirm");
  return step.pending!;
}

describe("the commands and ids", () => {
  it("reads /isp, with an optional language, and nothing else", () => {
    expect(parseIspCommand("/isp")).toEqual({ lang: "ar" });
    expect(parseIspCommand(" /ISP en ")).toEqual({ lang: "en" });
    for (const other of ["isp", "/isp fr", "/isp now", "/ispx", "", undefined]) {
      expect(parseIspCommand(other)).toBeNull();
    }
  });

  it("offers every action under the menu or one of its three groups, with no \"more\" row, in both languages", () => {
    const rowsIn = (m: ReturnType<typeof ispMenuMessage>) => (m.interactive.type === "list" ? m.interactive.action.sections[0].rows : []);
    for (const lang of ["ar", "en"] as const) {
      const menu = rowsIn(ispMenuMessage(lang));
      // Four reads, three groups, two starters: nine rows, inside WhatsApp's ten.
      expect(menu.map((r) => r.id)).toEqual([
        `isp:a:recent:${lang}`, `isp:a:expiring:${lang}`, `isp:a:lapsed:${lang}`, `isp:a:summary:${lang}`, `isp:g:customer:${lang}`, `isp:g:subs:${lang}`, `isp:g:account:${lang}`, `isp:a:newuser:${lang}`, `isp:a:reminders:${lang}`,
      ]);
      const seen: string[] = [];
      for (const row of menu) {
        expect([...row.title].length).toBeLessThanOrEqual(24);
        const parsed = parseIspTap(row.id);
        if (parsed?.type === "action") seen.push(parsed.action);
        else {
          expect(parsed).toMatchObject({ type: "group", lang });
          const grouped = rowsIn(ispStep(null, tap(row.id), nonce).reply as ReturnType<typeof ispMenuMessage>);
          expect(grouped.length).toBeLessThanOrEqual(10);
          // The last row of a group is the way back.
          expect(parseIspTap(grouped[grouped.length - 1].id)).toEqual({ type: "menu", lang });
          for (const g of grouped.slice(0, -1)) {
            expect([...g.title].length).toBeLessThanOrEqual(24);
            const action = parseIspTap(g.id);
            expect(action).toMatchObject({ type: "action", lang });
            if (action?.type === "action") seen.push(action.action);
          }
        }
      }
      // Nothing is lost, nothing twice.
      expect([...seen].sort()).toEqual([...ISP_ACTIONS].sort());
      expect(ispStep(null, tap(`isp:m:${lang}`), nonce).reply).toEqual(ispMenuMessage(lang));
      // A "more" row in a list sent before still opens the menu.
      expect(ispStep(null, tap(`isp:more:${lang}`), nonce).reply).toEqual(ispMenuMessage(lang));
    }
    const group = (id: string) => (ispStep(null, tap(id), nonce).reply as { text: string }).text;
    expect(group("isp:g:customer:en")).toContain("Ping");
    expect(group("isp:g:customer:ar")).toContain("فحص الاتصال");
  });

  it("ignores ids that are not this desk's or are malformed", () => {
    for (const id of ["approve:VX-1", "isp:a:rm-rf:ar", "isp:a:ping:fr", "isp:y:x", "isp:k:other", null, undefined]) {
      expect(parseIspTap(id)).toBeNull();
    }
  });

  it("reads typed answers in Arabic and English", () => {
    for (const w of ["confirm", "Confirm.", "تأكيد", "نعم"]) expect(parseIspAnswer(w)).toBe("confirm");
    for (const w of ["reject", "رفض", "no"]) expect(parseIspAnswer(w)).toBe("reject");
    for (const w of ["cancel", "الغاء", "#"]) expect(parseIspAnswer(w)).toBe("cancel");
    expect(parseIspAnswer("confirm the renewal for everyone")).toBeNull();
  });
});

describe("a service is named, in both languages, with nothing after it", () => {
  type Rows = { interactive: { action: { sections: { rows: { id: string; title: string; description?: string }[] }[] } } };
  const rowsOf = (m: unknown) => (m as Rows).interactive.action.sections[0].rows;

  it("has no explanation under any row of the menu, its groups or a customer's card", () => {
    for (const lang of ["ar", "en"] as const) {
      const lists = [
        ispMenuMessage(lang),
        ...["customer", "subs", "account"].map((group) => ispStep(null, tap(`isp:g:${group}:${lang}`), nonce).reply),
        ispCustomerMessage("cust1", lang),
        ispCustomerMessage("cust1", lang, undefined, true),
      ];
      for (const row of lists.flatMap(rowsOf)) {
        expect(row.description).toBeUndefined();
        expect([...row.title].length).toBeLessThanOrEqual(24);
      }
    }
    expect(rowsOf(ispStep(null, tap("isp:g:subs:ar"), nonce).reply)[0].title).toBe("تجديد Renew");
  });

  it("does not add a sentence to a confirm", () => {
    for (const action of ["renew", "resetfup", "inactive", "activate", "showpass", "newuser", "edit"] as const) {
      const pending: IspPending = { action, kind: "username", stage: "await_confirm", value: "cust1", nonce: "abc123", lang: "ar" };
      const body = (ispConfirmMessage(pending, "السعر: 17$").interactive as { body: { text: string } }).body.text;
      expect(body).not.toMatch(/إذا أكّدت|رح تنبعت/);
    }
  });
});

describe("the identifier", () => {
  it("accepts a username and refuses anything that could be something else", () => {
    expect(cleanIdentifier("username", "ankiun120")).toBe("ankiun120");
    expect(cleanIdentifier("username", "a.b_c-d@x")).toBe("a.b_c-d@x");
    for (const bad of ["", "a b", "a;b", "x".repeat(65), "<script>", "../etc"]) {
      expect(cleanIdentifier("username", bad)).toBeNull();
    }
  });

  it("accepts a name in any script and refuses control and invisible characters", () => {
    expect(cleanIdentifier("name", "  علي   خضر  ")).toBe("علي خضر");
    expect(cleanIdentifier("name", "Ali Dawoud")).toBe("Ali Dawoud");
    const ZWSP = String.fromCharCode(0x200b);
    const RLO = String.fromCharCode(0x202e);
    const NUL = String.fromCharCode(0);
    for (const bad of ["a", "x".repeat(81), `Ali${ZWSP}Dawoud`, `Ali${RLO}Dawoud`, `Ali${NUL}`]) {
      expect(cleanIdentifier("name", bad)).toBeNull();
    }
  });
});

describe("the flow", () => {
  it("asks how to find the customer for a read, then for the value", () => {
    let step = ispStep(null, { type: "command", lang: "en" }, nonce);
    expect(step.pending).toBeNull();
    step = ispStep(null, tap("isp:a:status:en"), nonce);
    expect(step.pending).toMatchObject({ action: "status", stage: "await_kind", lang: "en" });
    const kinds = typeof step.reply === "object" && step.reply?.interactive.type === "button"
      ? step.reply.interactive.action.buttons.map((b) => b.reply.title)
      : [];
    expect(kinds).toEqual(["Username", "Name", "Cancel"]);

    step = ispStep(step.pending, tap("isp:k:username"), nonce);
    expect(step.reply).toBe("Send the customer's username (account).");

  });

  it("confirms a change with two buttons", () => {
    let step = ispStep(null, tap("isp:a:disconnect:en"), nonce);
    step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
    const reply = step.reply as Exclude<IspStep["reply"], string | null>;
    const titles = reply.interactive.type === "button" ? reply.interactive.action.buttons.map((b) => b.reply.title) : [];
    expect(titles).toEqual(["Confirm", "Reject"]);
    expect(reply.text).toContain("ankiun120");
    // Only a charged change says so; this one is not.
    expect(reply.text).not.toContain("charges your balance");
    expect(step.run).toBeNull();
  });

  it("uses Arabic button titles in Arabic", () => {
    const pending = toConfirm("ar");
    const step = ispStep(pending, { type: "text", text: "؟" }, nonce);
    const reply = step.reply as Exclude<IspStep["reply"], string | null>;
    const titles = reply.interactive.type === "button" ? reply.interactive.action.buttons.map((b) => b.reply.title) : [];
    expect(titles).toEqual(["تأكيد", "رفض"]);
  });

  it("runs exactly one request, only on the matching Confirm, and clears the step", () => {
    const pending = toConfirm("en");
    const step = ispStep(pending, tap(ispConfirmId(pending.nonce)), nonce);
    expect(step.run).toEqual({ action: "disconnect", kind: "username", value: "ankiun120" });
    expect(step.pending).toBeNull();
    // A second tap finds nothing waiting and runs nothing.
    expect(ispStep(step.pending, tap(ispConfirmId(pending.nonce)), nonce).run).toBeNull();
  });

  it("does nothing for a stale or foreign confirm, and keeps the step waiting", () => {
    const pending = toConfirm("en");
    const stale = ispStep(pending, tap("isp:y:someoldnonce"), nonce);
    expect(stale.run).toBeNull();
    expect(stale.pending).toEqual(pending);
    // A Confirm tapped before the value was even given.
    const early = ispStep(
      { ...pending, stage: "await_value", value: null },
      tap(ispConfirmId(pending.nonce)),
      nonce,
    );
    expect(early.run).toBeNull();
  });

  it("rejects, cancels and times out without running anything", () => {
    const pending = toConfirm("en");
    expect(ispStep(pending, tap(`isp:n:${pending.nonce}`), nonce)).toMatchObject({ run: null, pending: null });
    expect(ispStep(pending, tap("isp:x"), nonce)).toMatchObject({ run: null, pending: null });
    expect(ispStep(pending, { type: "text", text: "cancel" }, nonce)).toMatchObject({ run: null, pending: null });
    expect(ispStep(pending, { type: "text", text: "reject" }, nonce)).toMatchObject({ run: null, pending: null });
    expect(ispStep(null, tap(ispConfirmId("abcdef123456")), nonce, true)).toMatchObject({ run: null, reply: expect.stringContaining("انتهت") });
  });

  it("confirms by typed word as well as by button", () => {
    const pending = toConfirm("ar");
    expect(ispStep(pending, { type: "text", text: "تأكيد" }, nonce).run).toEqual({
      action: "disconnect", kind: "username", value: "ankiun120",
    });
  });

  it("looks the account up before suspending or activating, and names the action on the confirm", () => {
    for (const [action, says] of [["inactive", "Suspend account"], ["activate", "Activate account"]] as const) {
      let step = ispStep(null, tap(`isp:a:${action}:en`), nonce);
      expect(step.pending).toMatchObject({ kind: "username", stage: "await_value" });
      step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
      expect(step.run).toEqual({ action, kind: "username", value: "ankiun120", quote: true });
      const shown = ispConfirmMessage(step.pending!, "Name: Test One").text;
      expect(shown).toContain("Name: Test One");
      expect(shown).toContain(says);
      expect(ispStep(step.pending, tap(ispConfirmId(step.pending!.nonce)), nonce).run).toEqual({ action, kind: "username", value: "ankiun120" });
    }
    const request = { action: "activate", kind: "username", value: "a" } as const;
    expect(ispResultText(request, { ok: false, reason: "already" }, "en")).toContain("is not suspended");
  });

  it("asks only for the exact username before a Reset MAC, and still confirms", () => {
    let step = ispStep(null, tap("isp:a:resetmac:en"), nonce);
    expect(step.pending).toMatchObject({ action: "resetmac", kind: "username", stage: "await_value" });
    expect(step.reply).toBe("*Reset MAC*\nSend the customer's username (account).");
    // A stale "Name" button cannot switch it to a name.
    expect(ispStep(step.pending, tap("isp:k:name"), nonce).pending).toMatchObject({ kind: "username" });
    step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
    expect(step.run).toBeNull();
    const confirmed = ispStep(step.pending, tap(ispConfirmId(step.pending!.nonce)), nonce);
    expect(confirmed.run).toEqual({ action: "resetmac", kind: "username", value: "ankiun120" });
  });

  it("runs a read as soon as the customer is named, and only a read", () => {
    // The changes that ask for a username straight away, and the whole-list reads, have their own tests.
    for (const action of ISP_ACTIONS.filter((a) => !["reminders", "refill", "addon", "newuser", "adddays", "inactive", "activate", "resetmac", "disconnect", "resetfup", "renew", "renewcheck", "plans", "sessions", "summary", "expiring", "edit", "lapsed", "recent", "find", "showpass", "remind"].includes(a))) {
      let step = ispStep(null, tap(`isp:a:${action}:en`), nonce);
      step = ispStep(step.pending, tap("isp:k:username"), nonce);
      step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
      const read = action === "status" || action === "ping";
      expect(step.run).toEqual(read ? { action, kind: "username", value: "ankiun120" } : null);
      expect(step.pending?.stage).toBe(read ? undefined : "await_confirm");
    }
  });

  it("offers another speed on a renewal's confirm, and prices the one chosen", () => {
    let step = ispStep(null, tap("isp:a:renew:ar"), nonce);
    step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
    const waiting = step.pending!;
    const buttons = (m: ReturnType<typeof ispConfirmMessage>) => (m.interactive as { action: { buttons: { reply: { id: string; title: string } }[] } }).action.buttons;
    expect(buttons(ispConfirmMessage(waiting, "Price")).map((b) => b.reply.title)).toEqual(["تأكيد", "تغيير السرعة Speed", "إلغاء"]);

    // Asking for the list changes nothing about what is waiting.
    step = ispStep(waiting, tap(buttons(ispConfirmMessage(waiting, "Price"))[1].reply.id), nonce);
    expect(step.pending).toEqual(waiting);
    expect(step.run).toEqual({ action: "renew", kind: "username", value: "ankiun120", speeds: true, page: 0 });

    const list = ispSpeedsMessage(waiting, { mode: "c", list: [{ id: 9, name: "20M", price: "20" }] });
    const rows = (list.interactive as { action: { sections: { rows: { id: string; title: string }[] }[] } }).action.sections[0].rows;
    expect(rows.map((r) => r.title)).toEqual(["20M", "إلغاء"]);

    // A running account: choosing prices a speed change, with a new confirm.
    step = ispStep(waiting, tap(rows[0].id), nonce);
    expect(step.run).toEqual({ action: "changeservice", kind: "username", value: "ankiun120", quote: true, service: 9 });
    expect(step.pending?.nonce).not.toBe(waiting.nonce);
    // Its confirm is headed as a speed change, not as the renewal it came from.
    expect(ispConfirmMessage(step.pending!, "Price").text).toContain("*العملية:* تغيير السرعة Speed");
    // The renewal's confirm, still on screen, is now dead.
    expect(ispStep(step.pending, tap(ispConfirmId(waiting.nonce)), nonce).run).toBeNull();
    expect(ispStep(step.pending, tap(ispConfirmId(step.pending!.nonce)), nonce).run).toEqual({
      action: "changeservice", kind: "username", value: "ankiun120",
    });
  });

  it("shows what can be bought, prices the pick, and ignores another list's pick", () => {
    let step = ispStep(null, tap("isp:a:refill:ar"), nonce);
    step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
    const asked = { action: "refill", kind: "username", value: "ankiun120", quote: true };
    expect(step.run).toEqual(asked);
    const list = ispSpeedsMessage(step.pending!, { mode: "f", list: [{ id: 3, name: "50 GB", price: "5" }] });
    expect(JSON.stringify(list.interactive)).toContain(`isp:s:${step.pending!.nonce}:f:3`);
    expect(list.text).toContain("اختر كمية التعبئة");
    expect(ispStep(step.pending, tap(`isp:s:${step.pending!.nonce}:r:3`), nonce).run).toBeNull();
    const picked = ispStep(step.pending, tap(`isp:s:${step.pending!.nonce}:f:3`), nonce);
    expect(picked.run).toEqual({ ...asked, service: 3 });
    expect(picked.pending!.nonce).not.toBe(step.pending!.nonce);
    const buttons = (ispConfirmMessage(picked.pending!, "Price").interactive as { action: { buttons: { reply: { title: string } }[] } }).action.buttons;
    expect(buttons.map((b) => b.reply.title)).toEqual(["تأكيد", "تغيير الكمية", "إلغاء"]);
    expect(ispStep(picked.pending, tap(ispConfirmId(picked.pending!.nonce)), nonce).run).toEqual({ action: "refill", kind: "username", value: "ankiun120" });
  });

  it("asks how many days before the price, by list or typed number", () => {
    let step = ispStep(null, tap("isp:a:adddays:ar"), nonce);
    step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
    expect(step.run).toBeNull();
    const waiting = step.pending!;
    const rows = (ispDaysMessage(waiting).interactive as { action: { sections: { rows: { id: string; title: string }[] }[] } }).action.sections[0].rows;
    expect(rows.length).toBeLessThanOrEqual(10);
    expect(rows.at(-1)?.title).toBe("إلغاء");

    const price = (days: number) => ({ action: "adddays", kind: "username", value: "ankiun120", quote: true, days });
    expect(ispStep(waiting, tap(rows[4].id), nonce).run).toEqual(price(7));
    expect(ispStep(waiting, { type: "text", text: "٢٠" }, nonce).run).toEqual(price(20));
    for (const bad of ["0", "999", "abc"]) expect(ispStep(waiting, { type: "text", text: bad }, nonce).run).toBeNull();

    step = ispStep(waiting, tap(rows[0].id), nonce);
    const titles = (ispConfirmMessage(step.pending!, "Price").interactive as { action: { buttons: { reply: { title: string } }[] } }).action.buttons.map((b) => b.reply.title);
    expect(titles).toEqual(["تأكيد", "تغيير الأيام", "إلغاء"]);
    // A day tapped on the older list belongs to a step that has moved on.
    expect(ispStep(step.pending, tap(rows[4].id), nonce).run).toBeNull();
    expect(ispStep(step.pending, tap(ispConfirmId(step.pending!.nonce)), nonce).run).toEqual({ action: "adddays", kind: "username", value: "ankiun120" });
  });

  it("takes a new user one answer at a time, and never keeps the password", () => {
    const say = (pending: IspPending | null, text: string) => ispStep(pending, { type: "text", text }, nonce);
    let step = ispStep(null, tap("isp:a:newuser:ar"), nonce);
    step = say(step.pending, "ab");
    expect(step.pending?.value).toBeNull();
    step = say(step.pending, "fresh1");
    expect(step.reply).toBe("أرسل اسم الزبون.");
    step = say(step.pending, "علي خضر");
    expect(step.run).toBeNull();
    expect(step.reply).toContain("تلفون");
    expect(say(step.pending, "abc").pending?.extra?.phone).toBeUndefined();
    step = say(step.pending, "٠٣ ١٢٣٤٥٦");
    expect(step.reply).toContain("عنوان");
    // Either of the two can be skipped.
    expect(say({ ...step.pending!, extra: { name: "علي خضر" } }, "-").pending?.extra?.phone).toBe("");
    expect(say(step.pending, "-").pending?.extra?.address).toBe("");
    step = say(step.pending, "صيدا، الحارة");
    expect(step.run).toEqual({ action: "newuser", kind: "username", value: "fresh1", quote: true, speeds: true, page: 0 });

    const list = ispSpeedsMessage(step.pending!, { mode: "n", list: [{ id: 7, name: "10M", price: "15" }] });
    const row = (list.interactive as { action: { sections: { rows: { id: string }[] }[] } }).action.sections[0].rows[0];
    step = ispStep(step.pending, tap(row.id), nonce);
    expect(step.run).toBeNull();
    expect(ispAwaitsPassword(step.pending!)).toBe(true);
    for (const bad of ["abc", "two words", "تمام", "yes"]) expect(say(step.pending, bad).run).toBeNull();

    step = say(step.pending, "s3cret!");
    expect(step.run).toEqual({
      action: "newuser", kind: "username", value: "fresh1", quote: true,
      name: "علي خضر", phone: "03 123456", address: "صيدا، الحارة", service: 7, password: "s3cret!",
    });
    expect(JSON.stringify(step.pending)).not.toContain("s3cret");
    const shown = ispConfirmMessage(step.pending!, "Plan: 10M");
    expect(shown.text).not.toContain("s3cret");
    const create = { action: "newuser", kind: "username", value: "fresh1" };
    expect(ispStep(step.pending, tap(ispConfirmId(step.pending!.nonce)), nonce).run).toEqual(create);
    expect(say(step.pending, "تأكيد").run).toEqual(create);
  });

  it("keeps a late password out of the ordinary message path", () => {
    const webhook = readFileSync("supabase/functions/whatsapp-webhook/index.ts", "utf8");
    expect(webhook).toContain('if (input.type === "text" && !pending && !(row && ispAwaitsPassword(row))) return false;');
  });

  it("keeps a long speed list inside WhatsApp's ten rows, page by page", () => {
    const pending: IspPending = { action: "renew", kind: "username", value: "a", stage: "await_confirm", nonce: "abcdef123456", lang: "en" };
    const list = Array.from({ length: 11 }, (_, i) => ({ id: i + 1, name: `Plan ${i + 1}` }));
    const rows = (page: number) =>
      (ispSpeedsMessage(pending, { mode: "r", list }, page).interactive as { action: { sections: { rows: { id: string; title: string }[] }[] } }).action
        .sections[0].rows;
    expect(rows(0)).toHaveLength(10);
    expect(rows(1).map((r) => r.title)).toEqual(["Plan 9", "Plan 10", "Plan 11", "More speeds", "Cancel"]);
    expect(parseIspTap(rows(0)[8].id)).toEqual({ type: "speeds", nonce: pending.nonce, page: 1 });
  });

  it("asks the price of a charged change first, and charges only on the confirm", () => {
    for (const action of ["renew", "resetfup"] as const) {
      let step = ispStep(null, tap(`isp:a:${action}:en`), nonce);
      step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
      expect(step.reply).toBeNull();
      expect(step.run).toEqual({ action, kind: "username", value: "ankiun120", quote: true });
      expect(step.pending?.stage).toBe("await_confirm");
      const shown = ispConfirmMessage(step.pending!, "Price: 17 USD").text;
      expect(shown).toContain("Price: 17 USD");
      expect(shown).not.toContain("charges your balance");
      // The quote names the customer as PI spells it, so what was typed is not repeated.
      expect(shown).not.toContain("ankiun120");
      const confirmed = ispStep(step.pending, tap(ispConfirmId(step.pending!.nonce)), nonce);
      expect(confirmed.run).toEqual({ action, kind: "username", value: "ankiun120" });
    }
    const unsure = ispResultText({ action: "renew", kind: "username", value: "a" }, { ok: false, reason: "unsure" }, "en");
    expect(unsure).toContain("Check PI before trying again");
  });

  it("checks a renewal on the username alone, with no confirm because nothing changes", () => {
    let step = ispStep(null, tap("isp:a:renewcheck:en"), nonce);
    expect(step.pending).toMatchObject({ action: "renewcheck", kind: "username", stage: "await_value" });
    step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
    expect(step.run).toEqual({ action: "renewcheck", kind: "username", value: "ankiun120" });
  });

  it("answers a whole-list read on the tap, in the language of the menu", () => {
    for (const action of ["summary", "expiring"] as const) {
      const step = ispStep(null, tap(`isp:a:${action}:en`), nonce);
      expect(step).toEqual({ pending: null, reply: null, run: { action, kind: null, value: "" }, lang: "en" });
    }
  });

  it("asks again for a bad identifier and keeps the step", () => {
    let step = ispStep(null, tap("isp:a:ping:en"), nonce);
    step = ispStep(step.pending, tap("isp:k:username"), nonce);
    const bad = ispStep(step.pending, { type: "text", text: "bad name!" }, nonce);
    expect(bad.pending).toEqual(step.pending);
    expect(bad.reply).toMatch(/not valid/);
    expect(bad.run).toBeNull();
  });

  it("lets a typed 1 or 2 choose the kind, for a sender who only gets the text copy", () => {
    const start = ispStep(null, tap("isp:a:status:en"), nonce);
    expect(ispStep(start.pending, { type: "text", text: "2" }, nonce).pending).toMatchObject({ kind: "name", stage: "await_value" });
  });
});

describe("the closing sentence", () => {
  const request = { action: "ping", kind: "username", value: "ankiun120" } as const;

  it("says plainly that nothing ran when the service is not connected", () => {
    expect(ispResultText(request, { ok: false, reason: "not_connected" }, "en")).toMatch(/not connected/);
    expect(ispResultText(request, { ok: false, reason: "not_connected" }, "ar")).toContain("غير موصولة");
  });

  it("never repeats the identifier", () => {
    for (const result of [{ ok: true }, { ok: false, reason: "failed" }, { ok: false, reason: "unsupported" }] as const) {
      expect(ispResultText(request, result, "en")).not.toContain("ankiun120");
    }
  });
});

describe("the webhook wiring", () => {
  const source = readFileSync("supabase/functions/whatsapp-webhook/index.ts", "utf8").replace(/\r\n/g, "\n");

  it("reaches the desk only behind the owner check", () => {
    // The owner's two calls and their typed shortcut. The staff calls are checked in whatsapp-isp-staff.test.ts.
    // The one call that passes "who" through is inside the shortcut, which never assumes who is asking.
    const calls = [...source.matchAll(/(?:handleIspOwner|ispShortcut)\(db,[^\n]*/g)]
      .filter((m) => !m[0].includes("staff: true") && !m[0].includes("move.input, to, who"))
      .map((m) => m.index!);
    expect(calls).toHaveLength(3);
    expect(source).toMatch(/async function ispShortcut\([^)]*who: \{ key: string; staff: boolean \},\n\)/);
    for (const at of calls) {
      const before = source.slice(Math.max(0, at - 700), at);
      expect(before).toMatch(/isOwner\(incoming\.from, configuredOwner\)/);
    }
  });

  it("writes no identifier to a log line or an audit row", () => {
    const start = source.indexOf("async function handleIspOwner");
    const body = source.slice(start, source.indexOf("\n}\n", start));
    expect(body).not.toMatch(/console\.(log|error|warn)/);
    const audit = /owner_isp_action[\s\S]{0,300}metadata: \{([^}]*)\}/.exec(body)![1];
    expect(audit).not.toMatch(/value/);
  });
});

describe("edit a customer's details", () => {
  const rowsOf = (m: ReturnType<typeof ispMenuMessage>) => (m.interactive as { action: { sections: { rows: { id: string; title: string }[] }[] } }).action.sections[0].rows;

  it("is in the customer group", () => {
    const rows = rowsOf(ispStep(null, tap("isp:g:customer:ar"), nonce).reply as ReturnType<typeof ispMenuMessage>);
    expect(rows.map((r) => r.id)).toContain("isp:a:edit:ar");
  });

  it("asks the username, then which detail, then the value, then the confirm", () => {
    let step = ispStep(null, tap("isp:a:edit:ar"), nonce);
    expect(step.pending).toMatchObject({ action: "edit", kind: "username", stage: "await_value", value: null });
    step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
    expect(step.run).toBeNull();
    const rows = rowsOf(step.reply as ReturnType<typeof ispMenuMessage>);
    expect(rows).toHaveLength(10);
    expect(rows.slice(0, 9).map((r) => r.id.split(":")[3])).toEqual(["name", "address", "phone", "email", "note", "password", "region", "nationality", "building"]);
    const listed = step.pending!;
    // A detail is chosen by a tap on this step's list: another nonce, or typing, does nothing.
    expect(ispStep(listed, tap("isp:f:someoneelse01:phone"), nonce).run).toBeNull();
    expect(ispStep(listed, tap("isp:f:someoneelse01:phone"), nonce).pending).toEqual(listed);
    expect(ispStep(listed, { type: "text", text: "70123456" }, nonce).pending).toEqual(listed);
    step = ispStep(listed, tap(`isp:f:${listed.nonce}:phone`), nonce);
    expect(step.pending).toMatchObject({ action: "edit", value: "ankiun120", stage: "await_value", extra: { field: "phone" } });
    expect(step.pending!.nonce).not.toBe(listed.nonce);
    // The new value goes with the question once, and is not kept in what waits.
    step = ispStep(step.pending, { type: "text", text: "70 123 456" }, nonce);
    expect(step.run).toEqual({ action: "edit", kind: "username", value: "ankiun120", quote: true, field: "phone", text: "70 123 456" });
    expect(step.pending).toMatchObject({ stage: "await_confirm", extra: { field: "phone" } });
    expect(JSON.stringify(step.pending)).not.toContain("70 123 456");
    // The confirm names the detail only: the bridge holds the value.
    const waiting = step.pending!;
    const done = ispStep(waiting, tap(`isp:y:${waiting.nonce}`), nonce);
    expect(done.run).toEqual({ action: "edit", kind: "username", value: "ankiun120", field: "phone" });
    expect(done.pending).toBeNull();
    expect(ispStep(waiting, { type: "text", text: "confirm" }, nonce).run).toEqual({ action: "edit", kind: "username", value: "ankiun120", field: "phone" });
    expect(ispStep(waiting, tap(`isp:n:${waiting.nonce}`), nonce)).toMatchObject({ run: null, pending: null });
    expect(ispStep(waiting, tap("isp:y:someoneelse01"), nonce).run).toBeNull();
  });

  it("never keeps a password in what waits, and treats a late one as its own", () => {
    let step = ispStep(null, tap("isp:a:edit:en"), nonce);
    step = ispStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
    step = ispStep(step.pending, tap(`isp:f:${step.pending!.nonce}:password`), nonce);
    expect(ispAwaitsPassword(step.pending!)).toBe(true);
    expect(step.reply).toEqual(expect.stringContaining("not shown or logged"));
    const typed = ispStep(step.pending, { type: "text", text: "NewPass999" }, nonce);
    expect(typed.run).toMatchObject({ action: "edit", quote: true, field: "password", text: "NewPass999" });
    expect(JSON.stringify(typed.pending)).not.toContain("NewPass999");
    expect(ispAwaitsPassword(typed.pending!)).toBe(false);
  });

  it("shows what is quoted, with a cancel rather than a reject", () => {
    const waiting: IspPending = { action: "edit", kind: "username", stage: "await_confirm", value: "ankiun120", nonce: "abcdef123456", lang: "ar", extra: { field: "phone" } };
    const message = ispConfirmMessage(waiting, "الاسم: Test\nالتلفون: -\nبيصير: 70123456");
    const body = (message.interactive as { body: { text: string } }).body.text;
    expect(body).toContain("تعديل البيانات Edit");
    expect(body).toContain("بيصير: 70123456");
    expect((message.interactive as { action: { buttons: { reply: { title: string } }[] } }).action.buttons.map((b) => b.reply.title)).toEqual(["تأكيد", "إلغاء"]);
  });

  it("knows a detail tap only for the nine details", () => {
    expect(parseIspTap("isp:f:abcdef123456:address")).toEqual({ type: "field", nonce: "abcdef123456", field: "address" });
    for (const id of ["isp:f:abcdef123456:price", "isp:f:abcdef123456:discount", "isp:f:abcdef123456:service", "isp:f:ab:name", "isp:f:abcdef123456:"]) {
      expect(parseIspTap(id), id).toBeNull();
    }
  });

  it("does nothing for a detail tap when no edit waits", () => {
    expect(ispStep(null, tap("isp:f:abcdef123456:name"), nonce)).toMatchObject({ run: null, pending: null });
    const other: IspPending = { action: "renew", kind: "username", stage: "await_confirm", value: "ankiun120", nonce: "abcdef123456", lang: "ar" };
    expect(ispStep(other, tap("isp:f:abcdef123456:name"), nonce).run).toBeNull();
  });
});

describe("a customer's card, the buttons under a result, and the list of who expires", () => {
  const rowsOf = (m: { interactive: unknown }) => (m.interactive as { action: { sections: { rows: { id: string; title: string }[] }[] } }).action.sections[0].rows;
  const buttonsOf = (m: { interactive: unknown }) => (m.interactive as { action: { buttons: { reply: { id: string; title: string } }[] } }).action.buttons.map((b) => b.reply);

  it("opens a card for the customer tapped, whose rows start the action with that customer named", () => {
    const card = ispStep(null, tap("isp:u:ar:cust-1.a@x"), nonce);
    expect(card).toMatchObject({ pending: null, run: null });
    const rows = rowsOf(card.reply as { interactive: unknown });
    expect(rows.length).toBeLessThanOrEqual(10);
    expect(rows.map((r) => r.id)).toContain("isp:c:renew:ar:cust-1.a@x");
    for (const r of rows) expect([...r.title].length).toBeLessThanOrEqual(24);
    // The others are one tap away and the way back is there.
    const others = rowsOf(ispStep(null, tap("isp:o:ar:cust-1.a@x"), nonce).reply as { interactive: unknown });
    expect(others.map((r) => r.id)).toContain("isp:c:inactive:ar:cust-1.a@x");
    expect(others.map((r) => r.id)).toContain("isp:u:ar:cust-1.a@x");
    // Between the two cards, every action that is done to a customer is there once.
    const ids = [...rows, ...others].map((r) => parseIspTap(r.id)).flatMap((x) => (x?.type === "do" ? [x.action] : []));
    expect(new Set(ids).size).toBe(ids.length);
    // Find by name is not done to a customer who is already named.
    expect(ids).toHaveLength(17);
    expect(ids).toContain("showpass");
    expect(ids).not.toContain("find");
  });

  it("tapping a card's row is the same as tapping the action and typing the username", () => {
    // A confirmed change asks first, with the price.
    expect(ispStep(null, tap("isp:c:renew:ar:cust1"), nonce)).toMatchObject({ run: { action: "renew", kind: "username", value: "cust1", quote: true }, pending: { action: "renew", stage: "await_confirm" } });
    // A read just runs.
    expect(ispStep(null, tap("isp:c:status:en:cust1"), nonce)).toMatchObject({ run: { action: "status", kind: "username", value: "cust1" }, pending: null });
    // An edit goes on to ask which detail.
    expect(ispStep(null, tap("isp:c:edit:ar:cust1"), nonce)).toMatchObject({ run: null, pending: { action: "edit", value: "cust1" } });
    // Reset MAC waits for its confirm; it does not run.
    const mac = ispStep(null, tap("isp:c:resetmac:ar:cust1"), nonce);
    expect(mac.run).toBeNull();
    expect(mac.pending).toMatchObject({ action: "resetmac", stage: "await_confirm", value: "cust1" });
  });

  it("knows only the actions done to a customer, and only a username as PI spells it", () => {
    for (const id of ["isp:c:summary:ar:cust1", "isp:c:newuser:ar:cust1", "isp:c:reminders:ar:cust1", "isp:c:remindon:ar:cust1", "isp:c:rm:ar:cust1", "isp:c:renew:ar:a b", "isp:c:renew:ar:", "isp:u:ar:a:b", `isp:u:ar:${"x".repeat(65)}`, "isp:u:fr:cust1", "isp:g:other:ar", "isp:m:fr"]) {
      expect(parseIspTap(id), id).toBeNull();
    }
  });

  it("puts buttons under a finished step for that customer only, and not under a quote", () => {
    const run = { action: "resetmac", kind: "username", value: "cust1" } as const;
    const small = ispFollowUp(run, "Done", "ar")!;
    expect(small.inline).toBe(true);
    expect(buttonsOf(small.message).map((b) => b.id)).toEqual(["isp:c:renew:ar:cust1", "isp:u:ar:cust1", "isp:m:ar"]);
    expect(buttonsOf(small.message).every((b) => [...b.title].length <= 20)).toBe(true);
    // After a renewal the next thing is to look at it.
    expect(buttonsOf(ispFollowUp({ ...run, action: "renew" }, "Done", "en")!.message)[0].id).toBe("isp:c:status:en:cust1");
    // A long result is sent as text and the buttons come under a short question.
    const long = ispFollowUp(run, "x".repeat(1200), "ar")!;
    expect(long.inline).toBe(false);
    expect(JSON.stringify(long.message)).not.toContain("xxxx");
    // Not for a quote, a name, the whole list, or an action that is not done to a customer.
    expect(ispFollowUp({ ...run, quote: true }, "t", "ar")).toBeNull();
    expect(ispFollowUp({ ...run, kind: "name" }, "t", "ar")).toBeNull();
    expect(ispFollowUp({ action: "summary", kind: null, value: "" }, "t", "ar")).toBeNull();
    expect(ispFollowUp({ ...run, value: "a b" }, "t", "ar")).toBeNull();
  });

  it("lists who expires as taps, ten at most, skipping a username it could not carry", () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ username: `c${i}`, name: i === 0 ? "Test One" : undefined, days: i % 4 }));
    const picker = ispExpiringPicker([{ username: "bad name", days: 0 }, ...many], "ar")!;
    const rows = rowsOf(picker);
    expect(rows).toHaveLength(10);
    expect(rows[0]).toMatchObject({ id: "isp:u:ar:c0", title: "c0" });
    expect(parseIspTap(rows[0].id)).toEqual({ type: "customer", username: "c0", lang: "ar", others: false });
    expect(JSON.stringify(picker)).toContain("اليوم · Test One");
    expect(ispExpiringPicker([], "ar")).toBeNull();
    expect(ispExpiringPicker([{ username: "no good", days: 1 }], "ar")).toBeNull();
  });

  it("is built for staff with only what they may do", () => {
    const staff = ispCustomerMessage("cust1", "ar", ["summary", "expiring", "status", "ping", "sessions", "resetmac"]);
    const ids = rowsOf(staff).map((r) => r.id);
    expect(ids).toEqual(["isp:c:status:ar:cust1", "isp:c:resetmac:ar:cust1", "isp:c:ping:ar:cust1", "isp:c:sessions:ar:cust1", "isp:m:ar"]);
  });
});

describe("who lapsed, find by name, recent customers, and the password on request", () => {
  it("runs the whole-list reads as soon as they are tapped", () => {
    for (const action of ["lapsed", "recent"]) {
      expect(ispStep(null, tap(`isp:a:${action}:ar`), nonce)).toMatchObject({ run: { action, kind: null, value: "" }, pending: null });
    }
  });

  it("asks for a part of a name, then runs the search by name, and nothing else", () => {
    const asked = ispStep(null, tap("isp:a:find:ar"), nonce);
    expect(asked.pending).toMatchObject({ action: "find", kind: "name", stage: "await_value" });
    expect(ispStep(asked.pending, { type: "text", text: "a" }, nonce).run).toBeNull();
    expect(ispStep(asked.pending, { type: "text", text: "  Test   One " }, nonce)).toMatchObject({ run: { action: "find", kind: "name", value: "Test One" }, pending: null });
  });

  it("asks before it shows a password, and then runs it for that username", () => {
    const asked = ispStep(null, tap("isp:c:showpass:ar:cust1"), nonce);
    expect(asked.run).toBeNull();
    expect(asked.pending).toMatchObject({ action: "showpass", stage: "await_confirm", value: "cust1" });
    expect(JSON.stringify(ispConfirmMessage(asked.pending!))).toContain("كلمة السر Password");
    expect(ispStep(asked.pending, tap(`isp:y:${asked.pending!.nonce}`), nonce).run).toEqual({ action: "showpass", kind: "username", value: "cust1" });
    expect(ispStep(asked.pending, tap(`isp:n:${asked.pending!.nonce}`), nonce)).toMatchObject({ run: null, pending: null });
  });

  it("keeps the last five customers, newest first, each once, and only real usernames", () => {
    expect(ispRecentNext([], "a")).toEqual(["a"]);
    expect(ispRecentNext(["a", "b", "c"], "B")).toEqual(["B", "a", "c"]);
    expect(ispRecentNext(["a", "b", "c", "d", "e"], "f")).toEqual(["f", "a", "b", "c", "d"]);
    expect(ispRecentNext(["a"], "not a name")).toEqual(["a"]);
    expect(ispRecentResult([], "ar")).toMatchObject({ ok: true, detail: expect.stringContaining("لسا") });
    const some = ispRecentResult(["a", "bad name", "c"], "en");
    expect(some).toMatchObject({ ok: true, customers: [{ username: "a" }, { username: "c" }] });
  });

  it("words the days a customer is ahead or behind", () => {
    expect(ispDayLabel(0, "ar")).toBe("اليوم");
    expect(ispDayLabel(3, "en")).toBe("In 3 days");
    expect(ispDayLabel(-1, "ar")).toBe("من أمس");
    expect(ispDayLabel(-5, "en")).toBe("5 days ago");
    const picker = ispExpiringPicker([{ username: "a", days: -2 }, { username: "b", name: "Test One" }], "ar")!;
    expect(JSON.stringify(picker)).toContain("من 2 يوم");
    expect(JSON.stringify(picker)).toContain("Test One");
  });
});
