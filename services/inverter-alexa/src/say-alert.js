// Sends one fixed message, to check the phone receives it from the server.
import { KEYBOARD } from "./bot.js";
import { configFromEnv } from "./server.js";
import { telegram } from "./telegram.js";

const { telegramToken: token, telegramChatId: chatId } = configFromEnv();
if (!token || !chatId) {
  console.error("alerts are not configured: set TELEGRAM_TOKEN and TELEGRAM_CHAT_ID, then deploy");
  process.exitCode = 1;
} else {
  try {
    await telegram({ token, chatId, keyboard: KEYBOARD })("هيدي تجربة تنبيه من السيرفر.");
    console.log("test alert accepted by Telegram");
  } catch (error) {
    console.error(`test alert failed: ${error?.message ?? "error"}`);
    process.exitCode = 1;
  }
}
