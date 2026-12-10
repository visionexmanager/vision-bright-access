// The owner's own daily note: every subscriber whose internet ends today.
//
// Sent once a day, from nine in the morning Beirut, as an ordinary message:
// the owner chose not to register a template with Meta, so it waits while
// WhatsApp's 24-hour window is closed and goes once they have written. It goes
// to the owner's number and nowhere else, and the answer to the caller says only
// whether it went.

import type { IspAccount, IspList } from "./whatsappIspReminder.ts";
import { inSendingHours, ispPhone, ispReminderDay } from "./whatsappIspReminder.ts";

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

export interface IspDigestRun {
  sent: "text" | "none";
  reason?: "night" | "already" | "no_list" | "nobody" | "no_owner" | "closed" | "refused";
}

export async function runIspDigest(deps: {
  /** False when today's note was already taken care of. */
  claim: (today: string) => Promise<boolean>;
  release: (today: string) => Promise<void>;
  fetchDue: () => Promise<IspList | null>;
  owner: () => Promise<{ to: string; windowOpen: boolean } | null>;
  sendText: (to: string, body: string) => Promise<boolean>;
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
    if (!owner.windowOpen) return { sent: "none", reason: "closed" };
    if (!(await deps.sendText(owner.to, ispDigestText(rows, today)).catch(() => false))) {
      return { sent: "none", reason: "refused" };
    }
    keep = true;
    return { sent: "text" };
  } finally {
    // Anything that did not go out is tried again on the next call.
    if (!keep) await deps.release(today);
  }
}
