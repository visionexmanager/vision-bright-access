// The owner's daily note, wired to the database, PI and WhatsApp. Apart from
// whatsappIspDigest.ts so that the template script can read the wording alone.

import { sendWhatsAppTemplate, sendWhatsAppText } from "./whatsapp.ts";
import { ownerTarget } from "./ownerContentActions.ts";
import { ownerWindowOpen } from "./ownerContent.ts";
import { ispDue } from "./whatsappIspBridge.ts";
import { type IspDigestRun, runIspDigest } from "./whatsappIspDigest.ts";

// deno-lint-ignore no-explicit-any
export function sendIspDigest(db: any): Promise<IspDigestRun> {
  const token = Deno.env.get("WHATSAPP_TOKEN") ?? "";
  const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") ?? "";
  const claimed = (today: string) => ({ username: "owner", expires: today, stage: "digest" });
  return runIspDigest({
    claim: async (today) => !(await db.from("isp_reminder_sends").insert(claimed(today))).error,
    release: async (today) => {
      await db.from("isp_reminder_sends").delete().match(claimed(today));
    },
    fetchDue: ispDue,
    owner: async () => {
      // The owner asked for this one; the content-proposal switch is not its switch.
      const target = await ownerTarget(db, { evenIfProposalsOff: true });
      return target.ok ? { to: target.to, windowOpen: ownerWindowOpen(target.lastInboundAt) } : null;
    },
    sendText: (to, body) =>
      token && phoneNumberId ? sendWhatsAppText({ phoneNumberId, token, to, body }) : Promise.resolve(false),
    sendTemplate: (to, template, variables) =>
      token && phoneNumberId
        ? sendWhatsAppTemplate({ phoneNumberId, token, to, template, language: "ar", variables, attempts: 1 })
        : Promise.resolve(false),
  });
}
