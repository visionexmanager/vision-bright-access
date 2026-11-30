// The on-screen text script, with one line in each of the site's languages.
//
// The deploy self-test draws it with the server's own fonts: a missing script
// shows as empty boxes in a finished video, which no length or stream check sees.
// `--control` writes a character no font has, to prove the check can fail.

import { versesScript } from "../src/montage.mjs";

export const LINES = {
  ar: "مرحباً بكم في فيجنكس", bn: "ভিশনেক্সে আপনাকে স্বাগতম", de: "Schöne Grüße aus Zürich",
  en: "Welcome to Visionex", es: "¡Bienvenidos, señoras y señores!", fa: "به ویژنکس خوش آمدید گچپژ",
  fr: "Ça a été très réussi, à côté", hi: "विज़नेक्स में आपका स्वागत है", id: "Selamat datang di Visionex",
  it: "Benvenuti, è già così", ja: "ビジョネックスへようこそ、漢字も", ko: "비전엑스에 오신 것을 환영합니다",
  nl: "Welkom bij onze één jaar", pl: "Zażółć gęślą jaźń", pt: "Coração, atenção e informação",
  ru: "Добро пожаловать", tr: "Işık, şağ, ğüzel İstanbul", ur: "ویژنیکس میں خوش آمدید ٹڈڑ",
  vi: "Chào mừng bạn đến với Việt Nam", zh: "欢迎使用视觉服务，简体中文",
};

/** Unassigned in Unicode, so no font can draw it. */
const NO_FONT_HAS = String.fromCodePoint(0x0378);

const texts = process.argv.includes("--control") ? [NO_FONT_HAS] : Object.values(LINES);
process.stdout.write(versesScript(
  texts.map((text, i) => ({ text, start: i, end: i + 1 })),
  { w: 720, h: 1280 },
  { total: texts.length },
));
