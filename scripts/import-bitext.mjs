// Loads a sample of the questions (never the answers) of Bitext's customer
// support dataset (CDLA-Sharing-1.0, Bitext Innovations) into
// public.bot_phrases, translated into the site's other nineteen languages.
// Usage: node scripts/import-bitext.mjs <the dataset's csv file>
import { readFile } from "node:fs/promises";

const PER_INTENT = 30;
const BATCH = 60;
const LANGUAGES = {
  ar: "Arabic", bn: "Bengali", de: "German", es: "Spanish", fa: "Persian", fr: "French",
  hi: "Hindi", id: "Indonesian", it: "Italian", ja: "Japanese", ko: "Korean", nl: "Dutch",
  pl: "Polish", pt: "Portuguese", ru: "Russian", tr: "Turkish", ur: "Urdu", vi: "Vietnamese",
  zh: "Simplified Chinese",
};

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
const table = `${url}/rest/v1/bot_phrases`;
const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "return=minimal" };

const PROVIDERS = [
  ["https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", process.env.GEMINI_API_KEY, "gemini-flash-lite-latest"],
  ["https://api.mistral.ai/v1/chat/completions", process.env.MISTRAL_API_KEY, "ministral-14b-latest"],
  ["https://api.groq.com/openai/v1/chat/completions", process.env.GROQ_API_KEY, "openai/gpt-oss-20b"],
].filter(([, apiKey]) => apiKey);

/** Rows already loaded for a language, so a run that was cut off carries on. */
async function loaded(locale) {
  const res = await fetch(`${table}?select=id&source=eq.bitext&locale=eq.${locale}`, {
    method: "HEAD",
    headers: { ...headers, Prefer: "count=exact" },
  });
  if (!res.ok) throw new Error(`bot_phrases request failed: HTTP ${res.status}`);
  return Number(res.headers.get("content-range")?.split("/")[1] ?? 0);
}

/** RFC 4180: quoted fields may hold commas, quotes and newlines. */
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function translate(phrases, language) {
  const system = `Translate each customer's chat message from English into ${language}, natural and informal. Reply with JSON only: {"t":[...]} holding exactly ${phrases.length} strings in the same order.`;
  for (let attempt = 0; attempt < PROVIDERS.length * 3; attempt++) {
    const [endpoint, apiKey, model] = PROVIDERS[attempt % PROVIDERS.length];
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          response_format: { type: "json_object" },
          messages: [{ role: "system", content: system }, { role: "user", content: JSON.stringify(phrases) }],
        }),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.ok) {
        const out = JSON.parse((await res.json()).choices[0].message.content).t;
        if (Array.isArray(out) && out.length === phrases.length) return out.map(String);
      }
    } catch {
      // The next provider, or the next round.
    }
    await sleep(attempt < PROVIDERS.length ? 2_000 : 20_000);
  }
  return null;
}

async function store(locale, rows) {
  for (const [input, init] of [
    [`${table}?source=eq.bitext&locale=eq.${locale}`, { method: "DELETE" }],
    [table, { method: "POST", body: JSON.stringify(rows) }],
  ]) {
    const res = await fetch(input, { ...init, headers });
    if (!res.ok) throw new Error(`bot_phrases request failed: HTTP ${res.status}`);
  }
}

const [head, ...data] = parseCsv(await readFile(process.argv[2], "utf8"));
const at = (name) => head.indexOf(name);
const perIntent = new Map();
for (const row of data) {
  const intent = row[at("intent")];
  const phrase = (row[at("instruction")] ?? "").replace(/\{\{[^}]*\}\}/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!intent || phrase.length < 8) continue;
  if (!perIntent.has(intent)) perIntent.set(intent, new Set());
  perIntent.get(intent).add(phrase);
}
// Spread across each intent rather than its first thirty, which are near-identical.
const sample = [...perIntent].flatMap(([intent, set]) => {
  const all = [...set];
  const step = Math.max(1, Math.floor(all.length / PER_INTENT));
  return all.filter((_, i) => i % step === 0).slice(0, PER_INTENT).map((phrase) => ({ intent, phrase }));
});

const rowsFor = (locale, items) =>
  items.map(({ intent, phrase }) => ({ locale, intent, source: "bitext", phrase: phrase.toLowerCase().slice(0, 500) }));

await store("en", rowsFor("en", sample));
console.log(`en: ${sample.length}`);
const short = [];
for (const [locale, language] of Object.entries(LANGUAGES)) {
  const have = await loaded(locale);
  if (have >= sample.length * 0.9) {
    console.log(`${locale}: ${have} already there`);
    continue;
  }
  const done = [];
  for (let i = 0; i < sample.length; i += BATCH) {
    const part = sample.slice(i, i + BATCH);
    const out = await translate(part.map((item) => item.phrase), language);
    if (out) done.push(...part.map((item, j) => ({ intent: item.intent, phrase: out[j] })));
  }
  if (done.length) await store(locale, rowsFor(locale, done));
  if (done.length < sample.length) short.push(locale);
  console.log(`${locale}: ${done.length} of ${sample.length}`);
}
if (short.length) {
  console.log(`Incomplete: ${short.join(" ")}. Run the workflow again to fill them.`);
  process.exitCode = 1;
}
