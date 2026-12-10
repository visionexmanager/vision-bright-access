// Typed shortcuts for the ISP desk: `/isp ping ankoun228`, `/isp renew mohammad
// home`, `/isp days ankoun228 5`, `/isp online`, or `/isp ankoun228` for the
// customer's card.
//
// A shortcut only gets to where the taps get, and no further: it is turned into
// the same taps the menus send, so a change still asks for its confirm, and the
// staff's wrapper refuses what it refused before.
//
// Pure: finding who a name means is the caller's `find`.

import type { Tappable } from "./whatsappInteractive.ts";
import {
  ispActionLabel,
  ispCustomerId,
  ispDayLabel,
  ispDoId,
  type IspAction,
  type IspCategory,
  parseIspAnswer,
  type IspInput,
  type IspLang,
  type IspPending,
  type IspResult,
} from "./whatsappIspOwner.ts";

type ListAction = "summary" | "expiring" | "lapsed" | "recent" | "reminders";

export type IspTyped =
  | { type: "help"; lang: IspLang }
  | { type: "list"; action: ListAction; lang: IspLang }
  | { type: "group"; category: IspCategory; lang: IspLang }
  /** `action` null: show the customer's card. `query` empty: ask who it is for. */
  | { type: "customer"; action: IspAction | null; query: string; days?: number; lang: IspLang };

/** One spelling for the command words, however the hamza or the shadda was typed. */
const fold = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآ]/g, "ا");

const CUSTOMER_WORDS: [IspAction | null, string[]][] = [
  ["status", ["status", "st", "info", "حالة", "الحالة", "وضع"]],
  ["ping", ["ping", "بينغ", "فحص"]],
  ["renew", ["renew", "تجديد", "جدد"]],
  ["renewcheck", ["check", "renewcheck", "renew check", "فحص التجديد"]],
  ["remind", ["remind", "reminder", "تذكير", "ذكر"]],
  ["resetmac", ["mac", "resetmac", "reset mac", "ماك", "تصفير الماك"]],
  ["adddays", ["days", "adddays", "add days", "ايام", "اضافة ايام"]],
  ["disconnect", ["disconnect", "kick", "فصل"]],
  ["inactive", ["suspend", "off", "stop", "ايقاف", "وقف"]],
  ["activate", ["activate", "on", "تفعيل", "فعل"]],
  ["showpass", ["password", "pass", "pw", "كلمة السر", "باسورد"]],
  ["edit", ["edit", "تعديل"]],
  ["plans", ["plans", "باقات", "الباقات"]],
  ["sessions", ["sessions", "جلسات", "الجلسات"]],
  ["refill", ["refill", "تعبئة"]],
  ["addon", ["addon", "add-on", "add on", "اضافة"]],
  ["resetfup", ["fup", "resetfup", "reset fup", "تصفير الاستهلاك"]],
  ["newuser", ["new", "newuser", "new user", "جديد", "مستخدم جديد"]],
  [null, ["find", "card", "بحث", "زبون"]],
];

const LIST_WORDS: [ListAction, string[]][] = [
  ["summary", ["summary", "sum", "stats", "ملخص", "الملخص"]],
  ["expiring", ["expiring", "exp", "بيخلصوا"]],
  ["lapsed", ["lapsed", "المنتهين"]],
  ["recent", ["recent", "last", "اخر", "الاخيرين"]],
  ["reminders", ["reminders", "التذكير", "تذكيرات"]],
];

const GROUP_WORDS: [IspCategory, string[]][] = [
  ["online", ["online", "متصل", "متصلين"]],
  ["offline", ["offline", "مش متصلين", "غير متصلين"]],
  ["active", ["active", "شغالين"]],
  ["expired", ["expired", "منتهي", "منتهيين"]],
  ["suspended", ["suspended", "موقوفين"]],
  ["cancelled", ["cancelled", "canceled", "ملغيين"]],
];

const HELP_WORDS = ["help", "?", "؟", "مساعدة", "اوامر", "الاوامر"];
/** The staff list has its own command; it is not a customer called "staff". */
const RESERVED = ["staff", "موظف", "الموظفين"];

const lookup = <T,>(table: [T, string[]][], word: string): { value: T } | null => {
  const hit = table.find(([, words]) => words.some((w) => fold(w) === word));
  return hit ? { value: hit[0] } : null;
};

/** `/isp …something`, or null for a bare `/isp` (the menu) and anything else. */
export function parseIspTyped(text: string | null | undefined): IspTyped | null {
  const match = /^\/isp\s+(\S.*)$/i.exec((text ?? "").trim());
  if (!match) return null;
  let words = match[1].trim().split(/\s+/);
  let lang: IspLang = "ar";
  if (/^(ar|en)$/i.test(words[0])) {
    lang = words[0].toLowerCase() as IspLang;
    words = words.slice(1);
  }
  if (!words.length || RESERVED.includes(fold(words[0]))) return null;

  // Two words first, so "reset mac" is not the customer "mac".
  for (const size of [2, 1]) {
    if (words.length < size) continue;
    const word = fold(words.slice(0, size).join(" "));
    const rest = words.slice(size);
    if (!rest.length && HELP_WORDS.includes(word)) return { type: "help", lang };
    const list = lookup(LIST_WORDS, word);
    if (list && !rest.length) return { type: "list", action: list.value, lang };
    const group = lookup(GROUP_WORDS, word);
    if (group && !rest.length) return { type: "group", category: group.value, lang };
    const customer = lookup(CUSTOMER_WORDS, word);
    if (!customer) continue;
    let days: number | undefined;
    if (customer.value === "adddays" && rest.length > 1) {
      const n = Number(rest[rest.length - 1].replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)));
      if (Number.isInteger(n) && n >= 1 && n <= 365) {
        days = n;
        rest.pop();
      }
    }
    return { type: "customer", action: customer.value, query: rest.join(" "), days, lang };
  }
  // No command word: the whole of it names a customer.
  return { type: "customer", action: null, query: words.join(" "), lang };
}

const USERNAME = /^[A-Za-z0-9._@-]{1,64}$/;

const SAY = {
  exact: { ar: "اكتب اسم المستخدم بالضبط، متلًا: /isp status ankoun228", en: "Type the exact username, for example: /isp status ankoun228" },
  short: { ar: "اكتب حرفين على الأقل من الاسم أو اسم المستخدم.", en: "Type at least two characters of the name or username." },
  failed: { ar: "ما قدرت دوّر بـ PI. جرّب بعد شوي.", en: "I could not search PI. Try again shortly." },
  nobody: { ar: "ما لقيت زبون بهالاسم أو اليوزر", en: "No customer matches" },
} as const;

/** What a shortcut becomes: a move of the desk, or something to say back. */
export type IspTypedMove = { input: IspInput } | { message: Tappable | string };

export async function ispTypedMove(
  typed: IspTyped,
  deps: {
    /** The bridge's search by name or username. Absent for staff, who name the exact username. */
    find?: (query: string) => Promise<IspResult>;
  },
): Promise<IspTypedMove> {
  const { lang } = typed;
  if (typed.type === "help") return { message: ispHelpText(lang) };
  if (typed.type === "list") return { input: { type: "tap", tap: { type: "action", action: typed.action, lang } } };
  if (typed.type === "group") return { input: { type: "tap", tap: { type: "category", category: typed.category, page: 1, lang } } };

  const { action, query, days } = typed;
  if (action === "newuser") {
    return { input: { type: "tap", tap: query && USERNAME.test(query) ? { type: "newuser", username: query, lang } : { type: "action", action, lang } } };
  }
  if (!query) {
    return action ? { input: { type: "tap", tap: { type: "action", action, lang } } } : { message: ispHelpText(lang) };
  }
  const named = (username: string): IspTypedMove => ({
    input: {
      type: "tap",
      tap: action ? { type: "do", action, username, lang, days } : { type: "customer", username, lang, others: false },
    },
  });

  if (!deps.find) return USERNAME.test(query) ? named(query) : { message: SAY.exact[lang] };
  if ([...query].length < 2) return { message: SAY.short[lang] };
  const found = await deps.find(query);
  if ("reason" in found) return { message: SAY.failed[lang] };
  return matched(action, query, found, lang, named);
}

/** One match goes on; several are offered as taps; none is said. */
function matched(
  action: IspAction | null,
  query: string,
  found: Extract<IspResult, { ok: true }>,
  lang: IspLang,
  named: (username: string) => IspTypedMove,
): IspTypedMove {
  const matches = (found.customers ?? []).filter((c) => USERNAME.test(c.username));
  if (!matches.length) return { message: `${SAY.nobody[lang]}: ${query}` };
  if (matches.length === 1) return named(matches[0].username);
  return { message: ispMatchesMessage(action, matches, lang, found.detail ?? "") };
}

/**
 * The desk asked who, and a name was typed: the same move as if the username had
 * been. Null leaves the text to the desk (a number, a yes or no, another step).
 */
export async function ispNamedMove(
  pending: IspPending,
  text: string,
  find: (query: string) => Promise<IspResult>,
): Promise<IspTypedMove | null> {
  const { action, lang } = pending;
  // Only a step that has no customer yet. "New user" takes a new name, and
  // "find" searches by itself; neither a value nor a password gets this far.
  if (pending.value || pending.stage === "await_confirm" || ["newuser", "find", "remindon"].includes(action)) return null;
  const query = text.replace(/\s+/g, " ").trim();
  const length = [...query].length;
  if (length < 2 || length > 80 || parseIspAnswer(query)) return null;
  const found = await find(query);
  // PI cannot be searched: what was typed goes on as it did before.
  if ("reason" in found) return null;
  return matched(action, query, found, lang, (username) => ({ input: { type: "tap", tap: { type: "do", action, username, lang } } }));
}

/** Several fit what was typed: tap the one meant, and the command goes on with it. */
export function ispMatchesMessage(
  action: IspAction | null,
  matches: readonly { username: string; name?: string; days?: number }[],
  lang: IspLang,
  detail = "",
): Tappable {
  const ar = lang === "ar";
  const rows = matches.slice(0, 10).map((c) => ({
    id: action ? ispDoId(action, lang, c.username) : ispCustomerId(c.username, lang),
    title: [...c.username].slice(0, 24).join(""),
    description: [...[c.days === undefined ? "" : ispDayLabel(c.days, lang), c.name ?? ""].filter(Boolean).join(" · ")].slice(0, 72).join(""),
  }));
  const head = detail.split("\n")[0] || (ar ? "في أكتر من زبون:" : "More than one customer:");
  const label = action ? ispActionLabel(action, lang) : ar ? "بطاقة الزبون" : "Customer card";
  const body = `${label}\n${head}\n${ar ? "اختار الزبون." : "Pick the customer."}`;
  const button = ar ? "الزباين" : "Customers";
  return {
    interactive: { type: "list", header: { type: "text", text: button }, body: { text: body }, action: { button, sections: [{ title: button, rows }] } },
    text: [body, ...rows.map((row, i) => `${i + 1}. ${row.title}`)].join("\n"),
  };
}

export function ispHelpText(lang: IspLang): string {
  const ar = lang === "ar";
  const line = (command: string, what: string) => `${what}: ${command}`;
  return [
    ar ? "*Shortcuts · الأوامر السريعة*" : "*Shortcuts*",
    ar ? "اكتب /isp وبعدها الأمر، ثم اسم المستخدم أو الاسم (أو جزء منو)." : "Type /isp, the command, then the username or name (or part of it).",
    "",
    line("/isp ankoun228", ar ? "بطاقة الزبون" : "Customer card"),
    line("/isp status ankoun228", ar ? "حالة" : "Status"),
    line("/isp ping ankoun228", ar ? "فحص" : "Ping"),
    line("/isp mac ankoun228", ar ? "تصفير الماك" : "Reset MAC"),
    line("/isp renew mohammad home", ar ? "تجديد" : "Renew"),
    line("/isp days ankoun228 5", ar ? "إضافة أيام" : "Add days"),
    line("/isp remind ankoun228", ar ? "تذكير" : "Reminder"),
    line("/isp off ankoun228", ar ? "إيقاف" : "Suspend"),
    line("/isp on ankoun228", ar ? "تفعيل" : "Activate"),
    line("/isp kick ankoun228", ar ? "فصل" : "Disconnect"),
    line("/isp pass ankoun228", ar ? "كلمة السر" : "Password"),
    line("/isp edit ankoun228", ar ? "تعديل" : "Edit"),
    line("/isp new ankoun300", ar ? "مستخدم جديد" : "New user"),
    ar ? "وكمان: plans، sessions، check، refill، addon، fup" : "Also: plans, sessions, check, refill, addon, fup",
    "",
    ar ? "*اللوائح*" : "*Lists*",
    "/isp summary, /isp expiring, /isp lapsed, /isp recent",
    "/isp online, /isp offline, /isp active, /isp expired, /isp suspended",
  ].join("\n");
}
