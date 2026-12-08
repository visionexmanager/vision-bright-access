// What runs after the owner confirms a step on the ISP desk.
//
// "status", "ping", "summary", "expiring", "plans", "sessions" and the renewal
// check change nothing. "resetmac" and "disconnect" change one subscriber, by exact
// username. The request goes to the media processor's `/isp/...`, which hands it to
// the ISP bridge on the same server; the PI login never leaves that server.
// Every other action answers "unsupported" without touching the network;
// "resetfup" among them, because PI charges for it and the desk shows no price yet.
//
// The name asked about and the answer are never logged.

import { processorConfig } from "./whatsappProcessor.ts";
import type { IspExecutor, IspLang } from "./whatsappIspOwner.ts";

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
  /** A change: PI's spelling of the username it was sent for. */
  username?: string;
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
  plans?: { name: string; price?: string }[];
  sessions?: { start: string; duration?: string; total?: string }[];
}

/** At most two decimals, with no trailing zeros for a screen reader to spell out. */
const amount = (n: number): string => String(Math.round(n * 100) / 100);

const STATUS: Record<IspSubscriber["status"], Record<IspLang, string>> = {
  ACTIVE: { ar: "شغّال", en: "Active" },
  SUSPENDED: { ar: "موقوف", en: "Suspended" },
  EXPIRED: { ar: "منتهي", en: "Expired" },
  TERMINATED: { ar: "ملغى", en: "Terminated" },
  UNKNOWN: { ar: "غير معروفة", en: "Unknown" },
};

// A total of zero is how a plan without a quota comes back, so only the use is said.
function usageLine(s: IspSubscriber, lang: IspLang): string {
  if (s.usedGb === undefined) return "";
  const ar = lang === "ar";
  const of = s.totalGb ? ` ${ar ? "من" : "of"} ${amount(s.totalGb)}` : "";
  return `${ar ? "الاستهلاك" : "Usage"}: ${amount(s.usedGb)}${of} GB`;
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
    `${ar ? "المستخدم" : "Username"}: ${s.username}`,
    s.name ? `${ar ? "الاسم" : "Name"}: ${s.name}` : "",
    `${ar ? "الحالة" : "Status"}: ${(STATUS[s.status] ?? STATUS.UNKNOWN)[lang]}`,
    s.online === undefined ? "" : `${ar ? "متصل هلق" : "Online now"}: ${s.online ? (ar ? "أي" : "Yes") : (ar ? "لأ" : "No")}`,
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

export function ispSummaryDetail(answer: IspBridgeAnswer, lang: IspLang): string {
  const ar = lang === "ar";
  return [
    `${ar ? "كل المشتركين" : "All subscribers"}: ${answer.total}`,
    answer.online === undefined ? "" : `${ar ? "متصلين هلق" : "Online now"}: ${answer.online}`,
    answer.offline === undefined ? "" : `${ar ? "مش متصلين" : "Offline"}: ${answer.offline}`,
    `${ar ? "شغّالين" : "Active"}: ${answer.active}`,
    `${ar ? "منتهيين" : "Expired"}: ${answer.expired}`,
    `${ar ? "موقوفين" : "Suspended"}: ${answer.suspended}`,
    `${ar ? "ملغيين" : "Cancelled"}: ${answer.cancelled}`,
    `${ar ? "بيخلصوا خلال 3 أيام" : "Expiring within 3 days"}: ${answer.expiringTotal}`,
    answer.money === undefined ? "" : `${ar ? "رصيدك" : "Your balance"}: ${amount(answer.money)}${answer.currency ? ` ${answer.currency}` : ""}`,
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

export function ispPingDetail(answer: IspBridgeAnswer, lang: IspLang): string {
  // Nobody, or more than one: the same words as a status question.
  if (answer.found !== 1) return ispStatusDetail({ ok: true, found: answer.found }, lang);
  const ar = lang === "ar";
  // PI puts its whole reply under "ping": a label that would be read out on every line.
  const lines = answer.lines?.length ? answer.lines.map((line) => line.replace(/^ping: /, "")) : [ar ? "PI ما رجّع تفاصيل." : "PI returned no details."];
  return [`${ar ? "المستخدم" : "Username"}: ${answer.username}`, ...lines].join("\n");
}

export function ispPlansDetail(answer: IspBridgeAnswer, lang: IspLang): string {
  const ar = lang === "ar";
  const plans = answer.plans ?? [];
  const lines = plans.length
    ? plans.map((p) => (p.price ? `${p.name}: ${p.price}` : p.name))
    : [ar ? "PI ما رجّع باقات." : "PI returned no plans."];
  return [`${ar ? "المستخدم" : "Username"}: ${answer.username}`, ...lines].join("\n");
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
  return [`${ar ? "المستخدم" : "Username"}: ${answer.username}`, ...lines].join("\n");
}

/** The first line says nothing was renewed: the desk's heading reads "done". */
export function ispRenewCheckDetail(answer: IspBridgeAnswer, lang: IspLang): string {
  const ar = lang === "ar";
  const lines = answer.lines?.length ? answer.lines : [ar ? "PI ما رجّع تفاصيل." : "PI returned no details."];
  return [
    ar ? "ما تجدّد شي، هيدا فحص بس." : "Nothing was renewed; this is only a check.",
    `${ar ? "المستخدم" : "Username"}: ${answer.username}`,
    ...lines,
  ].join("\n");
}

/** The changes this desk can make, and what to tell the owner after PI takes each. */
const AFTER_CHANGE: Record<string, Record<IspLang, string>> = {
  resetmac: { ar: "خلّي الزبون يطفي الراوتر ويشغّله.", en: "Have the customer restart the router." },
  disconnect: { ar: "الراوتر بيرجع يتصل لحاله.", en: "The router reconnects on its own." },
};

function changeDetail(action: string, username: string, lang: IspLang): string {
  const head = lang === "ar" ? `المستخدم: ${username}\nPI قبل الطلب.` : `Username: ${username}\nPI accepted the request.`;
  return `${head} ${AFTER_CHANGE[action][lang]}`;
}

export function ispExecutor(
  lang: IspLang,
  deps: { read?: EnvReader; fetchImpl?: typeof fetch } = {},
): IspExecutor {
  const read = deps.read ?? ((name: string) => Deno.env.get(name));
  return async (request) => {
    const { action, kind } = request;
    const list = action === "summary" || action === "expiring";
    const reads = list || action === "status" || action === "ping";
    const change = Object.keys(AFTER_CHANGE).includes(action) && kind === "username";
    // Asked by exact username only.
    const one = (action === "renewcheck" || action === "plans" || action === "sessions") && kind === "username";
    if (!reads && !change && !one) return { ok: false, reason: "unsupported" };
    const processor = processorConfig(read);
    const token = (read("ISP_BRIDGE_TOKEN") ?? "").trim();
    if (!processor || !token) return { ok: false, reason: "not_connected" };
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await (deps.fetchImpl ?? fetch)(`${processor.url}/isp/${list ? "summary" : action}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${processor.token}`,
          "x-isp-token": token,
        },
        body: JSON.stringify(list ? {} : { kind, value: request.value }),
        signal: controller.signal,
      });
      const answer = (await response.json()) as IspBridgeAnswer;
      if (!response.ok || answer.ok !== true) {
        return { ok: false, reason: answer.reason === "not_configured" ? "not_connected" : "failed" };
      }
      if (action === "summary") return { ok: true, detail: ispSummaryDetail(answer, lang) };
      if (action === "expiring") return { ok: true, detail: ispExpiringDetail(answer, lang) };
      if (action === "ping") return { ok: true, detail: ispPingDetail(answer, lang) };
      if (action === "status") return { ok: true, detail: ispStatusDetail(answer, lang) };
      if (answer.found !== 1 || !answer.username) return { ok: false, reason: "not_found" };
      if (action === "renewcheck") return { ok: true, detail: ispRenewCheckDetail(answer, lang) };
      if (action === "plans") return { ok: true, detail: ispPlansDetail(answer, lang) };
      if (action === "sessions") return { ok: true, detail: ispSessionsDetail(answer, lang) };
      return { ok: true, detail: changeDetail(action, answer.username, lang) };
    } catch {
      return { ok: false, reason: "failed" };
    } finally {
      clearTimeout(deadline);
    }
  };
}
