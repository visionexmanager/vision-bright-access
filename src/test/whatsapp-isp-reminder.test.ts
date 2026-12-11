import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  inSendingHours,
  ISP_REMINDER_TEMPLATES,
  ispPayNumber,
  ispPhone,
  ispReminderPreview,
  ispReminderParams,
  ispReminderStatus,
  runIspReminders,
  type IspDue,
  type IspList,
  type IspReminderStore,
} from "../../supabase/functions/_shared/whatsappIspReminder.ts";
import { ispDue } from "../../supabase/functions/_shared/whatsappIspBridge.ts";
import { ispConfirmMessage, ispReminderMessage, ispStep, parseIspTap } from "../../supabase/functions/_shared/whatsappIspOwner.ts";

const NOON = new Date("2026-12-08T10:00:00Z");
const row = (username: string, phone?: string, stage: IspDue["stage"] = "soon"): IspDue => ({ username, name: "علي", phone, expires: "2026-12-11", stage });

const PAY = "70999999";
const CASH = "71888888";
const list = (due: IspDue[], accounts = due as IspList["accounts"]) => async (): Promise<IspList> => ({ due, accounts });

function store(enabled = true) {
  const sent = new Set<string>();
  const ends = new Map<string, string>();
  let on = enabled;
  const key = (r: { username: string; expires: string; stage: string }) => `${r.username}|${r.expires}|${r.stage}`;
  const it: IspReminderStore = {
    settings: async () => ({ enabled: on, payNumber: PAY, cashNumber: CASH }),
    setEnabled: async (next) => ((on = next), true),
    claim: async (r) => (sent.has(key(r)) ? false : (sent.add(key(r)), true)),
    release: async (r) => void sent.delete(key(r)),
    sentSince: async () => sent.size,
    knownEnds: async () => new Map(ends),
    saveEnds: async (rows) => rows.forEach((r) => ends.set(r.username, r.expires)),
  };
  return { it, sent, ends };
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
    const once = () => runIspReminders({ store: kept, fetchDue: list(due), send, now: NOON });
    expect(await once()).toMatchObject({ due: 3, sent: 2, noPhone: 1, failed: 0 });
    expect(await once()).toMatchObject({ sent: 0, already: 2 });
    expect(sends.map(([to, template]) => [to, template])).toEqual([
      ["96170123456", "isp_internet_ending_v3"],
      ["96171123456", "isp_internet_ended_v3"],
    ]);
    expect(sends[0][2]).toEqual(ispReminderParams(due[0], "soon", PAY, CASH));
    expect(sends[0][2].slice(2)).toEqual([PAY, CASH]);
    expect(sends[0][2]).not.toContain("a1");
  });

  it("forgets a send that failed so it is tried again, and stops after three refusals", async () => {
    const kept = store();
    const due = ["b1", "b2", "b3", "b4", "b5"].map((u) => row(u, "70 123456"));
    let asked = 0;
    const run = await runIspReminders({ store: kept.it, fetchDue: list(due), send: async () => (asked++, false), now: NOON });
    expect(run).toMatchObject({ sent: 0, failed: 3, reason: "stopped" });
    expect(asked).toBe(3);
    expect(kept.sent.size).toBe(0);
  });

  it("fills exactly the variables each approved template declares", () => {
    for (const [which, template] of Object.entries(ISP_REMINDER_TEMPLATES)) {
      const { body, example } = template.translations.ar;
      const params = ispReminderParams(row("a1"), which === "ending" ? "soon" : (which as "ended" | "renewed"), PAY, CASH);
      expect(body.match(/\{\{\d\}\}/g)).toEqual(params.map((_, i) => `{{${i + 1}}}`));
      expect(example).toHaveLength(params.length);
      expect(body.startsWith("{{")).toBe(false);
      expect(body.endsWith("}}")).toBe(false);
    }
    expect(ispReminderParams({ ...row("a1"), name: " " }, "soon", PAY, CASH)[0]).toBe("عزيزي المشترك");
    expect(ispReminderParams(row("a1"), "renewed", PAY, CASH)[1]).toContain("11");
  });

  it("says a renewal once, when the end date moves a week or more, and not for a first sight", async () => {
    sends.length = 0;
    const kept = store();
    const account = (expires: string) => [{ username: "r1", name: "علي", phone: "70 123456", expires }];
    const run = (expires: string) => runIspReminders({ store: kept.it, fetchDue: list([], account(expires)), send, now: NOON });
    expect(await run("2026-12-10")).toMatchObject({ sent: 0 });
    expect(await run("2026-12-12")).toMatchObject({ sent: 0 });
    expect(await run("2027-01-12")).toMatchObject({ sent: 1 });
    expect(await run("2027-01-12")).toMatchObject({ sent: 0 });
    expect(sends.map(([, template]) => template)).toEqual(["isp_internet_renewed_v2"]);
  });

  it("tries a renewal again when it could not be sent", async () => {
    const kept = store();
    kept.ends.set("r1", "2026-12-10");
    const accounts = [{ username: "r1", phone: "70 123456", expires: "2027-01-10" }];
    await runIspReminders({ store: kept.it, fetchDue: list([], accounts), send: async () => false, now: NOON });
    expect(kept.ends.get("r1")).toBe("2026-12-10");
    expect(await runIspReminders({ store: kept.it, fetchDue: list([], accounts), send, now: NOON })).toMatchObject({ sent: 1 });
    expect(kept.ends.get("r1")).toBe("2027-01-10");
  });
});

describe("the reminders on the owner's desk", () => {
  let n = 0;
  const nonce = () => `nonce${String(++n).padStart(6, "0")}`;
  const tap = (id: string) => ({ type: "tap" as const, tap: parseIspTap(id)! });

  it("shows the state and who cannot be reached, with the one button that changes it", async () => {
    const due = [row("a1", "70 123456"), row("a2")];
    const off = await ispReminderStatus("ar", store(false).it, list(due), NOON);
    expect(off.detail).toContain("مطفي");
    expect(off.detail).toContain("a2");
    expect(off.detail).not.toContain("a1,");
    const buttons = (on: boolean) => (ispReminderMessage(off.detail, on, "ar").interactive as { action: { buttons: { reply: { id: string } }[] } }).action.buttons.map((b) => b.reply.id);
    expect(buttons(false)).toEqual(["isp:a:remindon:ar"]);
    expect(buttons(true)).toEqual(["isp:a:remindoff:ar"]);
  });

  it("asks the payment number, shows all three messages with it, and turns off at once", () => {
    expect(ispStep(null, tap("isp:a:reminders:ar"), nonce).run).toMatchObject({ action: "reminders" });
    const asked = ispStep(null, tap("isp:a:remindon:ar"), nonce);
    expect(asked.run).toBeNull();
    expect(ispStep(asked.pending, { type: "text", text: "nope" }, nonce).pending).toEqual(asked.pending);
    const given = ispStep(asked.pending, { type: "text", text: "٧٠ 999999" }, nonce);
    expect(given.run).toBeNull();
    const shown = ispConfirmMessage(given.pending!).text;
    for (const which of ["ending", "ended", "renewed"] as const) expect(shown).toContain(ispReminderPreview(which, "70999999"));
    expect(shown).not.toContain("{{");
    expect(ispStep(given.pending, tap(`isp:y:${given.pending!.nonce}`), nonce).run).toMatchObject({ action: "remindon", value: "70999999" });
    expect(ispPayNumber("123")).toBeNull();
    expect(ispStep(null, tap("isp:a:remindoff:ar"), nonce).run).toMatchObject({ action: "remindoff" });
  });

  it("reads who is due through the processor, and says nothing is known otherwise", async () => {
    const read = (name: string) => ({ MEDIA_PROCESSOR_URL: "https://visionex.app/internal/media", MEDIA_PROCESSOR_TOKEN: "t".repeat(40), ISP_BRIDGE_TOKEN: "i" })[name];
    let url = "";
    const fetchImpl = (async (at: string) => ((url = at), new Response(JSON.stringify({ ok: true, due: [row("a1")], accounts: [] })))) as unknown as typeof fetch;
    expect((await ispDue({ read, fetchImpl }))?.due).toHaveLength(1);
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
    const next = readFileSync(resolve(__dirname, "../../supabase/migrations/20261213000000_isp_reminders_renewed.sql"), "utf8");
    expect(next).toContain("REVOKE ALL ON TABLE public.isp_reminder_ends FROM PUBLIC, anon, authenticated");
    expect(next).not.toMatch(/CREATE POLICY|\bphone\s+text|\bname\s+text/i);
  });

  it("keeps the owner's payment number out of the code, and submits all three approved messages", () => {
    const code = readFileSync(resolve(__dirname, "../../supabase/functions/_shared/whatsappIspReminder.ts"), "utf8");
    expect(code).not.toMatch(/\b(03\d{6}|7\d(?!000000)\d{6})\b/);
    const script = readFileSync(resolve(__dirname, "../../scripts/whatsapp-templates.mjs"), "utf8");
    expect(script).toContain("ISP_REMINDER_TEMPLATES.ending, ISP_REMINDER_TEMPLATES.ended, ISP_REMINDER_TEMPLATES.renewed]");
  });
});
