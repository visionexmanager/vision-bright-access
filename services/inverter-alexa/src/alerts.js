// Alerts to the owner's phone. Watches the readings and says something once when something
// changes. The sentences are the owner's: Lebanese Arabic only.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { arDuration, arPower, week } from "./insights.js";
import { gapFrom, gapOf, wallClock } from "./monitor.js";
import { heldBack, messages } from "./speech.js";
import { eveningSky, morningSky } from "./weather.js";

const POLL_MS = 60_000;
const SILENT_MINUTES = 30;
const BATTERY_STEPS = [50, 20, 5];
const REARM_MARGIN = 5;
const SUMMARY_HOUR = 19;
const MAX_SEND_ATTEMPTS = 3;
const STATE_LIFE_MS = 24 * 60 * 60 * 1000;
const NIGHT_LOAD_WATTS = 800;
const GRID_CHARGE_WATTS = 300; // more than the panels could be giving
const WEAK_SOLAR_WATTS = 300;
// "Heavy load against the panels": only loads worth switching off, and only
// while the sun is the thing meant to carry them.
const HEAVY_LOAD_WATTS = 800;
const CLOSE_TO_PRODUCTION = 0.85;
const DRAIN_WATTS = 150; // less than this out of the battery is noise
const SHORT_MINUTES = 4;
const CLEAR_MINUTES = 15;
const TIMERS = ["nightSince", "chargeSince", "weakSince", "shortSince", "clearSince"];

const quiet = (hour) => hour >= 23 || hour < 7;
const round = (n) => Math.round(n * 10) / 10;
const SILENT = "المعلومات مقطوعة من أكتر من نص ساعة.";

function batteryText(step, percent) {
  const p = Math.round(percent);
  if (step <= 5) return `تحذير: البطارية على ${p} بالمية وقرّبت تخلص. طفّي الأشيا التقيلة.`;
  if (step <= 20) return `انتبه: البطارية على ${p} بالمية. خفّف المصروف.`;
  return `البطارية صارت على ${p} بالمية.`;
}

const lowestStep = (percent, margin = 0) =>
  BATTERY_STEPS.filter((step) => (margin ? percent < step + margin : percent <= step)).at(-1) ?? null;

// True once `condition` has held for `minutes` without a break.
function held(state, key, condition, at, minutes) {
  if (!condition) {
    delete state[key];
    return false;
  }
  state[key] ??= at;
  return at - state[key] >= minutes * 60_000;
}

function morning(percent, low, today) {
  const lines = [`صباح الخير. البطارية على ${Math.round(percent)} بالمية`];
  if (low !== undefined) lines[0] += `، وأوطى شي بالليل وصلت ${Math.round(low)}`;
  lines[0] += ".";
  if (today?.seenMinutes >= 4 * 60) {
    lines.push(
      today.gridMinutes ? `من نص الليل كهربا الدولة إجت ${arDuration(today.gridMinutes)}.` : "من نص الليل ما إجت كهربا الدولة.",
    );
  }
  return lines.join(" ");
}

/**
 * What was already seen and said, kept across restarts: without it the first
 * look after one only records, and a grid that came meanwhile is never told.
 * Running timers are not kept: they mean "without a break".
 */
function restoreState(file, at) {
  if (!file) return undefined;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    return saved?.state && at - saved.at < STATE_LIFE_MS ? saved.state : undefined;
  } catch {
    return undefined; // nothing saved yet
  }
}

function keepState(file, state, at, log) {
  if (!file) return;
  const lasting = Object.fromEntries(Object.entries(state).filter(([key]) => !TIMERS.includes(key) && key !== "blindSince"));
  try {
    writeFileSync(`${file}.tmp`, JSON.stringify({ at, state: lasting }));
    renameSync(`${file}.tmp`, file);
  } catch (error) {
    log({ event: "alerts_not_saved", code: error?.code ?? "unknown" });
  }
}

/** Where the load stands against the panels, or null when there is nothing to say. */
export function overPanels(r, hour, autoCut = false) {
  if (hour < 8 || hour >= 17 || r.pvWatts === undefined || !(r.loadWatts >= HEAVY_LOAD_WATTS)) return null;
  const draining = (r.dischargeAmps ?? 0) * (r.batteryVolts ?? 0) > DRAIN_WATTS;
  // With a full battery the panels give only what is used, so "close" means nothing.
  const close = !heldBack(r) && r.loadWatts >= r.pvWatts * CLOSE_TO_PRODUCTION;
  if (!draining && !close) return null;
  const over = draining || r.loadWatts > r.pvWatts;
  const source = draining ? " الفرق عم يجي من البطارية." : over && r.gridOn ? " الفرق عم يجي من كهربا الدولة." : "";
  return {
    text:
      `انتبه: المصروف ${over ? "أعلى من" : "قرّب من"} إنتاج الألواح. البيت عم يصرف ${arPower(r.loadWatts)}، ` +
      `والألواح عم تعطي ${arPower(r.pvWatts)}.${source} ` +
      (autoCut && draining ? "إذا ضل هيك كم دقيقة، بفصل المفتاح." : "طفّي الحمل التقيل."),
    urgent: draining,
  };
}

/**
 * What changed since `previous` (undefined on the first look, which only records
 * how things are, apart from a battery that is already low).
 * `history` is only needed for the morning and weekly reports, and `sky` (the
 * forecast, when there is one) only adds to those.
 * @returns {{state:object, alerts:{text:string, urgent:boolean, grid?:boolean}[]}}
 */
export function evaluate(previous, view, { day, hour, at = 0, autoCut = false }, history, sky) {
  const r = view.readings;
  const first = !previous;
  const state = { ...previous };
  const alerts = [];
  // `call`: an emergency, which also rings the owner's phone.
  const say = (text, urgent = false, call = false) => alerts.push({ text, urgent, ...(call && { call }) });

  const gap = view.gap ?? gapOf(view);
  if (gap) {
    for (const timer of TIMERS) delete state[timer];
    state.blindSince ??= at;
    const long = view.ageMinutes >= SILENT_MINUTES || at - state.blindSince >= SILENT_MINUTES * 60_000;
    if (long && !state.silent) {
      say(`${SILENT} ${messages("ar-SA").noData(gap)}`);
      state.silent = true;
    }
    return { state, alerts }; // old readings say nothing about now
  }
  state.silent = false;
  delete state.blindSince;

  if (r.gridOn !== undefined) {
    if (state.gridOn !== undefined && state.gridOn !== r.gridOn) {
      // Marked: these are also what the grid-only group is told.
      alerts.push({ text: r.gridOn ? "إجت كهربا الدولة." : "قطعت كهربا الدولة.", urgent: false, grid: true });
    }
    state.gridOn = r.gridOn;
  }

  const percent = r.batteryPercent;
  if (percent !== undefined) {
    const reached = lowestStep(percent);
    if (state.step === undefined) {
      state.step = reached;
      if (reached !== null && reached <= 20) say(batteryText(reached, percent), true, true);
    } else if (reached !== null && (state.step === null || reached < state.step)) {
      state.step = reached;
      say(batteryText(reached, percent), reached <= 20, reached <= 20);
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
      say(`انتبه: الحمل عالي، ${Math.round(r.loadPercent)} بالمية من قدرة الإنفيرتر.`, true, true);
      state.highLoad = true;
    } else if (r.loadPercent < 70) {
      state.highLoad = false;
    }
  }

  if (r.mode !== undefined) {
    const fault = /fault/i.test(r.mode);
    if (fault && !state.fault) say("تحذير: الإنفيرتر عم يعطي عطل.", true, true);
    state.fault = fault;
  }

  // Each of these is said at most once a day.
  const once = (key, text, urgent) => {
    if (state[key] === day) return;
    state[key] = day;
    say(text, urgent);
  };

  const heavyNight = hour < 6 && r.loadWatts > NIGHT_LOAD_WATTS;
  if (held(state, "nightSince", heavyNight, at, 15)) {
    // It rings only when the battery is what is paying for it.
    once("nightDay", `انتبه: البيت عم يصرف ${arPower(r.loadWatts)} بالليل من أكتر من ربع ساعة. في شي تقيل شغّال؟`, r.gridOn === false);
  }

  // Said once, then again only after the load has stayed clear for a while.
  const short = overPanels(r, hour, autoCut);
  if (held(state, "shortSince", Boolean(short), at, SHORT_MINUTES) && !state.shortSaid) {
    say(short.text, short.urgent);
    state.shortSaid = true;
  }
  if (held(state, "clearSince", !short, at, CLEAR_MINUTES)) state.shortSaid = false;

  const gridCharge = (r.chargeAmps ?? 0) * (r.batteryVolts ?? 0) - (r.pvWatts ?? 0);
  const chargingByDay = hour >= 9 && hour < 15 && r.gridOn === true && gridCharge > GRID_CHARGE_WATTS;
  if (held(state, "chargeSince", chargingByDay, at, 20)) {
    once(
      "chargeDay",
      `كهربا الدولة عم تشحن البطارية بالنهار (حوالي ${arPower(gridCharge)}). إذا ما بدك هيك، اسأل يلي ركّب النظام عن إعداد أولوية الشحن (Charger Source Priority).`,
    );
  }

  const weak = hour >= 11 && hour < 14 && r.pvWatts < WEAK_SOLAR_WATTS && percent < 80;
  if (held(state, "weakSince", weak, at, 30)) {
    once("weakDay", `الإنتاج ضعيف بنص النهار: ${arPower(r.pvWatts)}، والبطارية على ${Math.round(percent)} بالمية. يمكن غيم، أو الألواح بدها تنضيف، أو في شي فاصل.`);
  }

  if (percent !== undefined) {
    if (hour < 7) {
      state.low = state.lowDay === day ? Math.min(state.low, percent) : percent;
      state.lowDay = day;
    } else if (hour < 10 && state.morningDay !== day) {
      const report = morning(percent, state.lowDay === day ? state.low : undefined, history?.day(day));
      if (!first) say([report, morningSky(sky, { day })].filter(Boolean).join("\n"));
      state.morningDay = day;
    }
  }

  const sunday = new Date(`${day}T00:00:00Z`).getUTCDay() === 0;
  if (history && sunday && hour >= SUMMARY_HOUR && state.weekDay !== day) {
    if (!first) say(`تقرير الأسبوع: ${week(history.days(), { day, hour })}`);
    state.weekDay = day;
  }

  if (hour >= SUMMARY_HOUR && state.summaryDay !== day && r.energyTodayKwh !== undefined) {
    if (!first) {
      const summary =
        `ملخص اليوم: الألواح أنتجت ${round(r.energyTodayKwh)} كيلو واط ساعة` +
        (percent !== undefined ? `، والبطارية على ${Math.round(percent)} بالمية.` : ".");
      say([summary, eveningSky(sky, { day })].filter(Boolean).join("\n"));
    }
    state.summaryDay = day;
  }

  return { state, alerts };
}

/**
 * @param {{monitor:{current:Function}, announce:(text:string, options:{silent:boolean})=>Promise<void>,
 *          announceGrid?:(text:string, options:{silent:boolean})=>Promise<void>, weather?:{get:Function},
 *          loadSwitch?:{active:boolean, step:Function}, heaters?:{active:boolean, step:Function, yielding:boolean},
 *          timeZone?:string, now?:()=>number, log?:(event:object)=>void,
 *          history?:object, mute?:{until:number}}} deps
 * @returns {()=>Promise<void>} one look at the inverter
 */
export function createAlerter({
  monitor, announce, announceGrid, weather, loadSwitch, heaters, plugs, orders, history, ring, mute = { until: 0 },
  timeZone = "Asia/Beirut", now = () => Date.now(), log = () => {}, file = "",
}) {
  let state = restoreState(file, now());
  let attempts = 0;
  let downSince = null;

  return async function tick() {
    const clock = {
      ...wallClock(now(), timeZone), at: now(), autoCut: Boolean(loadSwitch?.active),
      heavyOff: Boolean(loadSwitch?.data?.cut), // the heavy-load switch is off: no heater comes back yet
    };
    let result;
    let switched = [];
    // The owner's orders are followed and told first, whatever else happens.
    if (orders?.order) {
      const seen = await monitor.current().catch(() => null);
      const gridOn = seen && !gapOf(seen) ? seen.readings.gridOn : undefined;
      const ordered = await orders.tick({ gridOn }, clock);
      if (ordered.length) {
        try {
          await announce(ordered.map((a) => a.text).join("\n"), { silent: false });
        } catch (error) {
          log({ event: "alert_failed", message: String(error?.message ?? "").slice(0, 80) });
        }
      }
    }
    // The forecast only decorates the reports; it never delays or stops an alert.
    const sky = await weather?.get().catch(() => null);
    try {
      const view = await monitor.current();
      downSince = null;
      // Old or undated readings are neither recorded nor acted on.
      const blind = gapOf(view);
      const usable = blind ? { readings: {}, ageMinutes: view.ageMinutes } : view;
      if (!blind) history?.record(view);
      result = evaluate(state, view, clock, history, sky);
      // Acted on before anything is sent: a Telegram outage must not stop it.
      // The heaters go first, then the washing machines' plugs, then the heavy-load
      // switch: each waits while the one before it may still be enough.
      const heated = (await heaters?.step(usable, { ...clock, plugsOff: Boolean(plugs?.active && plugs.data.cut) }, sky)) ?? [];
      clock.heatersFirst = Boolean(heaters?.yielding);
      const unplugged = (await plugs?.step(usable, clock, sky)) ?? [];
      clock.heatersFirst ||= Boolean(plugs?.yielding);
      switched = [...heated, ...unplugged, ...((await loadSwitch?.step(usable, clock, sky)) ?? [])];
    } catch (error) {
      // The platform itself is unreachable: treated like a silent inverter.
      downSince ??= now();
      if (now() - downSince < SILENT_MINUTES * 60_000) return;
      result = evaluate(state, { readings: {}, ageMinutes: SILENT_MINUTES, gap: gapFrom(error) }, clock);
    }

    // Not waited for: a call lasts half a minute, and a Telegram outage must not stop it.
    if ([...switched, ...result.alerts].some((a) => a.call)) ring?.();

    // What the switch did is told on its own, once, whatever happens to the rest.
    if (switched.length) {
      const hush = (quiet(clock.hour) || clock.at < mute.until) && !switched.some((a) => a.urgent);
      try {
        await announce(switched.map((a) => a.text).join("\n"), { silent: hush });
      } catch (error) {
        log({ event: "alert_failed", message: String(error?.message ?? "").slice(0, 80) });
      }
    }

    const due = result.alerts;
    // At night, or when asked to hush, only an urgent message makes the phone
    // ring; the rest still arrive.
    const silent = (quiet(clock.hour) || clock.at < mute.until) && !due.some((a) => a.urgent);
    if (due.length) {
      try {
        await announce(due.map((a) => a.text).join("\n"), { silent });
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
    keepState(file, state, clock.at, log);

    // Sent after the owner's own, once: its failure must not repeat theirs.
    const grid = due.filter((a) => a.grid);
    if (grid.length && announceGrid) {
      try {
        await announceGrid(grid.map((a) => a.text).join("\n"), { silent: quiet(clock.hour) });
      } catch (error) {
        log({ event: "grid_alert_failed", message: String(error?.message ?? "").slice(0, 80) });
      }
    }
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
