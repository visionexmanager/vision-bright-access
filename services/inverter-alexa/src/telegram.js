// The Telegram Bot API, just enough for the owner's messages and questions.
// Telegram puts the token in the URL path, so no error here ever carries a URL.
const API = "https://api.telegram.org";

export async function telegramCall(token, method, body, fetchImpl = fetch, timeoutMs = 10_000) {
  let response;
  try {
    response = await fetchImpl(`${API}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`Telegram unreachable (${error?.name ?? "error"})`);
  }
  const reply = await response.json().catch(() => null);
  if (!response.ok || !reply?.ok) throw new Error(`Telegram refused (HTTP ${response.status})`);
  return reply.result;
}

/**
 * Where alerts should go, from the bot's recent updates: the group it was last
 * added to (and is still in), otherwise the last person who wrote to it.
 */
export function pickChat(updates) {
  const groups = new Map();
  let person;
  for (const { message, my_chat_member: change } of updates) {
    const chat = change?.chat ?? message?.chat;
    if (!chat || message?.left_chat_member) continue;
    const gone = ["left", "kicked"].includes(change?.new_chat_member?.status) || message?.migrate_to_chat_id;
    if (chat.type === "private") {
      if (!gone) person = chat;
    } else if (chat.type === "group" || chat.type === "supergroup") {
      groups.delete(chat.id); // re-inserted so that the latest is last
      if (!gone) groups.set(chat.id, chat);
    }
  }
  return [...groups.values()].at(-1) ?? person;
}

/** @returns {(text:string, options?:{silent?:boolean})=>Promise<void>} */
export function telegram({ token, chatId, keyboard, fetchImpl = fetch }) {
  return async function announce(text, { silent = false } = {}) {
    const message = { chat_id: chatId, text, disable_notification: silent, ...(keyboard && { reply_markup: keyboard }) };
    await telegramCall(token, "sendMessage", message, fetchImpl);
  };
}
