// Run once on the owner's own computer: `node setup-telegram.js`.
// Asks for the bot token (not echoed), finds the owner's chat, stores both as
// GitHub secrets through `gh`, and sends a test message. Nothing is written to
// disk, and neither value is ever passed on a command line.
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { telegram, telegramCall } from "./src/telegram.js";

const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
let hidden = false;
const write = rl._writeToOutput.bind(rl);
rl._writeToOutput = (text) => {
  if (!hidden) write(text);
};
const ask = (question, { secret = false } = {}) =>
  new Promise((resolve) => {
    rl.question(question, (answer) => {
      hidden = false;
      if (secret) process.stdout.write("\n");
      resolve(answer.trim());
    });
    hidden = secret;
  });

function saveSecret(name, value) {
  const done = spawnSync("gh", ["secret", "set", name], {
    input: value,
    cwd: fileURLToPath(new URL(".", import.meta.url)),
    stdio: ["pipe", "ignore", "inherit"],
  });
  if (done.status !== 0) throw new Error(`ما قدرت احفظ ${name}. تأكد إنو gh مسجّل دخول.`);
}

/** The person who last wrote to the bot privately. */
async function lastSender(token) {
  const updates = await telegramCall(token, "getUpdates", {});
  return updates.map((u) => u.message?.chat).filter((chat) => chat?.type === "private").at(-1);
}

try {
  const token = await ask("الصق توكن البوت واضغط Enter (ما رح يبين على الشاشة): ", { secret: true });
  const bot = await telegramCall(token, "getMe").catch((error) => {
    throw new Error(`التوكن ما مشي. انسخو من BotFather وجرّب مرة تانية. (${error.message})`);
  });
  console.log(`التوكن صحيح. اسم البوت: @${bot.username}`);

  let chat = await lastSender(token);
  while (!chat) {
    await ask("افتح البوت بتلغرام، ابعتلو أي كلمة، وبعدين ارجع هون واضغط Enter: ");
    chat = await lastSender(token);
  }
  const yes = await ask(`التنبيهات رح تروح لـ ${chat.first_name ?? "هالحساب"}. صح؟ اكتب y أو n: `);
  if (!/^y/i.test(yes)) throw new Error("وقفت. ما انحفظ شي.");

  saveSecret("TELEGRAM_TOKEN", token);
  saveSecret("TELEGRAM_CHAT_ID", String(chat.id));
  await telegram({ token, chatId: chat.id })("هيدي تجربة تنبيه من نظام الطاقة.");
  console.log("تمام. انحفظ المفتاحين، ولازم تكون وصلتك رسالة تجربة على تلغرام.");
} catch (error) {
  console.error(error?.message ?? "صار خطأ");
  process.exitCode = 1;
} finally {
  rl.close();
}
