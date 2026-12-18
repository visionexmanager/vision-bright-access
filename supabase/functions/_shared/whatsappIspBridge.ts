// What runs after the owner confirms a step on the ISP desk.
//
// "status", "ping", "summary", "expiring", "plans", "sessions" and the renewal
// check change nothing. "resetmac" and "disconnect" change one subscriber, by exact
// username. "renew" and "resetfup" are charged for: they are quoted first, and sent
// only after the owner confirms the quote. The request goes to the media processor's `/isp/...`, which hands it to
// the ISP bridge on the same server; the PI login never leaves that server.
// Every other action answers "unsupported" without touching the network.
//
// The name asked about and the answer are never logged.

import { processorConfig } from "./whatsappProcessor.ts";
import type { IspList } from "./whatsappIspReminder.ts";
import { ISP_CATEGORIES, ISP_EDIT_LABEL, ispDayLabel, type IspCategory, type IspCounts, type IspExecutor, type IspLang, type IspResult } from "./whatsappIspOwner.ts";

type EnvReader = (name: string) => string | undefined;

const TIMEOUT_MS = 30_000;

export interface IspSubscriber {
  username: string;
  name?: string;
  status: "ACTIVE" | "SUSPENDED" | "EXPIRED" | "TERMINATED" | "UNKNOWN";
  package?: string;
  expires?: string;
  online?: boolean;
  daysLeft?: number;
  lastSeen?: string;
  ip?: string;
  usedGb?: number;
  totalGb?: number;
  balance?: number;
}

export interface IspBridgeAnswer {
  ok: boolean;
  reason?: string;
  /** How many subscribers matched; details come only when exactly one did. */
  found?: number;
  subscriber?: IspSubscriber;
  /** Those who lapsed, a search's matches, and the password asked for. */
  lapsed?: { username: string; name?: string; days: number }[];
  lapsedTotal?: number;
  matches?: { username: string; name?: string }[];
  password?: string;
  /** An edit: which detail, and what it was and becomes (never the password). */
  field?: string;
  before?: string;
  after?: string;
  /** One subscriber's username and name, as PI spells them. */
  username?: string;
  name?: string;
  /** Ping: what PI answered, line by line. */
  lines?: string[];
  /** The whole-list answer. */
  total?: number;
  online?: number;
  offline?: number;
  active?: number;
  expired?: number;
  suspended?: number;
  cancelled?: number;
  expiringTotal?: number;
  expiring?: { username: string; name?: string; days: number }[];
  partial?: boolean;
  money?: number;
  currency?: string;
  /** A charged change: its price is `total`, with the plan, the balance and PI's refusal. */
  plan?: string;
  balance?: number;
  message?: string;
  plans?: { name: string; price?: string }[];
  /** The plans that can be chosen, and whether choosing one renews or only changes the speed. */
  mode?: "r" | "c" | "n" | "f" | "a";
  /** Adding days: how many, and when the account ends (now on a quote, after on a charge). */
  days?: number;
  expires?: string;
  phone?: string;
  address?: string;
  speeds?: { id: number; name: string; price?: string }[];
  /** One page of a summary group. */
  category?: IspCategory;
  page?: number;
  pages?: number;
  customers?: { username: string; name?: string; days?: number }[];
  sessions?: { start: string; duration?: string; total?: string }[];
}

/** At most two decimals, with no trailing zeros for a screen reader to spell out. */
const amount = (n: number): string => String(Math.round(n * 100) / 100);
/** Dollars as the owner writes them, «30$»; another currency keeps its code. */
const sum = (n: number, currency?: string): string =>
  !currency ? amount(n) : /^(usd|\$)$/i.test(currency) ? `${amount(n)}$` : `${amount(n)} ${currency}`;

const STATUS: Record<IspSubscriber["status"], Record<IspLang, string>> = {
  ACTIVE: { ar: "Active · شغّال", en: "Active" },
  SUSPENDED: { ar: "Suspended · موقوف", en: "Suspended" },
  EXPIRED: { ar: "Expired · منتهي", en: "Expired" },
  TERMINATED: { ar: "Cancelled · ملغى", en: "Terminated" },
  UNKNOWN: { ar: "غير معروفة", en: "Unknown" },
};

// A total of zero is how a plan without a quota comes back, so only the use is said.
function usageLine(s: IspSubscriber, lang: IspLang): string {
  if (s.usedGb === undefined) return "";
  const ar = lang === "ar";
  const of = s.totalGb ? ` ${ar ? "من" : "of"} ${amount(s.totalGb)}` : "";
  return `${ar ? "الاستهلاك" : "Usage"}: ${amount(s.usedGb)}${of} GB`;
}

/** Who an answer is about: the two things the panel shows, each under its own label. */
function whoLines(who: { username?: string; name?: string }, lang: IspLang): string[] {
  const ar = lang === "ar";
  return [
    `${ar ? "اسم المستخدم" : "Username"}: ${who.username}`,
    ...(who.name ? [`${ar ? "الاسم" : "Name"}: ${who.name}`] : []),
  ];
}

export function ispStatusDetail(answer: IspBridgeAnswer, lang: IspLang): string {
  const ar = lang === "ar";
  const s = answer.subscriber;
  if (!s) {
    if (!answer.found) return ar ? "ما في مشترك بهالاسم." : "No subscriber matches that.";
    return ar
      ? `في ${answer.found} مشتركين بهالاسم. جرّب باسم المستخدم.`
      : `${answer.found} subscribers match. Try the username.`;
  }
  const lines = [
    ...whoLines(s, lang),
    `${ar ? "الحالة" : "Status"}: ${(STATUS[s.status] ?? STATUS.UNKNOWN)[lang]}`,
    s.online === undefined ? "" : `${ar ? "الاتصال" : "Online now"}: ${s.online ? (ar ? "Online · متصل" : "Yes") : (ar ? "Offline · مش متصل" : "No")}`,
    s.package ? `${ar ? "الباقة" : "Plan"}: ${s.package}` : "",
    s.expires ? `${ar ? "بتنتهي" : "Expires"}: ${s.expires}` : "",
    s.daysLeft === undefined ? "" : `${ar ? "الأيام الباقية" : "Days left"}: ${s.daysLeft}`,
    s.lastSeen ? `${ar ? "آخر ظهور" : "Last seen"}: ${s.lastSeen}` : "",
    s.ip ? `IP: ${s.ip}` : "",
    usageLine(s, lang),
    s.balance === undefined ? "" : `${ar ? "رصيد الزبون بـ PI" : "Customer balance in PI"}: ${amount(s.balance)}`,
  ];
  return lines.filter(Boolean).join("\n");
}

const partialNote = (answer: IspBridgeAnswer, lang: IspLang): string =>
  answer.partial ? (lang === "ar" ? "تنبيه: PI ما رجّع كل القائمة، فالعدد ناقص." : "Warning: PI did not return the whole list, so this is short.") : "";

/** `showMoney` false: the owner's own balance is left out, for staff. */
export function ispSummaryDetail(answer: IspBridgeAnswer, lang: IspLang, showMoney = true): string {
  const ar = lang === "ar";
  return [
    `${ar ? "Total · كل المشتركين" : "All subscribers"}: ${answer.total}`,
    answer.online === undefined ? "" : `${ar ? "Online · متصلين" : "Online now"}: ${answer.online}`,
    answer.offline === undefined ? "" : `${ar ? "Offline · مش متصلين" : "Offline"}: ${answer.offline}`,
    `${ar ? "Active · شغّالين" : "Active"}: ${answer.active}`,
    `${ar ? "Expired · منتهيين" : "Expired"}: ${answer.expired}`,
    `${ar ? "Suspended · موقوفين" : "Suspended"}: ${answer.suspended}`,
    `${ar ? "Cancelled · ملغيين" : "Cancelled"}: ${answer.cancelled}`,
    `${ar ? "بيخلصوا خلال 3 أيام" : "Expiring within 3 days"}: ${answer.expiringTotal}`,
    !showMoney || answer.money === undefined ? "" : `${ar ? "رصيدك" : "Your balance"}: ${sum(answer.money, answer.currency)}`,
    partialNote(answer, lang),
  ].filter(Boolean).join("\n");
}

const DAY: Record<IspLang, string[]> = {
  ar: ["اليوم", "بكرا", "بعد يومين", "بعد 3 أيام"],
  en: ["Today", "Tomorrow", "In 2 days", "In 3 days"],
};

/** One heading per day and one subscriber per line, so a screen reader reads it in order. */
export function ispExpiringDetail(answer: IspBridgeAnswer, lang: IspLang): string {
  const ar = lang === "ar";
  const list = answer.expiring ?? [];
  if (!list.length) return [ar ? "ما حدا بيخلص خلال 3 أيام." : "Nobody expires within 3 days.", partialNote(answer, lang)].filter(Boolean).join("\n");
  const lines: string[] = [];
  DAY[lang].forEach((label, days) => {
    const due = list.filter((s) => s.days === days);
    if (!due.length) return;
    lines.push(`*${label}*`, ...due.map((s) => (s.name ? `${s.username} - ${s.name}` : s.username)));
  });
  const rest = (answer.expiringTotal ?? list.length) - list.length;
  if (rest > 0) lines.push(ar ? `وفي كمان ${rest}.` : `And ${rest} more.`);
  return [...lines, partialNote(answer, lang)].filter(Boolean).join("\n");
}

/** Those who lapsed: one heading per number of days, most recent first. */
export function ispLapsedDetail(answer: IspBridgeAnswer, lang: IspLang): string {
  const ar = lang === "ar";
  const list = answer.lapsed ?? [];
  if (!list.length) return [ar ? "ما في حدا خلص اشتراكه بآخر 90 يوم." : "Nobody lapsed in the last 90 days.", partialNote(answer, lang)].filter(Boolean).join("\n");
  const lines: string[] = [];
  let last: number | null = null;
  for (const s of list) {
    if (s.days !== last) lines.push(`*${ispDayLabel(s.days, lang)}*`);
    last = s.days;
    lines.push(s.name ? `${s.username} - ${s.name}` : s.username);
  }
  const rest = (answer.lapsedTotal ?? list.length) - list.length;
  if (rest > 0) lines.push(ar ? `وفي كمان ${rest}.` : `And ${rest} more.`);
  return [...lines, partialNote(answer, lang)].filter(Boolean).join("\n");
}

/** Says beside a name that a reminder was already prepared. It cannot say it was sent. */
function ispMarkNoticed(answer: IspBridgeAnswer, noticed: ReadonlySet<string> | undefined, lang: IspLang): IspBridgeAnswer {
  if (!noticed?.size) return answer;
  const note = lang === "ar" ? "(جهّزتلو تذكير)" : "(reminder prepared)";
  const mark = <A extends { username: string; name?: string }>(list: A[] | undefined) =>
    list?.map((c) => (noticed.has(c.username) ? { ...c, name: c.name ? `${c.name} ${note}` : note } : c));
  return { ...answer, expiring: mark(answer.expiring), lapsed: mark(answer.lapsed) };
}

/** The summary's numbers by group, for the list that opens each. */
function ispCountsOf(answer: IspBridgeAnswer): IspCounts {
  const given: IspCounts = {
    online: answer.online,
    offline: answer.offline,
    active: answer.active,
    expired: answer.expired,
    suspended: answer.suspended,
    cancelled: answer.cancelled,
    expiring: answer.expiringTotal,
  };
  return Object.fromEntries(Object.entries(given).filter(([, n]) => typeof n === "number"));
}

/** A search by name: how many, and the first few to pick from. */
export function ispFindResult(answer: IspBridgeAnswer, lang: IspLang): IspResult {
  const ar = lang === "ar";
  const found = answer.found ?? 0;
  const matches = answer.matches ?? [];
  if (!found || !matches.length) return { ok: true, detail: ar ? "ما لقيت زبون بهالاسم." : "No customer has that name." };
  const head = found > matches.length ? (ar ? `لقيت ${found}، هي أول ${matches.length}:` : `${found} found, the first ${matches.length}:`) : ar ? `لقيت ${found}:` : `${found} found:`;
  return {
    ok: true,
    detail: [head, ...matches.map((m) => (m.name ? `${m.username} - ${m.name}` : m.username))].join("\n"),
    customers: matches,
  };
}

export function ispPingDetail(answer: IspBridgeAnswer, lang: IspLang): string {
  // Nobody, or more than one: the same words as a status question.
  if (answer.found !== 1) return ispStatusDetail({ ok: true, found: answer.found }, lang);
  const ar = lang === "ar";
  // PI puts its whole reply under "ping": a label that would be read out on every line.
  const lines = answer.lines?.length ? answer.lines.map((line) => line.replace(/^ping: /, "")) : [ar ? "PI ما رجّع تفاصيل." : "PI returned no details."];
  return [...whoLines(answer, lang), ...lines].join("\n");
}

export function ispPlansDetail(answer: IspBridgeAnswer, lang: IspLang): string {
  const ar = lang === "ar";
  const plans = answer.plans ?? [];
  const lines = plans.length
    ? plans.map((p) => (p.price ? `${p.name}: ${p.price}` : p.name))
    : [ar ? "PI ما رجّع باقات." : "PI returned no plans."];
  return [...whoLines(answer, lang), ...lines].join("\n");
}

export function ispSessionsDetail(answer: IspBridgeAnswer, lang: IspLang): string {
  const ar = lang === "ar";
  const lines = (answer.sessions ?? []).map((s) =>
    [
      s.start,
      s.duration ? `${ar ? "المدة" : "duration"} ${s.duration}` : "",
      s.total ? `${ar ? "الاستهلاك" : "usage"} ${s.total}` : "",
    ].filter(Boolean).join(ar ? "، " : ", "),
  );
  if (!lines.length) lines.push(ar ? "ما في جلسات." : "No sessions.");
  return [...whoLines(answer, lang), ...lines].join("\n");
}

/** An edit: what it would change, or what it changed. The password is never in it. */
export function ispEditDetail(answer: IspBridgeAnswer, lang: IspLang, quote: boolean): string {
  const ar = lang === "ar";
  const label = (ISP_EDIT_LABEL as Record<string, Record<IspLang, string> | undefined>)[answer.field ?? ""]?.[lang] ?? (answer.field ?? "");
  const empty = ar ? "فاضي" : "empty";
  const lines = [...whoLines(answer, lang)];
  if (answer.field === "password") {
    lines.push(quote ? (ar ? "كلمة السر رح تتغيّر (ما بتنعرض)." : "The password will change (it is not shown).") : ar ? "تغيّرت كلمة السر." : "The password was changed.");
  } else if (quote) {
    lines.push(`${label}: ${answer.before || empty}`, `${ar ? "بيصير" : "Becomes"}: ${answer.after || empty}`);
  } else {
    lines.push(`${ar ? "انحفظ" : "Saved"}. ${label}: ${answer.after || empty}`);
  }
  return lines.join("\n");
}

/** What a charged change costs, or cost: one fact per line. `charged`: the balance is what is left. */
export function ispPriceDetail(answer: IspBridgeAnswer, lang: IspLang, action = "", charged = false): string {
  const ar = lang === "ar";
  const total = answer.total ?? 0;
  return [
    ...whoLines(answer, lang),
    answer.phone ? `${ar ? "التلفون" : "Phone"}: ${answer.phone}` : "",
    answer.address ? `${ar ? "العنوان" : "Address"}: ${answer.address}` : "",
    answer.plan
      ? `${action === "refill" ? (ar ? "الكمية" : "Quota") : action === "addon" ? (ar ? "الإضافة" : "Add-on") : ar ? "الباقة" : "Plan"}: ${answer.plan}`
      : "",
    answer.days ? `${ar ? "الأيام المضافة" : "Days added"}: ${answer.days}` : "",
    answer.expires ? `${ar ? "بتنتهي" : "Ends"}: ${answer.expires}` : "",
    total < 0
      ? `${ar ? "بيرجع لرصيدك" : "Back to your balance"}: ${sum(-total, answer.currency)}`
      : `${ar ? "السعر" : "Price"}: ${sum(total, answer.currency)}`,
    answer.balance === undefined
      ? ""
      : `${charged ? (ar ? "الرصيد الباقي" : "Balance left") : ar ? "رصيدك هلق" : "Your balance now"}: ${sum(answer.balance, answer.currency)}`,
  ].filter(Boolean).join("\n");
}

/** Reasons given before anything could have been sent to PI to be charged. */
const NOTHING_SENT = new Set(["pi_failed", "unavailable", "unauthorised", "bad_json", "bad_request", "bad_kind", "bad_value", "body_too_large", "not_configured"]);

/** Why a charged change, or its price, did not come back. Nothing was sent except for "unsure". */
const EDIT_NOTES: Record<string, Record<IspLang, string>> = {
  unchanged: { ar: "هيدي هي القيمة الحالية، ما في شي يتغيّر.", en: "That is already the value; nothing to change." },
  bad_value: { ar: "هالقيمة مش مقبولة لهالحقل.", en: "That value is not accepted for this detail." },
  unsupported_shape: { ar: "ما قدرت أبني الطلب بشكل آمن من سجل الزبون، فما انبعت شي.", en: "I could not build the save safely from the customer's record, so nothing was sent." },
};

function pricedFailure(answer: IspBridgeAnswer, charging: boolean, lang: IspLang = "ar"): IspResult {
  const note = EDIT_NOTES[answer.reason ?? ""];
  if (note) return { ok: false, reason: "refused", detail: note[lang] };
  if (answer.reason === "pi_refused") return { ok: false, reason: "refused", detail: answer.message };
  if (answer.reason === "already") return { ok: false, reason: "already" };
  if (answer.reason === "taken") return { ok: false, reason: "taken" };
  if (["no_price", "bad_service", "bad_days", "bad_user"].includes(answer.reason ?? "")) return { ok: false, reason: "refused" };
  if (answer.reason === "quote_expired" || answer.reason === "price_changed" || answer.reason === "record_changed") return { ok: false, reason: "stale" };
  // A processor that lost the bridge ("unreachable", "bridge_500") cannot say what happened.
  if (answer.reason === "unsure" || (charging && !NOTHING_SENT.has(answer.reason ?? ""))) return { ok: false, reason: "unsure" };
  return { ok: false, reason: answer.reason === "not_configured" ? "not_connected" : "failed" };
}

/** The changes this desk can make, and what to tell the owner after PI takes each. */
const AFTER_CHANGE: Record<string, Record<IspLang, string>> = {
  resetmac: { ar: "تصفّر الماك. خلّي الزبون يطفي الراوتر ويشغّله.", en: "The MAC is reset. Have the customer restart the router." },
  disconnect: { ar: "انفصلت الجلسة، والراوتر بيرجع يتصل لحاله.", en: "The session is dropped; the router reconnects on its own." },
};

function changeDetail(action: string, answer: IspBridgeAnswer, lang: IspLang): string {
  return [...whoLines(answer, lang), AFTER_CHANGE[action][lang]].join("\n");
}

/** Who is due a reminder today and every account's end date, or null when PI could not be read. */
export async function ispDue(deps: { read?: EnvReader; fetchImpl?: typeof fetch } = {}): Promise<IspList | null> {
  const read = deps.read ?? ((name: string) => Deno.env.get(name));
  const processor = processorConfig(read);
  const token = (read("ISP_BRIDGE_TOKEN") ?? "").trim();
  if (!processor || !token) return null;
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await (deps.fetchImpl ?? fetch)(`${processor.url}/isp/due`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${processor.token}`, "x-isp-token": token },
      body: "{}",
      signal: controller.signal,
    });
    const answer = (await response.json()) as { ok?: boolean } & Partial<IspList>;
    if (!response.ok || answer.ok !== true || !Array.isArray(answer.due)) return null;
    return { due: answer.due, accounts: Array.isArray(answer.accounts) ? answer.accounts : [] };
  } catch {
    return null;
  } finally {
    clearTimeout(deadline);
  }
}

export function ispExecutor(
  lang: IspLang,
  deps: { read?: EnvReader; fetchImpl?: typeof fetch; /** Staff do not see the owner's balance. */ hideMoney?: boolean } = {},
  /** Customers the owner already has a reminder for. */
  noticed?: ReadonlySet<string>,
): IspExecutor {
  const read = deps.read ?? ((name: string) => Deno.env.get(name));
  return async (request) => {
    const { action, kind } = request;
    const priced = ["renew", "resetfup", "changeservice", "adddays", "refill", "addon"].includes(action) && kind === "username";
    const switching = (action === "inactive" || action === "activate") && kind === "username";
    const editing = action === "edit" && kind === "username";
    // Once a charge or a switch has gone out, silence is not a failure: it may have happened.
    const creating = action === "newuser" && kind === "username";
    const charging = (priced || switching || creating || editing) && !request.quote && !request.speeds;
    const list = action === "summary" || action === "expiring" || action === "lapsed";
    const finding = action === "find" && kind === "name";
    const browsing = action === "category" && (ISP_CATEGORIES as readonly string[]).includes(request.value);
    const reads = list || finding || action === "status" || action === "ping";
    const change = Object.keys(AFTER_CHANGE).includes(action) && kind === "username";
    // Asked by exact username only.
    const one = (action === "renewcheck" || action === "plans" || action === "sessions" || action === "showpass") && kind === "username";
    if (!reads && !browsing && !change && !one && !priced && !switching && !creating && !editing) return { ok: false, reason: "unsupported" };
    // The renewal check is the renewal's quote, and nothing after it.
    const route = browsing
      ? "list"
      : action === "lapsed"
      ? "lapsed"
      : list
      ? "summary"
      : request.speeds
        ? creating ? "newuserplans" : "speeds"
        : action === "renewcheck"
          ? "renewquote"
          : (priced || switching || creating || editing) && request.quote
            ? `${action}quote`
            : action === "showpass"
              ? "password"
              : action;
    const processor = processorConfig(read);
    const token = (read("ISP_BRIDGE_TOKEN") ?? "").trim();
    if (!processor || !token) return { ok: false, reason: "not_connected" };
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await (deps.fetchImpl ?? fetch)(`${processor.url}/isp/${route}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${processor.token}`,
          "x-isp-token": token,
        },
        body: JSON.stringify(
          // The page of a group rides in the number a plan's choice uses.
          list ? {} : browsing ? { kind: "category", value: request.value, service: request.page ?? 1 } : { kind, value: request.value, service: request.service, days: request.days, name: request.name, password: request.password, phone: request.phone, address: request.address, field: request.field, text: request.text },
        ),
        signal: controller.signal,
      });
      const answer = (await response.json()) as IspBridgeAnswer;
      if (priced || switching || creating || editing || action === "renewcheck") {
        if (!response.ok) return { ok: false, reason: charging ? "unsure" : "failed" };
        if (answer.ok !== true) return pricedFailure(answer, charging, lang);
        if (answer.found !== 1 || !answer.username) return { ok: false, reason: "not_found" };
        // Choices instead of a price: asked for, or needed before there is one.
        if (answer.speeds) {
          if (!answer.speeds.length || !answer.mode) return { ok: false, reason: "no_speeds" };
          if (action !== "renewcheck") return { ok: true, speeds: { mode: answer.mode, list: answer.speeds } };
          const head = lang === "ar" ? "اشتراكه خالص ولازم تختار السرعة من «تجديد الاشتراك»." : "This account has expired: choose the speed under Renew.";
          return { ok: true, detail: [...whoLines(answer, lang), head, ...answer.speeds.map((p) => p.name)].join("\n") };
        }
        if (switching) {
          const off = action === "inactive";
          const done = lang === "ar" ? (off ? "الحساب صار موقوف." : "الحساب صار شغّال.") : off ? "The account is now suspended." : "The account is active again.";
          return { ok: true, detail: [...whoLines(answer, lang), ...(request.quote ? [] : [done])].join("\n") };
        }
        if (editing) return { ok: true, detail: ispEditDetail(answer, lang, request.quote === true) };
        if (creating && !request.quote) {
          const made = lang === "ar" ? "الحساب انعمل." : "The account was created.";
          const plan = answer.plan ? [`${lang === "ar" ? "الباقة" : "Plan"}: ${answer.plan}`] : [];
          return { ok: true, detail: [...whoLines(answer, lang), ...plan, made].join("\n") };
        }
        const quoted = ispPriceDetail(answer, lang, action, charging);
        if (action !== "renewcheck") return { ok: true, detail: quoted };
        return { ok: true, detail: `${lang === "ar" ? "ما تجدّد شي، هيدا فحص بس." : "Nothing was renewed; this is only a check."}\n${quoted}` };
      }
      if (!response.ok || answer.ok !== true) {
        return { ok: false, reason: answer.reason === "not_configured" ? "not_connected" : "failed" };
      }
      if (browsing) {
        const marked = ispMarkNoticed({ ok: true, expiring: answer.customers as IspBridgeAnswer["expiring"] }, noticed, lang);
        return {
          ok: true,
          listed: { category: request.value as IspCategory, total: answer.total ?? 0, page: answer.page ?? 1, pages: answer.pages ?? 1, customers: marked.expiring ?? [] },
        };
      }
      if (action === "summary") return { ok: true, detail: ispSummaryDetail(answer, lang, !deps.hideMoney), counts: ispCountsOf(answer) };
      if (action === "expiring" || action === "lapsed") {
        const marked = ispMarkNoticed(answer, noticed, lang);
        return action === "expiring"
          ? { ok: true, detail: ispExpiringDetail(marked, lang), customers: marked.expiring }
          : { ok: true, detail: ispLapsedDetail(marked, lang), customers: marked.lapsed };
      }
      if (action === "find") return ispFindResult(answer, lang);
      if (action === "ping") return { ok: true, detail: ispPingDetail(answer, lang) };
      if (action === "status") return { ok: true, detail: ispStatusDetail(answer, lang) };
      if (answer.found !== 1 || !answer.username) return { ok: false, reason: "not_found" };
      if (action === "plans") return { ok: true, detail: ispPlansDetail(answer, lang) };
      if (action === "sessions") return { ok: true, detail: ispSessionsDetail(answer, lang) };
      if (action === "showpass") return { ok: true, detail: [...whoLines(answer, lang), `${lang === "ar" ? "كلمة السر" : "Password"}: ${answer.password ?? ""}`].join("\n") };
      return { ok: true, detail: changeDetail(action, answer, lang) };
    } catch {
      return { ok: false, reason: charging ? "unsure" : "failed" };
    } finally {
      clearTimeout(deadline);
    }
  };
}
