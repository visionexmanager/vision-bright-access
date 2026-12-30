// Loads Amazon MASSIVE 1.1 (CC BY 4.0, Copyright Amazon.com Inc. or its
// affiliates) into public.bot_phrases, for the site's twenty languages only.
// Usage: node scripts/import-massive.mjs <dir holding the *.jsonl files>
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const LOCALES = {
  ar: "ar-SA", bn: "bn-BD", de: "de-DE", en: "en-US", es: "es-ES", fa: "fa-IR", fr: "fr-FR",
  hi: "hi-IN", id: "id-ID", it: "it-IT", ja: "ja-JP", ko: "ko-KR", nl: "nl-NL", pl: "pl-PL",
  pt: "pt-PT", ru: "ru-RU", tr: "tr-TR", ur: "ur-PK", vi: "vi-VN", zh: "zh-CN",
};

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
const table = `${url}/rest/v1/bot_phrases`;
const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "return=minimal" };

async function send(input, init) {
  const res = await fetch(input, { ...init, headers });
  // The status only: CI logs are public.
  if (!res.ok) throw new Error(`bot_phrases request failed: HTTP ${res.status}`);
}

const dir = process.argv[2];
await send(`${table}?source=eq.massive`, { method: "DELETE" });
for (const [locale, code] of Object.entries(LOCALES)) {
  const seen = new Set();
  const rows = [];
  for (const line of (await readFile(join(dir, `${code}.jsonl`), "utf8")).split("\n")) {
    if (!line.trim()) continue;
    const { intent, utt } = JSON.parse(line);
    const phrase = String(utt).trim().toLowerCase().slice(0, 500);
    if (!phrase || seen.has(phrase)) continue;
    seen.add(phrase);
    rows.push({ locale, intent: String(intent), source: "massive", phrase });
  }
  for (let i = 0; i < rows.length; i += 1000) {
    await send(table, { method: "POST", body: JSON.stringify(rows.slice(i, i + 1000)) });
  }
  console.log(`${locale}: ${rows.length}`);
}
