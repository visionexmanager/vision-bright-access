// The owner's own daily note: every subscriber whose internet ends today.
//
// Sent once a day, from nine in the morning Beirut. Inside WhatsApp's 24-hour
// window it is the full list with phone numbers; outside it, an approved
// template with the names. It goes to the owner's number and nowhere else, and
// the answer to the caller says only whether it went.

import type { IspAccount, IspList } from "./whatsappIspReminder.ts";
import { inSendingHours, ispPhone, ispReminderDay } from "./whatsappIspReminder.ts";

export const ISP_DIGEST_TEMPLATE = {
  name: "isp_expiring_today",
  category: "UTILITY" as const,
  translations: {
    ar: {
      body: [
        "تقرير Ankoun Net اليومي.",
        "عدد الاشتراكات التي تنتهي اليوم: {{1}}.",
        "الأسماء: {{2}}.",
        "لعرض خيارات الإدارة أرسلوا /isp في هذه المحادثة.",
      ].join("\n"),
      example: ["2", "علي (ali120)، سمير (samir4)"],
    },
  },
};

/** A template's whole text is capped at 1024 characters by Meta. */
const NAMES_ROOM = 750;
const TEXT_ROOM = 3800;

const beirutDate = (now: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" }).format(now);

/** As many items as fit, then how many were left out. */
function fit(items: string[], room: number, joiner: string): string {
  const kept: string[] = [];
  let used = 0;
  for (const item of items) {
    if (used + item.length + joiner.length > room) break;
    kept.push(item);
    used += item.length + joiner.length;
  }
  const left = items.length - kept.length;
  return left ? `${kept.join(joiner)}${joiner}و ${left} غيرهم` : kept.join(joiner);
}

export function ispDigestText(rows: IspAccount[], today: string): string {
  const lines = rows.map((row, i) => {
    const phone = ispPhone(row.phone);
    return `${i + 1}. ${row.name || row.username}\n${row.username}، ${phone ? `+${phone}` : "بلا رقم"}`;
  });
  return [
    `بيخلص اشتراكهم اليوم، ${ispReminderDay(today)}: ${rows.length}`,
    "",
    fit(lines, TEXT_ROOM, "\n"),
    "",
    "للتجديد اكتب /isp renew وبعدها اسم المستخدم.",
  ].join("\n");
}

export const ispDigestVariables = (rows: IspAccount[]): string[] => [
  String(rows.length),
  fit(rows.map((row) => (row.name ? `${row.name} (${row.username})` : row.username)), NAMES_ROOM, "، "),
];

export interface IspDigestRun {
  sent: "text" | "template" | "none";
  reason?: "night" | "already" | "no_list" | "nobody" | "no_owner" | "refused";
}

export async function runIspDigest(deps: {
  /** False when today's note was already taken care of. */
  claim: (today: string) => Promise<boolean>;
  release: (today: string) => Promise<void>;
  fetchDue: () => Promise<IspList | null>;
  owner: () => Promise<{ to: string; windowOpen: boolean } | null>;
  sendText: (to: string, body: string) => Promise<boolean>;
  sendTemplate: (to: string, name: string, variables: string[]) => Promise<boolean>;
  now?: Date;
}): Promise<IspDigestRun> {
  const now = deps.now ?? new Date();
  if (!inSendingHours(now)) return { sent: "none", reason: "night" };
  const today = beirutDate(now);
  if (!(await deps.claim(today))) return { sent: "none", reason: "already" };
  let keep = false;
  try {
    const list = await deps.fetchDue();
    if (!list) return { sent: "none", reason: "no_list" };
    const rows = list.accounts
      .filter((row) => row.expires === today)
      .sort((a, b) => (a.name || a.username).localeCompare(b.name || b.username, "ar"));
    if (!rows.length) {
      keep = true;
      return { sent: "none", reason: "nobody" };
    }
    const owner = await deps.owner();
    if (!owner) return { sent: "none", reason: "no_owner" };
    if (owner.windowOpen && (await deps.sendText(owner.to, ispDigestText(rows, today)).catch(() => false))) {
      keep = true;
      return { sent: "text" };
    }
    if (await deps.sendTemplate(owner.to, ISP_DIGEST_TEMPLATE.name, ispDigestVariables(rows)).catch(() => false)) {
      keep = true;
      return { sent: "template" };
    }
    return { sent: "none", reason: "refused" };
  } finally {
    // Anything that did not go out is tried again on the next call.
    if (!keep) await deps.release(today);
  }
}
