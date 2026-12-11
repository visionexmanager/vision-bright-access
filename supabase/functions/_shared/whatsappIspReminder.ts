// Messaging the owner's ISP customers about their internet: two or three days
// before it ends, a day or less before, once it has ended, and when renewed.
//
// Off until the owner turns it on from the desk. PI is the list of who is due
// (through the bridge, read only); the database only remembers what was sent, by
// username and end date, so nobody is told the same thing twice. Phone numbers
// are used to send and are written nowhere.

import type { IspLang } from "./whatsappIspOwner.ts";

export type IspStage = "soon" | "tomorrow" | "ended";

export interface IspDue {
  username: string;
  name?: string;
  phone?: string;
  expires: string;
  stage: IspStage;
}

/**
 * The name and the date, in every template; the Whish number and the number to
 * call for paying in cash in two. The
 * username is left out: the customer is addressed by name. A change of wording
 * needs a new template name, since Meta keeps the approved one as it was.
 */
const EXAMPLE = ["علي", "الجمعة، 11 كانون الأول"];

const template = (name: string, example: string[], ...lines: string[]) => ({
  name,
  category: "UTILITY" as const,
  translations: { ar: { body: lines.join("\n"), example } },
});

/** Arabic only, and nothing that sells: Meta keeps a plain notice as "utility". */
export const ISP_REMINDER_TEMPLATES = {
  ending: template(
    "isp_internet_ending_v3",
    [...EXAMPLE, "70000000", "71000000"],
    "مرحبًا {{1}}،",
    "نودّ تذكيركم بأن اشتراك الإنترنت الخاص بكم سينتهي بتاريخ {{2}}.",
    "لتجديد الاشتراك وتفادي انقطاع الخدمة، يمكنكم إرسال المبلغ عبر Whish إلى الرقم {{3}}.",
    "كما يمكنكم الدفع نقدًا بالتواصل مع الموظف على الرقم {{4}}.",
    "مع تحيات فريق Ankoun Net.",
  ),
  ended: template(
    "isp_internet_ended_v3",
    [...EXAMPLE, "70000000", "71000000"],
    "مرحبًا {{1}}،",
    "نعلمكم بأن اشتراك الإنترنت الخاص بكم انتهى بتاريخ {{2}}.",
    "لإعادة تفعيل الخدمة، يمكنكم إرسال المبلغ عبر Whish إلى الرقم {{3}}.",
    "كما يمكنكم الدفع نقدًا بالتواصل مع الموظف على الرقم {{4}}.",
    "مع تحيات فريق Ankoun Net.",
  ),
  renewed: template(
    "isp_internet_renewed_v2",
    EXAMPLE,
    "مرحبًا {{1}}،",
    "تم تجديد اشتراك الإنترنت الخاص بكم بنجاح، وهو صالح حتى تاريخ {{2}}.",
    "شكرًا لثقتكم.",
    "مع تحيات فريق Ankoun Net.",
  ),
};

export type IspNotice = IspStage | "renewed";
const templateFor = (stage: IspNotice) => ISP_REMINDER_TEMPLATES[stage === "ended" || stage === "renewed" ? stage : "ending"];

/** A message as it will read, with the places that differ per customer named. */
export function ispReminderPreview(which: keyof typeof ISP_REMINDER_TEMPLATES, payNumber: string, cashNumber = "[رقم الموظف]"): string {
  return ISP_REMINDER_TEMPLATES[which].translations.ar.body
    .replace("{{1}}", "[الاسم]")
    .replace("{{2}}", "[التاريخ]")
    .replace("{{3}}", payNumber)
    .replace("{{4}}", cashNumber);
}

/** The owner's payment number as typed, or null when it is not one. */
export function ispPayNumber(text: string): string | null {
  const digits = text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[\s()-]/g, "");
  return /^\+?\d{7,15}$/.test(digits) ? digits : null;
}

/** An account as listed: what a renewal is noticed from. */
export type IspAccount = Omit<IspDue, "stage">;
export interface IspList {
  due: IspDue[];
  accounts: IspAccount[];
}

/** An end date moving this far forward is a renewal; a few added days are not. */
const RENEWED_BY_DAYS = 7;

/**
 * A number as PI's free-text field holds it, as WhatsApp wants it, or null.
 * Lebanese numbers may be written without the country code; of several, the
 * first usable one is taken.
 */
export function ispPhone(raw: string | null | undefined): string | null {
  const ascii = String(raw ?? "").replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  for (const part of ascii.split(/[/,;|]| - /)) {
    const international = /^\s*(\+|00)/.test(part);
    let digits = part.replace(/\D/g, "");
    if (international) digits = digits.replace(/^00/, "");
    if (/^961\d{7,8}$/.test(digits)) return digits;
    // Another country's number counts only when it says so.
    if (international) {
      if (digits.length >= 10 && digits.length <= 15) return digits;
      continue;
    }
    digits = digits.replace(/^0/, "");
    if (/^(3\d{6}|(7\d|8[1-9])\d{6})$/.test(digits)) return `961${digits}`;
  }
  return null;
}

export function ispReminderDay(date: string): string {
  const at = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(at.getTime())) return date;
  return new Intl.DateTimeFormat("ar-LB", { timeZone: "Asia/Beirut", weekday: "long", day: "numeric", month: "long", numberingSystem: "latn" }).format(at);
}

export function ispReminderParams(row: IspAccount, stage: IspNotice, payNumber: string, cashNumber: string): string[] {
  const both = [row.name?.trim() || "عزيزي المشترك", ispReminderDay(row.expires)];
  return stage === "renewed" ? both : [...both, payNumber, cashNumber];
}

/** Nobody is messaged at night: nine in the morning to eight in the evening, Beirut. */
export function inSendingHours(now: Date): boolean {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", hour: "2-digit", hourCycle: "h23" }).format(now));
  return hour >= 9 && hour < 20;
}

type Sent = { username: string; expires: string; stage: IspNotice };

export interface IspReminderStore {
  /** On only with both numbers to put in the messages. */
  settings(): Promise<{ enabled: boolean; payNumber: string; cashNumber: string }>;
  setEnabled(on: boolean, payNumber?: string): Promise<boolean>;
  /** False when this was already sent, or it could not be recorded: then nothing goes out. */
  claim(row: Sent): Promise<boolean>;
  release(row: Sent): Promise<void>;
  sentSince(iso: string): Promise<number>;
  /** The last end date seen per username, or null when it could not be read. */
  knownEnds(): Promise<Map<string, string> | null>;
  saveEnds(rows: { username: string; expires: string }[]): Promise<void>;
}

/** Saves the payment number alone: the automatic reminders stay as they are. */
// deno-lint-ignore no-explicit-any
export async function ispSavePayNumber(db: any, payNumber: string): Promise<boolean> {
  const { error } = await db.from("isp_reminder_settings").upsert({ id: true, pay_number: payNumber, updated_at: new Date().toISOString() });
  return !error;
}

// deno-lint-ignore no-explicit-any
export function ispReminderStore(db: any): IspReminderStore {
  const key = (row: Sent) => ({ username: row.username, expires: row.expires, stage: row.stage });
  return {
    async settings() {
      const { data } = await db.from("isp_reminder_settings").select("enabled, pay_number, cash_number").eq("id", true).maybeSingle();
      const payNumber = typeof data?.pay_number === "string" ? data.pay_number : "";
      const cashNumber = typeof data?.cash_number === "string" ? data.cash_number : "";
      return { enabled: data?.enabled === true && !!payNumber && !!cashNumber, payNumber, cashNumber };
    },
    async setEnabled(on, payNumber) {
      // Renewals made while it was off are old news: start from today's dates.
      if (on) {
        const { error } = await db.from("isp_reminder_ends").delete().neq("username", "");
        if (error) return false;
      }
      const { error } = await db
        .from("isp_reminder_settings")
        .upsert({ id: true, enabled: on, updated_at: new Date().toISOString(), ...(payNumber ? { pay_number: payNumber } : {}) });
      return !error;
    },
    async knownEnds() {
      const { data, error } = await db.from("isp_reminder_ends").select("username, expires").range(0, 4999);
      if (error) return null;
      return new Map((data ?? []).map((row: { username: string; expires: string }) => [row.username, row.expires]));
    },
    async saveEnds(rows) {
      if (rows.length) await db.from("isp_reminder_ends").upsert(rows.map(({ username, expires }) => ({ username, expires })));
    },
    async claim(row) {
      const { error } = await db.from("isp_reminder_sends").insert(key(row));
      return !error;
    },
    async release(row) {
      await db.from("isp_reminder_sends").delete().match(key(row));
    },
    async sentSince(iso) {
      const { count } = await db.from("isp_reminder_sends").select("username", { count: "exact", head: true }).gte("sent_at", iso).not("stage", "in", "(manual,digest)");
      return count ?? 0;
    },
  };
}

export interface IspReminderRun {
  enabled: boolean;
  due: number;
  sent: number;
  already: number;
  noPhone: number;
  failed: number;
  reason?: "off" | "night" | "no_list" | "stopped";
}

/** Meta refusing several in a row is Meta refusing: the rest wait for the next run. */
const GIVE_UP_AFTER = 3;
const MOST_PER_RUN = 200;

export async function runIspReminders(deps: {
  store: IspReminderStore;
  fetchDue: () => Promise<IspList | null>;
  send: (to: string, template: string, variables: string[]) => Promise<boolean>;
  now?: Date;
}): Promise<IspReminderRun> {
  const out: IspReminderRun = { enabled: false, due: 0, sent: 0, already: 0, noPhone: 0, failed: 0 };
  const { enabled, payNumber, cashNumber } = await deps.store.settings();
  if (!enabled) return { ...out, reason: "off" };
  out.enabled = true;
  if (!inSendingHours(deps.now ?? new Date())) return { ...out, reason: "night" };
  const list = await deps.fetchDue();
  if (!list) return { ...out, reason: "no_list" };
  out.due = list.due.length;

  let refusedInARow = 0;
  /** True once the message is dealt with: sent now or before. */
  const notify = async (row: IspAccount, stage: IspNotice, to: string): Promise<boolean> => {
    const sentAs = { username: row.username, expires: row.expires, stage };
    if (!(await deps.store.claim(sentAs))) {
      out.already++;
      return true;
    }
    // Claimed first, so a run that dies midway cannot send twice.
    const sent = await deps.send(to, templateFor(stage).name, ispReminderParams(row, stage, payNumber, cashNumber)).catch(() => false);
    if (sent) {
      out.sent++;
      refusedInARow = 0;
      return true;
    }
    await deps.store.release(sentAs);
    out.failed++;
    refusedInARow++;
    return false;
  };
  const spent = () => out.sent >= MOST_PER_RUN || refusedInARow >= GIVE_UP_AFTER;

  for (const row of list.due) {
    if (spent()) break;
    const to = ispPhone(row.phone);
    if (to) await notify(row, row.stage, to);
    else out.noPhone++;
  }
  if (refusedInARow >= GIVE_UP_AFTER) return { ...out, reason: "stopped" };

  // Renewals. A date is remembered only once its renewal has been dealt with,
  // so one that could not be sent is tried again.
  const known = await deps.store.knownEnds();
  if (!known) return out;
  refusedInARow = 0;
  const seen: { username: string; expires: string }[] = [];
  for (const row of list.accounts) {
    const before = known.get(row.username);
    if (before === row.expires) continue;
    const renewed = !!before && (Date.parse(row.expires) - Date.parse(before)) / 86_400_000 >= RENEWED_BY_DAYS;
    const to = renewed ? ispPhone(row.phone) : null;
    if (to && (spent() || !(await notify(row, "renewed", to)))) continue;
    seen.push({ username: row.username, expires: row.expires });
  }
  await deps.store.saveEnds(seen);
  return out;
}

const COUNTS: Record<IspStage, Record<IspLang, string>> = {
  soon: { ar: "بيخلصوا بعد يومين أو ٣", en: "Ending in 2 or 3 days" },
  tomorrow: { ar: "بيخلصوا اليوم أو بكرا", en: "Ending today or tomorrow" },
  ended: { ar: "خلصوا اليوم أو مبارح", en: "Ended today or yesterday" },
};

/** What the desk says about the reminders: on or off, who is due, who cannot be reached. */
export async function ispReminderStatus(
  lang: IspLang,
  store: IspReminderStore,
  fetchDue: () => Promise<IspList | null>,
  now = new Date(),
): Promise<{ enabled: boolean; detail: string }> {
  const ar = lang === "ar";
  const { enabled, payNumber } = await store.settings();
  const lines = [ar ? `التذكير الأوتوماتيك: ${enabled ? "شغّال" : "مطفي"}` : `Automatic reminders: ${enabled ? "on" : "off"}`];
  if (enabled) lines.push(`${ar ? "رقم الدفع" : "Payment number"}: ${payNumber}`);
  const due = (await fetchDue())?.due;
  if (!due) {
    lines.push(ar ? "ما قدرت جيب اللائحة من PI." : "I could not get the list from PI.");
    return { enabled, detail: lines.join("\n") };
  }
  for (const stage of ["soon", "tomorrow", "ended"] as const) {
    lines.push(`${COUNTS[stage][lang]}: ${due.filter((row) => row.stage === stage).length}`);
  }
  const midnight = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  lines.push(`${ar ? "رسائل انبعتت بآخر ٢٤ ساعة" : "Sent in the last 24 hours"}: ${await store.sentSince(midnight)}`);
  const unreachable = due.filter((row) => !ispPhone(row.phone)).map((row) => row.username);
  if (unreachable.length) {
    lines.push(`${ar ? "بلا رقم صالح" : "No usable number"} (${unreachable.length}): ${unreachable.slice(0, 20).join("، ")}`);
  }
  return { enabled, detail: lines.join("\n") };
}
