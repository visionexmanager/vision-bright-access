// The water heaters. Each has its own switch behind the house switch, so the
// house stays on while a heater is shed. When the battery starts paying for the
// house, the biggest heater goes first, then the next one, and only after that
// does the heavy-load switch (load-switch.js) get its turn. They come back the
// other way round, the smallest first, only when the sun has room for them.
//
// Off until the owner turns it on from their chat. It switches back on only
// what it switched off itself, and never outside the sun's hours.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { arPower } from "./insights.js";
import { drain, hoursNow, room } from "./load-switch.js";

const DRAIN_WATTS = 300; // out of the battery: a real shortage
const SHED_MINUTES = 3; // shorter than the heavy-load switch: the heaters go first
const SETTLE_MINUTES = 5; // an action is looked at again before the next one
const READY_MINUTES = 10;
const MIN_OFF_MINUTES = 20; // doubled after each further cut the same day
const MAX_OFF_MINUTES = 80;
const MAX_CUTS_A_DAY = 6;
const RUNNING_SHARE = 0.6; // with less load than this the heater cannot be running
const DROP_SHARE = 0.4; // less of a drop than this and the heater did not go off
const DROP_WATTS = 300;
const FAIL_PAUSE_MINUTES = 10;
const MAX_AGE_MINUTES = 10;
const TIMEOUT_MS = 10_000;
const MINUTE = 60_000;

const httpsUrl = (text) => (/^https:\/\/\S+$/.test(String(text ?? "").trim()) ? String(text).trim() : "");

/** A heater's switch driven by two secret links (an Alexa routine each), or undefined without both. */
export function urlCommand({ offUrl = "", onUrl = "", fetchImpl = fetch } = {}) {
  const urls = { off: httpsUrl(offUrl), on: httpsUrl(onUrl) };
  if (!urls.off || !urls.on) return undefined;
  return async (action) => {
    try {
      return (await fetchImpl(urls[action], { signal: AbortSignal.timeout(TIMEOUT_MS) })).ok;
    } catch {
      return false; // the link is the key to the switch: nothing about the failure is passed on
    }
  };
}

const name = (heater) => `سخان ${heater.watts} واط`;

export class Heaters {
  /**
   * @param {{heaters?:{id:string|number, watts:number, command?:(action:"on"|"off")=>Promise<boolean>}[],
   *          hours?:number[]|Function, minBattery?:number, file?:string, log?:(event:object)=>void}} [options]
   */
  constructor({ heaters = [], hours = [8, 17], minBattery = 80, file = "", log = () => {} } = {}) {
    // Biggest first: that is the order they are shed in.
    this.list = heaters.filter((h) => h.watts > 0 && h.command).sort((a, b) => b.watts - a.watts);
    Object.assign(this, { hours, minBattery, file, log });
    // `cut` is what this service switched off and still owes switching on, by heater id.
    this.data = { auto: false, day: "", cuts: 0, cut: {} };
    this.timers = {};
    this.pause = {};
    this.failed = {};
    this.lastAt = -Infinity;
    /** True while a heater can still be shed: the heavy-load switch waits for it. */
    this.yielding = false;
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (typeof saved?.auto === "boolean") this.data = { ...this.data, ...saved, cut: saved.cut ?? {} };
    } catch {
      // Nothing saved yet.
    }
  }

  get configured() {
    return this.list.length > 0;
  }

  get active() {
    return this.configured && this.data.auto;
  }

  /** Whether a heater is off because of this service. */
  get owing() {
    return Object.keys(this.data.cut).length > 0;
  }

  #save() {
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (error) {
      this.log({ event: "heaters_not_saved", code: error?.code ?? "unknown" });
    }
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
   * `heavyOff` in the clock: the heavy-load switch is itself off, so nothing comes back yet.
   * @returns {Promise<{text:string, urgent:boolean}[]>} what the owner should be told
   */
  async step({ readings: r, ageMinutes }, { day, hour, at, heavyOff = false }, sky) {
    const said = [];
    const say = (text, urgent = false) => said.push({ text, urgent });
    this.yielding = false;
    if (!this.active || ageMinutes >= MAX_AGE_MINUTES || r.loadWatts === undefined) {
      this.timers = {}; // never act on old or missing readings
      return said;
    }
    const data = this.data;
    if (data.day !== day) Object.assign(data, { day, cuts: 0, nightSaid: false, limitSaid: false });
    // The platform lags, so the sample itself has to be from after the action.
    const sampleAfter = (when) => at - ageMinutes * MINUTE > when + MINUTE;

    // What each switching off did to the load.
    for (const heater of this.list) {
      const cut = data.cut[heater.id];
      if (!cut || cut.checked || at - cut.at < SETTLE_MINUTES * MINUTE || !sampleAfter(cut.at)) continue;
      cut.checked = true;
      cut.after = r.loadWatts;
      const drop = cut.before - r.loadWatts;
      say(
        drop >= Math.min(DROP_WATTS, heater.watts * DROP_SHARE)
          ? `تأكدت: المصروف نزل من ${arPower(cut.before)} لـ${arPower(r.loadWatts)}.`
          : `بعتت أمر طفي ${name(heater)} بس المصروف ما نزل (${arPower(r.loadWatts)}). يمكن كان مطفي من حاله.`,
      );
    }

    const settled = this.list.every((h) => !data.cut[h.id] || data.cut[h.id].checked) && at - this.lastAt >= SETTLE_MINUTES * MINUTE;
    const draining = !r.gridOn && drain(r) > DRAIN_WATTS;
    const candidates = this.list.filter(
      (h) => !data.cut[h.id] && (this.pause[h.id] ?? 0) <= at && r.loadWatts >= h.watts * RUNNING_SHARE,
    );
    this.yielding = draining && candidates.length > 0;

    if (this.#held("shed", this.yielding && settled, at, SHED_MINUTES)) {
      delete this.timers.shed;
      const heater = candidates[0];
      if (await this.#send(heater, "off")) {
        data.cuts += 1;
        data.cut[heater.id] = { at, before: r.loadWatts, checked: false };
        this.lastAt = at;
        this.failed[heater.id] = false;
        say(
          `فصلت ${name(heater)}: البطارية عم تدفع ${arPower(drain(r))} والألواح عم تعطي ${arPower(r.pvWatts ?? 0)}.` +
            (candidates.length > 1 ? ` وبعدو في ${candidates.length - 1} شغّال.` : ""),
          true,
        );
      } else {
        this.pause[heater.id] = at + FAIL_PAUSE_MINUTES * MINUTE;
        if (!this.failed[heater.id]) {
          this.failed[heater.id] = true;
          say(`ما قدرت افصل ${name(heater)}. طفّيه إنت.`, true);
        }
      }
    }

    // Back in the other order: the smallest first, one at a time.
    const owed = this.list.filter((h) => data.cut[h.id]?.checked).sort((a, b) => a.watts - b.watts);
    if (owed.length) {
      const heater = owed[0];
      const { from, to, inHours, late } = hoursNow(this.hours, at, hour);
      const wait = Math.min(MIN_OFF_MINUTES * 2 ** Math.max(data.cuts - 1, 0), MAX_OFF_MINUTES);
      const reason = room(r, sky, heater.watts);
      // Taking the sun for the heater must not leave the battery behind.
      const charged = r.gridOn || r.batteryPercent === undefined || r.batteryPercent >= this.minBattery;
      const ready =
        Boolean(reason) && charged && inHours && !heavyOff && settled && data.cuts < MAX_CUTS_A_DAY &&
        at - data.cut[heater.id].at >= wait * MINUTE;
      if (this.#held("ready", ready, at, READY_MINUTES)) {
        delete this.timers.ready;
        if (await this.#send(heater, "on")) {
          delete data.cut[heater.id];
          this.lastAt = at;
          this.failed[`on${heater.id}`] = false;
          say(`رجّعت شغّلت ${name(heater)}: ${reason}.`);
        } else if (!this.failed[`on${heater.id}`]) {
          this.failed[`on${heater.id}`] = true;
          say(`ما قدرت رجّع شغّل ${name(heater)}. بجرّب كمان مرة، أو شغّلو إنت.`, true);
        }
      } else if (data.cuts >= MAX_CUTS_A_DAY && !data.limitSaid) {
        data.limitSaid = true;
        say(`فصلت السخانات ${MAX_CUTS_A_DAY} مرات اليوم، فبتركون مطفيين لبكرا. إذا بدك ياهن، شغّلن إنت.`);
      } else if (!inHours && late && !data.nightSaid) {
        data.nightSaid = true;
        say(`${name(heater)} بعدو مطفي. ما برجّع شغّلو بعد الساعة ${to}، بس من ${from} بكرا. إذا بدك ياه هلق، شغّلو إنت.`);
      }
    }

    this.#save();
    return said;
  }

  async #send(heater, action) {
    let ok = false;
    try {
      ok = await heater.command(action);
    } catch {
      // The command may hold a key: nothing about the failure is passed on.
    }
    this.log({ event: "heater", action, ok });
    return ok;
  }
}
