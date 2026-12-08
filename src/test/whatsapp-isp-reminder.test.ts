import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  inSendingHours,
  ISP_REMINDER_TEMPLATES,
  ispPhone,
  ispReminderParams,
  ispReminderStatus,
  runIspReminders,
  type IspDue,
  type IspReminderStore,
} from "../../supabase/functions/_shared/whatsappIspReminder.ts";
import { ispDue } from "../../supabase/functions/_shared/whatsappIspBridge.ts";
import { ispConfirmMessage, ispReminderMessage, ispStep, parseIspTap } from "../../supabase/functions/_shared/whatsappIspOwner.ts";

const NOON = new Date("2026-12-08T10:00:00Z");
const row = (username: string, phone?: string, stage: IspDue["stage"] = "soon"): IspDue => ({ username, name: "علي", phone, expires: "2026-12-11", stage });

function store(enabled = true) {
  const sent = new Set<string>();
  let on = enabled;
  const key = (r: IspDue) => `${r.username}|${r.expires}|${r.stage}`;
  const it: IspReminderStore = {
    enabled: async () => on,
    setEnabled: async (next) => ((on = next), true),
    claim: async (r) => (sent.has(key(r)) ? false : (sent.add(key(r)), true)),
    release: async (r) => void sent.delete(key(r)),
    sentSince: async () => sent.size,
  };
  return { it, sent };
}

describe("a phone number as PI holds it", () => {
  it("reads Lebanese numbers with or without the code, and the first of several", () => {
    expect(ispPhone("03 123456")).toBe("9613123456");
    expect(ispPhone("70-123456")).toBe("96170123456");
    expect(ispPhone("+961 71 123 456")).toBe("96171123456");
    expect(ispPhone("0096176123456")).toBe("96176123456");
    expect(ispPhone("٠٣١٢٣٤٥٦")).toBe("9613123456");
    expect(ispPhone("abc / 81 123456")).toBe("96181123456");
    expect(ispPhone("+33 6 12 34 56 78")).toBe("33612345678");
  });

  it("guesses nothing: a short, landline-less or foreign number without its code is no number", () => {
    for (const raw of ["", undefined, "12345", "01 234567", "0612345678", "no phone", "1234567890123456789"]) {
      expect(ispPhone(raw)).toBeNull();
    }
  });
});

describe("a run of reminders", () => {
  const sends: [string, string, string[]][] = [];
  const send = async (to: string, template: string, variables: string[]) => (sends.push([to, template, variables]), true);

  it("sends nothing and does not even read PI while it is off, or at night", async () => {
    const fetchDue = () => Promise.reject(new Error("must not be asked"));
    expect(await runIspReminders({ store: store(false).it, fetchDue, send, now: NOON })).toMatchObject({ reason: "off", sent: 0 });
    expect(await runIspReminders({ store: store().it, fetchDue, send, now: new Date("2026-12-08T22:00:00Z") })).toMatchObject({ reason: "night", sent: 0 });
    expect(inSendingHours(new Date("2026-12-08T06:59:00Z"))).toBe(false);
    expect(inSendingHours(new Date("2026-12-08T07:00:00Z"))).toBe(true);
  });

  it("sends each notice once, with the right wording, and counts who has no number", async () => {
    sends.length = 0;
    const kept = store().it;
    const due = [row("a1", "70 123456"), row("a2", undefined), row("a3", "71 123456", "ended")];
    const once = () => runIspReminders({ store: kept, fetchDue: async () => due, send, now: NOON });
    expect(await once()).toMatchObject({ due: 3, sent: 2, noPhone: 1, failed: 0 });
    expect(await once()).toMatchObject({ sent: 0, already: 2 });
    expect(sends.map(([to, template]) => [to, template])).toEqual([
      ["96170123456", "isp_internet_ending"],
      ["96171123456", "isp_internet_ended"],
    ]);
    expect(sends[0][2]).toEqual(ispReminderParams(due[0]));
  });

  it("forgets a send that failed so it is tried again, and stops after three refusals", async () => {
    const kept = store();
    const due = ["b1", "b2", "b3", "b4", "b5"].map((u) => row(u, "70 123456"));
    let asked = 0;
    const run = await runIspReminders({ store: kept.it, fetchDue: async () => due, send: async () => (asked++, false), now: NOON });
    expect(run).toMatchObject({ sent: 0, failed: 3, reason: "stopped" });
    expect(asked).toBe(3);
    expect(kept.sent.size).toBe(0);
  });

  it("fills the template's three variables and never leaves the name empty", () => {
    for (const template of Object.values(ISP_REMINDER_TEMPLATES)) {
      expect(template.body.match(/\{\{\d\}\}/g)).toEqual(["{{1}}", "{{2}}", "{{3}}"]);
      expect(template.body.startsWith("{{")).toBe(false);
      expect(template.body.endsWith("}}")).toBe(false);
    }
    expect(ispReminderParams({ ...row("a1"), name: " " })[0]).toBe("عزيزي المشترك");
    expect(ispReminderParams(row("a1"))[2]).toContain("11");
  });
});

describe("the reminders on the owner's desk", () => {
  let n = 0;
  const nonce = () => `nonce${String(++n).padStart(6, "0")}`;
  const tap = (id: string) => ({ type: "tap" as const, tap: parseIspTap(id)! });

  it("shows the state and who cannot be reached, with the one button that changes it", async () => {
    const due = [row("a1", "70 123456"), row("a2")];
    const off = await ispReminderStatus("ar", store(false).it, async () => due, NOON);
    expect(off.detail).toContain("مطفي");
    expect(off.detail).toContain("a2");
    expect(off.detail).not.toContain("a1,");
    const buttons = (on: boolean) => (ispReminderMessage(off.detail, on, "ar").interactive as { action: { buttons: { reply: { id: string } }[] } }).action.buttons.map((b) => b.reply.id);
    expect(buttons(false)).toEqual(["isp:a:remindon:ar"]);
    expect(buttons(true)).toEqual(["isp:a:remindoff:ar"]);
  });

  it("turns on only after a confirm that shows both texts, and off at once", () => {
    expect(ispStep(null, tap("isp:a:reminders:ar"), nonce).run).toMatchObject({ action: "reminders" });
    const asked = ispStep(null, tap("isp:a:remindon:ar"), nonce);
    expect(asked.run).toBeNull();
    const shown = ispConfirmMessage(asked.pending!).text;
    expect(shown).toContain(ISP_REMINDER_TEMPLATES.ending.body);
    expect(shown).toContain(ISP_REMINDER_TEMPLATES.ended.body);
    expect(ispStep(asked.pending, tap(`isp:y:${asked.pending!.nonce}`), nonce).run).toMatchObject({ action: "remindon" });
    expect(ispStep(null, tap("isp:a:remindoff:ar"), nonce).run).toMatchObject({ action: "remindoff" });
  });

  it("reads who is due through the processor, and says nothing is known otherwise", async () => {
    const read = (name: string) => ({ MEDIA_PROCESSOR_URL: "https://visionex.app/internal/media", MEDIA_PROCESSOR_TOKEN: "t".repeat(40), ISP_BRIDGE_TOKEN: "i" })[name];
    let url = "";
    const fetchImpl = (async (at: string) => ((url = at), new Response(JSON.stringify({ ok: true, due: [row("a1")] })))) as unknown as typeof fetch;
    expect(await ispDue({ read, fetchImpl })).toHaveLength(1);
    expect(url).toBe("https://visionex.app/internal/media/isp/due");
    expect(await ispDue({ read: () => undefined, fetchImpl })).toBeNull();
    expect(await ispDue({ read, fetchImpl: (async () => new Response("{}", { status: 502 })) as typeof fetch })).toBeNull();
  });

  it("keeps its tables to the server, off by default, with no number or name stored", () => {
    const sql = readFileSync(resolve(__dirname, "../../supabase/migrations/20261212000000_isp_reminders.sql"), "utf8");
    expect(sql).toContain("enabled     boolean     NOT NULL DEFAULT false");
    for (const table of ["isp_reminder_settings", "isp_reminder_sends"]) {
      expect(sql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`);
      expect(sql).toContain(`REVOKE ALL ON TABLE public.${table} FROM PUBLIC, anon, authenticated`);
    }
    expect(sql).not.toMatch(/CREATE POLICY|\bphone\s+text|\bname\s+text/i);
  });
});
