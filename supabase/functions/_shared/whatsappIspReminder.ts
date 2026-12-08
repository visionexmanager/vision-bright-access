// Reminding the owner's ISP customers that their internet is ending: two or three
// days before, a day or less before, and once it has ended.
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

/** Arabic only, and nothing that sells: Meta keeps a plain notice as "utility". */
export const ISP_REMINDER_TEMPLATES = {
  ending: {
    name: "isp_internet_ending",
    category: "UTILITY",
    body: "مرحبًا {{1}}\nاشتراك الإنترنت لحسابك {{2}} ينتهي بتاريخ {{3}}.\nللتجديد تواصل مع مزوّد الإنترنت.",
    example: ["علي", "ali120", "الجمعة، 11 كانون الأول"],
  },
  ended: {
    name: "isp_internet_ended",
    category: "UTILITY",
    body: "مرحبًا {{1}}\nانتهى اشتراك الإنترنت لحسابك {{2}} بتاريخ {{3}}.\nللتجديد تواصل مع مزوّد الإنترنت.",
    example: ["علي", "ali120", "الجمعة، 11 كانون الأول"],
  },
} as const;

const templateFor = (stage: IspStage) => ISP_REMINDER_TEMPLATES[stage === "ended" ? "ended" : "ending"];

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

export function ispReminderParams(row: IspDue): [string, string, string] {
  return [row.name?.trim() || "عزيزي المشترك", row.username, ispReminderDay(row.expires)];
}

/** Nobody is messaged at night: nine in the morning to eight in the evening, Beirut. */
export function inSendingHours(now: Date): boolean {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", hour: "2-digit", hourCycle: "h23" }).format(now));
  return hour >= 9 && hour < 20;
}

export interface IspReminderStore {
  enabled(): Promise<boolean>;
  setEnabled(on: boolean): Promise<boolean>;
  /** False when this was already sent, or it could not be recorded: then nothing goes out. */
  claim(row: IspDue): Promise<boolean>;
  release(row: IspDue): Promise<void>;
  sentSince(iso: string): Promise<number>;
}

// deno-lint-ignore no-explicit-any
export function ispReminderStore(db: any): IspReminderStore {
  const key = (row: IspDue) => ({ username: row.username, expires: row.expires, stage: row.stage });
  return {
    async enabled() {
      const { data } = await db.from("isp_reminder_settings").select("enabled").eq("id", true).maybeSingle();
      return data?.enabled === true;
    },
    async setEnabled(on) {
      const { error } = await db.from("isp_reminder_settings").upsert({ id: true, enabled: on, updated_at: new Date().toISOString() });
      return !error;
    },
    async claim(row) {
      const { error } = await db.from("isp_reminder_sends").insert(key(row));
      return !error;
    },
    async release(row) {
      await db.from("isp_reminder_sends").delete().match(key(row));
    },
    async sentSince(iso) {
      const { count } = await db.from("isp_reminder_sends").select("username", { count: "exact", head: true }).gte("sent_at", iso);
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
  fetchDue: () => Promise<IspDue[] | null>;
  send: (to: string, template: string, variables: string[]) => Promise<boolean>;
  now?: Date;
}): Promise<IspReminderRun> {
  const out: IspReminderRun = { enabled: false, due: 0, sent: 0, already: 0, noPhone: 0, failed: 0 };
  if (!(await deps.store.enabled())) return { ...out, reason: "off" };
  out.enabled = true;
  if (!inSendingHours(deps.now ?? new Date())) return { ...out, reason: "night" };
  const due = await deps.fetchDue();
  if (!due) return { ...out, reason: "no_list" };
  out.due = due.length;
  let refusedInARow = 0;
  for (const row of due) {
    if (out.sent >= MOST_PER_RUN) break;
    const to = ispPhone(row.phone);
    if (!to) {
      out.noPhone++;
      continue;
    }
    if (!(await deps.store.claim(row))) {
      out.already++;
      continue;
    }
    // Claimed first, so a run that dies midway cannot send twice.
    const sent = await deps.send(to, templateFor(row.stage).name, ispReminderParams(row)).catch(() => false);
    if (sent) {
      out.sent++;
      refusedInARow = 0;
      continue;
    }
    await deps.store.release(row);
    out.failed++;
    if (++refusedInARow >= GIVE_UP_AFTER) return { ...out, reason: "stopped" };
  }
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
  fetchDue: () => Promise<IspDue[] | null>,
  now = new Date(),
): Promise<{ enabled: boolean; detail: string }> {
  const ar = lang === "ar";
  const enabled = await store.enabled();
  const lines = [ar ? `التذكير الأوتوماتيك: ${enabled ? "شغّال" : "مطفي"}` : `Automatic reminders: ${enabled ? "on" : "off"}`];
  const due = await fetchDue();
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
