// What runs after the owner confirms a step on the ISP desk.
//
// Only "status" is connected, and it only reads. The question goes to the media
// processor's `/isp/status`, which hands it to the ISP bridge on the same server;
// the PI login never leaves that server. Every other action answers
// "unsupported": nothing on this path can change a subscriber.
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
}

export interface IspBridgeAnswer {
  ok: boolean;
  reason?: string;
  /** How many subscribers matched; details come only when exactly one did. */
  found?: number;
  subscriber?: IspSubscriber;
}

const STATUS: Record<IspSubscriber["status"], Record<IspLang, string>> = {
  ACTIVE: { ar: "شغّال", en: "Active" },
  SUSPENDED: { ar: "موقوف", en: "Suspended" },
  EXPIRED: { ar: "منتهي", en: "Expired" },
  TERMINATED: { ar: "ملغى", en: "Terminated" },
  UNKNOWN: { ar: "غير معروفة", en: "Unknown" },
};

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
  ];
  return lines.filter(Boolean).join("\n");
}

export function ispExecutor(
  lang: IspLang,
  deps: { read?: EnvReader; fetchImpl?: typeof fetch } = {},
): IspExecutor {
  const read = deps.read ?? ((name: string) => Deno.env.get(name));
  return async (request) => {
    if (request.action !== "status") return { ok: false, reason: "unsupported" };
    const processor = processorConfig(read);
    const token = (read("ISP_BRIDGE_TOKEN") ?? "").trim();
    if (!processor || !token) return { ok: false, reason: "not_connected" };
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await (deps.fetchImpl ?? fetch)(`${processor.url}/isp/status`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${processor.token}`,
          "x-isp-token": token,
        },
        body: JSON.stringify({ kind: request.kind, value: request.value }),
        signal: controller.signal,
      });
      const answer = (await response.json()) as IspBridgeAnswer;
      if (!response.ok || answer.ok !== true) {
        return { ok: false, reason: answer.reason === "not_configured" ? "not_connected" : "failed" };
      }
      return { ok: true, detail: ispStatusDetail(answer, lang) };
    } catch {
      return { ok: false, reason: "failed" };
    } finally {
      clearTimeout(deadline);
    }
  };
}
