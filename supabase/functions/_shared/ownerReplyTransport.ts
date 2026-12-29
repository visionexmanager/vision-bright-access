// How an owner's reply leaves the building: the same senders and the same
// credentials the two webhooks reply with. Messages only, never publishing.

import { sendWhatsAppText } from "./whatsapp.ts";
import { sendMetaMessage, type MessagingFetch } from "./messaging/metaMessaging.ts";
import type { OwnerReplyDeps } from "./ownerReply.ts";

// deno-lint-ignore no-explicit-any
export function ownerReplyTransport(service: any): OwnerReplyDeps {
  return {
    sendWhatsApp: async (to, body) => {
      const token = Deno.env.get("WHATSAPP_TOKEN");
      const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
      if (!token || !phoneNumberId) return false;
      return await sendWhatsAppText({ phoneNumberId, token, to, body });
    },
    // The account's stored grant first, the channel's own token otherwise.
    sendMeta: async ({ channel, fromAccountId, toUserId, accountId, text }) => {
      const key = Deno.env.get("SOCIAL_TOKEN_ENCRYPTION_KEY");
      let token: string | undefined;
      if (key && accountId) {
        const { data: grant } = await service.rpc("resolve_social_account_token", {
          _account_id: accountId,
          _key: key,
        });
        if (grant?.ok === true && typeof grant.access_token === "string") token = grant.access_token;
      }
      token ??= Deno.env.get(channel === "instagram" ? "INSTAGRAM_ACCESS_TOKEN" : "FACEBOOK_PAGE_ACCESS_TOKEN");
      if (!token) return false;
      const sent = await sendMetaMessage({
        channel, fromAccountId, toUserId, text, token,
        fetchImpl: fetch as unknown as MessagingFetch,
      });
      return sent.ok;
    },
  };
}
