// The website's request to describe one of a montage's pictures. The caller is
// already signed in, subscribed and charged against their daily limit.

import { ProviderError } from "./aiProvider.ts";
import { DESCRIBE_QUESTION, DESCRIBE_VIDEO_QUESTION, MAX_DESCRIPTION_CHARS } from "./whatsappMontageDescribe.ts";
import { montageDescribePrompt } from "./whatsappMontage.ts";
import { isSupportedLanguage, LANGUAGE_ENDONYM } from "./whatsappLanguages.ts";

export const MONTAGE_DESCRIBE_ID = "montage-describe";

/**
 * The vision call, handed in by the function: the module that makes it loads a
 * server-only library, and this file's rules are tested without one.
 */
export type Understand = (params: {
  bytes: Uint8Array;
  mimeType: string;
  question: string;
  languageName: string;
  systemPrompt: string;
}) => Promise<{ readable: boolean; answer: string } | null>;
/** The page sends a redrawn JPEG of about a thousand pixels; this is far above it. */
const MAX_IMAGE_CHARS = 2_000_000;
const PREFIX = "data:image/jpeg;base64,";

export async function describeForMontage(
  params: { image: unknown; lang: unknown; video: boolean },
  understand: Understand,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { image } = params;
  if (typeof image !== "string" || !image.startsWith(PREFIX) || image.length > MAX_IMAGE_CHARS) {
    return { status: 400, body: { error: "Image data is required" } };
  }
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(image.slice(PREFIX.length)), (c) => c.charCodeAt(0));
  } catch {
    return { status: 400, body: { error: "Image data is required" } };
  }
  const lang = typeof params.lang === "string" && isSupportedLanguage(params.lang) ? params.lang : "en";
  const languageName = LANGUAGE_ENDONYM[lang];
  try {
    const seen = await understand({
      bytes,
      mimeType: "image/jpeg",
      question: params.video ? DESCRIBE_VIDEO_QUESTION : DESCRIBE_QUESTION,
      languageName,
      systemPrompt: montageDescribePrompt(languageName),
    });
    if (!seen) return { status: 503, body: { error: "No description service is available right now" } };
    const description = seen.readable ? [...seen.answer.replace(/\s+/g, " ").trim()].slice(0, MAX_DESCRIPTION_CHARS).join("") : "";
    return { status: 200, body: { description } };
  } catch (e) {
    const limited = e instanceof ProviderError && e.status === 429;
    return { status: limited ? 429 : 503, body: { error: "No description service is available right now" } };
  }
}
