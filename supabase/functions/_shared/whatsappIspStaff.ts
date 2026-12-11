// A member of staff on the ISP desk: the reads, and Reset MAC.
//
// The owner adds a number with `/isp staff add <number>`. From that number the
// desk shows the reads: status, ping, last sessions, the summary (without the
// owner's balance) and who is expiring; and Reset MAC, by exact username and
// behind a confirm, because the owner asked for it. It costs nothing and
// changes no plan, price or date. No plans and no prices: the renewal check
// shows both, so it is not here either. Renewing, suspending, adding days, a
// new account, refill, add-on, the reminders: none of them is in the menu, and
// none of them can be reached by a tap or by typing.
//
// This file is pure. It wraps the owner's machine instead of copying it, and
// then checks what the machine produced, so a new owner action added later is
// closed to staff until it is named here.

import { ispCustomerMessage, ispMenuMessage, ispStep, type IspAction, type IspInput, type IspLang, type IspPending, type IspStep } from "./whatsappIspOwner.ts";
import type { Tappable } from "./whatsappInteractive.ts";
import { ispPhone } from "./whatsappIspReminder.ts";

/** The only actions staff can run: five reads, and Reset MAC (it asks for a confirm and costs nothing). */
export const ISP_STAFF_ACTIONS = ["summary", "expiring", "status", "ping", "sessions", "resetmac"] as const satisfies readonly IspAction[];
const ALLOWED: ReadonlySet<string> = new Set(ISP_STAFF_ACTIONS);

/** A short list on purpose: each number is someone with a view of the customers. */
export const ISP_STAFF_MAX = 5;

/** The waiting-step row of a member of staff. The owner's row is `owner`. */
export const ispStaffKey = (phone: string): string => `staff:${phone}`;

/** The number as it is stored: digits, the country code first. Null when it is not a number. */
export const ispStaffNumber = (raw: string | null | undefined): string | null => ispPhone(raw);

/** The sender as WhatsApp writes it: digits only. */
export const ispSenderDigits = (from: string | null | undefined): string => String(from ?? "").replace(/\D/g, "");

const mask = (phone: string): string => `…${phone.slice(-3)}`;

export type IspStaffCommand =
  | { op: "list"; lang: IspLang }
  | { op: "view"; lang: IspLang }
  | { op: "add" | "remove"; number: string; lang: IspLang };

/** `/isp staff`, `/isp staff view`, `/isp staff add 70123456`, `/isp staff remove 70123456`; the Arabic words work too. */
export function parseIspStaffCommand(text: string | null | undefined): IspStaffCommand | null {
  const match = /^\/isp\s+(?:staff|موظف|الموظفين)(?:\s+(add|remove|اضافة|إضافة|ازالة|إزالة|حذف)\s+(.{1,40})|\s+(view|عرض|معاينة))?\s*$/i.exec((text ?? "").trim());
  if (!match) return null;
  const lang: IspLang = /[؀-ۿ]/.test(text ?? "") ? "ar" : "en";
  if (match[3]) return { op: "view", lang };
  if (!match[1]) return { op: "list", lang };
  const op = /^(add|اضافة|إضافة)$/i.test(match[1]) ? "add" : "remove";
  return { op, number: match[2].trim(), lang };
}

const T = {
  denied: {
    ar: "هيدا الخيار مش متاح إلك. المتاح قراءة فقط. اكتب /isp.",
    en: "That option is not available to you. You can only read. Type /isp.",
  },
  invalid: {
    ar: "هيدا مش رقم صالح. مثال: /isp staff add 70123456",
    en: "That is not a valid number. Example: /isp staff add 70123456",
  },
  full: {
    ar: `وصلت للحد الأقصى (${ISP_STAFF_MAX} موظفين). احذف واحد أول.`,
    en: `That is the limit (${ISP_STAFF_MAX} people). Remove one first.`,
  },
  failed: { ar: "ما قدرت أنفّذ. جرّب بعد شوي.", en: "That did not work. Try again in a moment." },
  yourself: { ar: "هيدا رقمك إنت، وإلك كل الصلاحيات أصلًا.", en: "That is your own number, which already has everything." },
};

/** The owner's answer to the staff commands. `phones` is the list as stored. */
export function ispStaffAnswer(
  command: IspStaffCommand,
  outcome: "listed" | "added" | "removed" | "already" | "missing" | "invalid" | "full" | "failed" | "owner",
  phones: readonly string[],
  stored?: string | null,
): string {
  const lang = command.lang;
  const ar = lang === "ar";
  if (outcome === "invalid") return T.invalid[lang];
  if (outcome === "full") return T.full[lang];
  if (outcome === "failed") return T.failed[lang];
  if (outcome === "owner") return T.yourself[lang];
  const who = stored ? mask(stored) : "";
  const lines: string[] = [];
  if (outcome === "added") lines.push(ar ? `تمت الإضافة: ${who}. بيقدر يقرأ بس.` : `Added: ${who}. Read only.`);
  if (outcome === "already") lines.push(ar ? `${who} مضاف من قبل.` : `${who} is already added.`);
  if (outcome === "removed") lines.push(ar ? `تم الحذف: ${who}.` : `Removed: ${who}.`);
  if (outcome === "missing") lines.push(ar ? `${who} مش بالقائمة.` : `${who} is not on the list.`);
  lines.push(
    phones.length === 0
      ? ar ? "ما في موظفين." : "No staff yet."
      : (ar ? "الموظفين (قراءة فقط): " : "Staff (read only): ") + phones.map(mask).join("، "),
  );
  if (outcome === "listed" || phones.length === 0) {
    lines.push(ar ? "لتشوف قائمة الموظف: /isp staff view" : "To see what staff see: /isp staff view");
    lines.push(ar ? "للإضافة: /isp staff add 70123456" : "To add: /isp staff add 70123456");
    lines.push(ar ? "للحذف: /isp staff remove 70123456" : "To remove: /isp staff remove 70123456");
  }
  return lines.join("\n");
}

/**
 * The staff menu as the owner may look at it, with what a customer's card holds
 * for staff. A look only: a row tapped from the owner's number runs on the
 * owner's own desk, and the message says so.
 */
export function ispStaffPreview(lang: IspLang): Tappable {
  const ar = lang === "ar";
  type List = { body: { text: string }; action: { sections: { rows: { title: string }[] }[] } };
  const rowsOf = (message: Tappable) => (message.interactive as unknown as List).action.sections[0].rows.map((row) => row.title);
  // The card's last row only leads back to the menu.
  const card = rowsOf(ispCustomerMessage("customer", lang, ISP_STAFF_ACTIONS)).slice(0, -1);
  const note = [
    ar ? "معاينة: هيدي قائمة الموظف متل ما بيشوفها." : "Preview: this is the menu as staff see it.",
    ar ? `على بطاقة الزبون بيشوف: ${card.join("، ")}.` : `On a customer's card they see: ${card.join(", ")}.`,
    ar ? "إذا كبست من رقمك، العملية بتتنفّذ بصلاحياتك إنت." : "A tap from your number runs with your own rights.",
  ].join("\n");
  const menu = ispMenuMessage(lang, ISP_STAFF_ACTIONS);
  const interactive = menu.interactive as unknown as List;
  return {
    interactive: { ...menu.interactive, body: { text: note } } as Tappable["interactive"],
    text: [note, ...interactive.action.sections[0].rows.map((row, i) => `${i + 1}. ${row.title}`)].join("\n"),
  };
}

const refuse = (lang: IspLang): IspStep => ({ pending: null, reply: T.denied[lang], run: null });

/**
 * The owner's machine, closed to everything but the reads.
 *
 * The wrapper refuses before the machine runs (a tap on an action staff do not
 * have, a waiting step for one) and checks after it (nothing it returns may run,
 * or wait on, anything outside the list).
 */
export function ispStaffStep(
  pending: IspPending | null,
  input: IspInput,
  newNonce: () => string,
  wasExpired = false,
): IspStep {
  const lang: IspLang =
    pending?.lang ?? (input.type === "command" ? input.lang : input.type === "tap" && input.tap.type === "action" ? input.tap.lang : "ar");

  if (input.type === "command") return { pending: null, reply: ispMenuMessage(input.lang, ISP_STAFF_ACTIONS), run: null };
  if (input.type === "tap") {
    const tap = input.tap;
    // Staff have one flat list: the owner's groups lead nowhere for them.
    if (tap.type === "more" || tap.type === "menu" || tap.type === "group") {
      return { pending: null, reply: ispMenuMessage(tap.lang, ISP_STAFF_ACTIONS), run: null };
    }
    // A customer's card, with only what staff may do.
    if (tap.type === "customer") return { pending: null, reply: ispCustomerMessage(tap.username, tap.lang, ISP_STAFF_ACTIONS), run: null };
    if (tap.type === "do" && !ALLOWED.has(tap.action)) return refuse(tap.lang);
    if (tap.type === "newuser") return refuse(tap.lang);
    // The groups list every customer; staff keep to their own reads.
    if (tap.type === "categories" || tap.type === "category") return refuse(tap.lang);
  }
  if (input.type === "tap" && input.tap.type === "action" && !ALLOWED.has(input.tap.action)) return refuse(input.tap.lang);
  if (pending && !ALLOWED.has(pending.action)) return refuse(lang);

  const step = ispStep(pending, input, newNonce, wasExpired);
  if (step.run && (!ALLOWED.has(step.run.action) || step.run.quote || step.run.speeds)) return refuse(lang);
  if (step.pending && !ALLOWED.has(step.pending.action)) return refuse(lang);
  // The machine's own "more" row and menu must not come back with the owner's list.
  return step;
}
