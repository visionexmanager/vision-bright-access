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

export async function findExamples(root, { lang, term }, limit = 5) {
  const name = `tatoeba-${lang}-sentences`;
  const file = await resolveDatasetFile(root, name, name, { maxBytes: MAX_FILE });
  const matches = matcher(lang, term.trim());
  const found = [];
  const stream = createReadStream(file.path, "utf8");
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      const text = line.split("\t")[2];
      if (!text || text.length > MAX_SENTENCE || !matches(text)) continue;
      found.push(text);
      if (found.length >= ENOUGH) break;
    }
  } catch {
    throw new DataHubError("read_failed", 500);
  } finally {
    lines.close();
    stream.destroy();
  }
  // Short enough to read, long enough to show the word in use.
  const useful = found.filter((t) => t.length >= term.length + 8);
  return (useful.length ? useful : found).sort((a, b) => a.length - b.length).slice(0, limit);
}
