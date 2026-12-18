// Keeps the latest readings in memory so a spoken question is answered from one
// cheap request, well inside Alexa's eight-second limit.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { combine, interpret } from "./readings.js";

const DEVICE_TTL_MS = 60 * 60 * 1000;
// The platform's status code for a device that is not reporting.
const OFFLINE = 1;
const READING_TTL_MS = 15 * 1000;
const STALE_LIMIT_MS = 10 * 60 * 1000;
/** A sample this old says nothing about now. */
export const FRESH_MINUTES = 10;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
// No time zone is further than this from UTC.
const MAX_SHIFT_HOURS = 14;

/**
 * Why a view must not be told as the state of things now, or null if it can be.
 * `sampleAge` is null when nothing says when the sample was taken.
 */
export function gapOf({ sampleAge, ageMinutes }) {
  if (sampleAge === null) return { kind: "undated", minutes: null };
  return ageMinutes >= FRESH_MINUTES ? { kind: "old", minutes: ageMinutes } : null;
}

/** The same for a read that failed: the platform said no, or could not be reached. */
export const gapFrom = (error) => ({ kind: error?.code != null && error.name === "DessError" ? "refused" : "unreachable", minutes: null });

/** The date and time on a wall clock in `timeZone`. */
export function wallClock(now, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return {
    ...parts,
    day: `${parts.year}-${parts.month}-${parts.day}`,
    dayOfMonth: parts.day,
    hour: Number(parts.hour),
  };
}

/**
 * Minutes since a "2026-12-07 14:05:32" stamp, which is wall-clock time where the
 * inverter is. Null when unreadable or in the future (a wrong time zone).
 */
export function minutesSince(stamp, now, timeZone) {
  const then = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(stamp ?? "");
  if (!then) return null;
  const parts = wallClock(now, timeZone);
  const utc = (y, mo, d, h, mi, s) => Date.UTC(y, mo - 1, d, h, mi, s);
  const minutes = Math.floor(
    (utc(parts.year, parts.month, parts.dayOfMonth, parts.hour, parts.minute, parts.second) - utc(...then.slice(1))) / 60_000,
  );
  return minutes < -2 ? null : Math.max(minutes, 0);
}

export class Monitor {
  /**
   * @param {{client:{listDevices:Function,lastData:Function}, serial?:string, now?:()=>number}} options
   *   serial picks one inverter; default is every online one, added together.
   */
  constructor({ client, serial = "", timeZone = "Asia/Beirut", now = () => Date.now(), battery = null, file = "", log = () => {} }) {
    this.battery = battery;
    this.timeZone = timeZone;
    this.client = client;
    this.serial = serial;
    this.now = now;
    this.devices = null;
    this.devicesAt = 0;
    this.cache = null;
    this.inflight = null;
    this.sample = null;
    this.file = file;
    this.log = log;
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      // A restart is short: what was watched just before it still counts.
      if (["stamp", "seenAt", "shift"].every((key) => Number.isFinite(saved?.[key])) && (saved.seen === null || Number.isFinite(saved.seen))) this.sample = saved;
    } catch {
      // Nothing saved yet.
    }
  }

  #remember(sample) {
    if ((this.sample?.shift ?? 0) !== sample.shift) this.log({ event: "sample_shift", hours: sample.shift });
    this.sample = sample;
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(sample));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (error) {
      this.log({ event: "sample_not_saved", code: error?.code ?? "unknown" });
    }
  }

  /**
   * The stick can stamp its samples a whole number of hours off (a time zone set
   * wrong), which makes every live reading look old. A shift is believed only
   * after two new samples in a row were watched arriving with the same one, and
   * once believed it is KEPT: a gap in watching (the platform or the network
   * down for a while, a restart, a stale sample coming back) says nothing about
   * the stick's clock, and dropping the shift then made every live reading look
   * six hours old. A genuinely old sample still ends up old, since the shift is
   * added to its own stamp. The shift is given up only when the clock is plainly
   * fixed: the corrected stamp would lie in the future, or two fresh samples in
   * a row agree on another shift.
   */
  #corrected(stamp) {
    const at = this.now();
    const last = this.sample;
    if (last?.stamp === stamp) {
      this.#remember({ ...last, seenAt: at });
      return stamp + last.shift * HOUR_MS;
    }
    const held = last?.shift ?? 0;
    const arrived = last != null && stamp > last.stamp && at - last.seenAt < FRESH_MINUTES * MINUTE_MS;
    const lag = at - stamp;
    // Two minutes of grace for clocks that run a little ahead.
    const hours = Math.floor((lag + 2 * MINUTE_MS) / HOUR_MS);
    const fits = lag - hours * HOUR_MS < FRESH_MINUTES * MINUTE_MS && Math.abs(hours) <= MAX_SHIFT_HOURS;
    const seen = arrived && fits ? hours : null;
    // Why a new sample was not taken as live proof is the thing to know when a shift is not learned.
    if (!fits) this.log({ event: "sample_unfit", hours, minutes: Math.round((lag - hours * HOUR_MS) / MINUTE_MS), arrived });
    let shift = held;
    if (stamp + held * HOUR_MS > at + 2 * MINUTE_MS) {
      // Impossible with the shift held: the clock was set right.
      shift = fits ? hours : 0;
    } else if (seen !== null && seen !== held && seen === last.seen) {
      shift = seen;
    }
    this.#remember({ stamp, seenAt: at, seen, shift });
    return stamp + shift * HOUR_MS;
  }

  async #devices() {
    if (this.devices && this.now() - this.devicesAt < DEVICE_TTL_MS) return this.devices;
    const all = await this.client.listDevices();
    let chosen;
    if (this.serial) {
      chosen = all.filter((d) => d.sn === this.serial).slice(0, 1);
    } else {
      // Keyed so that an inverter listed twice is not added twice.
      const online = all.filter((d) => d.devcode > 0 && d.status !== OFFLINE);
      const real = [...new Map(online.map((d) => [`${d.sn}/${d.devaddr}`, d])).values()];
      chosen = real.length ? real : all.slice(0, 1);
    }
    if (!chosen.length) throw new Error(this.serial ? "Configured inverter serial not found" : "No inverter found on the account");
    this.devices = chosen;
    this.devicesAt = this.now();
    return chosen;
  }

  /** Call once at start-up so the first spoken question is not the slow one. */
  async warm() {
    await this.current();
  }

  /** @returns {Promise<{readings:object, rows:object[], answered:number, sampleAge:number|null, ageMinutes:number}>} */
  async current() {
    if (this.cache && this.now() - this.cache.at < READING_TTL_MS) return this.#view(this.cache);
    this.inflight ??= this.#refresh().finally(() => {
      this.inflight = null;
    });
    try {
      return this.#view(await this.inflight);
    } catch (error) {
      // A brief outage should not silence the speaker: serve a recent reading, marked as old.
      if (this.cache && this.now() - this.cache.at < STALE_LIMIT_MS) return this.#view(this.cache);
      throw error;
    }
  }

  async #refresh() {
    const devices = await this.#devices();
    const [results, energyToday] = await Promise.all([
      Promise.allSettled(devices.map((d) => this.client.lastData(d))),
      // Extra information: its failure must not cost the live readings.
      Promise.resolve(this.client.energyToday?.(devices)).catch(() => null),
    ]);
    // A refusal (it carries a platform code) marks an entry that is not an
    // inverter. Anything else is an outage, and a partial total would be wrong.
    const failures = results.filter((r) => r.status === "rejected").map((r) => r.reason);
    const outage = failures.find((e) => e?.code == null);
    if (outage) throw outage;
    const answered = results.filter((r) => r.status === "fulfilled" && r.value.length).map((r) => r.value);
    if (!answered.length && failures.length) throw failures[0];
    const readings = combine(answered.length ? answered.map(interpret) : [{}]);
    if (typeof energyToday === "number") readings.energyTodayKwh = energyToday;
    // One reply shape states the sample time in milliseconds; everything
    // downstream expects the time on a clock where the inverter is.
    if (/^\d{13}$/.test(readings.sampledAt ?? "")) {
      const c = wallClock(this.#corrected(Number(readings.sampledAt)), this.timeZone);
      readings.sampledAt = `${c.day} ${String(c.hour).padStart(2, "0")}:${c.minute}:${c.second}`;
    }
    // Without a sample time the same old flow would be counted again and again.
    if (readings.sampledAt) this.battery?.apply(readings);
    this.cache = { at: this.now(), rows: answered[0] ?? [], readings, answered: answered.length };
    return this.cache;
  }

  #view(entry) {
    const sampleAge = minutesSince(entry.readings.sampledAt, this.now(), this.timeZone);
    return {
      sampleAge,
      readings: entry.readings,
      rows: entry.rows,
      answered: entry.answered,
      ageMinutes: Math.max(sampleAge ?? 0, Math.floor((this.now() - entry.at) / 60_000)),
    };
  }
}
