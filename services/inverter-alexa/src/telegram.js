// The Telegram Bot API, just enough to send the owner a message.
// Telegram puts the token in the URL path, so no error here ever carries a URL.
const API = "https://api.telegram.org";

export async function telegramCall(token, method, body, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(`${API}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw new Error(`Telegram unreachable (${error?.name ?? "error"})`);
  }
  const reply = await response.json().catch(() => null);
  if (!response.ok || !reply?.ok) throw new Error(`Telegram refused (HTTP ${response.status})`);
  return reply.result;
}

/** @returns {(text:string, options?:{silent?:boolean})=>Promise<void>} */
export function telegram({ token, chatId, fetchImpl = fetch }) {
  return async function announce(text, { silent = false } = {}) {
    await telegramCall(token, "sendMessage", { chat_id: chatId, text, disable_notification: silent }, fetchImpl);
  };
}
