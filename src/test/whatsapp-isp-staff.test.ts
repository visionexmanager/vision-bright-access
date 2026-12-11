// A member of staff on the owner's ISP desk reads, and resets a MAC behind a
// confirm. Whatever they tap or type, no step may run or wait on anything else
// that changes a subscriber, charges, or touches the reminders.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ISP_ACTIONS,
  ispActionId,
  parseIspTap,
  type IspAction,
  type IspInput,
  type IspPending,
  type IspStep,
} from "../../supabase/functions/_shared/whatsappIspOwner.ts";
import {
  ISP_STAFF_ACTIONS,
  ISP_STAFF_MAX,
  ispSenderDigits,
  ispStaffAnswer,
  ispStaffPreview,
  ispStaffKey,
  ispStaffNumber,
  ispStaffStep,
  parseIspStaffCommand,
} from "../../supabase/functions/_shared/whatsappIspStaff.ts";

let n = 0;
const nonce = () => `nonce${String(++n).padStart(6, "0")}`;
const tap = (id: string): IspInput => {
  const parsed = parseIspTap(id);
  if (!parsed) throw new Error(`not an isp id: ${id}`);
  return { type: "tap", tap: parsed };
};
/** A tap on any action, including those the menu never offers. */
const tapAction = (action: IspAction, lang: "ar" | "en" = "ar"): IspInput => ({ type: "tap", tap: { type: "action", action, lang } });
const root = (path: string) => readFileSync(resolve(__dirname, "../..", path), "utf8");

/** Everything the owner's desk can do that changes something, or is not a read. */
const NOT_FOR_STAFF: IspAction[] = ([...ISP_ACTIONS, "changeservice", "remindon", "remindoff"] as IspAction[]).filter(
  (action) => !(ISP_STAFF_ACTIONS as readonly string[]).includes(action),
);

describe("what staff can reach", () => {
  it("lists the reads and Reset MAC, and not one action that charges or changes a plan, price or date", () => {
    expect([...ISP_STAFF_ACTIONS]).toEqual(["summary", "expiring", "status", "ping", "sessions", "resetmac"]);
    for (const hidden of ["renew", "disconnect", "resetfup", "inactive", "activate", "adddays", "newuser", "refill", "addon", "reminders", "changeservice", "remindon", "remindoff", "plans", "renewcheck"]) {
      expect(ISP_STAFF_ACTIONS as readonly string[]).not.toContain(hidden);
    }
  });

  it("shows the short menu, in both languages, with no 'more' row", () => {
    for (const lang of ["ar", "en"] as const) {
      const step = ispStaffStep(null, { type: "command", lang }, nonce);
      const reply = step.reply as { interactive: { action: { sections: { rows: { id: string }[] }[] } }; text: string };
      const ids = reply.interactive.action.sections[0].rows.map((row) => row.id);
      expect(ids).toEqual(ISP_STAFF_ACTIONS.map((action) => ispActionId(action, lang)));
      expect(ids.some((id) => id.includes("more"))).toBe(false);
      expect(step.run).toBeNull();
    }
  });

  it("answers the owner's 'more' row with the staff menu again, not the owner's second page", () => {
    const step = ispStaffStep(null, tap("isp:more:ar"), nonce);
    const ids = (step.reply as { interactive: { action: { sections: { rows: { id: string }[] }[] } } }).interactive.action.sections[0].rows.map((row) => row.id);
    expect(ids).toEqual(ISP_STAFF_ACTIONS.map((action) => ispActionId(action, "ar")));
  });
});

describe("what staff can do", () => {
  it("reads one customer: status, then the kind, then the name, then it runs", () => {
    let step: IspStep = ispStaffStep(null, tap("isp:a:status:ar"), nonce);
    step = ispStaffStep(step.pending, tap("isp:k:username"), nonce);
    step = ispStaffStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
    expect(step.run).toMatchObject({ action: "status", kind: "username", value: "ankiun120" });
    expect(step.run?.quote).toBeUndefined();
    expect(step.pending).toBeNull();
  });

  it("resets a MAC only by exact username, and only after a confirm that carries the step's nonce", () => {
    let step: IspStep = ispStaffStep(null, tap("isp:a:resetmac:ar"), nonce);
    expect(step.pending).toMatchObject({ action: "resetmac", kind: "username", stage: "await_value" });
    step = ispStaffStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
    // Typing the name does not run it: the confirm comes first.
    expect(step.run).toBeNull();
    expect(step.pending).toMatchObject({ action: "resetmac", stage: "await_confirm", value: "ankiun120" });
    const waiting = step.pending!;
    // A tap that is not this step's confirm, and an unrelated word, change nothing.
    expect(ispStaffStep(waiting, tap("isp:y:someoneelse01"), nonce).run).toBeNull();
    expect(ispStaffStep(waiting, { type: "text", text: "hello" }, nonce).run).toBeNull();
    // Reject cancels.
    expect(ispStaffStep(waiting, tap(`isp:n:${waiting.nonce}`), nonce)).toMatchObject({ run: null, pending: null });
    // The confirm runs one thing: Reset MAC for that username, with no price asked.
    const done = ispStaffStep(waiting, tap(`isp:y:${waiting.nonce}`), nonce);
    expect(done.run).toEqual({ action: "resetmac", kind: "username", value: "ankiun120" });
    expect(done.pending).toBeNull();
    // The same confirm cannot be used twice: nothing waits any more.
    expect(ispStaffStep(null, tap(`isp:y:${waiting.nonce}`), nonce).run).toBeNull();
  });

  it("runs the whole-list reads on the tap", () => {
    for (const action of ["summary", "expiring"] as const) {
      expect(ispStaffStep(null, tap(`isp:a:${action}:en`), nonce).run).toMatchObject({ action, value: "" });
    }
  });

  it("asks the exact username for the last sessions", () => {
    for (const action of ["sessions"] as const) {
      const step = ispStaffStep(null, tap(`isp:a:${action}:ar`), nonce);
      expect(step.pending).toMatchObject({ action, stage: "await_value" });
      const done = ispStaffStep(step.pending, { type: "text", text: "ankiun120" }, nonce);
      expect(done.run).toMatchObject({ action, value: "ankiun120" });
    }
  });
});

describe("what staff can never do", () => {
  it("refuses a tap on every action outside the reads, and keeps nothing waiting", () => {
    for (const action of NOT_FOR_STAFF) {
      for (const lang of ["ar", "en"] as const) {
        const step = ispStaffStep(null, tapAction(action, lang), nonce);
        expect(step.run, action).toBeNull();
        expect(step.pending, action).toBeNull();
        expect(typeof step.reply, action).toBe("string");
      }
    }
  });

  it("drops a waiting step for an action outside the reads, whatever is typed or tapped on it", () => {
    for (const action of NOT_FOR_STAFF) {
      for (const stage of ["await_kind", "await_value", "await_confirm"] as const) {
        const waiting: IspPending = { action, kind: "username", stage, value: "ankiun120", nonce: "abcdef123456", lang: "ar" };
        for (const input of [
          { type: "text", text: "confirm" },
          { type: "text", text: "ankiun120" },
          tap("isp:y:abcdef123456"),
          tap("isp:s:abcdef123456:r:7"),
          tap("isp:d:abcdef123456:30"),
        ] as IspInput[]) {
          const step = ispStaffStep(waiting, input, nonce);
          expect(step.run, `${action}/${stage}`).toBeNull();
          expect(step.pending, `${action}/${stage}`).toBeNull();
        }
      }
    }
  });

  it("never runs a price quote or a plan list, even for a read", () => {
    for (const action of ISP_STAFF_ACTIONS) {
      const waiting: IspPending = { action, kind: "username", stage: "await_confirm", value: "ankiun120", nonce: "abcdef123456", lang: "ar" };
      for (const input of [tap("isp:y:abcdef123456"), tap("isp:v:abcdef123456:0"), tap("isp:s:abcdef123456:r:7"), { type: "text", text: "confirm" } as IspInput]) {
        const step = ispStaffStep(waiting, input, nonce);
        if (step.run) {
          expect(ISP_STAFF_ACTIONS as readonly string[]).toContain(step.run.action);
          expect(step.run.quote).toBeUndefined();
          expect(step.run.speeds).toBeUndefined();
        }
      }
    }
  });

  it("for every action, tap and typed word at every stage, nothing outside the reads ever runs or waits", () => {
    const allowed = ISP_STAFF_ACTIONS as readonly string[];
    const inputs: IspInput[] = [
      { type: "command", lang: "ar" },
      { type: "text", text: "confirm" },
      { type: "text", text: "70123456" },
      tap("isp:y:abcdef123456"),
      tap("isp:n:abcdef123456"),
      tap("isp:x"),
      tap("isp:k:username"),
      ...NOT_FOR_STAFF.map((action) => tapAction(action)),
    ];
    for (const action of [...ISP_ACTIONS, "changeservice", "remindon", "remindoff"] as IspAction[]) {
      for (const stage of ["await_kind", "await_value", "await_confirm"] as const) {
        const waiting: IspPending | null = { action, kind: "username", stage, value: "ankiun120", nonce: "abcdef123456", lang: "ar" };
        for (const input of inputs) {
          const step = ispStaffStep(waiting, input, nonce);
          if (step.run) expect(allowed).toContain(step.run.action);
          if (step.pending) expect(allowed).toContain(step.pending.action);
        }
      }
    }
  });
});

describe("the owner's commands for staff", () => {
  it("parses list, add and remove, in English and Arabic", () => {
    expect(parseIspStaffCommand("/isp staff")).toEqual({ op: "list", lang: "en" });
    expect(parseIspStaffCommand("/isp موظف")).toEqual({ op: "list", lang: "ar" });
    expect(parseIspStaffCommand("/isp staff add 70123456")).toEqual({ op: "add", number: "70123456", lang: "en" });
    expect(parseIspStaffCommand("/isp موظف اضافة 70123456")).toEqual({ op: "add", number: "70123456", lang: "ar" });
    expect(parseIspStaffCommand("/isp موظف حذف +961 70 123 456")).toEqual({ op: "remove", number: "+961 70 123 456", lang: "ar" });
    expect(parseIspStaffCommand("/isp staff remove 70123456")).toMatchObject({ op: "remove" });
  });

  it("shows the owner the staff menu and card, and nothing staff do not have", () => {
    expect(parseIspStaffCommand("/isp staff view")).toEqual({ op: "view", lang: "en" });
    expect(parseIspStaffCommand("/isp موظف معاينة")).toEqual({ op: "view", lang: "ar" });
    for (const lang of ["ar", "en"] as const) {
      const preview = ispStaffPreview(lang);
      const shown = preview.interactive as unknown as { body: { text: string }; action: { sections: { rows: { id: string }[] }[] } };
      expect(shown.action.sections[0].rows.map((r) => r.id)).toEqual(ISP_STAFF_ACTIONS.map((a) => `isp:a:${a}:${lang}`));
      expect([...shown.body.text].length).toBeLessThanOrEqual(1024);
      expect(preview.text).toContain(shown.body.text);
      expect(preview.text).toContain("Reset MAC");
    }
  });

  it("does not take the owner's own commands or ordinary words", () => {
    for (const text of ["/isp", "/isp en", "/isp staffing", "isp staff add 70123456", "/isp staff add", "/isp staff grant 70123456", "hello"]) {
      expect(parseIspStaffCommand(text), text).toBeNull();
    }
  });

  it("stores a Lebanese number with the country code, and refuses what is not a number", () => {
    expect(ispStaffNumber("70123456")).toBe("96170123456");
    expect(ispStaffNumber("٠٣ ١٢٣٤٥٦".replace(/ /g, ""))).toBe("9613123456");
    expect(ispStaffNumber("+961 3 123 456")).toBe("9613123456");
    expect(ispStaffNumber("call me")).toBeNull();
    expect(ispStaffNumber("12")).toBeNull();
    expect(ispSenderDigits("+961 70 123 456")).toBe("96170123456");
    expect(ispStaffKey("96170123456")).toBe("staff:96170123456");
  });

  it("answers without writing the whole number back, and names the limit", () => {
    const add = ispStaffAnswer({ op: "add", number: "70123456", lang: "ar" }, "added", ["96170123456"], "96170123456");
    expect(add).toContain("…456");
    expect(add).not.toContain("96170123456");
    expect(ispStaffAnswer({ op: "list", lang: "en" }, "listed", [], null)).toContain("No staff yet");
    expect(ispStaffAnswer({ op: "add", number: "70123456", lang: "en" }, "full", [], null)).toContain(String(ISP_STAFF_MAX));
  });
});

describe("where the webhook and the database put it", () => {
  const webhook = root("supabase/functions/whatsapp-webhook/index.ts");

  it("takes staff only from the stored list, and the owner's commands only from the owner", () => {
    expect(webhook).toContain('from("isp_desk_staff")');
    const gate = webhook.slice(webhook.indexOf("The owner adds and removes the people"), webhook.indexOf("The owner's ISP desk: `/isp`"));
    expect(gate).toMatch(/isOwner\(incoming\.from, configuredOwner\)\) \{\s*const staffCommand = parseIspStaffCommand/);
    expect(gate).toMatch(/!isOwner\(incoming\.from, configuredOwner\) && \(incoming\.selection/);
    expect(gate).toContain("ispStaffNumberOf(db, incoming.from)");
    expect(gate).toContain("staff: true");
  });

  it("gives staff their own waiting step and never the owner's row", () => {
    const desk = webhook.slice(webhook.indexOf("async function handleIspOwner("), webhook.indexOf("async function ispStaffAdmin("));
    expect(desk).not.toMatch(/eq\("key", "owner"\)/);
    expect(desk).toContain("who.key");
    expect(desk).toContain("ISP_STAFF_ACTIONS");
    // The owner's own balance is not for staff: the executor leaves it out of the summary.
    expect(desk).toContain("ispExecutor(lang, { hideMoney: who.staff }");
    expect(desk).not.toMatch(/console\./);
    expect(webhook.slice(webhook.indexOf("async function ispStaffAdmin("), webhook.indexOf("async function ispReminderDesk("))).not.toMatch(/console\./);
  });

  it("keeps the numbers out of the code and the logs", () => {
    const code = [root("supabase/functions/_shared/whatsappIspStaff.ts"), webhook.slice(webhook.indexOf("async function ispStaffAdmin("), webhook.indexOf("async function ispReminderDesk("))].join("\n");
    expect(code).not.toMatch(/\b(?!70123456\b)(03\d{6}|7\d{7}|9617\d{7})\b/);
    expect(code).toMatch(/metadata: \{ op: command\.op, outcome, count: phones\.length \}/);
  });

  it("keeps the table to the service role, with no policy", () => {
    const sql = root("supabase/migrations/20261214000000_isp_desk_staff.sql");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("REVOKE ALL ON TABLE public.isp_desk_staff FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("GRANT ALL ON TABLE public.isp_desk_staff TO service_role");
    expect(sql).not.toMatch(/CREATE POLICY/i);
    expect(sql).toMatch(/key ~ '\^staff:\[0-9\]\{8,15\}\$'/);
  });
});

describe("staff and the owner's groups, cards and follow-ups", () => {
  const rowIds = (reply: IspStep["reply"]) => ((reply as { interactive: { action: { sections: { rows: { id: string }[] }[] } } }).interactive.action.sections[0].rows).map((r) => r.id);

  it("get their flat list for the owner's groups and menu, never the groups", () => {
    for (const id of ["isp:g:account:ar", "isp:g:subs:en", "isp:m:ar", "isp:more:ar"]) {
      const step = ispStaffStep(null, tap(id), nonce);
      expect(step.run).toBeNull();
      expect(step.pending).toBeNull();
      expect(rowIds(step.reply).sort()).toEqual(ISP_STAFF_ACTIONS.map((a) => `isp:a:${a}:${id.endsWith("en") ? "en" : "ar"}`).sort());
    }
  });

  it("get a customer's card with only what they may do, and the 'other actions' page gives nothing more", () => {
    for (const id of ["isp:u:ar:cust1", "isp:o:ar:cust1"]) {
      const ids = rowIds(ispStaffStep(null, tap(id), nonce).reply);
      for (const row of ids.filter((r) => r.startsWith("isp:c:"))) {
        expect(ISP_STAFF_ACTIONS as readonly string[]).toContain(row.split(":")[2]);
      }
      expect(ids.join()).not.toMatch(/renew|adddays|edit|disconnect|resetfup|inactive|activate|refill|addon/);
    }
  });

  it("refuse every owner action tapped from a card, whoever the customer is", () => {
    for (const action of ["renew", "renewcheck", "adddays", "refill", "addon", "edit", "disconnect", "resetfup", "inactive", "activate", "plans"]) {
      const step = ispStaffStep(null, tap(`isp:c:${action}:ar:cust1`), nonce);
      expect(step.run, action).toBeNull();
      expect(step.pending, action).toBeNull();
    }
  });

  it("run a read tapped from a card, and wait for the confirm of a MAC reset", () => {
    expect(ispStaffStep(null, tap("isp:c:status:ar:cust1"), nonce)).toMatchObject({ run: { action: "status", kind: "username", value: "cust1" } });
    expect(ispStaffStep(null, tap("isp:c:resetmac:ar:cust1"), nonce)).toMatchObject({ run: null, pending: { action: "resetmac", stage: "await_confirm" } });
  });
});

describe("staff and the newer owner actions", () => {
  it("get nothing of who lapsed, recent customers, search by name or the password", () => {
    for (const action of ["lapsed", "recent", "find", "showpass"] as const) {
      expect(ISP_STAFF_ACTIONS as readonly string[]).not.toContain(action);
      for (const id of [`isp:a:${action}:ar`, `isp:c:${action}:ar:cust1`]) {
        const parsed = parseIspTap(id);
        if (!parsed) continue;
        const step = ispStaffStep(null, { type: "tap", tap: parsed }, nonce);
        expect(step.run, id).toBeNull();
        expect(step.pending, id).toBeNull();
      }
    }
  });
});
