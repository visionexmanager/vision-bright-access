// Run on the owner's own computer: `npm run pi:save`.
// Asks for the PI username and password and hands them to GitHub over stdin, only
// so that the `isp-pi-env` workflow can put them in the server's root-only file.
// The two secrets are deleted once that has run. Nothing is written to disk here,
// and neither value is printed or passed on a command line.
import { spawnSync } from "node:child_process";
import { clipboard, isYes, prompter } from "./prompt.js";

const { ask, close } = prompter();

function saveSecret(name: string, value: string): void {
  const done = spawnSync("gh", ["secret", "set", name], { input: value, stdio: ["pipe", "ignore", "inherit"] });
  if (done.status !== 0) throw new Error(`ما قدرت احفظ ${name}. تأكد إنو gh مسجّل دخول.`);
}

try {
  const username = (await ask("اكتب اسم المستخدم تبع PI، وبعدين Enter: ")).trim();
  const typed = await ask("اكتب كلمة السر، أو انسخها، وبعدين Enter (ما رح تنقرا ولا تبين): ", true);
  const password = typed || clipboard();
  if (!username || !password) throw new Error("ناقص اسم المستخدم أو كلمة السر. ما انحفظ شي.");
  // The server file quotes each value with ', so a value cannot contain one.
  if (/['\r\n]/.test(username + password)) throw new Error("في علامة ' أو سطر جديد، وهيدا ما بيمشي. ما انحفظ شي.");
  if (!isYes(await ask("رح ينحفظوا مؤقتاً بـ GitHub لينتقلوا عالسيرفر، وبعدين بينمحوا منو. بتكمّل؟ اكتب y أو نعم: "))) {
    throw new Error("وقفت. ما انحفظ شي.");
  }
  saveSecret("ISP_PI_USERNAME", username);
  saveSecret("ISP_PI_PASSWORD", password);
  console.log("تمام. انحفظوا. رجاع عالمحادثة وقول: خلصت.");
} catch (error) {
  console.error((error as Error)?.message ?? "صار خطأ");
  process.exitCode = 1;
} finally {
  close();
}
