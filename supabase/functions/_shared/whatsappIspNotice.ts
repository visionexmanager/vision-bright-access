// A message the owner sends a customer from their own number: the desk writes
// it, and a wa.me link opens the customer's chat with the words ready. Nothing
// is sent from here, so it needs no approved template and costs nothing.
//
// The words are the automatic reminders' own (`whatsappIspReminder.ts`), so a
// customer reads the same notice whichever way it reaches them. The phone number
// goes into the link in the owner's chat and is written nowhere else.

import type { LinkTappable } from "./whatsappInteractive.ts";
import type { IspLang } from "./whatsappIspOwner.ts";
import { ISP_REMINDER_TEMPLATES, ispPhone, ispReminderParams, type IspAccount, type IspList, type IspNotice } from "./whatsappIspReminder.ts";

export type IspNoticeKind = "reminder" | "renewed";

const beirutDay = (now: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" }).format(now);

/** The Arabic message, filled in for one customer. */
export function ispNoticeText(row: IspAccount, kind: IspNoticeKind, payNumber: string, cashNumber: string, now = new Date()): string {
  const today = beirutDay(now);
  const stage: IspNotice = kind === "renewed" ? "renewed" : row.expires < today ? "ended" : "tomorrow";
  const template = ISP_REMINDER_TEMPLATES[stage === "renewed" || stage === "ended" ? stage : "ending"];
  let body = template.translations.ar.body;
  // A renewal PI has not dated forward yet: no date is better than the old one.
  if (stage === "renewed" && !(row.expires > today)) body = body.replace("، وهو صالح حتى تاريخ {{2}}", "");
  // With no number to call, the cash line goes rather than reading half empty.
  if (!cashNumber) body = body.split("\n").filter((line) => !line.includes("{{4}}")).join("\n");
  return ispReminderParams(row, stage, payNumber, cashNumber).reduce((text, value, i) => text.replace(`{{${i + 1}}}`, () => value), body);
}

export const ispWaLink = (phone: string, text: string): string => `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;

/** The preview, and one button that opens the customer's chat with it typed. */
export function ispSendMessage(username: string, phone: string, notice: string, lang: IspLang): LinkTappable {
  const ar = lang === "ar";
  const head = ar
    ? `رسالة لـ ${username} على +${phone}. الزر بيفتح محادثته والرسالة جاهزة، وإنت بتكبس إرسال.`
    : `Message for ${username} on +${phone}. The button opens the chat with it typed; you press send.`;
  const body = `${head}\n\n${notice}`;
  const link = ispWaLink(phone, notice);
  return {
    interactive: {
      type: "cta_url",
      body: { text: body },
      action: { name: "cta_url", parameters: { display_text: ar ? "ابعتها عالواتساب" : "Send on WhatsApp", url: link } },
    },
    text: `${body}\n\n${link}`,
  };
}

export type IspNoticeOutcome =
  | { type: "send"; message: LinkTappable; expires: string }
  /** A reminder says where to pay, and no number is saved yet. */
  | { type: "pay_number" }
  | { type: "say"; text: string };

const SAY = {
  noList: { ar: "ما قدرت جيب رقم الزبون من PI. جرّب بعد شوي.", en: "I could not get the number from PI. Try again shortly." },
  notListed: {
    ar: "ما لقيت هالزبون بين الحسابات الشغّالة أو المنتهية (يمكن موقوف)، فما جهّزت رسالة.",
    en: "That account is not among the active or expired ones (it may be suspended), so no message was prepared.",
  },
  noPhone: {
    ar: "ما في رقم تلفون صالح لهالزبون. ضيفه من «تعديل بيانات الزبون» وجرّب.",
    en: "This customer has no usable phone number. Add it under Edit details and try again.",
  },
} as const;

/** What the desk answers when the owner asks for a message to one customer. */
export async function ispOwnerNotice(
  ask: { username: string; kind: IspNoticeKind; lang: IspLang; payNumber: string; cashNumber: string },
  fetchList: () => Promise<IspList | null>,
  now = new Date(),
): Promise<IspNoticeOutcome> {
  const { username, kind, lang, payNumber, cashNumber } = ask;
  if (kind === "reminder" && !payNumber) return { type: "pay_number" };
  const list = await fetchList();
  if (!list) return { type: "say", text: SAY.noList[lang] };
  const row = list.accounts.find((account) => account.username.toLowerCase() === username.toLowerCase());
  if (!row) return { type: "say", text: SAY.notListed[lang] };
  const phone = ispPhone(row.phone);
  if (!phone) return { type: "say", text: SAY.noPhone[lang] };
  return { type: "send", message: ispSendMessage(row.username, phone, ispNoticeText(row, kind, payNumber, cashNumber, now), lang), expires: row.expires };
}

// ── Who the owner has already prepared a reminder for ───────────────────────

/** A reminder prepared this long ago is still marked in the lists. */
const MARKED_FOR_MS = 4 * 24 * 60 * 60 * 1000;

/** Remembers that a reminder's link was handed to the owner. Not that it was sent: that cannot be seen. */
// deno-lint-ignore no-explicit-any
export async function ispNoticeRemember(db: any, username: string, expires: string, now = new Date()): Promise<void> {
  try {
    await db.from("isp_reminder_sends").upsert({ username, expires, stage: "manual", sent_at: now.toISOString() });
  } catch {
    // The mark is a nicety; the link is already in the chat.
  }
}

/** Usernames to mark in the lists. A failed read marks nobody. */
// deno-lint-ignore no-explicit-any
export async function ispNoticedRecently(db: any, now = new Date()): Promise<Set<string>> {
  try {
    const since = new Date(now.getTime() - MARKED_FOR_MS).toISOString();
    const { data } = await db.from("isp_reminder_sends").select("username").eq("stage", "manual").gte("sent_at", since);
    return new Set((data ?? []).map((row: { username: string }) => row.username));
  } catch {
    return new Set();
  }
}
