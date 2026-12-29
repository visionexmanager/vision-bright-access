// The owner answering a customer from the Control Centre.
//
// Sends first and records only what the platform accepted, so the screen never
// shows the owner a message the customer did not get. A successful reply takes
// the conversation over: the assistant must not answer on top of a person.
//
// The recipient always comes from the stored conversation, never from the
// request, so this cannot be used to message an arbitrary number.

import { withinMessagingWindow } from "./messaging/types.ts";

export type InboxChannel = "whatsapp" | "messenger" | "instagram";

export const MAX_OWNER_REPLY = 4000;

export interface OwnerReplyDeps {
  sendWhatsApp: (to: string, body: string) => Promise<boolean>;
  sendMeta: (params: {
    channel: "messenger" | "instagram";
    fromAccountId: string;
    toUserId: string;
    accountId: string | null;
    text: string;
  }) => Promise<boolean>;
  now?: () => number;
}

export type OwnerReplyResult =
  | { ok: true; recorded: boolean }
  | { ok: false; reason: "invalid" | "not_found" | "window_closed" | "send_failed" };

// deno-lint-ignore no-explicit-any
type Db = any;

export async function sendOwnerReply(
  db: Db,
  deps: OwnerReplyDeps,
  input: { channel: unknown; conversationId: unknown; text: unknown },
): Promise<OwnerReplyResult> {
  const { channel, conversationId } = input;
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (
    (channel !== "whatsapp" && channel !== "messenger" && channel !== "instagram") ||
    typeof conversationId !== "string" || !conversationId ||
    !text || text.length > MAX_OWNER_REPLY
  ) {
    return { ok: false, reason: "invalid" };
  }

  const now = deps.now?.() ?? Date.now();
  const whatsapp = channel === "whatsapp";
  const conversations = whatsapp ? "whatsapp_conversations" : "meta_conversations";
  const messages = whatsapp ? "whatsapp_messages" : "meta_messages";

  const { data: conversation } = await db
    .from(conversations).select("*").eq("id", conversationId).maybeSingle();
  if (!conversation || (!whatsapp && conversation.channel !== channel)) {
    return { ok: false, reason: "not_found" };
  }

  // Meta refuses a free-form message more than 24 hours after the customer's
  // last one. WhatsApp keeps that time on the messages, Meta on the thread.
  let lastInbound: string | null = conversation.last_inbound_at ?? null;
  if (whatsapp) {
    const { data: last } = await db
      .from(messages).select("created_at")
      .eq("conversation_id", conversationId).eq("direction", "inbound")
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    lastInbound = last?.created_at ?? null;
  }
  if (!withinMessagingWindow(lastInbound, now)) return { ok: false, reason: "window_closed" };

  const sent = whatsapp
    ? await deps.sendWhatsApp(conversation.wa_phone, text)
    : await deps.sendMeta({
      channel,
      fromAccountId: conversation.external_account_id,
      toUserId: conversation.external_user_id,
      accountId: conversation.account_id ?? null,
      text,
    });
  if (!sent) return { ok: false, reason: "send_failed" };

  const at = new Date(now).toISOString();
  const { error } = await db.from(messages).insert({
    conversation_id: conversationId,
    direction: "outbound",
    kind: "reply",
    body: text,
    sent_by: "owner",
  });
  await db.from(conversations)
    .update({
      control: "human",
      last_message_at: at,
      ...(whatsapp ? { control_changed_at: at, control_changed_by: "admin_ui" } : {}),
    })
    .eq("id", conversationId);

  // The message is already with the customer: a failed insert is reported, not
  // turned into an error that invites sending it twice.
  return { ok: true, recorded: !error };
}
