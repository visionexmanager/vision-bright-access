// Describing a montage's pictures and videos, and reading the new order back.
//
// A sender who cannot see their files orders them by these sentences, so each
// file is described on its own: tried on one numbered sheet of six, the live
// model kept the numbers straight but called a living swan a statue.
//
// Each description that is delivered counts as one operation of the sender's
// daily allowance, the rule every picture on this channel follows. Nothing is
// charged for a file that could not be described.
//
// Pure apart from the ports it is handed. No `Deno`, no fetch, no database.

/** Said to the model with each picture. Never empty: an empty one is replaced by a customer-support question. */
export const DESCRIBE_QUESTION = "Describe this picture.";
export const DESCRIBE_VIDEO_QUESTION =
  "The picture is a sheet of frames from one short video, in order from left to right and top to bottom. " +
  "Describe what the video shows, as one video.";

/** Longest description repeated to the sender, so that twelve fit in one message. */
export const MAX_DESCRIPTION_CHARS = 280;
/** Two at a time: quicker than one, and gentle on a free provider's rate limit. */
const AT_ONCE = 2;

export interface DescribeClip {
  id: string;
  kind: "image" | "video" | "audio";
}

export interface Picture {
  bytes: Uint8Array;
  mimeType: string;
}

export interface DescribePorts {
  /**
   * The picture as it may leave the server: downloaded, checked and stripped of
   * its metadata, or for a video, its frames. Null when it cannot be sent.
   */
  picture(clip: DescribeClip): Promise<Picture | null>;
  /** One sentence, or null when no model could say what is there. */
  describe(picture: Picture, video: boolean): Promise<string | null>;
  /** Called once for each description obtained. */
  charge(kind: "image" | "video"): Promise<void>;
}

export interface Description {
  /** The file's number among the pictures and videos, as they were sent. */
  n: number;
  video: boolean;
  /** Null when it could not be described; "limit" files were never tried. */
  text: string | null;
  skipped?: boolean;
}

/** Describe at most `allowed` of the clips, in order. Never throws. */
export async function describeClips(
  clips: readonly DescribeClip[],
  allowed: number,
  ports: DescribePorts,
): Promise<Description[]> {
  const results: Description[] = clips.map((clip, i) => ({
    n: i + 1,
    video: clip.kind === "video",
    text: null,
    ...(i >= allowed ? { skipped: true } : {}),
  }));
  let next = 0;
  const work = async () => {
    while (next < Math.min(clips.length, allowed)) {
      const i = next++;
      try {
        const picture = await ports.picture(clips[i]);
        if (!picture) continue;
        const said = (await ports.describe(picture, results[i].video))?.replace(/\s+/g, " ").trim();
        if (!said) continue;
        results[i].text = [...said].slice(0, MAX_DESCRIPTION_CHARS).join("");
        await ports.charge(results[i].video ? "video" : "image");
      } catch {
        // One file that fails leaves the others to be described.
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return results;
}

type Checked = { ok: true; bytes: Uint8Array; mimeType?: string } | { ok: false };

/** The server's own tools, handed in by the webhook. */
export interface PictureTools {
  download(clip: { id: string; kind: "image" | "video" }): Promise<{ ok: true; bytes: Uint8Array; mimeType: string } | { ok: false }>;
  /** A video as one picture of several of its frames. */
  frames(bytes: Uint8Array): Promise<Checked>;
  /** Another picture format made into one the readers take. */
  normalise(file: { bytes: Uint8Array; mimeType: string }): Promise<{ ok: true; bytes: Uint8Array; mimeType: string } | { ok: false }>;
  /** The checks every photograph on this channel passes, and the removal of its metadata. */
  inspect(bytes: Uint8Array, mimeType: string): Checked;
  understand(params: {
    bytes: Uint8Array;
    mimeType: string;
    question: string;
    languageName: string;
    systemPrompt: string;
  }): Promise<{ readable: boolean; answer: string } | null>;
}

/**
 * How a montage's file becomes a sentence. A photo leaves the server only after
 * the checks, and only as the stripped copy: it carries no location and no
 * camera details. A video leaves as frames this server drew.
 */
export function picturePorts(
  tools: PictureTools,
  languageName: string,
  systemPrompt: string,
): Pick<DescribePorts, "picture" | "describe"> {
  return {
    picture: async (clip) => {
      if (clip.kind !== "image" && clip.kind !== "video") return null;
      const file = await tools.download({ id: clip.id, kind: clip.kind });
      if (!file.ok) return null;
      if (clip.kind === "video") {
        const sheet = await tools.frames(file.bytes);
        return sheet.ok ? { bytes: sheet.bytes, mimeType: "image/jpeg" } : null;
      }
      const readable = await tools.normalise({ bytes: file.bytes, mimeType: file.mimeType });
      if (!readable.ok) return null;
      const checked = tools.inspect(readable.bytes, readable.mimeType);
      return checked.ok ? { bytes: checked.bytes, mimeType: readable.mimeType } : null;
    },
    describe: async (picture, video) => {
      const said = await tools.understand({
        ...picture,
        question: video ? DESCRIBE_VIDEO_QUESTION : DESCRIBE_QUESTION,
        languageName,
        systemPrompt,
      });
      return said?.readable ? said.answer : null;
    },
  };
}

/** Where each script's zero sits. Full-width digits are folded by NFKC. */
const ZEROS = [0x30, 0x660, 0x6f0, 0x966, 0x9e6];

const asAscii = (text: string): string =>
  [...text.normalize("NFKC")].map((c) => {
    const code = c.codePointAt(0)!;
    const zero = ZEROS.find((z) => code >= z && code <= z + 9);
    return zero === undefined ? c : String(code - zero);
  }).join("");

/**
 * A new order typed by the sender, such as "3 1 2". Null when the message is
 * not one at all, "bad" when it is numbers that do not fit the list.
 */
export function readOrder(text: string, count: number): number[] | "bad" | null {
  const plain = asAscii(text).trim();
  if (!/\d/.test(plain) || !/^[\d\s,،、.;:\-–>→/|]+$/.test(plain)) return null;
  let tokens: string[] = plain.match(/\d+/g) ?? [];
  // "312" for three files: with fewer than ten, each digit is a file.
  if (tokens.length === 1 && tokens[0].length > 1 && count < 10) tokens = [...tokens[0]];
  const numbers = tokens.map(Number);
  const fits = numbers.every((n) => n >= 1 && n <= count) && new Set(numbers).size === numbers.length;
  return fits ? numbers : "bad";
}

/** An order the sender can copy, for as many files as there are. */
export const orderExample = (count: number): string => (count >= 3 ? "3 1 2" : count === 2 ? "2 1" : "1");
