// The Alexa skill: the question intents plus the standard ones.
import Alexa from "ask-sdk-core";
import { gapFrom, gapOf } from "./monitor.js";
import { answer, messages } from "./speech.js";

const TOPIC_BY_INTENT = {
  BatteryIntent: "battery",
  LoadIntent: "load",
  SolarIntent: "solar",
  GridIntent: "grid",
  CompareIntent: "compare",
  TodayIntent: "today",
  ModeIntent: "mode",
  StatusIntent: "status",
};

const locale = (input) => Alexa.getLocale(input.requestEnvelope);

// A one-shot question ("ask inverter ...") ends the session after the answer;
// a conversation opened with "open inverter" stays open for the next question.
function reply(input, text) {
  const builder = input.responseBuilder.speak(text);
  return (
    input.requestEnvelope.session?.new
      ? builder.withShouldEndSession(true)
      : builder.reprompt(messages(locale(input)).help)
  ).getResponse();
}

/** @param {{monitor:{current:()=>Promise<{readings:object,ageMinutes:number}>}}} deps */
export function createSkill({ monitor }) {
  const LaunchHandler = {
    canHandle: (input) => Alexa.getRequestType(input.requestEnvelope) === "LaunchRequest",
    handle: (input) => {
      const text = messages(locale(input)).welcome;
      return input.responseBuilder.speak(text).reprompt(messages(locale(input)).help).getResponse();
    },
  };

  const QuestionHandler = {
    canHandle: (input) =>
      Alexa.getRequestType(input.requestEnvelope) === "IntentRequest" &&
      Alexa.getIntentName(input.requestEnvelope) in TOPIC_BY_INTENT,
    async handle(input) {
      const topic = TOPIC_BY_INTENT[Alexa.getIntentName(input.requestEnvelope)];
      const t = messages(locale(input));
      let view;
      try {
        view = await monitor.current();
      } catch (error) {
        return reply(input, t.noData(gapFrom(error)));
      }
      const gap = gapOf(view);
      if (gap) return reply(input, t.noData(gap));
      let text = answer(topic, view.readings, locale(input));
      if (view.ageMinutes >= 2) text += ` ${t.stale(view.ageMinutes)}`;
      return reply(input, text);
    },
  };

  const intent = (...names) => (input) =>
    Alexa.getRequestType(input.requestEnvelope) === "IntentRequest" && names.includes(Alexa.getIntentName(input.requestEnvelope));

  const HelpHandler = {
    canHandle: intent("AMAZON.HelpIntent"),
    handle: (input) => {
      const t = messages(locale(input));
      return input.responseBuilder.speak(t.help).reprompt(t.help).getResponse();
    },
  };

  const StopHandler = {
    canHandle: intent("AMAZON.StopIntent", "AMAZON.CancelIntent", "AMAZON.NavigateHomeIntent"),
    handle: (input) => input.responseBuilder.speak(messages(locale(input)).goodbye).withShouldEndSession(true).getResponse(),
  };

  const FallbackHandler = {
    canHandle: intent("AMAZON.FallbackIntent"),
    handle: (input) => {
      const t = messages(locale(input));
      return input.responseBuilder.speak(t.fallback).reprompt(t.help).getResponse();
    },
  };

  const SessionEndedHandler = {
    canHandle: (input) => Alexa.getRequestType(input.requestEnvelope) === "SessionEndedRequest",
    handle: (input) => input.responseBuilder.getResponse(),
  };

  const ErrorHandler = {
    canHandle: () => true,
    handle(input, error) {
      // Log the kind of failure, never the message: it may carry request details.
      console.error(JSON.stringify({ event: "skill_error", type: error?.name ?? "Error" }));
      return input.responseBuilder.speak(messages(locale(input)).failed).withShouldEndSession(true).getResponse();
    },
  };

  return Alexa.SkillBuilders.custom()
    .addRequestHandlers(LaunchHandler, QuestionHandler, HelpHandler, StopHandler, FallbackHandler, SessionEndedHandler)
    .addErrorHandlers(ErrorHandler)
    .create();
}
