// Questions from the owner's Telegram chat, answered with the same sentences the
// Alexa skill speaks. Long polling, so nothing new is exposed to the internet.
// Only the configured chat is answered; everyone else gets silence.
import { answer, messages } from "./speech.js";
import { telegram, telegramCall } from "./telegram.js";

const QUESTIONS = [
  ["battery", "البطارية"],
  ["solar", "الإنتاج"],
  ["load", "المصروف"],
  ["compare", "الألواح مكفّية؟"],
  ["today", "إنتاج اليوم"],
  ["grid", "كهربا الدولة"],
  ["status", "كل شي"],
];
const TOPICS = new Set(QUESTIONS.map(([topic]) => topic));
const LONG_POLL_SECONDS = 50;

// Inline buttons: their presses reach a bot in a group even in privacy mode.
const buttons = QUESTIONS.map(([topic, text]) => ({ text, callback_data: topic }));
export const KEYBOARD = {
  inline_keyboard: Array.from({ length: Math.ceil(buttons.length / 2) }, (_, i) => buttons.slice(i * 2, i * 2 + 2)),
};

const COMMANDS = [["menu", "أزرار الأسئلة"], ...QUESTIONS].map(([command, description]) => ({ command, description }));

/** What an update asks, or null if it is not a question from our chat. */
export function readQuestion({ message, callback_query: query }, chatId) {
  const chat = query ? query.message?.chat : message?.chat;
  if (!chat || String(chat.id) !== String(chatId)) return null;
  const asked = query ? query.data : /^\/(\w+)/.exec(message.text ?? "")?.[1];
  const topic = asked === "start" ? "menu" : asked;
  return topic === "menu" || TOPICS.has(topic) ? { topic, queryId: query?.id } : null;
}

async function answerFor(topic, monitor) {
  const t = messages("ar-SA");
  if (topic === "menu") return "شو بدك تعرف؟";
  try {
    const { readings, ageMinutes } = await monitor.current();
    const text = answer(topic, readings, "ar-SA");
    return ageMinutes >= 2 ? `${text} ${t.stale(ageMinutes)}` : text;
  } catch {
    return t.failed;
  }
}

/**
 * @param {{token:string, chatId:string, monitor:{current:Function}, fetchImpl?:typeof fetch}} deps
 * @returns {()=>Promise<void>} one round of waiting for questions
 */
export function createBot({ token, chatId, monitor, fetchImpl = fetch }) {
  const send = telegram({ token, chatId, keyboard: KEYBOARD, fetchImpl });
  let offset;

  return async function poll() {
    const first = offset === undefined;
    // `allowed_updates` is left alone on purpose: Telegram remembers it, and the
    // setup script needs to see the bot being added to a group.
    const updates = await telegramCall(
      token,
      "getUpdates",
      first ? { offset: -1, timeout: 0 } : { offset, timeout: LONG_POLL_SECONDS },
      fetchImpl,
      (LONG_POLL_SECONDS + 10) * 1000,
    );
    offset = updates.length ? updates.at(-1).update_id + 1 : (offset ?? 0);
    if (first) return; // what was asked while we were down is not answered now

    for (const update of updates) {
      const question = readQuestion(update, chatId);
      if (!question) continue;
      // Stops the button's spinner; an expired press is still worth answering.
      if (question.queryId) {
        await telegramCall(token, "answerCallbackQuery", { callback_query_id: question.queryId }, fetchImpl).catch(() => {});
      }
      // Quietly, so one person's question does not ring the others' phones.
      await send(await answerFor(question.topic, monitor), { silent: true });
    }
  };
}

export function startBot({ log = () => {}, ...deps }) {
  const poll = createBot(deps);
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());
  const loop = async () => {
    await telegramCall(deps.token, "setMyCommands", { commands: COMMANDS }).catch(() => {});
    let failing = false;
    for (;;) {
      try {
        await poll();
        failing = false;
        await pause(1000);
      } catch (error) {
        // Once per outage, not every half minute.
        if (!failing) log({ event: "bot_failed", message: String(error?.message ?? "").slice(0, 80) });
        failing = true;
        await pause(30_000);
      }
    }
  };
  loop();
}
