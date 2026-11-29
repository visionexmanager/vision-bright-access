import { supabase } from "@/integrations/supabase/client";

/** Per part, matching the processing service. A test keeps them in step. */
export const MONTAGE_FILE_LIMITS = {
  voice: 16 * 1024 * 1024,
  music: 16 * 1024 * 1024,
  picture: 6 * 1024 * 1024,
} as const;

export const MAX_VERSES_CHARS = 4000;

export interface MontageSettings {
  output: "mp3" | "mp4";
  style: "calm" | "emotional" | "powerful";
  level: "low" | "normal" | "high";
  shape: "portrait" | "square" | "landscape";
  /** Seconds of music before the voice; "" lets the mood decide. */
  intro: "" | "0" | "3" | "5" | "8" | "12";
  denoise: boolean;
}

/** A key under `montage.` in the dictionaries, naming what the person can do. */
export type MontageErrorKey =
  | "errSignIn" | "errNotAllowed" | "errLimit" | "errBusy" | "errTooBig" | "tooLong" | "failed";

export type MontageOutcome = { ok: true; blob: Blob } | { ok: false; error: MontageErrorKey };

export function montageErrorKey(status: number, code?: string): MontageErrorKey {
  if (status === 401) return "errSignIn";
  if (status === 402 || status === 403) return "errNotAllowed";
  if (status === 429) return "errLimit";
  if (status === 413) return "errTooBig";
  if (status === 503 || status === 504 || code === "busy" || code === "timeout") return "errBusy";
  if (code === "voice_too_long") return "tooLong";
  return "failed";
}

/** The parts travel end to end in one body, with their lengths in the query. */
export function montageRequest(
  files: { voice: Blob; music: Blob; picture: Blob | null; verses: string },
  settings: MontageSettings,
): { query: string; body: Blob } {
  const video = settings.output === "mp4";
  const parts: Record<string, Blob> = {
    voice: files.voice,
    music: files.music,
    picture: video && files.picture ? files.picture : new Blob([]),
    verses: new Blob([video ? files.verses.slice(0, MAX_VERSES_CHARS) : ""]),
  };
  const query = new URLSearchParams({
    kind: "montage",
    output: settings.output,
    style: settings.style,
    level: settings.level,
    ...(video ? { shape: settings.shape } : {}),
    ...(settings.intro ? { intro: settings.intro } : {}),
    ...(settings.denoise ? { denoise: "1" } : {}),
  });
  for (const [name, blob] of Object.entries(parts)) query.set(name, String(blob.size));
  return { query: query.toString(), body: new Blob(Object.values(parts)) };
}

export async function renderMontage(
  files: Parameters<typeof montageRequest>[0],
  settings: MontageSettings,
): Promise<MontageOutcome> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return { ok: false, error: "errSignIn" };
    const base = (supabase as unknown as { functionsUrl?: string }).functionsUrl
      ?? `${(import.meta as { env?: Record<string, string> }).env?.VITE_SUPABASE_URL ?? ""}/functions/v1`;
    const { query, body } = montageRequest(files, settings);
    const response = await fetch(`${base}/file-convert?${query}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/octet-stream" },
      body,
    });
    if (!response.ok) {
      const answer = (await response.json().catch(() => ({}))) as { code?: string };
      return { ok: false, error: montageErrorKey(response.status, answer.code) };
    }
    return { ok: true, blob: await response.blob() };
  } catch {
    // Never the exception: it quotes a URL that was sent with a token.
    return { ok: false, error: "failed" };
  }
}
