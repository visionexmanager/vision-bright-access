// Selling Visionex Reader from the chat: who is asking, the buttons, the wording.
// The same shape as Visionex Voice (`voiceSales.ts`), with three plans.

import { isSupportedLanguage } from "./whatsappLanguages.ts";
import { READER_KEYS, READER_TEXT } from "./readerSalesStrings.ts";

/**
 * Where an approved buyer downloads the program (published 2026-12-28). While empty,
 * only the owner is offered it: nobody is sold what they
 * cannot download.
 */
export const READER_URL: string = "https://github.com/visionexmanager/vision-bright-access/releases/download/reader-v1.0.0/VisionexReaderSetup-1.0.0.exe";

export const readerOnSale = (): boolean => READER_URL !== "";

export function readerText(language: string, key: (typeof READER_KEYS)[number], values: Record<string, string> = {}): string {
  const row = READER_TEXT[isSupportedLanguage(language) ? language : "en"];
  const text = row[READER_KEYS.indexOf(key)];
  // With no address yet, the line that would carry it is left out.
  const lines = values.url === "" ? text.split("\n").filter((line) => !line.includes("{url}")).join("\n") : text;
  return lines.replace(/\{(ref|code|url)\}/g, (all, name) => values[name] ?? all);
}

// The program's own WhatsApp button sends «Visionex Reader».
const ASKS = /visionex\s*reader|(?<!صوت\s)(ال)?قار[ئى]\s+(ال)?(كتب|visionex|فيجن)/i;
const LOST = /(رمز|كود)\s*(تفعيل\s*)?(ال)?قار[ئى](?!\s*الشاشة)|reader\s*(activation\s*)?code/i;

const short = (text: string | null | undefined, pattern: RegExp): boolean => {
  const value = (text ?? "").trim();
  return value.length > 0 && value.length <= 80 && !value.startsWith("/") && pattern.test(value);
};

export const asksForReader = (text: string | null | undefined) => short(text, ASKS);
export const asksForReaderCode = (text: string | null | undefined) => short(text, LOST);

export type ReaderPlan = "month" | "year" | "blind_year";
const PLAN_ID: Record<ReaderPlan, string> = {
  month: "reader:buy:month", year: "reader:buy:year", blind_year: "reader:buy:blind",
};

export function readerPlan(id: string | null | undefined): ReaderPlan | null {
  return (Object.keys(PLAN_ID) as ReaderPlan[]).find((plan) => PLAN_ID[plan] === id) ?? null;
}

export function parseReaderDecision(id: string | null | undefined): { approve: boolean; reference: string } | null {
  const match = /^reader:(ok|no):(RR-[0-9A-F]{6})$/.exec(id ?? "");
  return match ? { approve: match[1] === "ok", reference: match[2] } : null;
}

/** The owner frees a code for new computers, or stops it. */
export function parseReaderCommand(text: string | null | undefined): { action: "release" | "revoke"; reference: string } | null {
  const match = /^\/reader\s+(release|stop)\s+(RR-[0-9A-F]{6})$/i.exec((text ?? "").trim());
  return match ? { action: match[1].toLowerCase() === "stop" ? "revoke" : "release", reference: match[2].toUpperCase() } : null;
}

/** Null for anything that is not exactly a code and a computer's id. */
export function readReaderRequest(body: unknown): { code: string; device: string } | null {
  const { code, device } = (body ?? {}) as { code?: unknown; device?: unknown };
  if (typeof code !== "string" || typeof device !== "string") return null;
  if (!/^VR(-[0-9A-F]{4}){4}$/i.test(code.trim()) || !/^[0-9a-f]{64}$/.test(device)) return null;
  return { code: code.trim().toUpperCase(), device };
}

const buttons = (body: string, list: Array<[string, string]>) => ({
  interactive: {
    type: "button" as const,
    body: { text: body },
    action: { buttons: list.map(([id, title]) => ({ type: "reply" as const, reply: { id, title: title.slice(0, 20) } })) },
  },
  text: body,
});

export function readerOffer(language: string) {
  return buttons(`${readerText(language, "title")}\n${readerText(language, "info")}`,
    (Object.keys(PLAN_ID) as ReaderPlan[]).map((plan) => [PLAN_ID[plan], readerText(language, plan)]));
}

const OWNER_PRICE: Record<ReaderPlan, string> = {
  month: "5$ عن شهر", year: "50$ عن سنة", blind_year: "30$ عن سنة، عرض المكفوفين",
};

export function ownerReaderRequest(reference: string, buyer: string, plan: ReaderPlan) {
  return buttons(
    `طلب اشتراك قارئ Visionex رقم ${reference}\nالمشتري: https://wa.me/${buyer.replace(/\D/g, "")}\n${OWNER_PRICE[plan]}. وافق بعد استلام المبلغ.`,
    [[`reader:ok:${reference}`, "قبول"], [`reader:no:${reference}`, "رفض"]],
  );
}
