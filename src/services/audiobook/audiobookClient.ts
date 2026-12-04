import { followStudio, montageErrorKey, type MontageWait } from "@/services/montage/montageClient";

/** Matching the processing service. A test keeps them in step. */
export const MAX_READING_CHARS = 18_000;
export const MAX_READING_BYTES = 16 * 1024 * 1024;
export const READING_EXTENSIONS = ["pdf", "docx", "doc", "txt", "odt", "rtf", "md"] as const;

export interface Reading {
  file: File | null;
  /** Used when no file is chosen. */
  text: string;
  voice: "kareem" | "clartts";
  music: "none" | "calm" | "emotional";
  /** The page's language, for a text whose own letters do not decide it. */
  language: string;
}

export type ReadingOutcome =
  | { ok: true; blob: Blob }
  /** A whole dictionary key, naming what the person can do. */
  | { ok: false; error: string };

const REFUSALS: Record<string, string> = {
  wrong_file: "audiobook.errFile",
  unreadable: "audiobook.errFile",
  scanned: "audiobook.errScanned",
  protected: "audiobook.errProtected",
  empty: "audiobook.errEmpty",
  too_long: "audiobook.errTooLong",
  text_too_long: "audiobook.errTooLong",
  voice_too_long: "audiobook.errTooLong",
  too_large: "audiobook.errTooBig",
  wrong_language: "audiobook.errLanguage",
};

export function readingErrorKey(status: number, code?: string): string {
  if (code && REFUSALS[code]) return REFUSALS[code];
  if (status === 401) return "audiobook.errSignIn";
  const shared = montageErrorKey(status, code);
  // The montage's own sentence for "it did not work" talks of a montage.
  return shared === "failed" ? "audiobook.errFile" : `montage.${shared}`;
}

/** What would be refused, said before anything is uploaded. */
export function checkReading(reading: Pick<Reading, "file" | "text">): string | null {
  if (reading.file) return reading.file.size > MAX_READING_BYTES ? "audiobook.errTooBig" : null;
  const text = reading.text.trim();
  if (!text) return "audiobook.errMissing";
  return text.length > MAX_READING_CHARS ? "audiobook.errTooLong" : null;
}

/** The file's own bytes or the text, and what to do with them. Never the file's name. */
export function readingRequest(reading: Reading): { query: string; body: Blob } {
  const query = new URLSearchParams({
    kind: "audiobook",
    voice: reading.voice,
    music: reading.music,
    language: reading.language,
  });
  if (reading.file) {
    const ext = reading.file.name.split(".").pop()?.toLowerCase() ?? "";
    if (/^[a-z0-9]{1,8}$/.test(ext)) query.set("ext", ext);
    if (reading.file.type) query.set("mime", reading.file.type);
    return { query: query.toString(), body: reading.file };
  }
  query.set("source", "text");
  return { query: query.toString(), body: new Blob([reading.text.trim()]) };
}

export async function renderReading(reading: Reading, wait: MontageWait = {}): Promise<ReadingOutcome> {
  try {
    const { query, body } = readingRequest(reading);
    const made = await followStudio(query, body, wait);
    if (made.ok === false) return { ok: false, error: readingErrorKey(made.status, made.code) };
    return { ok: true, blob: await made.response.blob() };
  } catch {
    // Never the exception: it quotes a URL that was sent with a token.
    return { ok: false, error: "montage.errBusy" };
  }
}
