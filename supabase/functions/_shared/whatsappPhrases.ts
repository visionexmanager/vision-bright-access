// What the phrase base (public.bot_phrases) says a message is about. A close
// match saves a classification call and hands the model a hint. It never
// answers, and never escalates: no phrase maps to "complaint" or
// "human_request", which would stop the assistant for the sender.

import type { Category } from "./whatsappTriage.ts";

export interface PhraseMatch {
  intent: string;
  source: string;
  score: number;
}

export const PHRASE_HINT_SCORE = 0.5;
export const PHRASE_CATEGORY_SCORE = 0.65;
export const PHRASE_TIMEOUT_MS = 800;

const BITEXT: Record<string, Category> = {
  cancel_order: "order", change_order: "order", place_order: "order", track_order: "order",
  delivery_options: "order", delivery_period: "order", change_shipping_address: "order",
  set_up_shipping_address: "order",
  payment_issue: "billing", check_payment_methods: "billing", check_invoice: "billing",
  get_invoice: "billing", get_refund: "billing", track_refund: "billing",
  check_refund_policy: "billing", check_cancellation_fee: "billing",
  create_account: "account", delete_account: "account", edit_account: "account",
  switch_account: "account", recover_password: "account", registration_problems: "account",
  review: "feedback",
};

function best(matches: PhraseMatch[], floor: number): PhraseMatch | null {
  const top = matches[0];
  return top && top.score >= floor ? top : null;
}

export function phraseCategory(matches: PhraseMatch[]): Category | null {
  const top = best(matches, PHRASE_CATEGORY_SCORE);
  if (!top) return null;
  // MASSIVE is requests to an assistant: weather, music, a definition.
  if (top.source === "massive") return "general";
  return BITEXT[top.intent] ?? null;
}

export function phraseDirective(matches: PhraseMatch[]): string | null {
  const top = best(matches, PHRASE_HINT_SCORE);
  if (!top) return null;
  return `A similar known request is of the kind "${top.intent.replace(/_/g, " ")}". Use this only if it fits what was actually written.`;
}

/** Never throws and never waits long: no match is the ordinary case. */
export async function matchPhrases(
  match: () => PromiseLike<{ data: unknown; error: unknown }>,
  timeoutMs = PHRASE_TIMEOUT_MS,
): Promise<PhraseMatch[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expired = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
    const result = await Promise.race([match(), expired]);
    return result && !result.error && Array.isArray(result.data) ? result.data as PhraseMatch[] : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
