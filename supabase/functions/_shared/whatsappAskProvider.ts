// The production side of the provider seam.
//
// One adapter, ten lines of substance: take the request `whatsappAsk.ts` built,
// hand it to the registry's existing fallback chain, collect the stream, and
// report which provider actually answered.
//
// What this file deliberately does **not** do is decide anything. It does not
// choose providers, order them, retry them or know their names — all of that is
// `assistantTargets("whatsapp-support")` in `assistants.ts`, and is passed
// straight through. A second place that knows the order would be a second thing
// to keep in step — which is why the order is not written here, not even as a
// comment: it has already changed once, and a stale copy of it in prose is the
// same bug as a stale copy of it in code.
//
// It lives apart from `whatsappAsk.ts` for one concrete reason: `aiProvider.ts`
// reads `Deno.env`, and a test that imported it would drag Deno's globals into
// the app's TypeScript project. The pure module has no provider import at all,
// so a test can drive the whole ask with a function of its own.

import { collectStream } from "./whatsapp.ts";
import { orderTargets, streamChatCompletionWithFallback, type ProviderTarget } from "./aiProvider.ts";
import { COUNCIL_TARGETS, getAssistant } from "./assistants.ts";
import { COUNCIL_SIZE } from "./whatsappCouncil.ts";
import type { AskProvider, AskRequest, AskResult } from "./whatsappAsk.ts";

/** The assistant this channel answers as. Registered in `assistants.ts`. */
export const WHATSAPP_ASSISTANT_ID = "whatsapp-support";

/**
 * The registry's chain, as an `AskProvider`.
 *
 * Errors are left to propagate exactly as they arrive: `askAssistant` turns a
 * `ProviderError` into a status number and drops everything else about it,
 * which is the only place that decision should live.
 */
export function chainProvider(assistantId = WHATSAPP_ASSISTANT_ID): AskProvider {
  return async (request: AskRequest): Promise<AskResult> => {
    const assistant = getAssistant(assistantId);
    if (!assistant) throw new Error(`${assistantId} assistant is not registered`);

    const { result, provider, model } = await streamChatCompletionWithFallback({
      targets: assistant.targets,
      system: request.system,
      messages: request.messages.map((turn) => ({ role: turn.role, content: turn.content })),
      maxTokens: request.maxTokens,
    });

    return { text: await collectStream(result), provider, model };
  };
}

/** One provider per seat, those in good standing first. */
export function councilMembers(): AskProvider[] {
  const seats = new Map<string, ProviderTarget>();
  for (const target of orderTargets(COUNCIL_TARGETS, "chat", "stream")) {
    if (!seats.has(target.provider)) seats.set(target.provider, target);
  }
  return [...seats.values()].slice(0, COUNCIL_SIZE).map((target) => async (request: AskRequest) => {
    const { result, provider, model } = await streamChatCompletionWithFallback({
      targets: [target],
      system: request.system,
      messages: request.messages.map((turn) => ({ role: turn.role, content: turn.content })),
      maxTokens: request.maxTokens,
    });
    return { text: await collectStream(result), provider, model };
  });
}
