// Selling Visionex Voice from the chat: who is asking, the buttons, the wording.
// Open to everyone, subscriber or not: the voice is bought on its own.

import { isSupportedLanguage } from "./whatsappLanguages.ts";
import { VOICE_KEYS, VOICE_TEXT } from "./voiceSalesStrings.ts";

export const VOICE_URL = "https://visionex.app/voice";

export function voiceText(language: string, key: (typeof VOICE_KEYS)[number], values: Record<string, string> = {}): string {
  const row = VOICE_TEXT[isSupportedLanguage(language) ? language : "en"];
  return row[VOICE_KEYS.indexOf(key)].replace(/\{(ref|code|url)\}/g, (all, name) => values[name] ?? all);
}

// A short message that is plainly about our voice. "NVDA" alone stays a question
// for the assistant: many people ask how to use it.
const ASKS = /visionex\s*voice|الناطق|صوت\s+(ال)?(قارئ|visionex|فيجن)|صوت[^\n]{0,20}nvda|nvda[^\n]{0,20}(صوت|voice)|voice[^\n]{0,20}nvda/i;

export function asksForVoice(text: string | null | undefined): boolean {
  const value = (text ?? "").trim();
  return value.length > 0 && value.length <= 80 && !value.startsWith("/") && ASKS.test(value);
}

/** Sent by offers from before there were two plans; read as the yearly one. */
export const VOICE_BUY_ID = "voice:buy";
export const VOICE_MONTH_ID = "voice:buy:month";
export const VOICE_YEAR_ID = "voice:buy:year";
export type VoicePlan = "month" | "year";

export function voicePlan(id: string | null | undefined): VoicePlan | null {
  if (id === VOICE_MONTH_ID) return "month";
  return id === VOICE_YEAR_ID || id === VOICE_BUY_ID ? "year" : null;
}
export const VOICE_LOST_ID = "voice:lost";

// «رمز الصوت» typed by someone who lost it.
const LOST = /(رمز|كود)\s*(ال)?(صوت|تفعيل)|voice\s*(activation\s*)?code/i;

export function asksForVoiceCode(text: string | null | undefined): boolean {
  const value = (text ?? "").trim();
  return value.length > 0 && value.length <= 80 && !value.startsWith("/") && LOST.test(value);
}

export function parseVoiceDecision(id: string | null | undefined): { approve: boolean; reference: string } | null {
  const match = /^voice:(ok|no):(VV-[0-9A-F]{6})$/.exec(id ?? "");
  return match ? { approve: match[1] === "ok", reference: match[2] } : null;
}

/** The owner frees a code for a new computer, or stops it. */
export function parseVoiceCommand(text: string | null | undefined): { action: "release" | "revoke"; reference: string } | null {
  const match = /^\/voice\s+(release|stop)\s+(VV-[0-9A-F]{6})$/i.exec((text ?? "").trim());
  return match ? { action: match[1].toLowerCase() === "stop" ? "revoke" : "release", reference: match[2].toUpperCase() } : null;
}

const buttons = (body: string, list: Array<[string, string]>) => ({
  interactive: {
    type: "button" as const,
    body: { text: body },
    action: { buttons: list.map(([id, title]) => ({ type: "reply" as const, reply: { id, title: title.slice(0, 20) } })) },
  },
  text: body,
});

export function voiceOffer(language: string) {
  return buttons(`${voiceText(language, "title")}\n${voiceText(language, "info")}`, [
    [VOICE_MONTH_ID, voiceText(language, "month")], [VOICE_YEAR_ID, voiceText(language, "year")], [VOICE_LOST_ID, voiceText(language, "lost")],
  ]);
}

export function ownerVoiceRequest(reference: string, buyer: string, plan: VoicePlan) {
  return buttons(
    `طلب شراء صوت Visionex رقم ${reference}\nالمشتري: https://wa.me/${buyer.replace(/\D/g, "")}\n${plan === "month" ? "2$ عن شهر" : "20$ عن سنة"}. وافق بعد استلام المبلغ.`,
    [[`voice:ok:${reference}`, "قبول"], [`voice:no:${reference}`, "رفض"]],
  );
}
