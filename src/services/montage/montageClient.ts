import { supabase } from "@/integrations/supabase/client";

const MB = 1024 * 1024;

/** Matching the processing service. A test keeps them in step. */
export const MONTAGE_FILE_LIMITS = {
  voice: 16 * MB,
  music: 16 * MB,
  picture: 6 * MB,
  video: 16 * MB,
  total: 39 * MB,
} as const;

export const MONTAGE_COUNTS = { voice: 3, music: 3, clip: 12 } as const;

export const MAX_VERSES_CHARS = 4000;
export const MAX_CAPTION_CHARS = 80;

/**
 * What can be made, and the effects each starts with. Matching the WhatsApp
 * studio; a test keeps the two in step.
 */
export const MONTAGE_KINDS = {
  free: { name: "kindFree", asksLength: false, starts: {} },
  ad: { name: "kindAd", asksLength: true, starts: { fx: "whoosh", transition: "cut" } },
  explainer: { name: "kindExplainer", asksLength: false, starts: { voicefx: "clear" } },
  occasion: { name: "kindOccasion", asksLength: false, starts: { fx: "chime", look: "warm", transition: "white" } },
  memories: { name: "kindMemories", asksLength: false, starts: { look: "warm" } },
  social: { name: "kindSocial", asksLength: true, starts: { fx: "whoosh", look: "vivid", transition: "cut" } },
  poetry: { name: "kindPoetry", asksLength: false, starts: {} },
  podcast: { name: "kindPodcast", asksLength: false, starts: { voicefx: "clear" } },
  story: { name: "kindStory", asksLength: false, starts: { fx: "chime", look: "vivid" } },
} as const;

export type MontageKind = keyof typeof MONTAGE_KINDS;

export interface MontageSettings {
  output: "mp3" | "mp4";
  style: "calm" | "emotional" | "powerful";
  level: "low" | "normal" | "high";
  shape: "portrait" | "square" | "landscape";
  /** Seconds of music before the voice; "" lets the mood decide. */
  intro: "" | "0" | "3" | "5" | "8" | "12";
  /** The videos' own sound; "" is muted under a recitation and full without one. */
  sound: "" | "off" | "low" | "full";
  transition: "fade" | "white" | "cut" | "black" | "slide" | "circle";
  /** "auto" is the mood's own echo with music, and nothing without it. */
  voicefx: "auto" | "none" | "room" | "hall" | "warm" | "clear" | "radio";
  fx: "none" | "chime" | "whoosh" | "rain" | "waves";
  look: "none" | "warm" | "bw" | "vintage" | "cinema" | "vivid";
  /** Seconds asked for; "0" lets the files decide. Not sent with a recording. */
  length: "0" | "15" | "30" | "60";
  /** `scenes` writes each line under its own picture or video. */
  captions: "speech" | "scenes";
  /** How the photos move. */
  motion: "gentle" | "lively" | "still";
  /** Rain or snow falling over the picture. */
  weather: "none" | "rain" | "snow";
  denoise: boolean;
  /** The studio's own music, for when none was chosen. */
  ready: boolean;
}

/** Each list is in the order it is to be used. */
export interface MontageFiles {
  voices: Blob[];
  music: Blob[];
  clips: Blob[];
  verses: string;
  title: string;
  credit: string;
}

/** A key under `montage.` in the dictionaries, naming what the person can do. */
export type MontageErrorKey =
  | "errSignIn" | "errNotAllowed" | "errLimit" | "errBusy" | "errTooBig" | "errTooMany"
  | "errMissing" | "errNothing" | "errFile" | "errDescribe" | "errTrialUsed" | "tooLong" | "failed";

/** Which file is on screen, from which second, for how long. `index` counts from 1. */
export interface MontageMoment {
  kind: "photo" | "video";
  index: number;
  start: number;
  seconds: number;
}

export type MontageOutcome =
  | { ok: true; blob: Blob; timeline: MontageMoment[]; repeated: boolean; sent: Blob[]; trial?: boolean }
  | { ok: false; error: MontageErrorKey };

export function montageErrorKey(status: number, code?: string): MontageErrorKey {
  // The free week's one try of this kind is used: the way on is a subscription.
  if (code === "trial_used") return "errTrialUsed";
  if (status === 401) return "errSignIn";
  if (status === 402 || status === 403) return "errNotAllowed";
  if (status === 429) return "errLimit";
  if (status === 413 || code === "clip_too_big") return "errTooBig";
  if (status === 503 || status === 504 || code === "busy" || code === "timeout") return "errBusy";
  if (code === "voice_too_long" || code === "too_long") return "tooLong";
  if (code === "nothing_to_hear") return "errNothing";
  if (code === "bad_voice" || code === "bad_music" || code === "bad_clip") return "errFile";
  return "failed";
}

const isVideo = (file: Blob) => file.type.startsWith("video/");

/** Photos have nothing to say in an audio file, so only videos go with one. */
const clipsFor = (files: MontageFiles, output: MontageSettings["output"]) =>
  output === "mp4" ? files.clips : files.clips.filter(isVideo);

/** What would be refused, said before anything is uploaded. */
export function checkMontageFiles(files: MontageFiles, output: MontageSettings["output"]): MontageErrorKey | null {
  const clips = clipsFor(files, output);
  if (!files.voices.length && !files.music.length && !clips.length) return "errMissing";
  if (
    files.voices.length > MONTAGE_COUNTS.voice || files.music.length > MONTAGE_COUNTS.music ||
    clips.length > MONTAGE_COUNTS.clip
  ) return "errTooMany";
  const over = (list: Blob[], limit: (f: Blob) => number) => list.some((f) => f.size > limit(f));
  if (
    over(files.voices, () => MONTAGE_FILE_LIMITS.voice) ||
    over(files.music, () => MONTAGE_FILE_LIMITS.music) ||
    over(clips, (f) => (isVideo(f) ? MONTAGE_FILE_LIMITS.video : MONTAGE_FILE_LIMITS.picture)) ||
    [...files.voices, ...files.music, ...clips].reduce((sum, f) => sum + f.size, 0) > MONTAGE_FILE_LIMITS.total
  ) return "errTooBig";
  return null;
}

/** The movement as the processing service reads it. */
const MOTION_SENT = { gentle: "1", lively: "2", still: "0" } as const;

/** The parts travel end to end in one body, listed in the query. */
export function montageRequest(files: MontageFiles, settings: MontageSettings): { query: string; body: Blob } {
  const video = settings.output === "mp4";
  const text = (value: string, limit: number) => new Blob([video ? value.trim().slice(0, limit) : ""]);
  const parts: Array<[string, Blob]> = [
    ...files.voices.map((b): [string, Blob] => ["voice", b]),
    ...files.music.map((b): [string, Blob] => ["music", b]),
    ...clipsFor(files, settings.output).map((b): [string, Blob] => ["clip", b]),
    ["verses", text(files.verses, MAX_VERSES_CHARS)],
    ["title", text(files.title, MAX_CAPTION_CHARS)],
    ["credit", text(files.credit, MAX_CAPTION_CHARS)],
  ];
  const sent = parts.filter(([, blob]) => blob.size > 0);
  const query = new URLSearchParams({
    kind: "montage",
    output: settings.output,
    style: settings.style,
    level: settings.level,
    ...(video ? { shape: settings.shape, transition: settings.transition, motion: MOTION_SENT[settings.motion] } : {}),
    ...(video && settings.weather !== "none" ? { weather: settings.weather } : {}),
    ...(video && settings.look !== "none" ? { look: settings.look } : {}),
    ...(video && settings.captions === "scenes" ? { captions: "scenes" } : {}),
    ...(settings.length !== "0" && !files.voices.length ? { length: settings.length } : {}),
    ...(settings.voicefx !== "auto" ? { voicefx: settings.voicefx } : {}),
    ...(settings.fx !== "none" ? { fx: settings.fx } : {}),
    ...(settings.intro ? { intro: settings.intro } : {}),
    ...(settings.sound ? { sound: settings.sound } : {}),
    ...(settings.denoise ? { denoise: "1" } : {}),
    ...(settings.ready && !files.music.length ? { ready: "1" } : {}),
    parts: sent.map(([role, blob]) => `${role}:${blob.size}`).join(","),
  });
  return { query: query.toString(), body: new Blob(sent.map(([, blob]) => blob)) };
}

export function readTimeline(header: string | null): MontageMoment[] {
  return (header ?? "").split(",").flatMap((item) => {
    const found = /^([pv])(\d+)@(\d+)\+(\d+)$/.exec(item);
    return found
      ? [{ kind: found[1] === "v" ? "video" as const : "photo" as const, index: Number(found[2]), start: Number(found[3]), seconds: Number(found[4]) }]
      : [];
  });
}

/** How often a waiting page asks whether it is its turn, and for how long at most. */
export const MONTAGE_TURN_EVERY_MS = 10_000;
export const MONTAGE_TURN_PATIENCE_MS = 15 * 60_000;

/** A long montage is made in the background; its own limit is twenty minutes. */
export const MONTAGE_LONG_PATIENCE_MS = 25 * 60_000;

export interface MontageWait {
  /** Told once, when the studio turns out to be busy and the waiting starts. */
  onWaiting?: () => void;
  /** Told when the montage is long and is being made in the background. */
  onLong?: () => void;
  /** Stops the waiting: the page was left. */
  signal?: AbortSignal;
  every?: number;
  patience?: number;
}

const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** A finished file, or why there is none. */
export type StudioOutcome =
  | { ok: true; response: Response }
  | { ok: false; status: number; code?: string };

/**
 * Post to the studio and see it through: wait for a turn when it is busy, and
 * come back for a render that outlasted the request. The montage and the
 * audiobook are the same studio, so they wait the same way. May throw.
 */
export async function followStudio(
  query: string,
  body: Blob,
  {
    onWaiting, onLong, signal, every = MONTAGE_TURN_EVERY_MS, patience = MONTAGE_TURN_PATIENCE_MS,
  }: MontageWait = {},
): Promise<StudioOutcome> {
  const failed = (code?: string, status = 422): StudioOutcome => ({ ok: false, status, code });
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return failed(undefined, 401);
  const base = (supabase as unknown as { functionsUrl?: string }).functionsUrl
    ?? `${(import.meta as { env?: Record<string, string> }).env?.VITE_SUPABASE_URL ?? ""}/functions/v1`;
  // A long wait can outlive the token it started with.
  const authorization = async () =>
    `Bearer ${(await supabase.auth.getSession()).data.session?.access_token ?? session.access_token}`;
  const started = Date.now();
  let waiting = false;
  let response: Response;
  for (;;) {
    // `long=1`: this page can follow a montage that outlasts the request.
    response = await fetch(`${base}/file-convert?${query}&long=1`, {
      method: "POST",
      headers: { Authorization: await authorization(), "Content-Type": "application/octet-stream" },
      body,
      signal,
    });
    if (response.ok) break;
    const answer = (await response.json().catch(() => ({}))) as { code?: string };
    // Only `busy` is a queue. A timeout or an outage is said, not repeated.
    if (answer.code !== "busy" || Date.now() - started >= patience) {
      return failed(answer.code, response.status);
    }
    if (!waiting) onWaiting?.();
    waiting = true;
    // Asked without the files, so that waiting does not upload them over and over.
    for (;;) {
      await pause(every, signal);
      if (signal?.aborted) return failed();
      if (Date.now() - started >= patience) return failed("busy", 503);
      const turn = await fetch(`${base}/file-convert?kind=montage&ask=turn`, {
        method: "POST",
        headers: { Authorization: await authorization() },
        signal,
      });
      const said = (await turn.json().catch(() => ({}))) as { busy?: boolean };
      if (said.busy !== true) break;
    }
  }
  if (response.status === 202) {
    const { job } = (await response.json().catch(() => ({}))) as { job?: string };
    if (!job) return failed();
    onLong?.();
    const ask = async (what: "job" | "result") => fetch(
      `${base}/file-convert?kind=montage&ask=${what}&job=${encodeURIComponent(job)}`,
      { method: "POST", headers: { Authorization: await authorization() }, signal },
    );
    const since = Date.now();
    for (;;) {
      await pause(every, signal);
      if (signal?.aborted) return failed();
      if (Date.now() - since >= MONTAGE_LONG_PATIENCE_MS) return failed("busy", 503);
      // One look that does not get through is not the end of the montage.
      const look = await ask("job").catch(() => null);
      const said = (await look?.json().catch(() => null)) as { state?: string; code?: string } | null;
      if (said?.state === "failed") return failed(said.code);
      if (said?.state === "done") break;
    }
    response = await ask("result");
    if (!response.ok) return failed();
  }
  return { ok: true, response };
}

export async function renderMontage(
  files: MontageFiles,
  settings: MontageSettings,
  wait: MontageWait = {},
): Promise<MontageOutcome> {
  try {
    const { query, body } = montageRequest(files, settings);
    const made = await followStudio(query, body, wait);
    if (made.ok === false) return { ok: false, error: montageErrorKey(made.status, made.code) };
    const { response } = made;
    return {
      ok: true,
      blob: await response.blob(),
      timeline: readTimeline(response.headers.get("x-montage-timeline")),
      repeated: response.headers.get("x-montage-repeated") === "1",
      sent: clipsFor(files, settings.output),
      ...(response.headers.get("x-montage-trial") ? { trial: true } : {}),
    };
  } catch {
    // Never the exception: it quotes a URL that was sent with a token.
    return { ok: false, error: "failed" };
  }
}
