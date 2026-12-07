// Spoken alerts. Watches the readings and says something once when something
// changes. The sentences are the owner's: Lebanese Arabic only.
import { wallClock } from "./monitor.js";

const POLL_MS = 60_000;
const SILENT_MINUTES = 30;
const BATTERY_STEPS = [50, 20, 5];
const REARM_MARGIN = 5;
const SUMMARY_HOUR = 19;
// For alerts that can wait: the free Voice Monkey plan allows 200 a month.
const DAILY_LIMIT = 6;
const MAX_SEND_ATTEMPTS = 3;

const quiet = (hour) => hour >= 23 || hour < 7;
const round = (n) => Math.round(n * 10) / 10;
const SILENT = "الإنفيرتر بطّل يبعت معلومات من أكتر من نص ساعة. تأكد من الواي فاي تبعه.";

function batteryText(step, percent) {
  const p = Math.round(percent);
  if (step <= 5) return `تحذير: البطارية على ${p} بالمية وقرّبت تخلص. طفّي الأشيا التقيلة.`;
  if (step <= 20) return `انتبه: البطارية على ${p} بالمية. خفّف المصروف.`;
  return `البطارية صارت على ${p} بالمية.`;
}

const lowestStep = (percent, margin = 0) =>
  BATTERY_STEPS.filter((step) => (margin ? percent < step + margin : percent <= step)).at(-1) ?? null;

/**
 * What changed since `previous` (undefined on the first look, which only records
 * how things are, apart from a battery that is already low).
 * @returns {{state:object, alerts:{text:string, urgent:boolean}[]}}
 */
export function evaluate(previous, { readings: r, ageMinutes }, { day, hour }) {
  const first = !previous;
  const state = { ...previous };
  const alerts = [];
  const say = (text, urgent = false) => alerts.push({ text, urgent });

  if (ageMinutes >= SILENT_MINUTES) {
    if (!state.silent) say(SILENT);
    state.silent = true;
    return { state, alerts }; // old readings say nothing about now
  }
  state.silent = false;

  if (r.gridOn !== undefined) {
    if (state.gridOn !== undefined && state.gridOn !== r.gridOn) {
      say(r.gridOn ? "إجت كهربا الدولة." : "قطعت كهربا الدولة.");
    }
    state.gridOn = r.gridOn;
  }

  const percent = r.batteryPercent;
  if (percent !== undefined) {
    const reached = lowestStep(percent);
    if (state.step === undefined) {
      state.step = reached;
      if (reached !== null && reached <= 20) say(batteryText(reached, percent), true);
    } else if (reached !== null && (state.step === null || reached < state.step)) {
      state.step = reached;
      say(batteryText(reached, percent), reached <= 20);
    } else if (state.step !== null && percent >= state.step + REARM_MARGIN) {
      state.step = lowestStep(percent, REARM_MARGIN);
    }

    if (percent >= 98 && r.pvWatts > 5 && hour >= 9 && hour < 16 && state.fullDay !== day) {
      if (!first) say("البطارية تعبّت. إذا الشمس قوية، هلق وقت منيح تشغّل السخان أو الغسالة.");
      state.fullDay = day;
    }
  }

  if (r.loadPercent !== undefined) {
    if (r.loadPercent >= 85 && !state.highLoad) {
      say(`انتبه: الحمل عالي، ${Math.round(r.loadPercent)} بالمية من قدرة الإنفيرتر.`, true);
      state.highLoad = true;
    } else if (r.loadPercent < 70) {
      state.highLoad = false;
    }
  }

  if (r.mode !== undefined) {
    const fault = /fault/i.test(r.mode);
    if (fault && !state.fault) say("تحذير: الإنفيرتر عم يعطي عطل.", true);
    state.fault = fault;
  }

  if (hour >= SUMMARY_HOUR && state.summaryDay !== day && r.energyTodayKwh !== undefined) {
    if (!first) {
      say(
        `ملخص اليوم: الألواح أنتجت ${round(r.energyTodayKwh)} كيلو واط ساعة` +
          (percent !== undefined ? `، والبطارية على ${Math.round(percent)} بالمية.` : "."),
      );
    }
    state.summaryDay = day;
  }

  return { state, alerts };
}

/**
 * @param {{monitor:{current:Function}, announce:(text:string)=>Promise<void>,
 *          timeZone?:string, now?:()=>number, log?:(event:object)=>void}} deps
 * @returns {()=>Promise<void>} one look at the inverter
 */
export function createAlerter({ monitor, announce, timeZone = "Asia/Beirut", now = () => Date.now(), log = () => {} }) {
  let state;
  let sentDay = null;
  let sent = 0;
  let attempts = 0;
  let downSince = null;

  return async function tick() {
    const clock = wallClock(now(), timeZone);
    let result;
    try {
      const view = await monitor.current();
      downSince = null;
      result = evaluate(state, view, clock);
    } catch {
      // The platform itself is unreachable: treated like a silent inverter.
      downSince ??= now();
      if (now() - downSince < SILENT_MINUTES * 60_000) return;
      result = evaluate(state, { readings: {}, ageMinutes: SILENT_MINUTES }, clock);
    }

    if (sentDay !== clock.day) {
      sentDay = clock.day;
      sent = 0;
    }
    const due = result.alerts.filter((a) => a.urgent || (!quiet(clock.hour) && sent < DAILY_LIMIT));
    if (due.length) {
      try {
        await announce(due.map((a) => a.text).join(" "));
        sent += 1;
        // Counts and kinds only: these logs are public, the sentences hold readings.
        log({ event: "alert_sent", count: due.length });
      } catch (error) {
        attempts += 1;
        log({ event: "alert_failed", message: String(error?.message ?? "").slice(0, 80) });
        // Keep the old state so the next look says it again, but not forever.
        if (attempts < MAX_SEND_ATTEMPTS) return;
      }
    }
    attempts = 0;
    state = result.state;
  };
}

/** Looks once a minute, never two looks at once. */
export function startAlerts(deps) {
  const tick = createAlerter(deps);
  const loop = async () => {
    await tick().catch((error) => deps.log?.({ event: "alert_error", type: error?.name ?? "Error" }));
    setTimeout(loop, POLL_MS).unref();
  };
  loop();
}
