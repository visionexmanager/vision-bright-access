// Run on the owner's own computer: `npm run pi:check`.
// Asks for the PI address, username and password (not echoed), then runs the same
// read-only check the server runs (src/pi-check.ts). It signs in and nothing else:
// no customer is read and nothing is changed. Nothing is written to disk, and
// neither the address nor a credential is printed or passed on a command line.
import { lookup } from "node:dns/promises";
import net from "node:net";
import { runPiCheck } from "../src/pi-check.js";
import { clipboard, isYes, prompter } from "./prompt.js";

const { ask, close } = prompter();

/** Only the origin is kept, so any page address copied from the browser works. */
function originOf(text: string): string | null {
  try {
    const t = text.trim();
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    return u.hostname.includes(".") ? u.origin : null;
  } catch {
    return null;
  }
}

const isPrivate = (ip: string) => /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|f[cd]|fe80:|::1$)/i.test(ip);

const opens = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.connect({ host, port, timeout: 6000 });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("timeout", () => (s.destroy(), resolve(false)));
    s.once("error", () => resolve(false));
  });

/** Some panels listen on plain http only. Never drops to it without a yes. */
async function reachable(base: string): Promise<string> {
  const u = new URL(base);
  if (u.protocol !== "https:" || u.port || (await opens(u.hostname, 443)) || !(await opens(u.hostname, 80))) return base;
  const yes = await ask("الموقع بيشتغل بس بدون تشفير (http)، يعني كلمة السر بتمرق مكشوفة على الشبكة متل ما بيعمل المتصفح. بتكمّل؟ اكتب y أو نعم: ");
  if (!isYes(yes)) throw new Error("وقفت. ما صار أي دخول.");
  return `http://${u.hostname}`;
}

const ARABIC: Record<string, string> = {
  "env file": "المعلومات كاملة",
  "PI base URL": "العنوان مكتوب صح",
  "PI route (DNS)": "اسم الموقع معروف",
  "PI route (TCP)": "الكمبيوتر وصل على الموقع",
  "token endpoint": "صفحة الدخول بترد",
  authentication: "الدخول بالحساب",
};

try {
  const address0 = originOf((await ask("انسخ عنوان صفحة PI من المتصفح، وبعدين اضغط Enter: ")) || clipboard());
  if (!address0) throw new Error("ما لقيت عنوان. انسخ العنوان وشغّل الأمر مرة تانية.");
  const base = await reachable(address0);
  const username = (await ask("اكتب اسم المستخدم تبع PI، وبعدين Enter: ")).trim();
  const typed = await ask("انسخ كلمة السر، وبعدين اضغط Enter (ما رح تنقرا ولا تبين): ", true);
  const password = typed || clipboard();
  if (!username || !password) throw new Error("ناقص اسم المستخدم أو كلمة السر. ما صار أي دخول.");

  let address = "";
  let needsCode = false;
  let status = 0;
  let errorCode = "";
  // Quoted, so the parser keeps a password with spaces or "#" exactly as given.
  const env = `PI_BASE_URL="${base}"\nPI_USERNAME="${username}"\nPI_PASSWORD="${password}"\n`;

  console.log("عم جرّب...");
  const code = await runPiCheck({
    envFile: "(memory)",
    probe: false,
    stat: () => ({ isFile: true, isSymlink: false, uid: 0, mode: 0o600 }),
    read: () => env,
    dnsLookup: async (host) => {
      const found = await lookup(host);
      address = isPrivate(found.address) ? "private" : "public";
    },
    fetchImpl: async (url, init) => {
      try {
        const res = await fetch(url, init);
        status = res.status;
        needsCode = res.status === 202;
        return res;
      } catch (error) {
        errorCode = String((error as { cause?: { code?: unknown } }).cause?.code ?? (error as Error).name);
        throw error;
      }
    },
    out: (line) => {
      const [label = "", result = ""] = line.split(": ");
      if (!ARABIC[label]) return;
      console.log(`${ARABIC[label]}: ${result === "PASS" ? "تمام" : "ما مشي"}`);
    },
  });

  if (address) console.log(address === "private" ? "نوع العنوان: داخلي (ما بينوصل من برا الشبكة)." : "نوع العنوان: عام (بينوصل من الإنترنت).");
  if (needsCode) console.log("الحساب عليه تحقق بخطوتين (كود).");
  if (code !== 0 && status) console.log(`رقم رد الموقع: ${status}`);
  if (errorCode) console.log(`نوع الخطأ: ${errorCode}`);
  const failure = status ? "النتيجة: ما نجح. ما تعيد كلمة السر كتير مرات حتى ما ينقفل الحساب." : "النتيجة: ما نجح، وما انبعتت كلمة السر لأي مكان.";
  console.log(code === 0 ? "النتيجة: نجح الدخول." : failure);
  process.exitCode = code;
} catch (error) {
  console.error((error as Error)?.message ?? "صار خطأ");
  process.exitCode = 1;
} finally {
  close();
}
