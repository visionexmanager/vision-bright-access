// The free week's one montage of each kind, on WhatsApp.
//
// The subscription gate refuses a free-week number, and that does not change.
// This runs only AFTER the gate has refused, does nothing but the montage
// studio, and reaches no model and no paid provider: a montage is ffmpeg on
// Visionex's own server, and describing pictures is not offered here.
//
// One audio montage and one video montage, counted in SQL
// (`trial_local_take`), so two messages arriving together cannot both take the
// one try. A render that fails hands it back. Somebody who tries again is told
// to subscribe.
//
// A message that is not for the studio is handed back untouched (`false`), so
// everything the gate already does for a refused sender still happens.
//
// Pure apart from its ports. No `Deno`, no fetch, no database.

import { aliasesOf, localized, nodeById } from "./whatsappCatalog.ts";
import type { Language } from "./whatsappCatalog.ts";
import { SUPPORTED_LANGUAGES } from "./whatsappLanguages.ts";
import type { Tappable } from "./whatsappInteractive.ts";
import {
  advanceMontage,
  isMontageTap,
  startMontage,
  type MontageDraft,
  type MontageInput,
  type MontageItem,
  type MontageStep,
} from "./whatsappMontage.ts";
import { montageSay } from "./whatsappMontageStrings.ts";
import { PRICING_URL } from "./subscriptionGate.ts";

export type TrialFeature = "montage_audio" | "montage_video";

export const trialFeatureOf = (output: string | null | undefined): TrialFeature =>
  output === "mp4" ? "montage_video" : "montage_audio";

const folded = (text: string) => text.normalize("NFKC").replace(/[ً-ْ«»"“”.!؟?]/g, "").trim().toLowerCase();

/** Whether a typed message is asking for the studio, by its name in any language or its keywords. */
export function asksForStudio(text: string | null | undefined): boolean {
  const said = folded(text ?? "");
  if (!said) return false;
  const node = nodeById("listen.montage");
  if (!node) return false;
  return SUPPORTED_LANGUAGES.some((language) =>
    [localized(node.title, language), ...aliasesOf(node, language)].some((name) => folded(name) === said));
}

export interface TrialLeft {
  audio: number;
  video: number;
}

export interface TrialStudioPorts {
  /** What is left of the two tries; null when this number is not on the free week. */
  left(): Promise<TrialLeft | null>;
  take(feature: TrialFeature): Promise<boolean>;
  release(feature: TrialFeature): Promise<void>;
  /** The files kept for this draft, in the order sent. */
  items(draftId: string): Promise<MontageItem[]>;
  keep(draft: MontageDraft, item: MontageItem): Promise<void>;
  /** Remember the draft, or forget it. */
  save(draft: MontageDraft | null): Promise<void>;
  send(message: Tappable): Promise<void>;
  say(text: string): Promise<void>;
  /**
   * Queue the render. "limit" when today's renders are used up: a failed render
   * hands the try back, so the daily ceiling is what stops an endless retry.
   */
  queue(draft: MontageDraft, feature: TrialFeature): Promise<"queued" | "limit" | "failed">;
  /** How many renders a day allows, for the sentence that says so. */
  dailyLimit: number;
  newDraftId(): string;
}

const subscribe = (key: "trialUsed" | "trialAllUsed", language: Language) =>
  montageSay(key, language).replace("{url}", PRICING_URL);

/**
 * One message from a number the gate refused. True when the studio took it,
 * false when it is not the studio's and the gate's own path should carry on.
 */
export async function runMontageTrialTurn(
  ports: TrialStudioPorts,
  turn: {
    draft: MontageDraft | null;
    input: MontageInput | null;
    language: Language;
  },
): Promise<boolean> {
  const { input, language } = turn;
  // A draft opened with a subscription is not continued without one.
  const draft = turn.draft?.trial ? turn.draft : null;
  if (!input) return false;
  const opening = !draft && (
    (input.kind === "text" && asksForStudio(input.text)) ||
    (input.kind === "tap" && isMontageTap(input.id))
  );
  if (!draft && !opening) return false;

  const left = await ports.left();
  // Not on the free week: nothing here is theirs.
  if (!left) return false;

  if (!draft) {
    if (left.audio + left.video <= 0) {
      await ports.say(subscribe("trialAllUsed", language));
      return true;
    }
    const first = startMontage(language, ports.newDraftId());
    await ports.save({ ...first.draft!, trial: true });
    await ports.say(montageSay("trialIntro", language));
    await ports.send(first.message!);
    return true;
  }

  // Asking for the studio again while it is open starts it over.
  if (input.kind === "text" && asksForStudio(input.text)) {
    return runMontageTrialTurn(ports, { draft: null, input, language });
  }

  const step: MontageStep | null = advanceMontage({ ...draft, items: await ports.items(draft.draftId) }, input, language);
  if (!step) return false;
  if (step.collect && step.draft) {
    await ports.keep(step.draft, step.collect);
    return true;
  }
  // No description is offered to a trial draft; an old button cannot start one.
  if (step.describe) return true;

  if (step.render) {
    const feature = trialFeatureOf(step.render.output);
    if (!(await ports.take(feature))) {
      await ports.save(null);
      await ports.say(subscribe("trialUsed", language));
      return true;
    }
    // One render is the try: the draft ends here, with no second go from its buttons.
    await ports.save(null);
    const queued = await ports.queue(step.render, feature);
    if (queued !== "queued") {
      await ports.release(feature);
      await ports.say(queued === "limit"
        ? montageSay("limit", language).replace("{limit}", String(ports.dailyLimit))
        : montageSay("failed", language));
      return true;
    }
    await ports.say(montageSay("queued", language));
    return true;
  }

  await ports.save(step.draft);
  if (step.message) await ports.send(step.message);
  else if (step.note) await ports.say(step.note);
  return true;
}
