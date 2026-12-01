import { supabase } from "@/integrations/supabase/client";
import { montageErrorKey, type MontageErrorKey } from "./montageClient";

// What is in each picture and video, for somebody who cannot see them and has
// to put them in order. The picture is redrawn here before it is sent: smaller,
// and without the location and camera details a phone writes into a photo.

/** The longest side sent to be described. */
const MAX_SIDE = 1024;
/** Four moments of a video, on one picture. */
const VIDEO_CELL = 512;

export type DescribeOutcome =
  | { ok: true; text: string | null }
  | { ok: false; error: MontageErrorKey };

const toJpeg = (canvas: HTMLCanvasElement) => canvas.toDataURL("image/jpeg", 0.82);

function canvasOf(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const paint = canvas.getContext("2d");
  if (!paint) throw new Error("no canvas");
  return { canvas, paint };
}

async function photoPicture(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const { canvas, paint } = canvasOf(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return toJpeg(canvas);
}

const once = (target: EventTarget, name: string, within = 15_000) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${name}`)), within);
    target.addEventListener(name, () => { clearTimeout(timer); resolve(); }, { once: true });
    target.addEventListener("error", () => { clearTimeout(timer); reject(new Error("unreadable")); }, { once: true });
  });

async function videoPicture(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    const ready = once(video, "loadeddata");
    video.src = url;
    await ready;
    const { canvas, paint } = canvasOf(VIDEO_CELL * 2, VIDEO_CELL * 2);
    paint.fillRect(0, 0, canvas.width, canvas.height);
    const length = Number.isFinite(video.duration) ? video.duration : 0;
    for (let i = 0; i < 4; i++) {
      const moved = once(video, "seeked");
      video.currentTime = (length * (i + 0.5)) / 4;
      await moved;
      const scale = VIDEO_CELL / Math.max(video.videoWidth, video.videoHeight, 1);
      const w = video.videoWidth * scale;
      const h = video.videoHeight * scale;
      paint.drawImage(video, (i % 2) * VIDEO_CELL + (VIDEO_CELL - w) / 2, Math.floor(i / 2) * VIDEO_CELL + (VIDEO_CELL - h) / 2, w, h);
    }
    return toJpeg(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const pictureOf = (file: Blob): Promise<string> =>
  file.type.startsWith("video/") ? videoPicture(file) : photoPicture(file);

/** One file described. Counts as one use of the account's daily AI limit. */
export async function describeClip(
  file: Blob,
  lang: string,
  prepare: (file: Blob) => Promise<string> = pictureOf,
): Promise<DescribeOutcome> {
  let image: string;
  try {
    image = await prepare(file);
  } catch {
    // This browser cannot open the file: nothing was sent, so nothing is counted.
    return { ok: true, text: null };
  }
  try {
    const { data, error } = await supabase.functions.invoke("analyze-image", {
      body: { analystId: "montage-describe", image, lang, video: file.type.startsWith("video/") },
    });
    if (error) {
      const status = (error as { context?: { status?: number } }).context?.status ?? 0;
      const reason = montageErrorKey(status);
      // "I could not finish the montage" would be the wrong thing to hear here.
      return { ok: false, error: reason === "failed" ? "errDescribe" : reason };
    }
    const text = (data as { description?: unknown } | null)?.description;
    return { ok: true, text: typeof text === "string" && text.trim() ? text.trim() : null };
  } catch {
    return { ok: false, error: "errDescribe" };
  }
}
