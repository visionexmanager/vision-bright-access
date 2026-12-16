// The one thing in this service that acts on the house: the switch that feeds
// the heavy loads. Turning it off or on is a command to Tuya's cloud (tuya.js),
// or else a call to a secret URL that runs an Alexa routine. Neither proves the
// load went away, so the load is read again afterwards.
//
// Off until the owner turns it on from their chat. It switches off only while
// the battery is paying for a heavy load, and switches back on only what it has
// seen go off itself.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { arPower } from "./insights.js";
import { heldBack } from "./speech.js";

const HEAVY_LOAD_WATTS = 800;
const DRAIN_WATTS = 300; // out of the battery: a real shortage
const CALM_WATTS = 100; // less than this out of the battery is none
const SHORT_MINUTES = 6; // longer than the warning, and more than one sample
const VERIFY_MINUTES = 6;
const READY_MINUTES = 10;
const MIN_OFF_MINUTES = 20; // doubled after each further cut the same day
const MAX_OFF_MINUTES = 80;
const MAX_CUTS_A_DAY = 4;
const DROP_WATTS = 300; // less of a drop than this and the switch did not obey
const ROOM_MARGIN = 1.1;
const INVERTER_MARGIN = 0.95;
const MAX_AGE_MINUTES = 10;
const TIMEOUT_MS = 10_000;

const MINUTE = 60_000;
const httpsUrl = (text) => (/^https:\/\/\S+$/.test(String(text ?? "").trim()) ? String(text).trim() : "");

/** "8-17" as [8, 17]; anything else is the daytime default. */
export function parseHours(text) {
  const parts = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(text ?? "");
  const [from, to] = parts ? [Number(parts[1]), Number(parts[2])] : [];
  return from < to && to <= 24 ? [from, to] : [8, 17];
}

/**
 * Whether `at` is inside the hours loads may come back, and the hours as text.
 * `hours` is [from, to] or a function of the time that follows the sun.
 */
export function hoursNow(hours, at, hour) {
  const span = typeof hours === "function" ? hours(at) : null;
  const [from, to] = span ? [span.fromText, span.toText] : Array.isArray(hours) ? hours : [8, 17];
  const inHours = span ? at >= span.from && at < span.to : hour >= from && hour < to;
  const late = span ? at >= span.to : hour >= to;
  return { from, to, inHours, late };
}

export const drain = (r) => (r.dischargeAmps ?? 0) * (r.batteryVolts ?? 0);
export const shortage = (r) => r.loadWatts >= HEAVY_LOAD_WATTS && drain(r) > DRAIN_WATTS;

/** Why a load of `heavy` watts can come back now, or "" if it cannot. */
export function room(r, sky, heavy) {
  if (drain(r) > CALM_WATTS || r.loadWatts === undefined) return "";
  if (r.ratedWatts && r.loadWatts + heavy > r.ratedWatts * INVERTER_MARGIN) return "";
  if (r.gridOn) return "إجت كهربا الدولة";
  // With a full battery the panels give only what is used, so the weather is asked.
  const solar = heldBack(r) ? Math.max(r.pvWatts, sky?.now.watts ?? 0) : (r.pvWatts ?? 0);
  return solar - r.loadWatts >= heavy * ROOM_MARGIN ? "الشمس صارت بتكفّي" : "";
}

export class LoadSwitch {
  /**
   * @param {{command?:(action:"on"|"off")=>Promise<boolean>, offUrl?:string, onUrl?:string, hours?:number[]|((at:number)=>object|null), file?:string,
   *          fetchImpl?:typeof fetch, log?:(event:object)=>void}} [options]
   *   hours: when it may be switched back on: [from, to] hours, or `sunWindow()`.
   */
  constructor({ command, offUrl = "", onUrl = "", hours = [8, 17], file = "", fetchImpl = fetch, log = () => {} } = {}) {
    this.command = command; // preferred over the two links when present
    this.urls = { off: httpsUrl(offUrl), on: httpsUrl(onUrl) };
    Object.assign(this, { hours, file, fetchImpl, log });
    // `cut` is what this service switched off and still owes switching on.
    this.data = { auto: false, cut: null, day: "", cuts: 0 };
    this.timers = {};
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (typeof saved?.auto === "boolean") this.data = { ...this.data, ...saved };
    } catch {
      // Nothing saved yet.
    }
  }

  get configured() {
    return Boolean(this.command) || Boolean(this.urls.off && this.urls.on);
  }

  get active() {
    return this.configured && this.data.auto;
  }

  #save() {
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (error) {
      this.log({ event: "switch_not_saved", code: error?.code ?? "unknown" });
    }
  }

  async #send(action) {
    let ok = false;
    try {
      if (this.command) {
        ok = await this.command(action);
        this.log({ event: "switch", action, ok });
        return ok;
      }
      const response = await this.fetchImpl(this.urls[action], { signal: AbortSignal.timeout(TIMEOUT_MS) });
      ok = response.ok;
    } catch {
      // The URL is the key to the switch: nothing about the failure is passed on.
    }
    this.log({ event: "switch", action, ok });
    return ok;
  }

  /** The owner's own button. Whatever they choose is theirs: nothing is owed after it. */
  async manual(action) {
    const ok = await this.#send(action);
    if (ok) {
      this.data.cut = null;
      this.timers = {};
      this.#save();
    }
    return ok;
  }

  setAuto(auto) {
    this.data.auto = auto;
    this.timers = {};
    this.#save();
  }

  /** Whether this has now held for `minutes` without a break. */
  #held(key, condition, at, minutes) {
    if (!condition) {
      delete this.timers[key];
      return false;
    }
    this.timers[key] ??= at;
    return at - this.timers[key] >= minutes * MINUTE;
  }

  /**
   * One look at the readings.
   * @returns {Promise<{text:string, urgent:boolean}[]>} what the owner should be told
   */
  async step({ readings: r, ageMinutes }, { day, hour, at, heatersFirst = false }, sky) {
    const said = [];
    const say = (text, urgent = false, call = false) => said.push({ text, urgent, ...(call && { call }) });
    if (!this.active || ageMinutes >= MAX_AGE_MINUTES || r.loadWatts === undefined) {
      this.timers = {}; // never act on old or missing readings
      return said;
    }
    const data = this.data;
    if (data.day !== day) Object.assign(data, { day, cuts: 0 });
    // While a water heater can still be switched off, it goes first: the house keeps its heavy loads.
    const short = shortage(r) && !heatersFirst;
    if (!short) this.stuck = false;

    const cut = data.cut;
    // The platform lags, so the sample itself has to be from after the cut.
    if (cut && !cut.checked && at - cut.at >= VERIFY_MINUTES * MINUTE && at - ageMinutes * MINUTE > cut.at + MINUTE) {
      const drop = cut.before - r.loadWatts;
      if (drop >= DROP_WATTS) {
        Object.assign(cut, { checked: true, heavy: drop, after: r.loadWatts, previous: undefined });
        say(
          `تأكدت: المصروف نزل من ${arPower(cut.before)} لـ${arPower(r.loadWatts)}. ` +
            (data.cuts >= MAX_CUTS_A_DAY
              ? `فصلتو ${MAX_CUTS_A_DAY} مرات اليوم، فبتركو مطفي لبكرا. إذا بدك ياه، شغّلو إنت.`
              : "برجّع شغّلو لما الشمس تكفّي أو تجي الدولة."),
        );
      } else {
        // An earlier cut that did work still stands: the new load is elsewhere.
        data.cut = cut.previous ?? null;
        this.stuck = true; // do not keep sending what does nothing
        say(
          `بعتت أمر الفصل بس المصروف ما نزل (${arPower(r.loadWatts)}). تأكد من المفتاح، وطفّي الحمل التقيل. ` +
            (data.cut ? "الحمل العالي يمكن مش على المفتاح." : "ما رح رجّع شغّلو لحالي."),
          true,
          true,
        );
      }
    }

    // Once it is known to be off, it is sent again only if the load came back up,
    // which is what someone switching it on by hand looks like.
    const off = data.cut && (!data.cut.checked || r.loadWatts < data.cut.after + DROP_WATTS);
    if (this.#held("short", short && !this.stuck && !off, at, SHORT_MINUTES)) {
      delete this.timers.short;
      if (await this.#send("off")) {
        data.cuts += 1;
        data.cut = { at, before: r.loadWatts, checked: false, previous: data.cut ?? undefined };
        this.failedOff = false;
        say(
          `فصلت المفتاح: البيت كان عم يصرف ${arPower(r.loadWatts)} والألواح عم تعطي ${arPower(r.pvWatts ?? 0)}، ` +
            `والبطارية عم تدفع الفرق${r.batteryPercent !== undefined ? ` (هي على ${Math.round(r.batteryPercent)} بالمية)` : ""}.`,
          true,
        );
      } else if (!this.failedOff) {
        this.failedOff = true;
        say("ما قدرت افصل المفتاح. طفّي الحمل التقيل إنت.", true, true);
      }
    }

    if (data.cut?.checked) {
      // Fixed hours, or a window that follows the sun (a function of the time).
      const { from, to, inHours, late } = hoursNow(this.hours, at, hour);
      const wait = Math.min(MIN_OFF_MINUTES * 2 ** Math.max(data.cuts - 1, 0), MAX_OFF_MINUTES);
      const reason = room(r, sky, data.cut.heavy);
      const ready = Boolean(reason) && inHours && data.cuts < MAX_CUTS_A_DAY && at - data.cut.at >= wait * MINUTE;
      if (this.#held("ready", ready, at, READY_MINUTES)) {
        delete this.timers.ready;
        if (await this.#send("on")) {
          data.cut = null;
          this.failedOn = false;
          say(`رجّعت شغّلت المفتاح: ${reason}.`);
        } else if (!this.failedOn) {
          this.failedOn = true;
          say("ما قدرت رجّع شغّل المفتاح. بجرّب كمان مرة، أو شغّلو إنت.", true);
        }
      } else if (!inHours && late && !data.cut.nightSaid) {
        data.cut.nightSaid = true;
        say(`المفتاح بعدو مطفي. ما برجّع شغّلو بعد الساعة ${to}، بس من ${from} بكرا. إذا بدك ياه هلق، اكبس «شغّل المفتاح».`);
      }
    }

    this.#save();
    return said;
  }
}
