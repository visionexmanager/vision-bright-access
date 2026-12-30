// Sentences containing a word, from the Tatoeba files on the Data Hub
// (CC BY 2.0 FR). Read-only: the caller names a language and a word, never a
// path. A file is streamed, never loaded whole.

import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { DataHubError, resolveDatasetFile } from "./datahub.mjs";

export const LANGUAGES = Object.freeze([
  "ara", "ben", "deu", "eng", "spa", "pes", "fra", "hin", "ind", "ita",
  "jpn", "kor", "nld", "pol", "por", "rus", "tur", "urd", "vie", "cmn",
]);

const MAX_FILE = 600 * 1024 * 1024;
const MAX_SENTENCE = 160;
/** Enough to choose from; a common word would otherwise read the whole file. */
const ENOUGH = 200;
/** Scripts written without spaces, or with attached particles. */
const NO_BOUNDARY = new Set(["ara", "pes", "urd", "jpn", "cmn", "kor"]);

const fold = (text) => text.normalize("NFC").replace(/[\u064B-\u0652\u0640]/g, "").toLowerCase();

export function checkExampleRequest(body) {
  if (!LANGUAGES.includes(body?.lang)) return "bad_language";
  if (body.to !== undefined && !LANGUAGES.includes(body.to)) return "bad_language";
  const term = typeof body.term === "string" ? body.term.trim() : "";
  const shortest = ["jpn", "cmn", "kor"].includes(body.lang) ? 1 : 2;
  if (term.length < shortest || term.length > 40 || /[\t\r\n]/.test(term)) return "bad_term";
  return null;
}

function matcher(lang, term) {
  const needle = fold(term);
  if (NO_BOUNDARY.has(lang)) return (text) => fold(text).includes(needle);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const whole = new RegExp(`(^|[^\\p{L}\\p{M}])${escaped}($|[^\\p{L}\\p{M}])`, "u");
  return (text) => whole.test(fold(text));
}

/** The file's lines, split on tabs, without holding the file in memory. */
async function eachRow(path, onRow) {
  const stream = createReadStream(path, "utf8");
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (onRow(line.split("\t")) === false) break;
    }
  } catch {
    throw new DataHubError("read_failed", 500);
  } finally {
    lines.close();
    stream.destroy();
  }
}

const datasetPath = async (root, name) => (await resolveDatasetFile(root, name, name, { maxBytes: MAX_FILE })).path;

/**
 * Tatoeba's own translations of the candidates, by sentence id. One link file
 * serves a pair in both directions: it is named in alphabetical order and
 * reads "first-language id, second-language id". A pair that has no file, or a
 * language whose file is missing, simply has no translations.
 */
async function translationsFor(root, lang, to, ids) {
  const [a, b] = [lang, to].sort();
  const linkOf = new Map();
  const out = new Map();
  try {
    await eachRow(await datasetPath(root, `tatoeba-${a}-${b}-links`), (row) => {
      const [from, other] = lang === a ? [row[0], row[1]] : [row[1], row[0]];
      if (ids.has(from) && !linkOf.has(from)) linkOf.set(from, other?.trim());
    });
    const wanted = new Set(linkOf.values());
    if (wanted.size === 0) return out;
    const texts = new Map();
    await eachRow(await datasetPath(root, `tatoeba-${to}-sentences`), (row) => {
      if (wanted.has(row[0]) && row[2]) texts.set(row[0], row[2]);
      return texts.size < wanted.size;
    });
    for (const [from, other] of linkOf) if (texts.has(other)) out.set(from, texts.get(other));
  } catch (error) {
    if (!(error instanceof DataHubError)) throw error;
  }
  return out;
}

export async function findExamples(root, { lang, term, to }, limit = 5) {
  const matches = matcher(lang, term.trim());
  const found = [];
  await eachRow(await datasetPath(root, `tatoeba-${lang}-sentences`), ([id, , text]) => {
    if (!text || text.length > MAX_SENTENCE || !matches(text)) return true;
    found.push({ id, text });
    return found.length < ENOUGH;
  });
  // Short enough to read, long enough to show the word in use.
  const useful = found.filter((f) => f.text.length >= term.length + 8);
  const ordered = (useful.length ? useful : found).sort((a, b) => a.text.length - b.text.length);
  const translated = to && to !== lang ? await translationsFor(root, lang, to, new Set(ordered.map((f) => f.id))) : new Map();
  // Those Tatoeba has translated come first.
  const chosen = [...ordered.filter((f) => translated.has(f.id)), ...ordered.filter((f) => !translated.has(f.id))].slice(0, limit);
  return chosen.map((f) => (translated.has(f.id) ? `${f.text} = ${translated.get(f.id)}` : f.text));
}
